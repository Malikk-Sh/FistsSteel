import { Quaternion, Vector2, Vector3 } from 'three';
import { STRIKE_HEIGHTS } from '../constants';
import { clamp, easeInOut, lerp, quatFromBasis, quatFromYaw, smoothstep, wrapAngle, yawOf } from '../math';
import { ARM_CHAIN, LEG_CHAIN, LimbSide, SegId, otherSide, sideSign } from '../body/skeleton';
import { makeTwoBoneResult, solveTwoBone } from '../body/ik';
import { GRIP_FRAME, GRIP_FRAME_INV, Item } from '../items/Item';
import type { AttackDir } from './Intent';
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
const _v5 = new Vector3();
const _v6 = new Vector3();
const _v7 = new Vector3();
const _v8 = new Vector3();
const _v9 = new Vector3();
const _v11 = new Vector3();
const _v12 = new Vector3();
const _v13 = new Vector3();
const _v14 = new Vector3();
const _v15 = new Vector3();
const _v17 = new Vector3();
const _v18 = new Vector3();
const _v19 = new Vector3();
const _v20 = new Vector3();
const _v21 = new Vector3();
const _v22 = new Vector3();
const _v23 = new Vector3();
const _v24 = new Vector3();
const _v25 = new Vector3();
const _v26 = new Vector3();
const _v4 = new Vector3();
const _v8b = new Vector3();
const _s1 = new Vector2();
const _s2 = new Vector2();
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

/**
 * Параметры ручного ведения правым стиком. Ход пальца по площадке (в долях меньшей стороны игровой
 * области) двигает цель рабочего конца оружия в экранных осях камеры; оружие догоняет цель со своим весом.
 */
export const MANUAL = {
  /** Угол дуги на единицу хода пальца, рад: 30 px из 390 — около 45° при быстром ходе. */
  gainAng: 10,
  /** Медленный палец прицеливает: доля усиления ниже aimSlowSpeed (ед./с), полное усиление — от aimFastSpeed. */
  gainSlow: 0.5,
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
  /** Клавиши I/J/K/L и старые записи (скоростной канал): скорость цели, м/с — линейная (прицеливание) и кубическая (разгон) части. */
  tipSlow: 0.7,
  tipFast: 8.5,
  /** Упор: цель дальше stallDist (м), а кончик сближается с ней медленнее stallClosing (м/с) дольше stallTime — цель к фактическому концу. */
  stallDist: 0.35,
  stallClosing: 0.6,
  stallTime: 0.12,
  /** Наибольший шаг цели за один подшаг, м: касательная к пределу руки точна на коротком шаге. */
  stepMax: 0.15,
  /** Шаг по пределу руки: штраф за сдвиг по глубине вдоль пола (относительно экранной ошибки), чтобы упор гасил команду. */
  shellDepthK: 4,
  /** Свобода кисти при близком кончике (окружность вокруг линии плечо–цель): доворот к естественному положению, рад/с. */
  natRate: 1.2,
  /** Кисть от плеча: не ближе handMin, не дальше доли длины руки. */
  handMin: 0.2,
  handMaxK: 0.95,
  /** Кончик не за спиной: наибольший угол от курса корпуса, рад (поднятое оружие — до backAngleHigh); радиус корпуса; высота над полом. */
  backAngle: 2.35,
  backAngleHigh: Math.PI,
  bodyR: 0.32,
  floorY: 0.07,
  /** Скорость разворота кромки по ходу движения, 1/с. */
  edgeRate: 16,
  /** Смешение целей кисти при захвате площадки, с. */
  engageBlend: 0.12,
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
  /** Экранный ход шага должен идти вдоль команды: косинус отклонения не меньше этого (иначе ход упёрся). */
  alongMin: 0.6,
  /** Доля «кончик ведёт кисть»: 1 — кисть ставит рабочий конец в цель при фактической ориентации оружия. */
  tipLeadsHand: 1,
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
};

/**
 * Вес оружия в ручном ведении: множитель хода и наибольшее опережение кисти над фактическим концом (м) —
 * кисть ведёт рабочий конец к цели не дальше этого, остальное доворачивает сервопривод с весом оружия.
 */
export interface ManualWeapon {
  gain: number;
  handLead: number;
}
export const MANUAL_WEAPON: Record<'long_sword' | 'short_sword' | 'hammer', ManualWeapon> = {
  long_sword: { gain: 1, handLead: 0.55 },
  short_sword: { gain: 1, handLead: 0.45 },
  hammer: { gain: 0.9, handLead: 0.4 },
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
  /** Курс атаки: фиксируется на подготовку и активную дугу. */
  attackYaw = 0;
  /** Время начала текущей подготовки (для ИИ: видимая подготовка). */
  strikeStartedAt = -10;
  swingsStarted = 0;
  /** Начато активных дуг. */
  arcsStarted = 0;
  // --- ручное управление оружием правым стиком ---
  /** Управляющая точка позы: u — поперёк корпуса (+ к левому боку), v — высота (−1 низ … +1 верх). */
  /** Цель кончика оружия в осях корпуса: x — вбок (влево +), y — высота, z — вперёд. */
  readonly tipRel = new Vector3(0, 1.8, 0.8);
  /** Направление кромки ручного ведения (мир). */
  private readonly edgeDir = new Vector3(0, 0, 1);
  /** Цель кисти ручного ведения на этот тик. */
  private readonly mGoalPos = new Vector3();
  private readonly mGoalRot = new Quaternion();
  private manualGoal = false;
  private readonly blendFromPos = new Vector3();
  private readonly blendFromRot = new Quaternion();
  private blendT = 1;
  private farSince = -1;
  /** Расстояние цели от фактического конца в конце прошлого тика (−1 — нет): по нему виден упор. */
  private prevErr = -1;
  /** Цель внутри оболочки досягаемости (после привязки вне её — пока шаги не вернут внутрь). */
  private tipInShell = false;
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
  /** Скорость цели кончика на этот тик, м/с; направление последнего хода цели (мир) и на экране. */
  manualCmd = 0;
  private readonly cmdDir = new Vector3();
  private readonly cmdScreen = new Vector2();
  /** Экранное направление команды в начале текущей дуги. */
  private readonly episodeDir = new Vector2();
  /** С какого момента кончик медленнее порога перевооружения (−1 — быстрее). */
  private slowSince = -1;
  /** Почему последний шаг цели кончика не принят (отладка проверок). */
  blockWhy = '';
  private readonly prevOrigin = new Vector3();
  manualEnabled = false;
  /**
   * В этом тике оружие ведёт палец (ручное ведение в стойке): сервопривод предмета берёт потолок скорости
   * и торможение своего оружия. Шаблонные атаки и стойка ИИ — с прежними общими значениями.
   */
  manualDrive = false;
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
    // ручная стойка героя: кисть ниже и впереди плеча, оружие по диагонали вперёд-вверх — рабочий конец на виду и
    // в середине оболочки досягаемости (около половины её толщины у всех трёх видов оружия): первый ход в любую
    // сторону, в том числе вперёд и вверх, идёт по экрану за пальцем, а не упирается в предел руки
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
    return this.wState === 'strike' || this.wState === 'side' || this.fState === 'active' || this.kState === 'active';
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

  update(dt: number, t: number): void {
    const f = this.f;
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
    // команда атаки: принять, отложить в буфер или отбросить
    if (it.attack) this.command(it.attack, t);
    if (this.buffered && t - this.bufferedAt > ATTACK_BUFFER + 0.2) this.buffered = null;
    // толчок ногой из низкой позиции с опорой корпусом (нет рук, одна нога)
    if (f.status === 'active' && mode === 'fallen' && f.caps.kick === 'low') {
      this.updateKick(dt, t);
      return;
    }
    if (f.status !== 'active' || mode === 'fallen' || mode === 'getup' || mode === 'down') {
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

  private command(dir: AttackDir, t: number): void {
    const wait = this.timeToAttackReady(t);
    if (wait <= 1e-6) {
      this.buffered = dir;
      this.bufferedAt = t;
      this.cmdStats.accepted++;
    } else if (wait <= ATTACK_BUFFER) {
      this.buffered = dir;
      this.bufferedAt = t;
      this.cmdStats.buffered++;
    } else {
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
    if (it.aimActive && !this.manualEnabled) {
      this.manualEnabled = true;
      this.manualAnchor = true;
    }
    // палец снова ведёт оружие: шаблонный режим окончен, цель — у фактического конца
    if (this.templateMode && it.aimActive && (it.aimSeq !== this.aimSeqSeen || it.aimDX !== 0 || it.aimDY !== 0 || Math.hypot(it.aimX, it.aimY) > 0.02)) {
      this.templateMode = false;
      this.manualAnchor = true;
      // подъём поднятого оружия ещё идёт: касание подхватывает позу сразу, оружие не доводится до стойки
      if (this.pickupRaise && this.wState === 'recover') this.wState = 'guard';
      this.pickupRaise = false;
    }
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
        if (this.manualEnabled && !crawling && !this.templateMode) {
          this.manualDrive = true;
          this.updateManual(dt, t, out);
          break;
        }
        const g = crawling ? this.crawlReadyPose(out) : this.guardPose(out);
        if (it.armed && !crawling) {
          // палец в зоне атаки: кисть начинает подготовку к центральному удару, плечо уходит назад
          lerpPose(this.to, g, this.prepPose('center', out), 0.5);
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
        // видимая подготовка: кисть и плечо уходят в замах, вес смещается назад
        lerpPose(this.cur, this.from, this.to, easeInOut(k));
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
        if (k >= 1) this.setW('recover', prof.recovery);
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
    if (this.wState !== 'side' && this.wState !== 'prep' && this.wState !== 'strike' && !(this.wState === 'guard' && it.armed)) {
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
    } else this.poseToGoal(this.cur, hand, g);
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
    this.setW('prep', prof.prepTime * (crawling ? 0.7 : wide ? 1.35 : 1) + (crawling ? 0 : lift));
  }

  /** Отставание ориентации оружия от цели кисти, рад. */
  private servoErr(item: Item): number {
    const g = this.goals[this.f.caps.weaponHand!];
    if (!g.set) return 0;
    const q = _q3.copy(g.rot).multiply(GRIP_FRAME);
    return 2 * Math.acos(Math.min(1, Math.abs(q.dot(item.cache.rot))));
  }

  // ---------- ручное ведение кончика клинка правым стиком ----------

  /** Ловкость ручного ведения по весу оружия: длинный меч — 1, молот медленнее, короткий меч быстрее. */
  manualAgility(): number {
    const p = this.f.weaponProfile();
    if (!p) return 1;
    return clamp(Math.sqrt(p.maxAngVel / MANUAL.refAngVel), MANUAL.minAgility, 1.15);
  }

  /** Управляемая точка оружия в его системе: конец клинка, у молота — центр головки. */
  private ctrlLocal(item: Item, out: Vector3): Vector3 {
    const p = item.profile;
    return p.kind === 'hammer' ? out.addVectors(p.activeA, p.activeB).multiplyScalar(0.5) : out.copy(p.activeB);
  }

  /** Управляемая точка оружия в мире (фактическое положение). */
  ctrlWorld(item: Item, out = new Vector3()): Vector3 {
    return item.cache.localToWorld(this.ctrlLocal(item, out), out);
  }

  /** Расстояние от хвата до управляемой точки вдоль оси оружия. */
  private tipLen(item: Item): number {
    return Math.max(0.3, this.ctrlLocal(item, _v18).y);
  }

  /**
   * Цель кончика в мире. Хранится в осях корпуса (вбок, высота, вперёд): отпущенный меч поворачивается
   * вместе с бойцом, а ход по стику считается в экранных осях и переводится в оси корпуса.
   */
  tipTargetWorld(out = new Vector3()): Vector3 {
    const yaw = this.frameYaw();
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const lat = this.tipRel.x, fwd = this.tipRel.z;
    return out.set(this.frameOrigin.x + lat * c + fwd * s, this.tipRel.y, this.frameOrigin.z - lat * s + fwd * c);
  }

  private setTipTargetWorld(T: Vector3): void {
    const yaw = this.frameYaw();
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const dx = T.x - this.frameOrigin.x, dz = T.z - this.frameOrigin.z;
    this.tipRel.set(dx * c - dz * s, T.y, dx * s + dz * c);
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

  /**
   * Оболочка досягаемости кончика от плеча: ближе всего — кисть отведена от плеча на всю руку, а оружие
   * смотрит мимо плеча (высокая стойка «свечой»), дальше всего — рука и оружие вытянуты в линию.
   */
  private reachShell(L: number): [number, number] {
    const hMax = this.f.sk.armLen * MANUAL.handMaxK;
    return [L - hMax + 0.03, L + hMax];
  }

  /** Мягкие пределы: не за спиной (поднятое оружие — дальше), снаружи корпуса, над полом и не выше поднятой руки. */
  private clampTipSoft(T: Vector3, S: Vector3, L: number, prev: Vector3 | null = null): void {
    const chest = this.f.rag.seg.chest.cache.pos;
    const yaw = this.frameYaw();
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const lx = Math.cos(yaw), lz = -Math.sin(yaw);
    const hx = T.x - chest.x, hz = T.z - chest.z;
    const hl = Math.hypot(hx, hz);
    if (hl > 1e-4) {
      const phi = Math.atan2(hx * lx + hz * lz, hx * fx + hz * fz);
      let lim = T.y > S.y + 0.25 ? MANUAL.backAngleHigh : MANUAL.backAngle;
      // уже за пределом (оружие на плече за спиной): не перескакивать, а лишь не уходить дальше
      if (prev) {
        const ph0 = Math.abs(Math.atan2((prev.x - chest.x) * lx + (prev.z - chest.z) * lz, (prev.x - chest.x) * fx + (prev.z - chest.z) * fz));
        if (ph0 > lim) lim = ph0;
      }
      if (Math.abs(phi) > lim) {
        const p2 = Math.sign(phi) * lim;
        T.x = chest.x + (fx * Math.cos(p2) + lx * Math.sin(p2)) * hl;
        T.z = chest.z + (fz * Math.cos(p2) + lz * Math.sin(p2)) * hl;
      }
    }
    if (T.y > 0.45 && T.y < 1.8) {
      const bx = T.x - chest.x, bz = T.z - chest.z;
      const bl = Math.hypot(bx, bz);
      if (bl < MANUAL.bodyR) {
        if (bl > 1e-4) {
          T.x = chest.x + (bx / bl) * MANUAL.bodyR;
          T.z = chest.z + (bz / bl) * MANUAL.bodyR;
        } else {
          T.x = chest.x + fx * MANUAL.bodyR;
          T.z = chest.z + fz * MANUAL.bodyR;
        }
      }
    }
    T.y = clamp(T.y, MANUAL.floorY, S.y + L * 0.95);
  }

  /**
   * Шаг цели кончика по экранному ходу (sx — вправо, sy — вверх, м в плоскости бойца).
   * Внутри оболочки досягаемости — прямой шаг: вправо по оси камеры, вверх — подъём с поправкой на
   * наклон камеры (на экране ход цели совпадает с ходом пальца). На границе оболочки шаг ищется в
   * касательной плоскости сферы вокруг плеча так, чтобы его экранная проекция наилучшим образом
   * совпала с командой: кончик скользит по пределу руки, на экране идя туда, куда ведёт палец
   * (например, опускание поднятого клинка — наклон к камере). У внешнего предела глубина вдоль пола
   * не уходит: недостижимая часть команды гасится упором. Возврат на сферу — вдоль луча взгляда
   * через точку: экранное положение при этом не меняется и у края кадра.
   */
  private stepTip(T: Vector3, S: Vector3, L: number, sx: number, sy: number, out: Vector3): void {
    const cp = Math.cos(MANUAL.camPitch);
    const len = Math.hypot(sx, sy);
    out.copy(T);
    out.x += this.scrR.x * sx;
    out.z += this.scrR.z * sx;
    out.y += sy / cp;
    const [rMin, rMax] = this.reachShell(L);
    const d0 = T.distanceTo(S);
    const d1 = out.distanceTo(S);
    const leaves = (d1 > rMax && d1 > d0) || (d1 < rMin && d1 < d0);
    if (leaves) {
      // касательный базис сферы в T
      const nr = _v5.subVectors(T, S);
      if (nr.lengthSq() < 1e-8) nr.set(0, 1, 0);
      nr.normalize();
      const t1 = Math.abs(nr.y) < 0.9 ? _v6.set(0, 1, 0) : _v6.set(1, 0, 0);
      t1.addScaledVector(nr, -t1.dot(nr)).normalize();
      const t2 = _v7.crossVectors(nr, t1).normalize();
      // экранные проекции касательных (в перспективе кадра)
      const s1 = this.scrStep(T, t1, _s1), s2 = this.scrStep(T, t2, _s2);
      const m11 = s1.x, m12 = s2.x, m21 = s1.y, m22 = s2.y;
      // глубина по полу (от камеры вдоль пола) — та, на которой стоят тела: шаг внутри оболочки её не меняет, и у
      // внешнего предела вытянутой руки она тоже не должна уходить. Иначе в перспективе у края кадра сдвиг к камере
      // виден как ход наружу, и недостижимая команда «вправо» уводила бы клинок к камере, мимо соперника: упор гасит
      // команду. У внутреннего предела (клинок у корпуса) обход плеча по глубине — естественное движение, без штрафа
      const g1 = t1.x * this.scrR.z - t1.z * this.scrR.x, g2 = t2.x * this.scrR.z - t2.z * this.scrR.x;
      // наименьшие квадраты с малой регуляризацией (вырожденный базис — малый шаг) и штрафом за уход по глубине
      const lam = 0.02, mu = d1 > rMax ? MANUAL.shellDepthK : 0;
      const a11 = m11 * m11 + m21 * m21 + lam + mu * g1 * g1, a12 = m11 * m12 + m21 * m22 + mu * g1 * g2;
      const a22 = m12 * m12 + m22 * m22 + lam + mu * g2 * g2;
      const b1 = m11 * sx + m21 * sy, b2 = m12 * sx + m22 * sy;
      const det = a11 * a22 - a12 * a12;
      let y1 = (a22 * b1 - a12 * b2) / det, y2 = (a11 * b2 - a12 * b1) / det;
      const yl = Math.hypot(y1, y2);
      if (yl > len * 2.5) {
        y1 *= (len * 2.5) / yl;
        y2 *= (len * 2.5) / yl;
      }
      out.copy(T).addScaledVector(t1, y1).addScaledVector(t2, y2);
      // вернуться на сферу (на границе оболочки, а вне её — не уходить дальше) сдвигом по лучу взгляда
      // через точку: экранное положение кончика при этом не меняется; если луч сферу не пересекает — к плечу
      const rb = d0 > rMax ? d0 : d0 < rMin ? d0 : clamp(d1, rMin, rMax);
      const D = _v5.subVectors(out, S);
      const V = this.viewRay(out, _v8b);
      const b = D.dot(V);
      const disc = b * b - (D.lengthSq() - rb * rb);
      let done = false;
      if (disc >= 0) {
        const q = Math.sqrt(disc);
        const r1 = -b - q, r2 = -b + q;
        const sv = Math.abs(r1) <= Math.abs(r2) ? r1 : r2;
        if (Math.abs(sv) <= len * 3) {
          out.addScaledVector(V, sv);
          done = true;
        }
      }
      if (!done) {
        const dl = D.length();
        if (dl > 1e-4) out.copy(S).addScaledVector(D, rb / dl);
      }
    }
    this.clampTipSoft(out, S, L, T);
  }

  /**
   * Обратная задача кончика: хват H и направление клинка d, при которых конец оружия в T.
   * Далеко — рука вытянута по линии плечо→кончик; близко — кисть на окружности пересечения
   * сфер |H−S| = hMin и |T−H| = L, со стороны «ниже и впереди плеча».
   */
  private solveTipIK(T: Vector3, S: Vector3, L: number, outH: Vector3, outD: Vector3, dt: number): void {
    const dir = _v5.subVectors(T, S);
    const dist = Math.max(dir.length(), 1e-4);
    dir.multiplyScalar(1 / dist);
    const hMin = MANUAL.handMin;
    const hMax = this.f.sk.armLen * MANUAL.handMaxK;
    if (dist - L >= hMin) {
      outH.copy(S).addScaledVector(dir, Math.min(dist - L, hMax));
    } else {
      // кисть на окружности |H−S| = h, |T−H| = L; при близком кончике кисть отходит дальше от плеча
      const h = clamp(Math.max(hMin, L - dist + 0.02), hMin, hMax);
      const a = (h * h - L * L + dist * dist) / (2 * dist);
      const rho = Math.sqrt(Math.max(0, h * h - a * a));
      const yaw = this.frameYaw();
      const C = _v6.copy(S).addScaledVector(dir, a);
      // естественное положение кисти — ниже и впереди плеча
      const nat = _v4.set(Math.sin(yaw) * 0.25 + S.x - C.x, S.y - 0.3 - C.y, Math.cos(yaw) * 0.25 + S.z - C.z);
      nat.addScaledVector(dir, -nat.dot(dir));
      // непрерывность: кисть ближе к прежней цели кисти (без перескока на другую сторону окружности)
      const prevOk = this.mGoalPos.lengthSq() > 1e-6 && this.mGoalPos.distanceTo(S) < 1.2;
      const pref = prevOk ? _v7.subVectors(this.mGoalPos, C) : _v7.copy(nat);
      pref.addScaledVector(dir, -pref.dot(dir));
      if (pref.lengthSq() < 1e-8) pref.set(0, -1, 0).addScaledVector(dir, dir.y);
      if (pref.lengthSq() < 1e-8) pref.set(1, 0, 0);
      pref.normalize();
      // любая точка окружности ставит кончик в цель: без опоры решение уплывает по ней и клинок раскачивается.
      // Медленный доворот к естественному положению (не быстрее natRate) гасит дрейф, не ломая непрерывность взмаха.
      if (prevOk && nat.lengthSq() > 1e-8) {
        nat.normalize();
        const ang = Math.acos(clamp(pref.dot(nat), -1, 1));
        if (ang > 1e-4) {
          const step = Math.min(ang, MANUAL.natRate * dt) / ang;
          pref.lerp(nat, step).normalize();
        }
      }
      outH.copy(C).addScaledVector(pref, rho);
    }
    outD.subVectors(T, outH);
    if (outD.lengthSq() < 1e-8) outD.copy(dir);
    outD.normalize();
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
   * Цель, бывшая в пределах руки, не остаётся за ними, когда корпус сдвинулся (цель хранится в его осях):
   * она возвращается на предел по линии от плеча. Цель вне оболочки после привязки (оружие на плече,
   * клинок у корпуса) не трогается, пока шаги пальца не вернут её внутрь.
   */
  private containTip(T: Vector3, S: Vector3, L: number): void {
    const [rMin, rMax] = this.reachShell(L);
    const D = _v5.subVectors(T, S);
    const d = D.length();
    if (d >= rMin - 1e-3 && d <= rMax + 1e-3) {
      this.tipInShell = true;
      return;
    }
    if (!this.tipInShell || d < 1e-4) return;
    T.copy(S).addScaledVector(D, clamp(d, rMin, rMax) / d);
    this.clampTipSoft(T, S, L, T);
    this.setTipTargetWorld(T);
  }

  /** Привязать цель кончика к фактическому концу оружия (касание площадки, упор, отбив); остаток хода сброшен. */
  private anchorTip(item: Item): void {
    this.tipInShell = false;
    // фактическая поза как есть: если она вне области, первые шаги лишь не уводят дальше
    const T = this.ctrlWorld(item, _v9);
    this.setTipTargetWorld(T);
    this.farSince = -1;
    this.prevErr = -1;
  }

  /** Вес оружия в ручном ведении. */
  private manualWeapon(item: Item): ManualWeapon {
    const k = item.profile.kind;
    return k === 'short_sword' || k === 'hammer' ? MANUAL_WEAPON[k] : MANUAL_WEAPON.long_sword;
  }

  /**
   * Палец сейчас намеренно ведёт оружие вне сильной дуги (медленная проводка кромкой): номер текущего хода, иначе −1.
   * Неподвижный палец, дрожание, ходьба и поворот камеры (цель хранится в осях корпуса) хода не дают.
   */
  weakStrokeNow(t: number): number {
    if (!this.manualEnabled || this.wState !== 'guard' || !this.f.intent.aimActive) return -1;
    if (t - this.weakMoveAt > MANUAL.weakGap || this.weakTravel < MANUAL.weakTravel) return -1;
    return this.weakStroke;
  }

  /**
   * Удар встретил щит или оружие: недостижимая часть хода сброшена, цель — у фактического конца, дуга окончена.
   * Следующий ход пальца прочь от упора действует сразу.
   */
  onWeaponBlocked(t: number): void {
    if (!this.manualEnabled || this.wState !== 'guard') return;
    this.manualAnchor = true;
    this.blockedAt = t;
    this.inEpisode = false;
    this.manualCut = false;
  }

  /**
   * Ручное ведение: ход пальца по площадке двигает цель рабочего конца оружия в экранных осях камеры —
   * вправо по экрану при любом развороте бойца, вверх — поднять. Медленный ход прицеливает, быстрый бьёт.
   * Палец стоит — цель стоит; разворот хода действует сразу; оружие догоняет цель с ограниченной инерцией
   * своего веса. Кисть и локоть подстраиваются в пределах досягаемости, сервопривод предмета сохраняет вес
   * и отскок. Недостижимая часть хода (пол, предел руки, корпус, щит) не копится.
   */
  private updateManual(dt: number, t: number, out: number): void {
    const f = this.f;
    const it = f.intent;
    const hand = f.caps.weaponHand!;
    const item = f.hands[hand]!;
    const L = this.tipLen(item);
    const S = f.rag.jointWorld(ARM_CHAIN[hand][0], _v8);
    const tipA = this.ctrlWorld(item, _v19);
    const g = this.goals[hand];
    this.updateScreen();
    // новое касание площадки или отмена касания: цель — фактический рабочий конец, ориентация — фактическая
    if (it.aimSeq !== this.aimSeqSeen) {
      this.aimSeqSeen = it.aimSeq;
      this.manualAnchor = true;
      this.weakTravel = 0;
      this.weakStroke++;
    }
    if (this.manualAnchor) {
      this.anchorTip(item);
      this.edgeDir.set(0, 0, 1).applyQuaternion(item.cache.rot);
      this.blendFromPos.copy(g.pos);
      this.blendFromRot.copy(g.rot);
      this.blendT = g.set ? 0 : MANUAL.engageBlend;
      this.manualAnchor = false;
    }
    this.manualMoved = false;
    this.manualCmd = 0;
    this.depthAssist = 0;
    this.dropped = 0;
    const T = this.tipTargetWorld(_v9);
    // корпус сдвинулся, а цель хранится в его осях: цель, бывшая в пределах руки, остаётся на её пределе —
    // первый ход прочь от упора сразу двигает оружие, без мёртвого хода
    this.containTip(T, S, L);
    // упор или отбив: цель далеко, а кончик к ней не идёт — цель к тому месту, куда клинок ушёл
    const err = T.distanceTo(tipA);
    const closing = this.prevErr >= 0 ? (this.prevErr - err) / Math.max(dt, 1e-4) : 0;
    if (err > MANUAL.stallDist && closing < MANUAL.stallClosing) {
      if (this.farSince < 0) this.farSince = t;
      else if (t - this.farSince > MANUAL.stallTime) {
        this.anchorTip(item);
        this.tipTargetWorld(T);
      }
    } else this.farSince = -1;
    const cp = Math.cos(MANUAL.camPitch);
    const R = this.scrR;
    const W = this.manualWeapon(item);
    const fastK = smoothstep(MANUAL.aimSlowSpeed, MANUAL.aimFastSpeed, this.handSpeed);
    // ход пальца за тик → экранный ход цели (м): одинаковый угол дуги у любого оружия, медленный палец точнее
    let cx = 0, cy = 0;
    if (it.aimDX !== 0 || it.aimDY !== 0) {
      const gk = MANUAL.gainAng * (L + f.sk.armLen) * W.gain * lerp(MANUAL.gainSlow, 1, fastK);
      cx = it.aimDX * gk;
      cy = it.aimDY * gk;
    }
    // клавиши I/J/K/L и старые записи: скорость цели по наклону
    const m = it.aimActive ? Math.min(1, Math.hypot(it.aimX, it.aimY)) : 0;
    if (m > 0.02) {
      const speed = (MANUAL.tipSlow * m + MANUAL.tipFast * m * m * m) * this.manualAgility();
      cx += (it.aimX / m) * speed * dt;
      cy += (it.aimY / m) * speed * dt;
    }
    const cl = Math.hypot(cx, cy);
    if (cl > 1e-7) {
      const ux = cx / cl, uy = cy / cl;
      // разворот хода: цель опережала кончик против нового хода — опережение снято, цель идёт в новую сторону сразу.
      // Только на развороте (новый ход против прежнего): в продолжающемся ходе забегание кончика по экрану (клинок
      // качнулся к камере по дуге вокруг кисти) не подтягивает цель — иначе цель гонится за кончиком до пола
      const es = this.scrStep(tipA, _v14.subVectors(T, tipA), _s3);
      const ea = es.x * ux + es.y * uy;
      const reversing = this.cmdScreen.lengthSq() > 0.5 && this.cmdScreen.x * ux + this.cmdScreen.y * uy < 0;
      if (ea < 0 && reversing) {
        T.x -= R.x * ea * ux;
        T.z -= R.z * ea * ux;
        T.y -= (ea * uy) / cp;
      }
      // цель идёт за пальцем короткими подшагами; упор в предел (пол, рука, корпус) — остаток хода сброшен
      const n = Math.max(1, Math.ceil(cl / MANUAL.stepMax));
      const sx = cx / n, sy = cy / n, a = cl / n;
      const N = _v11;
      let done = 0;
      for (let k = 0; k < n; k++) {
        this.stepTip(T, S, L, sx, sy, N);
        const st = _v14.subVectors(N, T);
        const ss = this.scrStep(T, st, _s3);
        const along = ss.x * ux + ss.y * uy;
        const scr = Math.hypot(ss.x, ss.y);
        // причина отказа шага (для стендов): упор в предел, уход от команды
        this.blockWhy = along <= a * 0.1 ? 'short' : along < scr * MANUAL.alongMin ? 'dir' : '';
        if (this.blockWhy !== '') break;
        T.copy(N);
        done += along;
        if (st.lengthSq() > 1e-10) this.cmdDir.copy(st).normalize();
        this.cmdScreen.set(ux, uy);
        this.manualMoved = true;
        if (along < a * 0.6) break;
      }
      this.dropped = Math.max(0, cl - done);
      this.manualCmd = done / Math.max(dt, 1e-4);
      this.setTipTargetWorld(T);
      // намеренный ход: пауза или разворот начинают новый ход, путь цели копится только при принятом сдвиге
      if (this.manualMoved) {
        if (t - this.weakMoveAt > MANUAL.weakGap || reversing) {
          this.weakStroke++;
          this.weakTravel = 0;
        }
        this.weakTravel += done;
        this.weakMoveAt = t;
      }
    }
    // подводка глубины во время удара пальцем: к ближайшему сопернику в досягаемости
    if (this.manualMoved && it.aimActive && fastK > 0.3 && t - this.blockedAt > MANUAL.blockHold) {
      this.assistDepth(T, S, L, dt, fastK);
    }
    // хват и направление клинка; рабочая точка молота сдвинута от оси вдоль кромки — учитываем сдвиг
    const H = _v12;
    const d = _v13;
    const off = this.ctrlLocal(item, _v18).z;
    const Taxis = _v17.copy(T).addScaledVector(this.edgeDir, -off);
    this.solveTipIK(Taxis, S, L, H, d, dt);
    // кончик ведёт кисть: при фактической (отстающей) ориентации оружия кисть ставится так, чтобы
    // рабочий конец был в цели; нужную ориентацию сервопривод догоняет с весом оружия
    const dA = _v20.set(0, 1, 0).applyQuaternion(item.cache.rot);
    const eA = _v21.set(0, 0, 1).applyQuaternion(item.cache.rot);
    // кисть ведёт рабочий конец к цели не дальше опережения кисти: далёкую цель доворачивает сервопривод
    const Tn = _v22.subVectors(T, tipA);
    const tl = Tn.length();
    if (tl > W.handLead) Tn.multiplyScalar(W.handLead / tl);
    const Ha = Tn.add(tipA).addScaledVector(dA, -L).addScaledVector(eA, -off);
    const hv = _v23.subVectors(Ha, S);
    const hl = hv.length();
    const hMax = f.sk.armLen * MANUAL.handMaxK;
    if (hl > hMax) Ha.copy(S).addScaledVector(hv, hMax / hl);
    else if (hl < MANUAL.handMin && hl > 1e-4) Ha.copy(S).addScaledVector(hv, MANUAL.handMin / hl);
    H.lerp(Ha, MANUAL.tipLeadsHand);
    // кромка ведёт движение: ход поперёк клинка, знак ближе к прежнему (клинок не перекручивается)
    const e = this.edgeDir;
    if (this.manualMoved) {
      const want = _v14.copy(this.cmdDir).addScaledVector(d, -this.cmdDir.dot(d));
      if (want.lengthSq() > 1e-6) {
        want.normalize();
        if (want.dot(e) < 0) want.negate();
        e.lerp(want, 1 - Math.exp(-MANUAL.edgeRate * dt));
      }
    }
    e.addScaledVector(d, -e.dot(d));
    if (e.lengthSq() < 1e-8) e.set(0, 1, 0).addScaledVector(d, -d.y);
    if (e.lengthSq() < 1e-8) e.set(1, 0, 0).addScaledVector(d, -d.x);
    e.normalize();
    const n = _v15.crossVectors(d, e).normalize();
    quatFromBasis(n, d, e, _qw);
    this.mGoalPos.copy(H);
    this.mGoalRot.copy(_qw).multiply(GRIP_FRAME_INV);
    // захват площадки из шаблонной стойки: короткое смешение целей кисти без рывка
    if (this.blendT < MANUAL.engageBlend) {
      this.blendT += dt;
      const k = clamp(this.blendT / MANUAL.engageBlend, 0, 1);
      this.mGoalPos.lerpVectors(this.blendFromPos, H, k);
      this.mGoalRot.copy(this.blendFromRot).slerp(_q3.copy(_qw).multiply(GRIP_FRAME_INV), k);
    }
    this.manualGoal = true;
    this.prevErr = T.distanceTo(tipA);
    // шаблонная поза следует за ручной — переход в отбив и удары без скачка
    this.goalToPose(H, d, n, this.cur);
    copyPose(this.to, this.cur);
    // корпус догоняет руку: поворот к стороне кончика, наклон и присед к низкой цели
    const yaw = this.frameYaw();
    const chest = f.rag.seg.chest.cache.pos;
    const hx = T.x - chest.x, hz = T.z - chest.z;
    const phi = Math.atan2(hx * Math.cos(yaw) - hz * Math.sin(yaw), hx * Math.sin(yaw) + hz * Math.cos(yaw));
    f.motor.twist = lerp(f.motor.twist, clamp(-phi * 0.27, -0.45, 0.45), 1 - Math.exp(-8 * dt));
    this.leanExtra = clamp((1.0 - T.y) * 0.15, 0, 0.15);
    if (T.y < 0.8) this.crouchWant = clamp((0.8 - T.y) * 0.35, 0, 0.28);
    void out;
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
    const N = _v25.copy(T).addScaledVector(V, step);
    this.clampTipSoft(N, S, L, T);
    T.copy(N);
    this.setTipTargetWorld(T);
    this.depthAssist = step;
  }

  /**
   * Эпизод режущего движения: быстрый ход пальца, двигающий цель, и разгон рабочей точки вдоль команды.
   * Скорость — собственная: перенос и поворот корпуса (курс) вычтены, проекция — на экранные оси хода пальца.
   * Дуга начинается, только когда рабочая точка на экране действительно пошла по направлению взмаха:
   * проседание у предела руки, ход в глубину, поворот корпуса и камеры, повторное касание и дрожание пальца
   * дуги не дают. Разворот хода — новая дуга после нового разгона, в том числе при смене курса на ходу.
   */
  private updateEpisode(t: number, dt: number, item: Item): void {
    const f = this.f;
    const guard = this.wState === 'guard' && this.manualEnabled;
    // удар — быстрый ход пальца, двигающий цель; доводка живёт короткое окно после него
    const fastNow = guard && f.intent.aimActive && this.manualMoved && this.handSpeed >= MANUAL.strikeHand;
    if (fastNow) this.lastFastAt = t;
    const intent = guard && t - this.lastFastAt <= MANUAL.intentWindow && t - this.blockedAt > MANUAL.blockHold;
    const onFeet = f.motor.mode === 'stand';
    // рабочая точка: конец клинка, у молота — центр головки (та же точка, что ведёт палец)
    const P = this.ctrlWorld(item, _v26);
    const yaw = this.frameYaw();
    let sp = 0, along = 0, across = 0;
    if (t - this.prevEpisodeT > dt * 1.5 + 1e-6 || this.prevEpisodeItem !== item.id) this.prevLocalTipOk = false;
    this.prevEpisodeT = t;
    this.prevEpisodeItem = item.id;
    if (this.prevLocalTipOk) {
      // где была бы точка, если бы её нёс только корпус: перенос начала осей и поворот курса вокруг него
      const dyaw = wrapAngle(yaw - this.prevFrameYaw);
      const c = Math.cos(dyaw), s = Math.sin(dyaw);
      const rx = this.prevLocalTip.x - this.prevOrigin.x, rz = this.prevLocalTip.z - this.prevOrigin.z;
      const ex = this.frameOrigin.x + rx * c + rz * s, ez = this.frameOrigin.z - rx * s + rz * c;
      const inv = 1 / Math.max(dt, 1e-4);
      const vx = (P.x - ex) * inv, vy = (P.y - this.prevLocalTip.y) * inv, vz = (P.z - ez) * inv;
      sp = Math.hypot(vx, vy, vz);
      // экранная скорость в осях хода пальца (в перспективе кадра)
      this.updateScreen();
      const sv = this.scrStep(P, _v8b.set(vx, vy, vz), _s3);
      const u = this.strokeDir.lengthSq() > 0.5 ? this.strokeDir : this.cmdScreen;
      along = sv.x * u.x + sv.y * u.y;
      across = Math.abs(sv.y * u.x - sv.x * u.y);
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
    if (settledSlow || turned) {
      this.episodeArmed = true;
      this.inEpisode = false;
    }
    const scr = Math.hypot(along, across);
    const realStroke = along > MANUAL.arcSpeed * ag && along >= MANUAL.arcAlong * scr && this.strokeAlong >= MANUAL.arcTravel;
    if (!intent || !onFeet) this.inEpisode = false;
    else if (this.episodeArmed && realStroke) {
      this.episodeArmed = false;
      this.inEpisode = true;
      this.episodeDir.copy(this.strokeDir.lengthSq() > 0.5 ? this.strokeDir : this.cmdScreen);
      this.arcsStarted++;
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
    _n.set(Math.cos(p.yaw), 0, -Math.sin(p.yaw)).applyQuaternion(R).multiplyScalar(1 - p.horiz);
    _n.addScaledVector(_UP, p.horiz);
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

  /** Вторая рука: щит, баланс на одной ноге, кулачная стойка. */
  private updateOffHands(dt: number, t: number): void {
    const f = this.f;
    for (const h of ['L', 'R'] as LimbSide[]) {
      const g = this.goals[h];
      if (g.set || !f.armOk(h)) continue;
      const item = f.hands[h];
      const s = sideSign(h);
      const yaw = this.frameYaw();
      const R = quatFromYaw(yaw, _q1);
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
        p = mk(s * 0.17, 1.28, 0.24);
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
      // предмет ведёт кисть своим сервоприводом: рука лишь следует за фактическим хватом
      const led = !!f.hands[h] && rag.extraDriven[hd];
      const handC = rag.seg[hd].cache;
      const goalPos = led ? handC.pos : g.pos;
      const goalRot = led ? handC.rot : g.rot;
      // цель запястья = центр кисти + смещение вдоль +Y кисти
      const wrist = _v2.set(0, sk.handOffset, 0).applyQuaternion(goalRot).add(goalPos);
      // полюс локтя: наружу-вниз-назад; при поднятой кисти — наружу-вперёд
      const high = clamp((wrist.y - shoulder.y) / 0.4, 0, 1);
      const pole = _v3
        .set(s * lerp(0.75, 0.85, high), lerp(-0.6, 0.15, high), lerp(-0.3, 0.35, high))
        .applyQuaternion(R);
      solveTwoBone(shoulder, wrist, sk.upperArmLen, sk.foreArmLen, pole, -1, _ik);
      rag.seg[ua].relTarget.copy(chestInv).multiply(_ik.upper);
      const uInv = new Quaternion().copy(_ik.upper).invert();
      rag.seg[fa].relTarget.copy(uInv).multiply(_ik.lower);
      const lInv = new Quaternion().copy(_ik.lower).invert();
      rag.seg[hd].relTarget.copy(lInv).multiply(goalRot);
      const item = f.hands[h];
      // при предмете в кисти дугу ведёт сервопривод предмета, мышцы руки лишь формируют позу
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
    _d.set(0, -1, 0);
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
