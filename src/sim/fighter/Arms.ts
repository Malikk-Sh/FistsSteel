import { Quaternion, Vector2, Vector3 } from 'three';
import { STRIKE_HEIGHTS, BLADE_GROUND_DEPTH, DT } from '../constants';
import { clamp, easeInOut, lerp, quatFromBasis, quatFromYaw, smoothstep, wrapAngle, yawOf } from '../math';
import { ARM_CHAIN, LEG_CHAIN, LimbSide, SegId, otherSide, sideSign } from '../body/skeleton';
import { BendHistory, makeTwoBoneResult, solveGripArm, solveTwoBone } from '../body/ik';
import { GRIP_FRAME, GRIP_FRAME_INV, Item } from '../items/Item';
import { isFirstStickReplay, type AttackDir } from './Intent';
import type { Fighter } from './Fighter';

/**
 * Состояния оружия: стойка → подготовка → активная дуга (strike — вертикальная, side — боковая) →
 * восстановление. Отбив — отдельная команда со своим окном. Урон по телу наносит только активная дуга.
 */
export type WState = 'guard' | 'prep' | 'strike' | 'side' | 'recover' | 'parry' | 'parried';
export type FState = 'guard' | 'prep' | 'active' | 'recover' | 'block';

/** Поза оружия в системе корпуса: смещения от центра груди, высота над опорой, направление клинка. */
export interface WPose {
  lat: number;
  up: number;
  fwd: number;
  yaw: number;
  pitch: number;
  horiz: number;
}

const mk = (lat = 0, up = 1, fwd = 0, yaw = 0, pitch = 0, horiz = 0): WPose => ({ lat, up, fwd, yaw, pitch, horiz });
function copyPose(d: WPose, s: WPose): WPose {
  d.lat = s.lat; d.up = s.up; d.fwd = s.fwd; d.yaw = s.yaw; d.pitch = s.pitch; d.horiz = s.horiz;
  return d;
}
function lerpPose(d: WPose, a: WPose, b: WPose, t: number): WPose {
  d.lat = lerp(a.lat, b.lat, t);
  d.up = lerp(a.up, b.up, t);
  d.fwd = lerp(a.fwd, b.fwd, t);
  d.yaw = lerp(a.yaw, b.yaw, t);
  d.pitch = lerp(a.pitch, b.pitch, t);
  d.horiz = lerp(a.horiz, b.horiz, t);
  return d;
}

/** Буфер атаки: команда за ~100–140 мс до конца восстановления выполняется в разрешённой фазе. */
export const ATTACK_BUFFER = 0.14;
/** Подготовка у кулака и ноги. */
const FIST_PREP = 0.15, FIST_ACT = 0.12, FIST_REC = 0.3;

const _v1 = new Vector3();
const _v2 = new Vector3();
const _v3 = new Vector3();
const _v6 = new Vector3();
const _v7 = new Vector3();
const _v8 = new Vector3();
const _v9 = new Vector3();
const _v11 = new Vector3();
const _v13 = new Vector3();
const _v14 = new Vector3();
const _v18 = new Vector3();
const _v19 = new Vector3();
const _v24 = new Vector3();
const _v25 = new Vector3();
const _v26 = new Vector3();
const _v8b = new Vector3();
const _s3 = new Vector2();
const _d = new Vector3();
const _n = new Vector3();
const _e = new Vector3();
const _q1 = new Quaternion();
const _q2 = new Quaternion();
const _qw = new Quaternion();
const _q3 = new Quaternion();
const _qFist = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.PI / 2);
const _UP = new Vector3(0, 1, 0);
const _ik = makeTwoBoneResult();
const _pose = mk();

export interface HandGoal {
  pos: Vector3;
  rot: Quaternion;
  strength: number;
  set: boolean;
}

/** Ход пальца задаёт смещение кисти относительно плеча, в долях длины руки. */
export const MANUAL = {
  handGain: 6,
  minForward: 0.24, // доля длины руки перед плечом
  maxReach: 0.94,
  wristTurn: 4.2, // радиан на метр хода кисти
  aimSlowSpeed: 0.13,
  aimFastSpeed: 0.65,
  /**
   * С этой скорости пальца (ед. игровой области в секунду, 0.45 — около 175 px/с на 844×390) ход — удар;
   * медленнее — прицеливание. Скорость — сглаженная по времени событий (35 мс), одинаковая при 30 и 60 кадрах/с.
   */
  strikeHand: 0.45,
  /** Удар живёт столько после последнего быстрого хода пальца, с: оружие доводит ход после остановки и отрыва. */
  intentWindow: 0.25,
  /** После упора в щит или оружие новая дуга не начинается столько, с. */
  blockHold: 0.12,
  /** Скорость кисти при полном отклонении клавиатурного стика, длин руки в секунду. */
  keySpeed: 4.5,
  /** Скорость разворота кромки по ходу движения, 1/с. */
  edgeRate: 16,
  /** Режущий эпизод: кончик относительно хода корпуса быстрее arcSpeed (м/с) после спада ниже rearmSpeed. */
  arcSpeed: 3.0,
  rearmSpeed: 1.8,
  /** Спад скорости кончика внутри дуги засчитывается как её конец, если длится не меньше этого, с. */
  rearmTime: 0.08,
  /**
   * Дуга начинается, когда собственный ход рабочей точки (перенос и поворот корпуса вычтены) на экране идёт вдоль
   * команды: продольная скорость выше arcSpeed, её доля в экранной скорости не меньше arcAlong, а пройденный вдоль
   * команды путь — не меньше arcTravel (м). Проседание клинка у предела руки, поворот корпуса и рывок без хода дуги не дают.
   */
  arcAlong: 0.7,
  arcTravel: 0.06,
  /** Ход пальца повернул против дуги (косинус с её началом меньше этого) — дуга закончена, следующий разгон — новая дуга. */
  reverseDot: -0.2,
  /** Новый ход после оконченной, но не успокоившейся дуги: новая дуга, если ход отличается больше чем на 60°. */
  chainDot: 0.5,
  /** Эталон предельной угловой скорости оружия (длинный меч) и нижняя граница ловкости. */
  refAngVel: 11,
  minAgility: 0.5,
  /** Наклон камеры игры вниз, рад (CameraRig.pitch): экранные оси хода цели. */
  camPitch: (32 * Math.PI) / 180,
  /** Подводка глубины во время удара: наибольший сдвиг цели вдоль луча взгляда к сопернику (м) и его скорость (м/с). */
  assistMax: 0.45,
  assistRate: 3.5,
  /** Подводка глубины — только если линия хода на экране проходит через часть тела или щит (запас к радиусу, м). */
  assistAim: 0.08,
  /**
   * Намеренный ход (слабый рез вне сильной дуги): палец двигал цель не позже weakGap (с) назад, а за текущий ход
   * цель прошла не меньше weakTravel (м по экрану) — дрожание пальца и неподвижный палец ходом не считаются.
   * Пауза дольше weakGap, разворот хода или новое касание начинают новый ход: один след на зону за ход.
   */
  weakGap: 0.12,
  weakTravel: 0.03,
  weakRelativeTravel: 0.11,
};

/**
 * Шаблонный удар героя из ручной позы тяжёлым оружием (ловкость ручного ведения ниже agility — молот): подход к
 * шаблонной стойке за time (с, при ловкости 1; тяжёлое — дольше), затем ожидание, пока кончик медленнее speed (м/с) и
 * ориентация отстаёт от цели меньше angle (рад), не дольше wait (с). Лёгкое оружие замахивается сразу.
 */
export const READY = { time: 0.22, speed: 1.5, angle: 0.2, wait: 0.8, agility: 0.8 };

/** Подъём поднятого с пола оружия в стойку, с (тяжёлое — дольше, по ловкости ручного ведения). */
const PICKUP_RAISE = 0.7;

/** Части соперника, по которым подводится глубина удара: корпус, голова и конечности — игрок выбирает, куда бить. */
const ASSIST_SEGS: SegId[] = ['head', 'chest', 'lumbar', 'pelvis', 'upperArmL', 'upperArmR', 'foreArmL', 'foreArmR', 'handL', 'handR', 'thighL', 'thighR', 'shinL', 'shinR'];

export class Arms {
  private readonly bend = { L: new BendHistory(), R: new BendHistory() };
  readonly f: Fighter;
  wState: WState = 'guard';
  wT = 0;
  wDur = 0.25;
  readonly from = mk();
  readonly to = mk();
  readonly cur = mk();
  /** Направление текущей (или последней) атаки. */
  attackDir: AttackDir = 'center';
  /** Сторона бокового удара: +1 — удар с левой стороны бойца, -1 — с правой. */
  sideSign = 1;
  /** Окно отбива (игровые часы). */
  parryOpen = -10;
  parryClose = -10;
  lastParryAt = -10;
  parrySucceeded = false;
  /** Отбитый соперник: до этого времени нет атаки и отбива. */
  recoverUntil = 0;
  /** Буферизованная атака. */
  buffered: AttackDir | null = null;
  bufferedAt = -10;
  lastRejectedAt = -10;
  /** Курс атаки: фиксируется на подготовку и активную дугу. */
  attackYaw = 0;
  /** Время начала текущей подготовки (для ИИ: видимая подготовка). */
  strikeStartedAt = -10;
  swingsStarted = 0;
  /** Начато активных дуг. */
  arcsStarted = 0;
  /** Цель центра кисти относительно плечевого сустава в системе фактической груди. */
  readonly handRel = new Vector3();
  private readonly anchorOffset = new Vector3();
  private readonly lastStick = new Vector2();
  private readonly rawStick = new Vector2();
  // Считаем отклонение от начала хода, а не сумму мелких колебаний.
  private readonly strokeOrigin = new Vector2();
  private deliberateStroke = false;
  private verticalStickStroke = false;
  /** Насколько текущий ход вышел на боковую проводку. У центра сохраняем принятую высоту. */
  private sweepMix = 0;
  private sweepSign = 0;
  private turningTime = 0;
  /** Направление активного торможения при реверсе, в системе корпуса. */
  turnDrive = 0;
  get levelSweep(): number { return this.sweepMix; }
  private stickHeld = false;
  private stickTailUntil = -10;
  // Только старые записи использовали ориентацию вида для выбора стороны.
  private legacySide = 1;

  get freeSword(): boolean {
    const { isHero, intent } = this.f;
    return isHero && intent.swordStick && !intent.legacyStickMode && this.f.weaponProfile()?.damage === 'cut';
  }

  /** Остановка и отскок сами по себе не запускают второй удар. */
  private lastStickArc = -10;

  private stickRoll = 0;
  /** Последний ход цели по стику в осях корпуса: смещение хвата и поворот запястья. */
  private readonly stickGripStep = new Vector3();
  private stickYawStep = 0;
  private stickPitchStep = 0;
  /** Добавка к отклику привода на быстрый ход, с короткой доводкой после остановки пальца. */
  stickBoost = 0;
  private wristYaw = 0;
  private wristPitch = 0;
  private readonly edgeRel = new Vector3();
  private readonly mGoalPos = new Vector3();
  private readonly mGoalRot = new Quaternion();
  private manualGoal = false;
  /** Ход пальца, не принятый пределами в этом тике (экранные м) — для стендов. */
  dropped = 0;
  /** Номер касания площадки: новое касание или отмена — привязка к фактической позе и сброс остатка. */
  private aimSeqSeen = 0;
  /** Скорость пальца на площадке в этом тике (ед. игровой области в секунду, с чувствительностью). */
  handSpeed = 0;
  /** Последний быстрый ход пальца, двигавший цель (игровые часы): удар живёт короткое окно после него. */
  private lastFastAt = -10;
  /** Удар упёрся в щит или оружие (игровые часы). */
  private blockedAt = -10;
  /** Сдвиг цели вдоль луча взгляда к сопернику в этом тике, м (для стендов). */
  depthAssist = 0;
  /** Скорость цели кисти на этот тик, м/с; направление последнего хода цели (мир) и на экране. */
  manualCmd = 0;
  private readonly cmdDir = new Vector3();
  private readonly cmdScreen = new Vector2();
  /** Экранное направление команды в начале текущей дуги. */
  private readonly episodeDir = new Vector2();
  /** С какого момента кончик медленнее порога перевооружения (−1 — быстрее). */
  private slowSince = -1;
  private readonly prevOrigin = new Vector3();
  manualEnabled = false;
  /**
   * В этом тике оружие ведёт палец (ручное ведение в стойке): сервопривод предмета берёт потолок скорости
   * и торможение своего оружия. Шаблонные атаки и стойка ИИ — с прежними общими значениями.
   */
  manualDrive = false;
  drivesWrist(side: LimbSide): boolean {
    return this.f.caps.weaponHand === side && (this.manualDrive || this.f.intent.guidedSword || this.f.intent.swordStick);
  }

  private manualAnchor = true;
  /** Плоскость кромки: 0 — вертикальная дуга, 1 — горизонтальная. */
  lastAimAt = -10;
  /** Управляемый разгон (эпизод режущего движения): новая дуга требует сброса скорости и нового разгона. */
  private episodeArmed = true;
  inEpisode = false;
  /** Ручная дуга сейчас может резать (управляемое движение, боец на ногах). */
  manualCut = false;
  /** Скорость конца клинка относительно корпуса (м/с) — по ней определяется режущий эпизод. */
  localTipSpeed = 0;
  private readonly prevLocalTip = new Vector3();
  private prevLocalTipOk = false;
  /** Последний тик оценки эпизода и предмет: пропуск (падение, подъём) или смена оружия — прежняя точка не годится. */
  private prevEpisodeT = -10;
  private prevEpisodeItem = -1;
  private prevFrameYaw = 0;
  /** Экран хода пальца на этот тик (см. updateScreen). */
  private readonly scrR = new Vector3(1, 0, 0);
  private readonly scrU = new Vector3(0, 1, 0);
  private readonly scrF = new Vector3(0, 0, -1);
  private readonly scrC = new Vector3();
  private scrCam = false;
  /** Экранное направление текущего хода пальца и путь рабочей точки вдоль него (м) от точки разворота. */
  private readonly strokeDir = new Vector2();
  strokeAlong = 0;
  /** Продольная и поперечная экранные скорости собственного хода рабочей точки в этом тике, м/с (для стендов). */
  ownAlong = 0;
  ownAcross = 0;
  /** Намеренный ход пальца: номер хода, путь цели за ход (м по экрану) и время последнего сдвига цели (игровые часы). */
  private weakStroke = 0;
  private weakTravel = 0;
  private weakMoveAt = -10;
  /**
   * Героем управляет боевой ИИ (автоплей, стенды): общая высокая стойка, под которую рассчитаны шаблонные удары.
   * Игрок (касание, клавиши) держит ручную стойку с запасом хода в обе стороны.
   */
  templateStance = false;
  /**
   * Герой ударил шаблонной командой (клавиши F/R/V/Q/T): дальше он шаблонный боец — стойка, подготовка и дуги как у
   * боевого ИИ, пока палец или клавиши ведения снова не поведут оружие.
   */
  templateMode = false;
  /** Подход к шаблонной стойке перед шаблонным ударом из ручной позы (дальше — обычная подготовка). */
  private readying = false;
  /** Идёт подъём только что поднятого оружия в стойку (касание прерывает его и подхватывает позу). */
  private pickupRaise = false;
  /** Точка управления сдвинулась в последнем тике по команде стика. */
  private manualMoved = false;
  /** Принято и отброшено команд (для стенда). */
  readonly cmdStats = { accepted: 0, buffered: 0, dropped: 0, parries: 0 };
  // кулаки
  fState: FState = 'guard';
  fT = 0;
  fHand: LimbSide = 'R';
  fNextAt = 0;
  fActiveHand: LimbSide | null = null;
  fHeight = 1.25;
  // удар ногой
  kState: FState = 'guard';
  kT = 0;
  kLeg: LimbSide = 'R';
  kActiveLeg: LimbSide | null = null;
  kNextAt = 0;
  /** Цель стопы ударной ноги (используется мотором). */
  readonly kickFoot = new Vector3();
  kickActive = false;
  // подбор
  reachItem: Item | null = null;
  reachHand: LimbSide = 'R';
  reachT = 0;
  // выходы для мотора
  slowFactor = 1;
  leanExtra = 0;
  chestLean = 0;
  crouchWant = 0;
  /** Сглаженная система корпуса для целей рук: начало (XZ) и курс. */
  readonly frameOrigin = new Vector3();
  frameYawV = 0;
  private frameInit = false;
  readonly goals: Record<LimbSide, HandGoal> = {
    L: { pos: new Vector3(), rot: new Quaternion(), strength: 1, set: false },
    R: { pos: new Vector3(), rot: new Quaternion(), strength: 1, set: false },
  };

  constructor(f: Fighter) {
    this.f = f;
    copyPose(this.cur, this.guardPose(1));
    copyPose(this.from, this.cur);
    copyPose(this.to, this.cur);
    this.attackYaw = f.motor?.heading ?? 0;
  }

  /**
   * Появление в бою: оружие сразу ставится в стойку (без раскачки тяжёлой головки),
   * хват плавно выравнивается к штатному.
   */
  alignHeldItems(): void {
    const f = this.f;
    this.frameInit = false;
    this.updateFrame(0);
    const h = f.caps.weaponHand;
    if (!h) return;
    const it = f.hands[h];
    if (!it) return;
    const g = this.goals[h];
    this.poseToGoal(this.guardPose(this.outSign()), h, g);
    // герой: рука сразу в стойке, хват штатный — тяжёлая головка не раскачивается от подъёма опущенной руки,
    // привод с первого тика в полную силу (у остальных бойцов появление прежнее)
    const posed = f.isHero && this.poseArm(h, g);
    const hand = f.rag.seg[ARM_CHAIN[h][2]].cache;
    const rot = g.rot.clone().multiply(GRIP_FRAME);
    it.body.setRotation(rot, true);
    it.body.setTranslation(hand.pos, true);
    it.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    it.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    it.cache.read();
    it.cache.markStep();
    // иначе хват из текущего положения с плавным выравниванием к штатному (0.3 с)
    it.attach(hand.body, hand.rot, hand.pos, it.holder!, posed);
    it.updateTip();
    it.prevTip.copy(it.tip);
    copyPose(this.cur, this.guardPose(this.outSign()));
  }

  /**
   * Появление: звенья руки ставятся в позу цели кисти (плечо и предплечье — двухзвенный IK с тем же полюсом локтя,
   * что у мышц руки, кисть — в цель), скорости обнулены. Привод и мышцы начинают из уже достигнутой позы.
   */
  private poseArm(h: LimbSide, g: HandGoal): boolean {
    const f = this.f;
    const rag = f.rag;
    const sk = f.sk;
    const chain = ARM_CHAIN[h];
    if (!chain.every((id) => rag.seg[id].attached)) return false;
    const shoulder = rag.jointWorld(chain[0], new Vector3());
    const wrist = new Vector3(0, sk.handOffset, 0).applyQuaternion(g.rot).add(g.pos);
    const high = clamp((wrist.y - shoulder.y) / 0.4, 0, 1);
    const pole = new Vector3(sideSign(h) * lerp(0.75, 0.85, high), lerp(-0.6, 0.15, high), lerp(-0.3, 0.35, high))
      .applyQuaternion(quatFromYaw(this.frameYaw(), new Quaternion()));
    const ik = solveTwoBone(shoulder, wrist, sk.upperArmLen, sk.foreArmLen, pole, -1, makeTwoBoneResult());
    const place = (i: number, rot: Quaternion, joint: Vector3) => {
      const s = rag.seg[chain[i]];
      const c = joint.clone().sub(s.anchorSelf.clone().applyQuaternion(rot));
      s.cache.body.setRotation(rot, true);
      s.cache.body.setTranslation(c, true);
      s.cache.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      s.cache.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      s.cache.read();
      s.cache.markStep();
    };
    place(0, ik.upper, shoulder);
    place(1, ik.lower, ik.mid);
    place(2, g.rot, ik.end);
    return true;
  }

  /** Знак «наружу» для оружейной руки. */
  private outSign(): number {
    const h = this.f.caps.weaponHand ?? this.f.dominant;
    return sideSign(h);
  }

  // ---------- позы ----------
  guardPose(out: number): WPose {
    const p = this.f.weaponProfile();
    if (this.f.intent.swordStick) return mk(out * 0.18, 1.38, 0.28, out * 0.12, 0.95, 0);
    if (this.f.intent.guidedSword) return mk(out * 0.18, 1.38, 0.28, out * 0.15, 0.72, 0);
    // Кисть перед плечом, оружие по диагонали вперёд-вверх, рабочий конец на виду.
    if (this.f.isHero && !this.templateStance && !this.templateMode && p) return mk(out * 0.24, 1.24, 0.18, out * -0.2, 0.63, 0);
    // молот лежит на плече: головка за плечом (вертикальное положение тяжёлой головки неустойчиво)
    if (p && p.kind === 'hammer') return mk(out * 0.16, 1.32, 0.24, out * -0.08, 2.0, 0);
    // высокая стойка: кисть перед плечом оружейной стороны, клинок почти вертикально — все удары идут сверху
    return mk(out * 0.2, 1.4, 0.22, out * -0.1, 1.45, 0);
  }

  /**
   * Подготовка: короткий видимый замах кистью и плечом. Клинок поворачивается немного —
   * основная дуга идёт в активной фазе без разворота назад (тяжёлому клинку разворот дорог).
   */
  /** Соперник лежит или ползёт: высокий удар превращается в рубящий до пола поперёк его конечностей. */
  private groundTarget(): boolean {
    const foe = this.f.focus;
    if (!foe || foe.status !== 'active') return false;
    const m = foe.motor.mode;
    return m === 'crawl' || m === 'fallen' || m === 'down';
  }

  prepPose(dir: AttackDir, out: number): WPose {
    if (this.f.intent.guidedSword) {
      if (dir === 'center') return mk(out * 0.12, 1.78, 0.24, 0, 1.65, 0);
      if (dir === 'left' || dir === 'right') {
        const s = dir === 'left' ? 1 : -1;
        return mk(s * 0.29, 1.35, 0.26, s * 1.08, 0.04, 1);
      }
    }
    const hammer = this.f.weaponProfile()?.kind === 'hammer';
    // рубящий до пола: клинок над головой, дуга идёт вниз по линии атаки и кончается у пола впереди —
    // поперёк руки или ноги, лежащей поперёк этой линии
    if ((dir === 'high' || dir === 'center') && this.groundTarget()) return mk(out * 0.12, 1.85, 0.06, out * -0.06, hammer ? 2.15 : 2.0, 0);
    switch (dir) {
      case 'high':
        return hammer ? mk(out * 0.08, 1.7, 0.04, out * -0.05, 2.15, 0) : mk(out * 0.08, 1.85, 0.04, out * -0.05, 2.05, 0);
      case 'low':
        // клинок опускается на сторону оружейной руки: дальше — низкая подсечка поперёк
        return mk(out * 0.32, 1.15, 0.12, out * 0.95, hammer ? 0.1 : -0.05, 0.7);
      case 'left':
      case 'right': {
        // клинок наклонён к стороне удара и чуть назад
        const s = dir === 'left' ? 1 : -1;
        const own = s === out;
        return mk(s * (own ? 0.34 : 0.2), 1.45, own ? 0.04 : 0.12, s * 0.85, hammer ? 0.6 : 0.45, 0.8);
      }
      default:
        return hammer ? mk(out * 0.2, 1.5, 0.06, out * -0.12, 2.1, 0) : mk(out * 0.22, 1.6, 0.05, out * -0.15, 1.85, 0);
    }
  }

  /** Конец активной дуги: высокий — на уровне головы, центральный — груди, низкий — голеней. */
  endPose(dir: AttackDir, out: number): WPose {
    if (this.f.intent.guidedSword) {
      if (dir === 'center') return this.groundTarget() ? mk(out * 0.10, 0.72, 0.48, 0, -0.92, 0)
        : mk(out * 0.10, 1.02, 0.48, 0, -0.35, 0);
      if (dir === 'left' || dir === 'right') {
        const s = dir === 'left' ? 1 : -1;
        return mk(-s * 0.28, 1.35, 0.38, -s * 1.08, 0.04, 1);
      }
    }
    const H = STRIKE_HEIGHTS;
    // тяжёлая головка молота проскакивает цель вниз: конец дуги задаётся выше
    const lift = this.f.weaponProfile()?.kind === 'hammer' ? 0.4 : 0;
    if ((dir === 'high' || dir === 'center') && this.groundTarget()) return mk(out * 0.04, 0.62 + lift * 0.4, 0.55, 0, -0.8 + lift * 0.5, 0);
    switch (dir) {
      case 'high':
        return mk(out * 0.04, H[2] + 0.02, 0.48, -out * 0.02, 0.02 + lift, 0);
      case 'low':
        return mk(-out * 0.2, H[0] + 0.25, 0.42, -out * 0.7, -0.22 + lift * 0.5, 0.8);
      case 'left':
      case 'right': {
        const s = dir === 'left' ? 1 : -1;
        return mk(-s * 0.28, H[1] + 0.12, 0.34, -s * 0.95, -0.15 + lift * 0.6, 0.85);
      }
      default:
        return mk(out * 0.02, H[1] + 0.02, 0.5, -out * 0.02, -0.05 + lift, 0);
    }
  }

  /**
   * Поза отбива: клинок выходит поперёк линии ожидаемого удара соперника.
   * Сторона прихода удара выводится из его направления и ведущей руки (бойцы лицом друг к другу):
   * центральный и высокий удар правши уходят по диагонали к правому боку защитника,
   * низкая подсечка и боковой удар справа приходят к левому.
   */
  parryPose(out: number): WPose {
    const foe = this.f.focus;
    const busy = foe && foe.status === 'active' && (foe.arms.isPreparing() || foe.arms.isAttacking());
    // У свободного хода нет шаблонного attackDir. Оцениваем траекторию уже
    // движущегося предмета. Против поперечного хода защита закрывает корпус.
    if (busy && foe!.arms.manualCut && foe!.caps.weaponHand) {
      const blade = foe!.hands[foe!.caps.weaponHand]!;
      const v = _v8b.subVectors(blade.tip, blade.prevTip);
      if (Math.hypot(v.x, v.z) > Math.abs(v.y) * 1.4 + 0.015) {
        const height = clamp((blade.tip.y + blade.cache.pos.y) * 0.5 - 0.26, 0.76, 1.26);
        return mk(out * 0.1, height, 0.42, -out * 0.45, 1.18, 0);
      }
    }
    const fa = busy ? foe!.arms.attackDir : null;
    const fh = foe?.caps.weaponHand ?? 'R';
    const hs = fh === 'R' ? 1 : -1;
    // s: +1 — удар придёт к левому боку защитника, -1 — к правому
    let s = -hs;
    if (fa === 'low') s = hs;
    else if (fa === 'right') s = 1;
    else if (fa === 'left') s = -1;
    if (fa === 'low') return mk(s * 0.12, 1.05, 0.32, s * 0.45, -1.0, 0);
    if (fa === 'left' || fa === 'right') return mk(s * 0.24, 1.32, 0.3, s * 0.35, 1.25, 0);
    // клинок поперёк перед головой: от центра к стороне удара
    void out;
    return mk(-s * 0.18, 1.66, 0.32, s * 1.25, 0.3, 0.3);
  }

  private crawlStrikePose(out: number): WPose {
    return mk(out * 0.25, 0.42, 0.55, out * 0.2, -0.05, 0.85);
  }
  private crawlReadyPose(out: number): WPose {
    return mk(out * 0.32, 0.5, 0.3, out * 0.6, 0.15, 0.8);
  }

  // ---------- состояние для других систем ----------
  /** Идёт активная дуга (урон по телу разрешён). */
  isAttacking(): boolean {
    return (this.manualDrive && this.manualCut) || this.wState === 'strike' || this.wState === 'side' || this.fState === 'active' || this.kState === 'active';
  }
  /** Видимая подготовка: замах, кулак или нога в подготовке, палец в зоне атаки. */
  isPreparing(): boolean {
    return this.wState === 'prep' || this.fState === 'prep' || this.kState === 'prep' || (this.f.intent.armed && this.wState === 'guard');
  }
  /** Активная дуга предмета: только оружие в рабочей руке во время strike/side. */
  weaponActive(it: Item): boolean {
    const h = this.f.caps.weaponHand;
    return !!h && this.f.hands[h] === it && (this.wState === 'strike' || this.wState === 'side' || this.manualCut);
  }
  allowSoftAim(): boolean {
    return this.wState !== 'prep' && this.wState !== 'strike' && this.wState !== 'side';
  }
  /** Курс зафиксирован атакой: смена направления движения влияет только на шаг. */
  yawLocked(): boolean {
    return this.wState === 'prep' || this.wState === 'strike' || this.wState === 'side' || this.fState === 'prep' || this.fState === 'active';
  }
  parryActive(t: number): boolean {
    return t >= this.parryOpen && t <= this.parryClose;
  }

  /** Сброс при смене тела/экипировки (прерывание невозможного действия). */
  interrupt(): void {
    if (this.wState === 'strike' || this.wState === 'side' || this.wState === 'prep') this.setW('recover', 0.2);
    if (this.wState === 'parry') this.setW('recover', 0.15);
    this.fState = 'guard';
    this.fActiveHand = null;
    this.kState = 'guard';
    this.kActiveLeg = null;
    this.reachItem = null;
    this.clearBuffer();
  }

  clearBuffer(): void {
    this.buffered = null;
  }

  private setW(s: WState, dur: number): void {
    if (s !== 'guard') this.manualAnchor = true;
    if (s !== 'prep') this.readying = false;
    this.pickupRaise = false;
    this.wState = s;
    this.wT = 0;
    this.wDur = Math.max(dur, 1e-3);
    copyPose(this.from, this.cur);
  }

  startPickup(item: Item, hand: LimbSide): void {
    this.reachItem = item;
    this.reachHand = hand;
    this.reachT = 0;
  }

  /** Атакующего отбили: кисть отводится, короткая потеря готовности. */
  onParried(t: number): void {
    const p = this.f.weaponProfile();
    const d = p?.kind === 'short_sword' ? 0.34 : 0.42;
    this.setW('parried', d);
    this.recoverUntil = t + d;
    this.clearBuffer();
  }

  /** Успешный отбив: можно сразу начать ответную дугу. */
  onParrySuccess(t: number): void {
    this.parrySucceeded = true;
    this.parryClose = Math.min(this.parryClose, t);
    this.recoverUntil = t;
  }

  private previousX = 0;
  private previousY = 0;
  private gripCatch = 0;
  private gripBrake = 0;
  update(dt: number, t: number): void {
    const f = this.f;
    const input = f.intent;
    // Keep fine tracking compliant. A quick change in the held stick loads the second arm.
    const continuous = input.aimActive && input.swordStick && !input.legacyStickMode && !input.active;
    const delta = Math.hypot(input.aimX - this.previousX, input.aimY - this.previousY);
    // A landing can outlast the walk planner. Let the supporting shoulder
    // absorb the last part of the stop, then restore standing compliance.
    this.gripBrake = f.motor.traveling ? .05 : Math.max(0, this.gripBrake - dt);
    this.gripCatch = !continuous ? 0 : delta > .32 && this.previousX ** 2 + this.previousY ** 2 > .16
      ? .24 : Math.max(0, this.gripCatch - dt);
    this.previousX = continuous ? input.aimX : 0;
    this.previousY = continuous ? input.aimY : 0;
    this.updateFrame(dt);
    this.goals.L.set = false;
    this.goals.R.set = false;
    this.slowFactor = 1;
    this.leanExtra = 0;
    this.chestLean = 0;
    this.crouchWant = 0;
    this.fActiveHand = null;
    this.kActiveLeg = null;
    this.manualDrive = false;
    const mode = f.motor.mode;
    const it = f.intent;
    // Без управления в падении и после потери предмета нельзя сохранить
    // активную поверхность от предыдущего тика.
    if (!f.caps.weaponHand || f.status !== 'active' || (mode !== 'stand' && mode !== 'crawl')) {
      // A ground pickup is a standing/crawling task. A fall releases its target
      // so the hand can brace and the AI can reassess reach after recovery.
      if (mode !== 'stand' && mode !== 'crawl' && this.reachItem) {
        this.reachItem = null;
        f.motor.crouchTarget = 0;
      }
      this.manualCut = this.inEpisode = false;
      this.sweepMix = 0;
      this.stickTailUntil = -10;
    }
    if (f.combatOver) {
      this.interrupt();
      this.kickActive = false;
      this.manualCut = this.inEpisode = false;
      this.wState = 'guard';
      this.limpArms(0.12);
      if (mode === 'stand' && f.status === 'active') this.carryWeapon();
      return;
    }
    // команда атаки: принять, отложить в буфер или отбросить
    if (it.attack) this.command(it.attack, t);
    if (this.buffered && t - this.bufferedAt > ATTACK_BUFFER + 0.2) this.buffered = null;
    // толчок ногой из низкой позиции с опорой корпусом (нет рук, одна нога)
    if (f.status === 'active' && mode === 'fallen' && f.caps.kick === 'low') {
      this.updateKick(dt, t);
      return;
    }
    if (f.status !== 'active' || mode === 'fallen' || mode === 'getup' || mode === 'down') {
      this.manualAnchor = true;
      this.limpArms(mode === 'getup' ? 0.45 : f.status === 'active' ? 0.35 : 0.12);
      // при падении атака сбрасывается, буфер очищается
      this.clearBuffer();
      if (this.wState !== 'guard' && this.wState !== 'recover') this.setW('guard', 0.3);
      this.fState = 'guard';
      // при подъёме оружие держится у бедра остриём вниз: тяжёлая головка не раскачивает корпус
      if (mode === 'getup' && f.status === 'active') this.carryWeapon();
      return;
    }
    // Подбор предмета (возможности читаются после него: поднятое оружие ведётся уже в этом тике).
    if (this.reachItem) this.updateReach(dt, t);
    const caps = f.caps;
    if (caps.weaponHand) {
      this.updateWeapon(dt, t);
    } else {
      this.manualAnchor = true;
      // безоружный: кулаки или ноги
      if (this.wState !== 'guard') this.setW('guard', 0.2);
      if (caps.fistHands.length > 0) this.updateFists(dt, t);
      else if (caps.kick !== 'none') this.updateKick(dt, t);
      else this.clearBuffer();
    }
    this.updateOffHands(dt, t);
    this.applyGoals();
  }

  /** Время до момента, когда новая атака будет разрешена. */
  private timeToAttackReady(t: number): number {
    const f = this.f;
    if (!f.caps.weaponHand) {
      if (f.caps.fistHands.length > 0) {
        if (this.fState === 'guard') return Math.max(0, this.fNextAt - t);
        if (this.fState === 'prep') return FIST_PREP - this.fT + FIST_ACT + FIST_REC;
        if (this.fState === 'active') return FIST_ACT - this.fT + FIST_REC;
        if (this.fState === 'block') return Math.max(0, 0.35 - this.fT);
        return Math.max(0, FIST_REC - this.fT);
      }
      if (this.kState === 'guard') return Math.max(0, this.kNextAt - t);
      return 0.5;
    }
    const prof = f.weaponProfile()!;
    const left = Math.max(0, this.wDur - this.wT);
    switch (this.wState) {
      case 'guard':
        return Math.max(0, this.recoverUntil - t);
      case 'prep':
        return left + prof.strikeTime + prof.activeTail + prof.recovery;
      case 'strike':
      case 'side':
        return left + prof.recovery;
      case 'recover':
        return Math.max(left, this.recoverUntil - t);
      case 'parry':
        return this.parrySucceeded ? 0 : Math.max(0, this.parryClose + 0.05 - t);
      case 'parried':
        return left + 0.15;
    }
    return 1;
  }

  /** Обратный боковой замах начинается из конечной позы предыдущего. */
  private returnsSide(dir: AttackDir | null): boolean {
    return this.f.intent.guidedSword && this.wState === 'side'
      && ((dir === 'left' && this.attackDir === 'right') || (dir === 'right' && this.attackDir === 'left'));
  }

  private command(dir: AttackDir, t: number): void {
    const reverse = this.returnsSide(dir);
    const wait = reverse ? this.wDur - this.wT : this.timeToAttackReady(t);
    if (wait <= 1e-6) {
      this.buffered = dir;
      this.bufferedAt = t;
      this.cmdStats.accepted++;
    } else if (wait <= (reverse ? 0.30 : ATTACK_BUFFER)) {
      this.buffered = dir;
      this.bufferedAt = t;
      this.cmdStats.buffered++;
    } else {
      this.lastRejectedAt = t;
      this.cmdStats.dropped++;
    }
  }

  /** Курс атаки: текущий курс с мягким наведением на цель в секторе (не больше 25°). */
  /** Точка наведения удара (ИИ добивает конкретную конечность лежащего); иначе — таз цели. */
  aimPoint: Vector3 | null = null;

  private aimYaw(): number {
    const f = this.f;
    let yaw = f.motor.heading;
    if (this.aimPoint) {
      const p = f.pelvisPos();
      const dy = wrapAngle(yawOf(this.aimPoint.x - p.x, this.aimPoint.z - p.z) - yaw);
      if (Math.abs(dy) < (75 * Math.PI) / 180) return yaw + clamp(dy, -0.9, 0.9);
    }
    const tgt = f.softAimTarget ?? f.focus;
    if (tgt) {
      const p = f.pelvisPos();
      const tp = tgt.pelvisPos();
      const d = Math.hypot(tp.x - p.x, tp.z - p.z);
      const dy = wrapAngle(yawOf(tp.x - p.x, tp.z - p.z) - yaw);
      if (d < 2.6 * 1.8 && Math.abs(dy) < (50 * Math.PI) / 180) yaw += clamp(dy, -0.44, 0.44);
    }
    return yaw;
  }

  private canStartWeaponAttack(t: number): boolean {
    if (t < this.recoverUntil && this.wState !== 'parry') return false;
    if (this.wState === 'guard') return true;
    if (this.wState === 'parry') return this.parrySucceeded || t > this.parryClose + 0.05;
    return false;
  }

  private updateWeapon(dt: number, t: number): void {
    const f = this.f;
    const prof = f.weaponProfile()!;
    const out = this.outSign();
    const crawling = f.motor.mode === 'crawl';
    const it = f.intent;
    this.manualGoal = false;
    const fingerMoved = it.aimDX !== 0 || it.aimDY !== 0;
    if ((it.aimActive || fingerMoved) && !this.manualEnabled) {
      this.manualEnabled = true;
      this.manualAnchor = true;
    }
    // палец снова ведёт оружие: шаблонный режим окончен, цель привязывается к кисти
    if (this.templateMode && (fingerMoved || (it.aimActive && (it.aimSeq !== this.aimSeqSeen || Math.hypot(it.aimX, it.aimY) > 0.02)))) {
      this.templateMode = false;
      this.manualAnchor = true;
      // подъём поднятого оружия ещё идёт: касание подхватывает позу сразу, оружие не доводится до стойки
      if (this.pickupRaise && this.wState === 'recover') this.wState = 'guard';
      this.pickupRaise = false;
    }
    if (it.guidedSword && it.armed && !it.aimActive) this.templateMode = true;
    // скорость пальца: касание — по времени движения; клавиши — полный наклон быстрый, с Shift медленный
    const km = it.aimActive ? Math.hypot(it.aimX, it.aimY) : 0;
    this.handSpeed = it.aimActive ? Math.max(it.aimSpeed, km >= 0.9 ? MANUAL.strikeHand * 1.6 : km > 0.02 ? MANUAL.aimSlowSpeed : 0) : 0;
    if (it.aimActive && (it.aimSpeed > 0 || km >= 0.15)) this.lastAimAt = t;
    // отбив: из стойки или второй половины восстановления, не чаще раза в 0.4 с
    if (it.parry && t - this.lastParryAt >= 0.4 && t >= this.recoverUntil &&
      (this.wState === 'guard' || (this.wState === 'recover' && this.wT >= this.wDur * 0.4))) {
      this.lastParryAt = t;
      this.parrySucceeded = false;
      this.cmdStats.parries++;
      this.buffered = null;
      this.setW('parry', prof.parryTime);
      copyPose(this.to, crawling ? this.crawlReadyPose(out) : this.parryPose(out));
      if (prof.parry) {
        this.parryOpen = t + prof.parry[0];
        this.parryClose = t + prof.parry[1];
      }
    }
    // атака из буфера в разрешённой фазе
    if (this.buffered && this.canStartWeaponAttack(t)) {
      const dir = this.buffered;
      this.buffered = null;
      this.attackDir = crawling ? 'center' : dir;
      this.attackYaw = this.aimYaw();
      if (!crawling && f.isHero && !this.templateStance && !this.templateMode) {
        // шаблонная команда героя из ручной позы: дальше стойка и подготовка как у боевого ИИ, пока палец снова не
        // поведёт оружие. Лёгкое оружие замахивается сразу из позы, где стоит (как и до этого PR: время и траектории
        // клавиатуры прежние). Тяжёлое (молот) из низкой ручной стойки в замах шаблона не успевает — головка уходит
        // вниз, удар приходит по ногам: оно сначала подходит к шаблонной стойке на плече и успокаивается
        this.templateMode = true;
        if (this.manualAgility() < READY.agility) {
          this.readying = true;
          copyPose(this.to, this.guardPose(out));
          this.setW('prep', READY.time / this.manualAgility());
        } else this.startPrep(out, crawling);
      } else this.startPrep(out, crawling);
      this.strikeStartedAt = t;
      this.swingsStarted++;
    }
    this.wT += dt;
    const k = clamp(this.wT / this.wDur, 0, 1);
    const low = this.attackDir === 'low';
    const side = this.attackDir === 'left' || this.attackDir === 'right';
    let strength = crawling ? 0.55 : 1;
    switch (this.wState) {
      case 'guard': {
        if (it.swordStick) {
          this.manualDrive = true;
          this.updateSwordStick(dt, t, out);
          break;
        }
        if (this.manualEnabled && !crawling && !this.templateMode) {
          this.manualDrive = true;
          this.updateManual(dt, t, out);
          break;
        }
        const g = crawling ? this.crawlReadyPose(out) : this.guardPose(out);
        if (it.armed && !crawling) {
          // палец в зоне атаки: кисть начинает подготовку к центральному удару, плечо уходит назад
          lerpPose(this.to, g, this.prepPose('center', out), it.guidedSword ? 1 : 0.5);
          f.motor.twist = lerp(f.motor.twist, out * 0.22, 1 - Math.exp(-8 * dt));
          this.leanExtra = -0.05;
        } else copyPose(this.to, g);
        lerpPose(this.cur, this.cur, this.to, 1 - Math.exp(-10 * dt));
        break;
      }
      case 'prep': {
        if (this.readying) {
          lerpPose(this.cur, this.from, this.to, easeInOut(k));
          // корпус — как в шаблонной стойке: без доворота к стороне, где был ручной кончик
          f.motor.twist = lerp(f.motor.twist, 0, 1 - Math.exp(-6 * dt));
          // у шаблонной стойки и успокоилось (или вышло время ожидания) — обычная подготовка из неё
          const it0 = f.hands[f.caps.weaponHand!];
          const calm = !it0 || (it0.tipSpeed < READY.speed && this.servoErr(it0) < READY.angle);
          if (k >= 1 && (calm || this.wT >= this.wDur + READY.wait)) {
            this.readying = false;
            this.startPrep(out, crawling);
          }
          break;
        }
        // При боковом жесте кисть выходит на высоту удара до активной фазы, чтобы клинок успел выровняться.
        const prep = it.guidedSword && side ? Math.min(1, k / 0.5) : k;
        lerpPose(this.cur, this.from, this.to, easeInOut(prep));
        const tw = side ? (this.attackDir === 'left' ? 0.45 : -0.45) : out * 0.3;
        f.motor.twist = lerp(f.motor.twist, tw, 1 - Math.exp(-12 * dt));
        this.leanExtra = -0.06 * k;
        if (low) {
          this.crouchWant = 0.2 * k;
          this.chestLean = 0.25 * k;
        }
        if (k >= 1) {
          // активная фаза покрывает и запаздывание клинка за целью (инерция оружия)
          const dur = (side ? prof.sideTime : prof.strikeTime) + prof.activeTail;
          this.sideSign = this.attackDir === 'left' ? 1 : -1;
          this.setW(side ? 'side' : 'strike', dur * (crawling ? 0.7 : 1));
          copyPose(this.to, crawling ? this.crawlStrikePose(out) : this.endPose(this.attackDir, out));
          this.arcsStarted++;
          f.sim.newArc(f);
        }
        break;
      }
      case 'strike': {
        // цель опережает клинок: быстрый вывод к концу дуги, затем удержание, пока клинок догоняет
        const e = easeInOut(clamp(k / 0.42, 0, 1));
        lerpPose(this.cur, this.from, this.to, e);
        this.cur.fwd += Math.sin(Math.PI * e) * 0.18;
        this.cur.up += Math.sin(Math.PI * e) * 0.05;
        this.leanExtra = 0.12 * Math.sin(Math.PI * Math.min(1, k));
        f.motor.twist = lerp(f.motor.twist, -out * 0.15, 1 - Math.exp(-10 * dt));
        if (low) {
          this.crouchWant = 0.2;
          this.chestLean = 0.3;
        }
        if (k >= 1) this.setW('recover', prof.recovery);
        break;
      }
      case 'side': {
        const e = easeInOut(clamp(k / 0.5, 0, 1));
        lerpPose(this.cur, this.from, this.to, e);
        this.cur.fwd += Math.sin(Math.PI * e) * 0.1;
        f.motor.twist = lerp(f.motor.twist, -this.sideSign * 0.5, 1 - Math.exp(-14 * dt));
        this.leanExtra = 0.06 * Math.sin(Math.PI * Math.min(1, k));
        if (k >= 1) {
          if (this.returnsSide(this.buffered)) this.setW('guard', 0);
          else this.setW('recover', it.guidedSword ? prof.recovery * 0.7 : prof.recovery);
        }
        break;
      }
      case 'recover':
        copyPose(this.to, crawling ? this.crawlReadyPose(out) : this.guardPose(out));
        lerpPose(this.cur, this.from, this.to, easeInOut(k));
        if (low) this.crouchWant = 0.2 * (1 - k);
        if (k >= 1) {
          this.wState = 'guard';
          this.pickupRaise = false;
        }
        break;
      case 'parry': {
        lerpPose(this.cur, this.from, this.to, easeInOut(clamp(k / 0.35, 0, 1)));
        if (this.parrySucceeded) {
          // отбив удался: стойка восстанавливается быстро, ответная дуга доступна сразу
          this.setW('recover', 0.12);
        } else if (k >= 1) this.setW('recover', 0.18);
        break;
      }
      case 'parried':
        // ведущая рука отведена, хват ослаблен
        strength = 0.28;
        if (k >= 1) this.setW('recover', 0.2);
        break;
    }
    if (this.wState !== 'side' && this.wState !== 'prep' && this.wState !== 'strike' && !(this.wState === 'guard' && (it.armed || it.swordStick))) {
      f.motor.twist = lerp(f.motor.twist, 0, 1 - Math.exp(-6 * dt));
    }
    if (prof.kind === 'hammer' && (this.wState === 'strike' || this.wState === 'side')) this.slowFactor = 0.75;
    const hand = f.caps.weaponHand!;
    const item = f.hands[hand];
    // эпизод ручной дуги: быстрый ход пальца и разгон кромки после её спада
    if (item) this.updateEpisode(t, dt, item);
    if (item) item.activeArc = this.wState === 'strike' || this.wState === 'side' || this.manualCut;
    const g = this.goals[hand];
    if (this.manualGoal && this.wState === 'guard') {
      g.pos.copy(this.mGoalPos);
      g.rot.copy(this.mGoalRot);
    } else {
      this.poseToGoal(this.cur, hand, g);
      if ((it.guidedSword || it.swordStick) && !crawling) {
        const chest = f.rag.seg.chest.cache;
        const shoulder = f.rag.jointWorld(ARM_CHAIN[hand][0], _v8);
        g.pos.sub(shoulder).applyQuaternion(_q3.copy(chest.rot).invert());
        this.containHand(g.pos);
        g.pos.applyQuaternion(chest.rot).add(shoulder);
      }
    }
    if (it.swordStick && !it.legacyStickMode && !crawling) {
      // На подъёме ведём центр хвата перед грудью, локти остаются по сторонам.
      const raise = smoothstep(0.1, 0.94, _v6.set(0, 0, 1).applyQuaternion(g.rot).y);
      const frame = quatFromYaw(this.frameYaw(), _q3);
      const offset = _v6.copy(g.pos).sub(this.frameOrigin).applyQuaternion(frame.invert());
      if (this.supportHand()) offset.x *= 1 - 0.72 * raise;
      offset.z = lerp(offset.z, Math.max(offset.z, 0.38), raise);
      g.pos.copy(offset).applyQuaternion(frame.invert()).add(this.frameOrigin);
    }
    g.strength = strength;
    g.set = true;
  }

  /** Подготовка шаблонного удара из текущей позы (у шаблонного бойца — из шаблонной стойки). */
  private startPrep(out: number, crawling: boolean): void {
    const prof = this.f.weaponProfile()!;
    const dir = this.attackDir;
    const wide = dir === 'left' || dir === 'right' || dir === 'low';
    copyPose(this.to, crawling ? this.crawlReadyPose(out) : this.prepPose(dir, out));
    // замах из низкой позы (ручная стойка героя) длиннее: клинок поднимается на подъём позы, тяжёлый — дольше
    const lift = Math.max(0, this.to.pitch - this.cur.pitch - 0.45) * (MANUAL.refAngVel / prof.maxAngVel) * 0.11;
    const sideSwipe = this.f.intent.guidedSword && (dir === 'left' || dir === 'right');
    // При обратном жесте кисть может уже стоять на нужной стороне, и выравнивание короткое.
    const turn = Math.max(Math.abs(this.cur.yaw - this.to.yaw), Math.abs(this.cur.pitch - this.to.pitch));
    const sideTime = lerp(0.85, 2.45, clamp(turn / 0.85, 0, 1));
    const prep = prof.prepTime * (crawling ? 0.7 : sideSwipe ? sideTime : wide ? 1.35 : 1);
    this.setW('prep', prep + (crawling ? 0 : lift));
  }

  /** Отставание ориентации оружия от цели кисти, рад. */
  private servoErr(item: Item): number {
    const g = this.goals[this.f.caps.weaponHand!];
    if (!g.set) return 0;
    const q = _q3.copy(g.rot).multiply(GRIP_FRAME);
    return 2 * Math.acos(Math.min(1, Math.abs(q.dot(item.cache.rot))));
  }

  // ---------- ручное ведение кисти правым стиком ----------

  /** Ловкость ручного ведения по весу оружия: длинный меч — 1, молот медленнее, короткий меч быстрее. */
  manualAgility(): number {
    const p = this.f.weaponProfile();
    if (!p) return 1;
    return clamp(Math.sqrt(p.maxAngVel / MANUAL.refAngVel), MANUAL.minAgility, 1.15);
  }

  /** Рабочая точка оружия в его системе: конец клинка, у молота — центр головки. */
  private ctrlLocal(item: Item, out: Vector3): Vector3 {
    const p = item.profile;
    return p.kind === 'hammer' ? out.addVectors(p.activeA, p.activeB).multiplyScalar(0.5) : out.copy(p.activeB);
  }

  /** Рабочая точка оружия в мире (фактическое положение). */
  ctrlWorld(item: Item, out = new Vector3()): Vector3 {
    return item.cache.localToWorld(this.ctrlLocal(item, out), out);
  }

  /** Ожидаемая рабочая точка по позе кисти, для стендов. На положение руки не влияет. */
  tipTargetWorld(out = new Vector3()): Vector3 {
    const side = this.f.caps.weaponHand;
    const item = side && this.f.hands[side];
    if (!item) return out.copy(this.mGoalPos);
    return this.ctrlLocal(item, out).applyQuaternion(GRIP_FRAME).applyQuaternion(this.mGoalRot).add(this.mGoalPos);
  }

  /**
   * Экран хода пальца на этот тик: правая ось камеры на полу R, экранное «вверх» U и ось взгляда F (камера
   * наклонена на camPitch), положение камеры — если известно. С камерой экранный сдвиг считается в перспективе
   * (луч взгляда через точку невидим), без неё (тесты, автоплей) — ортографически по оси взгляда.
   */
  private updateScreen(): void {
    const it = this.f.intent;
    const rl = Math.hypot(it.aimRX, it.aimRZ) || 1;
    const Rx = it.aimRX / rl, Rz = it.aimRZ / rl;
    const cp = Math.cos(MANUAL.camPitch), sp = Math.sin(MANUAL.camPitch);
    this.scrR.set(Rx, 0, Rz);
    this.scrU.set(sp * Rz, cp, -sp * Rx);
    this.scrF.set(Rz * cp, -sp, -Rx * cp);
    this.scrCam = it.aimCam;
    if (it.aimCam) this.scrC.set(it.aimCX, it.aimCY, it.aimCZ);
  }

  /** Экранный сдвиг (м на глубине точки P) от малого шага d в точке P: x — вправо, y — вверх. */
  private scrStep(P: Vector3, d: Vector3, out: Vector2): Vector2 {
    let x = d.dot(this.scrR), y = d.dot(this.scrU);
    if (this.scrCam) {
      const rx = P.x - this.scrC.x, ry = P.y - this.scrC.y, rz = P.z - this.scrC.z;
      const depth = rx * this.scrF.x + ry * this.scrF.y + rz * this.scrF.z;
      if (depth > 0.2) {
        const px = (rx * this.scrR.x + ry * this.scrR.y + rz * this.scrR.z) / depth;
        const py = (rx * this.scrU.x + ry * this.scrU.y + rz * this.scrU.z) / depth;
        const df = d.dot(this.scrF);
        x -= px * df;
        y -= py * df;
      }
    }
    return out.set(x, y);
  }

  /** Невидимое направление в точке P (от камеры): луч взгляда через неё, без камеры — ось взгляда. */
  private viewRay(P: Vector3, out: Vector3): Vector3 {
    if (this.scrCam) {
      out.subVectors(P, this.scrC);
      const l = out.length();
      if (l > 0.2) return out.multiplyScalar(1 / l);
    }
    return out.copy(this.scrF);
  }

  /** Пересечение сферы досягаемости с полупространством перед плечом. */
  private containHand(p: Vector3): void {
    const arm = this.f.sk.armLen;
    const radius = arm * MANUAL.maxReach;
    p.clampLength(0, radius);
    p.z = Math.max(p.z, arm * MANUAL.minForward);
    const across = Math.hypot(p.x, p.y);
    const room = Math.sqrt(Math.max(0, radius * radius - p.z * p.z));
    if (across > room) {
      p.x *= room / across;
      p.y *= room / across;
    }
  }

  /** Обратное к poseToGoal: шаблонная поза, совпадающая с целью кисти (плавный переход в отбив и удары). */
  private goalToPose(H: Vector3, d: Vector3, n: Vector3, o: WPose): void {
    const f = this.f;
    const Rinv = quatFromYaw(-this.frameYaw(), _q2);
    const lp = _v6.set(H.x - this.frameOrigin.x, 0, H.z - this.frameOrigin.z).applyQuaternion(Rinv);
    o.lat = lp.x;
    o.fwd = lp.z;
    o.up = H.y + (f.motor.mode === 'stand' ? f.motor.crouch * 0.6 : 0);
    const ld = _v7.copy(d).applyQuaternion(Rinv);
    o.pitch = Math.asin(clamp(ld.y, -1, 1));
    o.yaw = Math.atan2(ld.x, ld.z);
    o.horiz = clamp(Math.abs(n.y), 0, 1);
  }

  /**
   * Палец сейчас намеренно ведёт оружие вне сильной дуги (медленная проводка кромкой): номер текущего хода, иначе −1.
   * Неподвижный палец, дрожание, ходьба и поворот камеры (цель хранится в осях корпуса) хода не дают.
   */
  weakStrokeNow(t: number): number {
    if (!this.manualEnabled || this.wState !== 'guard' || !this.f.intent.aimActive) return -1;
    // В относительном режиме короткие возвраты пальца при наведении не должны «пилить» цель.
    const minTravel = this.f.intent.swordStick ? MANUAL.weakTravel : MANUAL.weakRelativeTravel;
    if (t - this.weakMoveAt > MANUAL.weakGap || this.weakTravel < minTravel) return -1;
    return this.weakStroke;
  }

  /**
   * Удар встретил щит или оружие: недостижимая часть хода сброшена, цель привязывается к кисти, дуга окончена.
   * Следующий ход пальца прочь от упора действует сразу.
   */
  onWeaponBlocked(t: number): void {
    if (!this.manualEnabled || this.wState !== 'guard') return;
    this.manualAnchor = true;
    this.blockedAt = t;
    this.inEpisode = false;
    this.manualCut = false;
  }

  /** Положение стика непрерывно задаёт позу. Начало касания, удержание и возврат в стойку сами дуг не дают. */
  private updateSwordStick(dt: number, t: number, out: number): void {
    const f = this.f, input = f.intent;
    const held = input.aimActive;
    const hand = f.caps.weaponHand!;
    const blade = f.hands[hand]!;
    const fixedStick = !input.legacyStickMode;
    const sword = fixedStick && blade.profile.damage === 'cut' && f.motor.mode === 'stand';
    const steepCut = sword && blade.profile.kind === 'long_sword';
    const newTouch = this.aimSeqSeen !== input.aimSeq;
    // Обычное отпускание доводит только уже начатый взмах. Cancel меняет aimSeq и гасит его сразу.
    if (held || newTouch) this.stickTailUntil = -10;
    else if (fixedStick && this.stickHeld && this.inEpisode && t - this.lastFastAt < MANUAL.intentWindow) {
      this.stickTailUntil = Math.min(t + 0.15, this.lastFastAt + MANUAL.intentWindow);
    }
    this.stickHeld = held;
    if (!held && t < this.stickTailUntil && this.inEpisode && t - this.blockedAt > MANUAL.blockHold) {
      this.manualMoved = false;
      this.handSpeed = 0;
      this.stickBoost *= Math.exp(-7 * dt);
      lerpPose(this.cur, this.cur, this.to, 1 - Math.exp(-(24 + 32 * this.stickBoost) * dt));
      return;
    }
    const rawX = held ? input.aimX : 0, y = held ? input.aimY : 0;
    const rx = rawX - this.rawStick.x, ry = y - this.rawStick.y;
    if (!held || newTouch) this.verticalStickStroke = false;
    else if (Math.hypot(rx, ry) > 0.0001) this.verticalStickStroke = Math.abs(ry) > Math.abs(rx) * 1.25;
    this.rawStick.set(rawX, y);
    // В начале жеста есть поднятая стойка для удара вниз. При ходе вбок обе
    // половины площадки соединены одной плоскостью, в том числе при реверсе.
    if (!held || !sword || newTouch) this.sweepMix = 0;
    if (sword && held) {
      const across = smoothstep(0.10, 0.34, Math.abs(rawX));
      this.sweepMix = Math.max(this.sweepMix, across);
      if (Math.abs(y) > 0.85 && Math.abs(rawX) < 0.14) this.sweepMix = 0;
    }
    // Подавление поперечного дрожания относится только к вертикальной проводке, не к малым боковым ходам.
    const x = sword && this.verticalStickStroke
      ? rawX * lerp(smoothstep(0.10, 0.25, Math.abs(rawX)), 1, this.sweepMix) : rawX;
    const extent = Math.min(1, Math.hypot(x, y));
    const firstStick = isFirstStickReplay(input);
    if (!held || newTouch || this.manualAnchor) {
      this.stickBoost = 0;
      this.stickGripStep.set(0, 0, 0);
      this.stickYawStep = this.stickPitchStep = 0;
      if (held && (fixedStick || (this.manualAnchor && !newTouch))) this.lastStick.set(x, y);
      else this.lastStick.set(0, 0);
      this.aimSeqSeen = input.aimSeq;
      this.manualAnchor = false;
      this.weakTravel = 0;
      this.weakMoveAt = -10;
      this.lastFastAt = -10;
      this.inEpisode = false;
      this.episodeArmed = true;
    }

    const dx = x - this.lastStick.x, dy = y - this.lastStick.y;
    const newStroke = t - this.weakMoveAt > MANUAL.weakGap || this.cmdScreen.x * dx + this.cmdScreen.y * dy < 0;
    if (!held || newTouch || newStroke) {
      this.strokeOrigin.copy(this.lastStick);
    }
    this.lastStick.set(x, y);
    // Даже маленькая поправка двигает кисть. Чтобы включить удар, нужно
    // выйти из зоны дрожания пальца (около 5 px на штатном круге).
    this.deliberateStroke = !fixedStick || this.strokeOrigin.distanceToSquared(this.lastStick) >= 0.09 ** 2;
    // Короткое окно только при осмысленной смене стороны. Мелкое дрожание
    // не меняет направления, вертикальная команда сразу выключает торможение.
    this.turningTime -= dt;
    if (!sword || newTouch || !held || this.sweepMix < 0.6 || Math.abs(dy) > 0.16) {
      this.sweepSign = this.turningTime = 0;
    } else if (Math.abs(dx) > Math.max(0.026, Math.abs(dy) * 1.25)) {
      if (this.sweepSign * dx < 0) this.turningTime = 0.064;
      this.sweepSign = Math.sign(dx);
    }
    this.turnDrive = this.turningTime > 0 ? -this.sweepSign : 0;
    const travel = Math.hypot(dx, dy) * f.sk.armLen;
    this.manualCmd = travel / dt;
    this.manualMoved = held && travel > 0.0001;
    if (this.manualMoved) {
      if (newStroke) {
        this.weakStroke++;
        this.weakTravel = 0;
      }
      this.weakTravel += travel;
      this.weakMoveAt = t;
      this.cmdScreen.set(dx, dy).normalize();
      // Наклон, который палец удерживает неподвижно, не добавляет скорости взмаху.
      this.handSpeed = Math.max(input.aimSpeed, Math.hypot(dx, dy) * 0.15 / dt);
    } else this.handSpeed = 0;

    const speed = this.manualMoved && this.deliberateStroke ? smoothstep(0.18, 0.8, this.handSpeed) : 0;
    const boost = speed * (0.36 + 0.64 * Math.max(0, -this.cmdScreen.y, 0.65 * this.sweepMix * Math.abs(this.cmdScreen.x)));
    this.stickBoost = held && !firstStick ? Math.max(boost, this.stickBoost * Math.exp(-7 * dt)) : 0;

    if (held) {
      const reach = blade.profile.reach;
      const trackTip = this.manualMoved && !firstStick && input.legacyStickMode !== 'screenArc';
      const prevYaw = this.to.yaw, prevPitch = this.to.pitch;
      if (trackTip) _v18.set(this.to.lat, this.to.up, this.to.fwd);
      // В системе скелета правое плечо находится на −X. Положения
      // пальца на одной стороне всегда соответствуют одной стороне бойца.
      let lateral = -x;
      let along = 0;
      let sweep = lateral * 1.48;
      if (!fixedStick) {
        const yaw = this.frameYaw();
        const side = Math.cos(yaw) * input.aimRX - Math.sin(yaw) * input.aimRZ;
        along = Math.sin(yaw) * input.aimRX + Math.cos(yaw) * input.aimRZ;
        if ((newTouch || firstStick || extent < 0.08) && Math.abs(side) > 0.2) this.legacySide = Math.sign(side);
        lateral = x * this.legacySide;
        sweep = lateral * 1.25;
        if (input.legacyStickMode === 'walk') {
          lateral = x * side;
          const turnSide = Math.abs(side) < 0.12 ? this.legacySide * 0.12 : side;
          sweep = Math.abs(x) * clamp(Math.atan2(turnSide * Math.sign(x), along * Math.sign(x)), -1.32, 1.32);
        }
      }
      const paired = fixedStick && this.supportHand() !== null;
      this.to.lat = paired ? out * 0.10 + lateral * 0.24 : out * 0.18 + lateral * 0.40;
      this.to.fwd = 0.26 + extent * 0.13 + x * along * (paired ? 0.10 : 0.15);
      this.to.up = 1.07 + Math.abs(x) * 0.22 + y * (y > 0 ? 0.72 : 0.36);
      this.to.yaw = out * 0.10 * (1 - extent) + sweep;
      const wristY = f.rag.seg[ARM_CHAIN[hand][2]].cache.pos.y;
      const baseHeight = Math.min(wristY, this.to.up - f.motor.crouch * 0.6);
      const tipFloor = steepCut ? -BLADE_GROUND_DEPTH + blade.profile.activeR : 0.12;
      const floorPitch = Math.asin(clamp((tipFloor - baseHeight) / blade.profile.activeB.y, -1, 1));
      this.to.pitch = Math.max(floorPitch, -0.43 + Math.abs(x) * 0.52 + y * (y > 0 ? 1.85 : 0.5));
      if (sword) {
        // При отдельном касании центра остаётся высокая стойка.
        const plane = 1 - smoothstep(0.12, 0.74, Math.abs(x));
        const drop = smoothstep(0, 0.92, -y);
        const high = Math.max(0, y);
        const grip = (steepCut ? 1.49 : 1.40) + 0.30 * high - (steepCut ? 0.19 : 0.37) * drop;
        const finish = Math.asin(clamp((tipFloor - grip) / reach, -0.94, 0));
        this.to.up = lerp(this.to.up, grip + f.motor.crouch * 0.6, plane);
        this.to.fwd = lerp(this.to.fwd, 0.40 - 0.13 * high + 0.09 * Math.sin(drop * Math.PI), plane);
        this.to.yaw = lerp(this.to.yaw, sweep - out * 0.06, plane);
        this.to.pitch = lerp(this.to.pitch, lerp(0.78 + high * 0.64, finish, drop), plane);
        const mix = this.sweepMix * (1 - smoothstep(0.48, 0.84, Math.abs(y)) * plane);
        if (mix > 0) {
          // Одинаковый вылет с двух сторон. При проходе перед грудью
          // хват выносится вперёд и снова приближается к плечу за целью.
          const angle = sweep;
          const fore = 0.40 - 0.065 * Math.abs(x);
          const level = y * smoothstep(0.02, 0.48, Math.abs(y));
          const lift = 0.56 * (1 - Math.cos(angle)) * (1 - smoothstep(0.25, 0.83, Math.abs(y)));
          this.to.fwd = lerp(this.to.fwd, fore, mix);
          this.to.up = lerp(this.to.up, 1.23 + (level > 0 ? 0.45 : 0.36) * level + f.motor.crouch * 0.6, mix);
          this.to.yaw = lerp(this.to.yaw, angle, mix);
          this.to.pitch = lerp(this.to.pitch, Math.max(floorPitch, 0.025 + lift + level * (y > 0 ? 1.27 : 1.03)), mix);
        }
        if (t - this.weakMoveAt > MANUAL.intentWindow) {
          const clearance = Math.asin(clamp((tipFloor - wristY) / reach, -1, 1));
          this.to.pitch = lerp(this.to.pitch, Math.max(this.to.pitch, clearance), plane * drop);
        }
      }
      this.to.horiz = Math.abs(x);
      if (trackTip) {
        this.stickGripStep.set(this.to.lat, this.to.up, this.to.fwd).sub(_v18);
        if (f.motor.mode === 'crawl') this.stickGripStep.y *= clamp(f.rag.seg.chest.cache.pos.y / 1.33, 0.15, 1);
        this.stickYawStep = wrapAngle(this.to.yaw - prevYaw);
        this.stickPitchStep = this.to.pitch - prevPitch;
      }
      if (this.manualMoved && !firstStick) this.aimStickEdge(dt, reach);
      // После низкого удара можно бежать с пальцем у нижнего края.
      // Клинок остаётся внизу, но корпус выходит из глубокого выпада.
      const walkingLow = fixedStick && sword && input.active
        ? smoothstep(0, 0.6, input.mag) * smoothstep(0.35, 0.95, -y)
          * smoothstep(MANUAL.intentWindow, MANUAL.intentWindow + 0.15, t - this.lastFastAt)
        : 0;
      this.chestLean = 0.06 + extent * 0.14 - y * 0.13 - walkingLow * 0.22;
      this.crouchWant = 0.04 + Math.max(0, -y) * 0.14 - walkingLow * 0.10;
      f.motor.twist = lerp(f.motor.twist, lateral * (paired ? 0.52 : 0.65), 1 - Math.exp(-13 * dt));
    } else {
      this.stickRoll += 0.5 * wrapAngle(-2 * this.stickRoll) * (1 - Math.exp(-12 * dt));
      copyPose(this.to, f.motor.mode === 'crawl' ? this.crawlReadyPose(out) : this.guardPose(out));
      f.motor.twist = lerp(f.motor.twist, 0, 1 - Math.exp(-10 * dt));
    }
    lerpPose(this.cur, this.cur, this.to, 1 - Math.exp(-(held ? 24 + 32 * this.stickBoost : 12) * dt));
  }

  /** Ход рабочей точки поперёк оси клинка в плоскости местных направлений поворота и подъёма. */
  private aimStickEdge(dt: number, reach: number): void {
    const p = this.cur, q = this.to;
    const sy = Math.sin(p.yaw), cy = Math.cos(p.yaw);
    const sp = Math.sin(p.pitch), cp = Math.cos(p.pitch);
    const lat = q.lat - p.lat, fwd = q.fwd - p.fwd;
    const side = cy * lat - sy * fwd + reach * cp * wrapAngle(q.yaw - p.yaw);
    const lift = cp * (q.up - p.up) - sp * (sy * lat + cy * fwd) + reach * (q.pitch - p.pitch);
    if (Math.hypot(side, lift) < 0.012) return;
    // Обе кромки рабочие: обратный ход продолжает ту же плоскость без пол-оборота рукояти.
    const delta = 0.5 * wrapAngle(2 * (Math.atan2(side, -lift) - this.stickRoll));
    this.stickRoll += delta * (1 - Math.exp(-48 * dt));
  }

  /** Относительный ход задаёт позицию кисти. Принятый ход поворачивает запястье в сторону взмаха. */
  private updateManual(dt: number, t: number, out: number): void {
    const f = this.f, input = f.intent;
    const side = f.caps.weaponHand!;
    const item = f.hands[side]!;
    const [upper, , handId] = ARM_CHAIN[side];
    const hand = f.rag.seg[handId].cache;
    const shoulder = f.rag.jointWorld(upper, _v8);
    const chest = f.rag.seg.chest.cache;
    const inverse = _q3.copy(chest.rot).invert();
    // Положение следует за плечом, ориентация — за устойчивым курсом бойца, без покачивания груди.
    const basis = quatFromYaw(this.frameYaw(), _q1);
    const basisInv = _q2.copy(basis).invert();
    this.updateScreen();

    if (this.manualAnchor || this.aimSeqSeen !== input.aimSeq) {
      this.handRel.subVectors(hand.pos, shoulder).applyQuaternion(inverse);
      this.anchorOffset.copy(this.handRel);
      this.containHand(this.handRel);
      this.anchorOffset.sub(this.handRel);
      const dir = _d.set(0, 0, 1).applyQuaternion(hand.rot).applyQuaternion(basisInv);
      this.wristYaw = Math.atan2(dir.x, dir.z);
      this.wristPitch = Math.asin(clamp(dir.y, -1, 1));
      this.edgeRel.set(0, -1, 0).applyQuaternion(hand.rot).applyQuaternion(basisInv);
      this.aimSeqSeen = input.aimSeq;
      this.manualAnchor = false;
      this.cmdScreen.set(0, 0);
      this.weakTravel = 0;
      this.weakStroke++;
      this.lastFastAt = -10;
      this.inEpisode = false;
      this.episodeArmed = true;
    }

    const arm = f.sk.armLen;
    const keyGain = input.aimActive ? arm * MANUAL.keySpeed * dt : 0;
    const sx = input.aimDX * arm * MANUAL.handGain + input.aimX * keyGain;
    const sy = input.aimDY * arm * MANUAL.handGain + input.aimY * keyGain;
    // Вправо — по горизонтали камеры, вверх — по вертикали мира с поправкой на наклон камеры.
    const delta = _v14.copy(this.scrR).multiplyScalar(sx);
    delta.y = sy / Math.cos(MANUAL.camPitch);
    delta.applyQuaternion(inverse);
    const old = _v9.copy(this.handRel);
    this.handRel.add(delta);
    this.containHand(this.handRel);
    delta.subVectors(this.handRel, old);
    const worldStep = _v11.copy(delta).applyQuaternion(chest.rot);
    // После подбора или столкновения фактическая кисть может лежать вне рабочего объёма.
    // Подхватываем её там и плавно убираем только то смещение, которое выходит за предел.
    const offset = this.anchorOffset.length();
    if (offset > 0) this.anchorOffset.multiplyScalar(Math.max(0, 1 - dt / offset));
    const H = this.mGoalPos.copy(this.handRel).add(this.anchorOffset).applyQuaternion(chest.rot).add(shoulder);
    const step = this.scrStep(H, worldStep, _s3);
    const travel = step.length();
    const requested = Math.hypot(sx, sy);
    this.manualMoved = requested > 1e-7 && travel > 1e-5 && step.x * sx + step.y * sy > 0;
    this.manualCmd = travel / dt;
    this.dropped = Math.max(0, requested - travel);
    this.depthAssist = 0;
    if (this.manualMoved) {
      if (t - this.weakMoveAt > MANUAL.weakGap || this.cmdScreen.dot(step) < 0) {
        this.weakStroke++;
        this.weakTravel = 0;
      }
      this.weakTravel += travel;
      this.weakMoveAt = t;
      this.cmdScreen.copy(step).normalize();
      this.cmdDir.copy(worldStep).normalize();
      // Выпрямляя руку, разворачиваем хват вперёд; подводя к плечу — наружу, на стороне этой руки.
      const turn = MANUAL.wristTurn / f.sk.build.height;
      const swing = _v13.copy(worldStep).applyQuaternion(basisInv);
      const yaw = this.wristYaw + turn * swing.x;
      const sideOfSwing = Math.abs(yaw) > 0.02 ? Math.sign(yaw) : out;
      this.wristYaw = sideOfSwing * clamp(Math.abs(yaw) - turn * swing.z, 0, 2.4);
      this.wristPitch = clamp(this.wristPitch + turn * swing.y, -1.25, 1.48);
    }

    const profile = item.profile;
    const clearance = profile.activeR + Math.max(Math.abs(profile.activeA.z), Math.abs(profile.activeB.z));
    const floorPitch = Math.asin(clamp((clearance - H.y) / profile.activeB.y, -1, 1));
    this.wristPitch = Math.max(this.wristPitch, floorPitch);
    const d = _d.set(Math.sin(this.wristYaw) * Math.cos(this.wristPitch), Math.sin(this.wristPitch),
      Math.cos(this.wristYaw) * Math.cos(this.wristPitch)).applyQuaternion(basis);
    // Доводка по глубине поворачивает только запястье. Расположение кисти задаёт палец.
    const fast = smoothstep(MANUAL.aimSlowSpeed, MANUAL.aimFastSpeed, this.handSpeed);
    if (this.manualMoved && input.aimActive && fast > 0.3 && t - this.blockedAt > MANUAL.blockHold) {
      const length = this.ctrlLocal(item, _v18).length();
      const tip = _v19.copy(H).addScaledVector(d, length);
      this.assistDepth(tip, shoulder, length, dt, fast);
      if (this.depthAssist) {
        d.addScaledVector(this.viewRay(tip, _v8b), this.depthAssist / length).normalize();
        const local = _v13.copy(d).applyQuaternion(basisInv);
        this.wristYaw = Math.atan2(local.x, local.z);
        this.wristPitch = Math.asin(clamp(local.y, -1, 1));
      }
    }
    const edge = _e.copy(this.edgeRel).applyQuaternion(basis);
    if (this.manualMoved) {
      const want = _v14.copy(this.cmdDir).addScaledVector(d, -this.cmdDir.dot(d));
      if (want.lengthSq() > 1e-6) {
        want.normalize();
        if (want.dot(edge) < 0) want.negate();
        edge.lerp(want, 1 - Math.exp(-MANUAL.edgeRate * dt));
      }
    }
    edge.addScaledVector(d, -edge.dot(d));
    if (edge.lengthSq() < 1e-8) edge.set(0, 1, 0).addScaledVector(d, -d.y);
    if (edge.lengthSq() < 1e-8) edge.set(1, 0, 0).addScaledVector(d, -d.x);
    edge.normalize();
    this.edgeRel.copy(edge).applyQuaternion(basisInv);
    const normal = _n.crossVectors(d, edge).normalize();
    quatFromBasis(normal, d, edge, this.mGoalRot).multiply(GRIP_FRAME_INV);
    this.manualGoal = true;
    this.goalToPose(H, d, normal, this.cur);
    copyPose(this.to, this.cur);
    f.motor.twist = lerp(f.motor.twist, clamp(-this.handRel.x, -0.3, 0.3), 1 - Math.exp(-8 * dt));
  }

  /**
   * Подводка глубины: экран не показывает глубину, поэтому во время удара цель смещается вдоль луча
   * взгляда (на экране она остаётся там же) к той части соперника в досягаемости — корпусу, голове, руке, ноге
   * или щиту, — через силуэт которой на экране проходит линия хода. Игрок сам выбирает, куда бить (руку вместо
   * корпуса, щит), а ход мимо силуэта, прочь или вне досягаемости глубину не трогает — намеренный промах остаётся
   * промахом. Сдвиг плавный — смена цели без скачка. Засчитывается только настоящее пересечение тел.
   */
  private assistDepth(T: Vector3, S: Vector3, L: number, dt: number, k: number): void {
    const f = this.f;
    const ux = this.cmdScreen.x, uy = this.cmdScreen.y;
    const reach = L + f.sk.armLen + 0.25;
    const V = this.viewRay(T, _v8b);
    let bestP = Infinity, bestS = 0;
    const consider = (C: Vector3, r: number) => {
      if (C.distanceTo(S) > reach) return;
      const D = _v25.subVectors(C, T);
      const sc = this.scrStep(T, D, _s3);
      // цель впереди по ходу и линия хода на экране проходит через её силуэт (а не мимо): глубина — по этой части
      const along = sc.x * ux + sc.y * uy;
      const perp = Math.abs(sc.y * ux - sc.x * uy);
      if (along <= 0 || perp > r + MANUAL.assistAim) return;
      if (perp - r < bestP) {
        bestP = perp - r;
        bestS = D.dot(V);
      }
    };
    for (const o of f.sim.fighters) {
      if (o === f || o.team === f.team || o.status !== 'active') continue;
      for (const id of ASSIST_SEGS) {
        const sg = o.rag.seg[id];
        if (sg.attached) consider(sg.cache.pos, sg.def.hitR);
      }
      // щит соперника — та же видимая цель: ход в щит встречает щит, а не проходит перед ним
      for (const h of ['L', 'R'] as LimbSide[]) {
        const it = o.hands[h];
        if (it && it.profile.category === 'shield') consider(it.cache.localToWorld(_v24.copy(it.profile.shieldCenter!)), it.profile.shieldRadius! * 0.8);
      }
    }
    if (bestP === Infinity || Math.abs(bestS) < 0.06) return;
    const lim = MANUAL.assistRate * k * dt;
    const step = clamp(clamp(bestS, -MANUAL.assistMax, MANUAL.assistMax), -lim, lim);
    this.depthAssist = step;
  }

  /**
   * Эпизод режущего движения: быстрый ход пальца, двигающий цель, и разгон рабочей точки вдоль команды.
   * При свободном стике ход измеряется в системе корпуса, при относительном ведении кисти — в осях экрана.
   * Дуга начинается, только когда рабочая точка действительно пошла по заданному направлению:
   * проседание у предела руки, ход в глубину, поворот корпуса и камеры, повторное касание и дрожание пальца
   * дуги не дают. Разворот хода — новая дуга после нового разгона, в том числе при смене курса на ходу.
   */
  private updateEpisode(t: number, dt: number, item: Item): void {
    const f = this.f;
    const guard = this.wState === 'guard' && this.manualEnabled;
    // удар — быстрый ход пальца, двигающий цель; доводка живёт короткое окно после него
    const fastNow = guard && f.intent.aimActive && this.manualMoved && this.handSpeed >= MANUAL.strikeHand
      && (!f.intent.swordStick || this.deliberateStroke);
    if (fastNow) this.lastFastAt = t;
    const intent = guard && (!f.intent.swordStick || f.intent.aimActive || t < this.stickTailUntil) && t - this.lastFastAt <= MANUAL.intentWindow && t - this.blockedAt > MANUAL.blockHold;
    const canSwing = f.motor.mode === 'stand' || (f.intent.swordStick && f.motor.mode === 'crawl');
    // рабочая точка: конец клинка, у молота — центр головки (та же точка, по которой измеряется разгон)
    const P = this.ctrlWorld(item, _v26);
    const bodyStroke = f.intent.swordStick && !isFirstStickReplay(f.intent) && f.intent.legacyStickMode !== 'screenArc';
    const yaw = this.frameYaw();
    let sp = 0, along = 0, across = 0;
    if (t - this.prevEpisodeT > dt * 1.5 + 1e-6 || this.prevEpisodeItem !== item.id) this.prevLocalTipOk = false;
    this.prevEpisodeT = t;
    this.prevEpisodeItem = item.id;
    if (this.prevLocalTipOk) {
      // где была бы точка, если бы её нёс только корпус: перенос начала осей и поворот курса вокруг него
      // Первые два формата записывали поворот курса как часть взмаха.
      const dyaw = f.intent.swordStick && !bodyStroke ? 0 : wrapAngle(yaw - this.prevFrameYaw);
      const c = Math.cos(dyaw), s = Math.sin(dyaw);
      const rx = this.prevLocalTip.x - this.prevOrigin.x, rz = this.prevLocalTip.z - this.prevOrigin.z;
      const ex = this.frameOrigin.x + rx * c + rz * s, ez = this.frameOrigin.z - rx * s + rz * c;
      const inv = 1 / Math.max(dt, 1e-4);
      const vx = (P.x - ex) * inv, vy = (P.y - this.prevLocalTip.y) * inv, vz = (P.z - ez) * inv;
      sp = Math.hypot(vx, vy, vz);
      const velocity = _v8b.set(vx, vy, vz);
      if (bodyStroke) {
        // Рука может вести клинок в глубину кадра. Сверяем физический ход с тем, куда стик повёл цель.
        const inverseYaw = quatFromYaw(-yaw, _q1);
        velocity.applyQuaternion(inverseYaw);
        const blade = _v18.set(0, 1, 0).applyQuaternion(item.cache.rot).applyQuaternion(inverseYaw);
        const pitchAxis = _v19.set(Math.cos(this.cur.yaw), 0, -Math.sin(this.cur.yaw));
        // Касательная берётся у физического клинка: кисть могла опередить его или встретить препятствие.
        const tangent = _v11.copy(this.stickGripStep);
        tangent.addScaledVector(_v13.crossVectors(_UP, blade), item.profile.reach * this.stickYawStep);
        tangent.addScaledVector(_v13.crossVectors(blade, pitchAxis), item.profile.reach * this.stickPitchStep);
        along = velocity.dot(tangent.normalize());
        across = Math.sqrt(Math.max(0, sp * sp - along * along));
      } else {
        this.updateScreen();
        const sv = this.scrStep(P, velocity, _s3);
        const u = this.strokeDir.lengthSq() > 0.5 ? this.strokeDir : this.cmdScreen;
        along = sv.x * u.x + sv.y * u.y;
        across = Math.abs(sv.y * u.x - sv.x * u.y);
      }
    }
    this.prevFrameYaw = yaw;
    this.prevLocalTip.copy(P);
    this.prevOrigin.copy(this.frameOrigin);
    this.prevLocalTipOk = true;
    this.localTipSpeed = sp;
    this.ownAlong = along;
    this.ownAcross = across;
    // ход пальца: новое направление (заметно иное, чем у текущего хода) — путь вдоль него считается заново
    if (fastNow && (this.strokeDir.lengthSq() < 0.5 || this.cmdScreen.dot(this.strokeDir) < 0.5)) {
      this.strokeDir.copy(this.cmdScreen);
      this.strokeAlong = 0;
    } else if (!intent) {
      this.strokeDir.set(0, 0);
      this.strokeAlong = 0;
    }
    // путь рабочей точки вдоль хода от точки разворота (торможение прежнего хода путь не копит)
    if (this.strokeDir.lengthSq() > 0.5) this.strokeAlong = Math.max(0, this.strokeAlong + along * dt);
    // ход пальца повернул против текущей дуги: дуга закончена, следующий разгон — новая дуга. Дуга уже окончена, а
    // оружие ещё не успокоилось (палец замер на долю секунды, клинок летит дальше): новый быстрый ход в заметно иную
    // сторону (обратный удар, рубящий после горизонтального) — тоже новая дуга после своего разгона
    const dirDot = this.cmdScreen.dot(this.episodeDir);
    const turned = fastNow && (this.inEpisode ? dirDot < MANUAL.reverseDot : !this.episodeArmed && dirDot < MANUAL.chainDot);
    // пороги скорости — по весу оружия: тяжёлое оружие режет и бьёт на своём, более медленном темпе
    const ag = this.manualAgility();
    if (sp < MANUAL.rearmSpeed * ag) {
      if (this.slowSince < 0) this.slowSince = t;
    } else this.slowSince = -1;
    const settledSlow = this.slowSince >= 0 && (t - this.slowSince >= MANUAL.rearmTime || !this.inEpisode);
    // Столкновение на одном непрерывном ходе кратко останавливает остриё.
    // Повторно взводим стик только после паузы пальца либо смены направления.
    const continuous = bodyStroke && !f.intent.legacyStickMode && t - this.lastFastAt < 0.065;
    if ((settledSlow && !continuous) || turned) {
      this.episodeArmed = true;
      this.inEpisode = false;
      if (bodyStroke && !f.intent.legacyStickMode && !turned && !fastNow) this.lastStickArc = t;
    }
    const strokeSpeed = Math.hypot(along, across);
    const realStroke = along > MANUAL.arcSpeed * ag && along >= MANUAL.arcAlong * strokeSpeed && this.strokeAlong >= MANUAL.arcTravel;
    if (!intent || !canSwing) this.inEpisode = false;
    else if (this.episodeArmed && realStroke && (!bodyStroke || this.lastFastAt > this.lastStickArc)) {
      this.episodeArmed = false;
      this.inEpisode = true;
      this.episodeDir.copy(this.strokeDir.lengthSq() > 0.5 ? this.strokeDir : this.cmdScreen);
      // У ручной дуги нет шаблонной фазы prep. Сообщаем ИИ о ней
      // только после разгона предмета, когда движение уже можно заметить.
      this.strikeStartedAt = t;
      this.swingsStarted++;
      this.arcsStarted++;
      if (bodyStroke) this.lastStickArc = t;
      f.sim.newArc(f);
    }
    this.manualCut = this.inEpisode;
  }

  /** Перевод позы оружия в цель кисти (мировые позиция и ориентация). */
  /**
   * Поза по фактическому положению кисти и оси оружия — обратная poseToGoal (плоскость клинка задаётся): шаблонный
   * переход из неё начинается там, где оружие действительно находится.
   */
  private poseFromActual(hand: LimbSide, item: Item, horiz: number, out: WPose): WPose {
    const f = this.f;
    const Rinv = quatFromYaw(-this.frameYaw(), _q2);
    const hp = f.rag.seg[ARM_CHAIN[hand][2]].cache.pos;
    _v1.set(hp.x - this.frameOrigin.x, 0, hp.z - this.frameOrigin.z).applyQuaternion(Rinv);
    out.lat = _v1.x;
    out.fwd = _v1.z;
    out.up = hp.y + (f.motor.mode === 'stand' ? f.motor.crouch * 0.6 : 0);
    _v2.set(0, 1, 0).applyQuaternion(item.cache.rot).applyQuaternion(Rinv);
    out.pitch = Math.asin(clamp(_v2.y, -1, 1));
    out.yaw = Math.atan2(_v2.x, _v2.z);
    out.horiz = horiz;
    return out;
  }

  /**
   * Герой поднял оружие: кисть плавно выводит его в шаблонную стойку из того места, где его взяла (0.7 с), а не
   * бросает к ручной цели, оставшейся с момента выбивания (рывок на полной скорости привода). Шаблонная стойка
   * устойчива и при развороте к противнику (молот — на плече: тяжёлая головка впереди срывается вниз). Дальше — как
   * после шаблонного удара: следующее касание подхватывает позу, где оружие стоит (и во время подъёма — сразу).
   * Подъём тяжёлого оружия дольше: время делится на ловкость ручного ведения.
   */
  onWeaponTaken(): void {
    const f = this.f;
    if (!f.isHero) return;
    const h = f.caps.weaponHand;
    const item = h ? f.hands[h] : null;
    if (!h || !item) return;
    this.templateMode = true;
    const to = this.guardPose(this.outSign());
    this.poseFromActual(h, item, to.horiz, this.cur);
    // поворот клинка к стойке — коротким путём (не через спину)
    this.cur.yaw = to.yaw + wrapAngle(this.cur.yaw - to.yaw);
    this.setW('recover', PICKUP_RAISE / this.manualAgility());
    this.pickupRaise = true;
  }

  poseToGoal(p: WPose, hand: LimbSide, g: HandGoal): void {
    const f = this.f;
    const chest = f.rag.seg.chest.cache;
    const yaw = this.frameYaw();
    const R = quatFromYaw(yaw, _q1);
    const scale = f.motor.mode === 'crawl' ? clamp(chest.pos.y / 1.33, 0.15, 1) : 1;
    _v1.set(p.lat, 0, p.fwd).applyQuaternion(R);
    g.pos.set(this.frameOrigin.x + _v1.x, p.up * scale + (f.motor.mode === 'stand' ? -f.motor.crouch * 0.6 : 0), this.frameOrigin.z + _v1.z);
    if (f.motor.mode === 'crawl') g.pos.y = Math.max(g.pos.y, 0.12);
    // направление клинка
    const cp = Math.cos(p.pitch);
    _d.set(Math.sin(p.yaw) * cp, Math.sin(p.pitch), Math.cos(p.yaw) * cp).applyQuaternion(R).normalize();
    // нормаль плоскости
    _n.set(Math.cos(p.yaw), 0, -Math.sin(p.yaw)).applyQuaternion(R);
    if (this.manualDrive && f.intent.swordStick && !isFirstStickReplay(f.intent)) {
      // Базис касательной остаётся определён и у вертикального клинка.
      _e.crossVectors(_d, _n);
      _n.multiplyScalar(Math.cos(this.stickRoll)).addScaledVector(_e, Math.sin(this.stickRoll));
    } else {
      _n.multiplyScalar(1 - p.horiz).addScaledVector(_UP, p.horiz);
    }
    _n.addScaledVector(_d, -_n.dot(_d));
    if (_n.lengthSq() < 1e-6) _n.set(1, 0, 0).applyQuaternion(R);
    _n.normalize();
    _e.crossVectors(_n, _d).normalize();
    quatFromBasis(_n, _d, _e, _qw);
    g.rot.copy(_qw).multiply(GRIP_FRAME_INV);
  }

  frameYaw(): number {
    return this.frameYawV;
  }

  /** Обновить систему корпуса: курс мотора с поправкой на фактический поворот груди; в атаке — курс атаки. */
  private updateFrame(dt: number): void {
    const f = this.f;
    const chest = f.rag.seg.chest.cache;
    _v3.set(0, 0, 1).applyQuaternion(chest.rot);
    let yaw = f.motor.heading;
    const locked = this.yawLocked();
    if (locked) yaw = this.attackYaw;
    else if (f.motor.mode !== 'crawl' && _v3.x * _v3.x + _v3.z * _v3.z > 0.2) {
      const cy = yawOf(_v3.x, _v3.z);
      let d = cy - yaw;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      yaw += d * 0.15;
    }
    const k = this.frameInit ? 1 - Math.exp(-22 * dt) : 1;
    if (!this.frameInit) {
      this.frameYawV = yaw;
      this.frameOrigin.set(chest.pos.x, 0, chest.pos.z);
      this.frameInit = true;
    } else {
      let d = yaw - this.frameYawV;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      this.frameYawV += d * Math.min(1, k * 1.6);
      this.frameOrigin.x += (chest.pos.x - this.frameOrigin.x) * k;
      this.frameOrigin.z += (chest.pos.z - this.frameOrigin.z) * k;
    }
  }

  private updateFists(dt: number, t: number): void {
    const f = this.f;
    const hands = f.caps.fistHands;
    const it = f.intent;
    this.fT += dt;
    const one = hands.length === 1;
    if (it.parry && (this.fState === 'guard' || this.fState === 'recover') && t - this.lastParryAt >= 0.4) {
      // блок предплечьями: без бонуса отбива, только физическое прикрытие
      this.lastParryAt = t;
      this.cmdStats.parries++;
      this.fState = 'block';
      this.fT = 0;
    }
    switch (this.fState) {
      case 'guard':
        if (this.buffered && t >= this.fNextAt) {
          const dir = this.buffered;
          this.buffered = null;
          // боковой удар — рукой своей стороны, остальные — попеременно
          let h: LimbSide = hands.length === 2 ? otherSide(this.fHand) : hands[0];
          if (dir === 'left' && hands.includes('L')) h = 'L';
          if (dir === 'right' && hands.includes('R')) h = 'R';
          if (!hands.includes(h)) h = hands[0];
          this.fHand = h;
          this.attackDir = dir;
          this.fHeight = dir === 'high' ? 1.48 : dir === 'low' ? 0.95 : dir === 'center' ? 1.25 : 1.32;
          this.attackYaw = this.aimYaw();
          this.fState = 'prep';
          this.fT = 0;
          this.strikeStartedAt = t;
          this.swingsStarted++;
        }
        break;
      case 'prep':
        if (this.fT >= FIST_PREP) {
          this.fState = 'active';
          this.fT = 0;
          this.arcsStarted++;
          f.sim.newFistArc(f, this.fHand);
        }
        break;
      case 'active':
        this.fActiveHand = this.fHand;
        if (this.fT >= FIST_ACT) {
          this.fState = 'recover';
          this.fT = 0;
        }
        break;
      case 'recover':
        if (this.fT >= FIST_REC) {
          this.fState = 'guard';
          this.fT = 0;
          this.fNextAt = t + (one ? 0.12 : 0);
        }
        break;
      case 'block':
        if (this.fT >= 0.35) {
          this.fState = 'guard';
          this.fT = 0;
        }
        break;
    }
    if (!hands.includes(this.fHand) && this.fState !== 'block') this.fState = 'guard';
    const crawl = f.motor.mode === 'crawl';
    for (const h of hands) {
      if (crawl && f.motor.crawlActive && f.motor.crawlArm === h && this.fState === 'guard') continue;
      if (this.reachItem && this.reachHand === h) continue;
      const g = this.goals[h];
      const st: FState = this.fState === 'block' ? 'block' : h === this.fHand ? this.fState : 'guard';
      this.fistGoal(h, st, this.fT, g, it.armed && h === this.fHand);
      g.set = true;
      g.strength = 1;
    }
    if (this.fState === 'prep' || this.fState === 'active') {
      const s = sideSign(this.fHand);
      f.motor.twist = lerp(f.motor.twist, (this.fState === 'prep' ? s : -s) * 0.35, 1 - Math.exp(-12 * dt));
    } else {
      f.motor.twist = lerp(f.motor.twist, 0, 1 - Math.exp(-6 * dt));
    }
  }

  private fistGoal(h: LimbSide, st: FState, ft: number, g: HandGoal, armed: boolean): void {
    const f = this.f;
    const s = sideSign(h);
    const crawl = f.motor.mode === 'crawl';
    const ph = this.fHeight;
    let p: WPose;
    if (st === 'prep') {
      const k = smoothstep(0, FIST_PREP, ft);
      p = mk(s * lerp(0.17, 0.22, k), lerp(1.32, 1.3, k), lerp(0.28, 0.1, k));
    } else if (st === 'active') {
      const k = smoothstep(0, FIST_ACT * 0.85, ft);
      p = mk(s * lerp(0.22, 0.04, k), lerp(1.3, ph, k), lerp(0.1, 0.66, k));
    } else if (st === 'recover') {
      const k = smoothstep(0, FIST_REC, ft);
      p = mk(s * lerp(0.04, 0.17, k), lerp(ph, 1.32, k), lerp(0.66, 0.28, k));
    } else if (st === 'block') {
      p = mk(s * 0.1, 1.5, 0.3);
    } else {
      p = armed ? mk(s * 0.2, 1.31, 0.16) : mk(s * 0.17, 1.32, 0.28);
    }
    if (crawl) {
      p.up = st === 'active' ? 0.3 : 0.22;
      p.fwd += 0.15;
    }
    const chest = f.rag.seg.chest.cache;
    const yaw = this.frameYaw();
    const R = quatFromYaw(yaw, _q1);
    _v1.set(p.lat, 0, p.fwd).applyQuaternion(R);
    const scale = crawl ? clamp(chest.pos.y / 1.33, 0.2, 1) : 1;
    g.pos.set(this.frameOrigin.x + _v1.x, crawl ? p.up : p.up * scale - f.motor.crouch * 0.6, this.frameOrigin.z + _v1.z);
    g.rot.copy(R).multiply(_qFist);
  }

  /** Удар ногой ветерана без рук. */
  private updateKick(dt: number, t: number): void {
    const f = this.f;
    this.kT += dt;
    const low = f.caps.kick === 'low';
    // ветеран: 0.32 / 0.15 / 0.42 с; толчок из низкой позиции чуть длиннее по активной фазе
    const prep = 0.32, act = low ? 0.24 : 0.15, rec = 0.42;
    switch (this.kState) {
      case 'guard':
        if (this.buffered && t >= this.kNextAt) {
          const legs: LimbSide[] = (['L', 'R'] as LimbSide[]).filter((s) => f.legOk(s));
          this.buffered = null;
          if (legs.length === 0) break;
          this.kLeg = legs.length === 2 ? f.dominant : legs[0];
          this.kState = 'prep';
          this.kT = 0;
          this.strikeStartedAt = t;
          this.swingsStarted++;
        }
        break;
      case 'prep':
        if (this.kT >= prep) {
          this.kState = 'active';
          this.kT = 0;
          this.arcsStarted++;
          f.sim.newKickArc(f, this.kLeg);
        }
        break;
      case 'active':
        this.kActiveLeg = this.kLeg;
        if (this.kT >= act) {
          this.kState = 'recover';
          this.kT = 0;
        }
        break;
      default:
        if (this.kT >= rec) {
          this.kState = 'guard';
          this.kT = 0;
          this.kNextAt = t + 0.1;
        }
        break;
    }
    // Цель стопы для мотора (он решает IK ног на следующем тике).
    if (this.kState !== 'guard') {
      const m = f.motor;
      const p = f.rag.seg.pelvis.cache.pos;
      let yaw = m.heading;
      // удар направлен на соперника (лёжа — по фактическому направлению на него)
      if (f.focus) {
        const tp = f.focus.pelvisPos();
        yaw = yawOf(tp.x - p.x, tp.z - p.z);
      }
      const fx = Math.sin(yaw), fz = Math.cos(yaw);
      let fwd = 0.1, up = 0.25;
      if (this.kState === 'prep') {
        const k = smoothstep(0, prep, this.kT);
        fwd = lerp(0.05, -0.05, k);
        up = lerp(0.05, low ? 0.12 : 0.45, k);
      } else if (this.kState === 'active') {
        const k = smoothstep(0, act * 0.7, this.kT);
        fwd = lerp(-0.05, low ? 0.95 : 0.78, k);
        up = lerp(low ? 0.12 : 0.45, low ? 0.22 : 0.6, k);
      } else {
        const k = smoothstep(0, rec, this.kT);
        fwd = lerp(0.75, 0.12, k);
        up = lerp(low ? 0.1 : 0.55, 0.02, k);
      }
      this.kickFoot.set(p.x + fx * fwd, up, p.z + fz * fwd);
      this.kickActive = true;
      // перенос веса: корпус чуть откинут назад, движение замирает
      this.chestLean = this.kState === 'active' ? -0.3 : -0.15;
      this.slowFactor = 0.05;
      if (low) f.motor.crouchTarget = 0.35;
    } else {
      this.kickActive = false;
      if (low) f.motor.crouchTarget = 0.12;
    }
  }

  private updateReach(dt: number, t: number): void {
    const f = this.f;
    const item = this.reachItem!;
    this.reachT += dt;
    if (item.held || item.removed || !f.armOk(this.reachHand) || f.hands[this.reachHand]) {
      this.reachItem = null;
      f.motor.crouchTarget = 0;
      return;
    }
    const grip = item.cache.pos;
    const hand = f.rag.seg[ARM_CHAIN[this.reachHand][2]].cache.pos;
    const dist = hand.distanceTo(grip);
    // присесть, если предмет низко
    const pel = f.rag.seg.pelvis.cache.pos;
    const flat = Math.hypot(grip.x - pel.x, grip.z - pel.z);
    const low = grip.y < 0.8 && flat < 1.1;
    f.motor.crouchTarget = low ? clamp(0.8 - grip.y, 0, 0.48) : 0;
    this.chestLean = low ? clamp(0.9 - grip.y, 0.25, 0.55) * Math.min(1, this.reachT / 0.3) : 0;
    const g = this.goals[this.reachHand];
    g.pos.copy(grip);
    g.pos.y = Math.max(grip.y, 0.06);
    const yaw = this.frameYaw();
    g.rot.copy(quatFromYaw(yaw, _q1)).multiply(_qFist);
    g.strength = 1;
    g.set = true;
    // контакт кисти с рукоятью (с учётом досягаемости присевшего бойца): лежащий предмет подхватывается снизу
    const flatHand = Math.hypot(hand.x - grip.x, hand.z - grip.z);
    const scoop = grip.y < 0.3 && flatHand < 0.4 && hand.y < 0.62;
    if ((dist < 0.42 || scoop) && this.reachT > 0.25) {
      f.sim.completePickup(f, item, this.reachHand);
      this.reachItem = null;
      f.motor.crouchTarget = 0;
    } else if (this.reachT > 2.2) {
      this.reachItem = null;
      f.motor.crouchTarget = 0;
    }
  }

  /** У меча один владелец и один набор контактов. Вторая ладонь освобождается для щита, подбора и опоры. */
  supportHand(): LimbSide | null {
    const f = this.f, main = f.caps.weaponHand;
    if (!main || f.combatOver || f.status !== 'active' || f.motor.mode !== 'stand' || this.reachItem) return null;
    const item = f.hands[main], side = otherSide(main);
    return item?.profile.supportGripY !== undefined && item.gripBlend >= 1 && f.armOk(main) && f.armOk(side) && !f.hands[side] ? side : null;
  }

  /** Вторая рука поддерживает меч, несёт щит или помогает удерживать равновесие. */
  private updateOffHands(dt: number, t: number): void {
    const f = this.f;
    for (const h of ['L', 'R'] as LimbSide[]) {
      const g = this.goals[h];
      if (g.set || !f.armOk(h)) continue;
      const item = f.hands[h];
      const s = sideSign(h);
      const yaw = this.frameYaw();
      const R = quatFromYaw(yaw, _q1);
      if (this.supportHand() === h) {
        const blade = f.hands[f.caps.weaponHand!]!;
        const socket = blade.cache.localToWorld(_v6.set(0, blade.profile.supportGripY!, 0), _v7);
        const main = this.goals[f.caps.weaponHand!];
        // Сопровождающая рука движется вместе с ведущей. Столкновение ограничивает упреждение.
        const lead = _v6.set(0, 0, blade.profile.supportGripY!).applyQuaternion(main.rot).add(main.pos).sub(socket);
        const hand = f.rag.seg[ARM_CHAIN[h][2]].cache;
        const lag = _v8.subVectors(socket, hand.pos);
        const gap = lag.length();
        const snap = this.gripCatch > 0;
        const loaded = snap || this.gripBrake > 0;
        if (f.intent.swordStick && f.intent.aimActive && !f.intent.active &&
            gap > (loaded ? .015 : .06) && !f.partial?.seg.endsWith(h)) {
          // A unilateral spring only when the supporting hand lags. Never drive the item twice.
          lag.multiplyScalar(1 / gap);
          const closing = _v9.copy(hand.lin).sub(blade.cache.velocityAt(socket, _v11)).dot(lag);
          // A continuous sweep can reverse over several ticks without crossing
          // the snap threshold. Use separation speed at the moving socket, with
          // a small dead band. A sudden reversal takes up the last centimetre sooner.
          const predicted = gap + Math.max(0, -closing) * DT;
          const slack = snap ? .01 : loaded ? .015 : .06;
          const rate = snap ? 70 : loaded ? 65 : 40;
          const weight = snap ? smoothstep(.02, .06, predicted)
            : loaded ? smoothstep(.015, .055, predicted) : smoothstep(.06, .105, gap);
          const dv = Math.max(0, (gap - slack) * rate - closing) * weight;
          if (dv > 1e-4) {
            const impulse = Math.min((snap ? 275 : loaded ? 250 : 210) * DT, hand.mass * dv * (loaded ? .96 : .8));
            hand.body.applyImpulse(lag.multiplyScalar(impulse), true);
            f.rag.seg[ARM_CHAIN[h][0]].cache.body.applyImpulse(lag.negate(), true);
          }
        }
        g.pos.copy(socket).add(lead.multiplyScalar(f.intent.swordStick ? 0.65 : 0.55).clampLength(0, 0.075));
        g.strength = 1;
        g.set = true;
        continue;
      }
      let p: WPose;
      if (f.motor.mode === 'crawl') {
        if (f.motor.crawlArm === h && f.motor.crawlPhase !== 'rest') {
          g.pos.copy(f.motor.crawlHandTarget);
          g.rot.copy(R).multiply(_qFist);
          g.strength = 1;
          g.set = true;
          continue;
        }
        p = mk(s * 0.3, 0.12, 0.35);
      } else if (item && item.profile.category === 'shield') {
        // по кнопке отбива щит поднимается выше и выносится вперёд
        const raised = t - this.lastParryAt < 0.4;
        p = raised ? mk(s * 0.04, 1.4, 0.42) : mk(s * 0.1, 1.18, 0.36);
      } else if (f.caps.move === 'hop' && f.motor.mode === 'stand') {
        // свободная рука помогает балансу
        p = mk(s * 0.55, 1.3, 0.0);
      } else if (item) {
        // оружие во второй руке (не основное)
        p = mk(s * 0.3, 1.0, 0.2);
      } else {
        const swing = f.motor.mode === 'stand' ? f.motor.balance.stride : 0;
        p = mk(s * (.17 + .045 * Math.abs(swing)), 1.28 - .065 * Math.abs(swing), .24 - s * swing * .16);
      }
      _v1.set(p.lat, 0, p.fwd).applyQuaternion(R);
      g.pos.set(this.frameOrigin.x + _v1.x, p.up - (f.motor.mode === 'stand' ? f.motor.crouch * 0.6 : 0), this.frameOrigin.z + _v1.z);
      g.rot.copy(R).multiply(_qFist);
      g.strength = 1;
      g.set = true;
      if (item && item.profile.category === 'shield' && f.intent.parry && t - this.lastParryAt >= 0.4) {
        this.lastParryAt = t;
        this.cmdStats.parries++;
      }
    }
    void dt;
  }

  /** Решить IK рук к целям. */
  private applyGoals(): void {
    const f = this.f;
    const rag = f.rag;
    const sk = f.sk;
    const chest = rag.seg.chest.cache;
    const chestInv = _q2.copy(chest.rot).invert();
    const yaw = this.frameYaw();
    const R = quatFromYaw(yaw, _q1);
    const support = this.supportHand();
    for (const h of ['L', 'R'] as LimbSide[]) {
      const [ua, fa, hd] = ARM_CHAIN[h];
      if (!rag.seg[ua].attached) continue;
      const g = this.goals[h];
      if (!g.set) {
        rag.seg[ua].muscleScale = 0.3;
        rag.seg[fa].muscleScale = 0.3;
        rag.seg[hd].muscleScale = 0.3;
        continue;
      }
      const s = sideSign(h);
      const shoulder = rag.jointWorld(ua, _v1);
      const wristLed = this.drivesWrist(h);
      const led = !wristLed && !!f.hands[h] && rag.extraDriven[hd];
      const handC = rag.seg[hd].cache;
      // After combat the grip can turn freely. Keeping the last physical palm
      // as its own target can leave the held item pinned under a falling body.
      const goalPos = led && !f.combatOver ? handC.pos : g.pos;
      const goalRot = led ? handC.rot : g.rot;
      // цель запястья = центр кисти + смещение вдоль +Y кисти
      const wrist = _v2.set(0, sk.handOffset, 0).applyQuaternion(goalRot).add(goalPos);
      // полюс локтя: наружу-вниз-назад; при поднятой кисти — наружу-вперёд
      const high = clamp((wrist.y - shoulder.y) / 0.4, 0, 1);
      const pole = _v3
        .set(s * lerp(0.75, 0.85, high), lerp(-0.6, 0.15, high), lerp(-0.3, 0.35, high))
        .applyQuaternion(R);
      const blade = f.hands[h];
      const manualGrip = blade?.profile.supportGripY !== undefined && f.caps.weaponHand === h &&
        (f.combatOver || (f.intent.swordStick && !f.intent.legacyStickMode)) && f.motor.mode === 'stand';
      const supporting = h === support;
      if (supporting || manualGrip) {
        solveGripArm(shoulder, goalPos, chest.rot, s, sk.upperArmLen, sk.foreArmLen, sk.handOffset, _ik, this.bend[h]);
        if (supporting) g.rot.copy(_ik.lower);
        if (manualGrip) {
          const target = _qw.copy(_ik.lower).invert().multiply(g.rot).multiply(GRIP_FRAME);
          blade.turnInHand(target, DT);
        }
      } else {
        solveTwoBone(shoulder, wrist, sk.upperArmLen, sk.foreArmLen, pole, -1, _ik, this.bend[h]);
      }
      if (!manualGrip && blade && f.caps.weaponHand === h) {
        // Share extreme reach and roll with the moving grip instead of driving
        // a rigid hand through its stop. Angular rate remains bounded by turnInHand.
        if (led) {
          const delta = _qw.copy(_ik.lower).invert().multiply(g.rot);
          const angle = 2 * Math.acos(Math.min(1, Math.abs(delta.w)));
          // Reserve more wrist travel for inertia during a swing and with a top-heavy item.
          const wristArc = blade.profile.kind === 'hammer' ? 1.075 : this.isPreparing() || this.isAttacking() ? 1.58 : 1.658;
          if (angle > 1e-5) delta.slerp(_q3.identity(), Math.min(1, wristArc / angle));
          blade.turnInHand(delta.multiply(GRIP_FRAME), DT);
        } else blade.turnInHand(GRIP_FRAME, DT);
      }
      rag.seg[ua].relTarget.copy(chestInv).multiply(_ik.upper);
      rag.seg[fa].relTarget.copy(_ik.upper).invert().multiply(_ik.lower);
      rag.seg[hd].relTarget.copy(_ik.lower).invert().multiply(manualGrip ? _ik.lower : goalRot);
      const item = f.hands[h];
      // часть усилия уже даёт привод хвата
      const armK = item ? 0.7 : 1;
      const wristK = item ? 0.35 : 1;
      rag.seg[ua].muscleScale = Math.max(0.35, g.strength) * armK;
      rag.seg[fa].muscleScale = Math.max(0.35, g.strength) * armK;
      rag.seg[hd].muscleScale = g.strength * wristK;
    }
  }

  private carryWeapon(): void {
    const f = this.f;
    const h = f.caps.weaponHand;
    if (!h || !f.hands[h]) return;
    const g = this.goals[h];
    const sh = f.rag.jointWorld(ARM_CHAIN[h][0], _v1);
    const yaw = f.motor.heading;
    const R = quatFromYaw(yaw, _q1);
    _v2.set(sideSign(h) * 0.12, 0, 0.12).applyQuaternion(R);
    g.pos.set(sh.x + _v2.x, Math.max(0.15, sh.y - 0.45), sh.z + _v2.z);
    // Keep a resting hand low but clear of bodies settling onto the floor.
    _d.set(0, f.combatOver ? 0.55 : 0.15, 1).normalize().applyQuaternion(R);
    _n.set(1, 0, 0).applyQuaternion(R);
    _e.crossVectors(_n, _d).normalize();
    quatFromBasis(_n, _d, _e, _qw);
    g.rot.copy(_qw).multiply(GRIP_FRAME_INV);
    g.strength = 0.4;
    g.set = true;
    this.applyGoals();
  }

  private limpArms(tone: number): void {
    const rag = this.f.rag;
    for (const h of ['L', 'R'] as LimbSide[]) {
      for (const id of ARM_CHAIN[h]) {
        rag.seg[id].muscleScale = tone;
        rag.seg[id].relTarget.identity();
      }
      rag.seg[ARM_CHAIN[h][1]].relTarget.setFromAxisAngle(new Vector3(1, 0, 0), -0.6);
    }
    for (const s of ['L', 'R'] as LimbSide[]) {
      const it = this.f.hands[s];
      if (it) it.activeArc = false;
    }
    void LEG_CHAIN;
    void _pose;
  }
}
