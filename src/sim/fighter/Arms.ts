import { Quaternion, Vector3 } from 'three';
import { STRIKE_HEIGHTS } from '../constants';
import { clamp, easeInOut, lerp, quatFromBasis, quatFromYaw, smoothstep, wrapAngle, yawOf } from '../math';
import { ARM_CHAIN, LEG_CHAIN, LimbSide, otherSide, sideSign } from '../body/skeleton';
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
const _v4 = new Vector3();
const _d = new Vector3();
const _n = new Vector3();
const _e = new Vector3();
const _q1 = new Quaternion();
const _q2 = new Quaternion();
const _qw = new Quaternion();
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

/** Параметры ручного ведения правым стиком. */
export const MANUAL = {
  /** Скорость управляющей точки: линейная часть (точное подведение кромки) и кубическая (разгон дуги), ед/с. */
  slow: 1.5,
  fast: 8.0,
  /** Предел опережения цели над фактическим клинком, рад: базовый и добавка при полном наклоне. */
  lead: 0.7,
  leadFull: 0.8,
  /** Эталон предельной угловой скорости (длинный меч) и нижняя граница ловкости. */
  refAngVel: 11,
  minAgility: 0.5,
  /** Режущий эпизод: начинается разгоном конца выше arcSpeed (м/с) после спада ниже rearmSpeed. */
  arcSpeed: 3.0,
  rearmSpeed: 1.8,
  /** После захвата стика или возврата в стойку эпизод не начинается это время, с. */
  engageDelay: 0.25,
  /** Разворот корпуса быстрее этого (рад/с) — смена курса, а не замах. */
  turnRate: 1.6,
  /** Наименьшая скорость команды (ед/с), с которой разгон считается режущим эпизодом. */
  arcCmd: 1.0,
};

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
  manualU = 0;
  manualV = 0.55;
  manualEnabled = false;
  private manualAnchor = true;
  /** Плоскость кромки: 0 — вертикальная дуга, 1 — горизонтальная. */
  manualHoriz = 0;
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
  private prevFrameYaw = 0;
  private turnUntil = -10;
  /** Момент захвата стика (или возврата в стойку): первое время эпизод не начинается. */
  private manualEngagedAt = -10;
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
    const hand = f.rag.seg[ARM_CHAIN[h][2]].cache;
    const rot = g.rot.clone().multiply(GRIP_FRAME);
    it.body.setRotation(rot, true);
    it.body.setTranslation(hand.pos, true);
    it.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    it.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    it.cache.read();
    it.cache.markStep();
    // хват из текущего положения с плавным выравниванием к штатному (0.3 с)
    it.attach(hand.body, hand.rot, hand.pos, it.holder!, false);
    it.updateTip();
    it.prevTip.copy(it.tip);
    copyPose(this.cur, this.guardPose(this.outSign()));
  }

  /** Знак «наружу» для оружейной руки. */
  private outSign(): number {
    const h = this.f.caps.weaponHand ?? this.f.dominant;
    return sideSign(h);
  }

  // ---------- позы ----------
  guardPose(out: number): WPose {
    const p = this.f.weaponProfile();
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
    const caps = f.caps;
    // Подбор предмета.
    if (this.reachItem) this.updateReach(dt, t);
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
    if (it.aimActive && !this.manualEnabled) {
      this.manualEnabled = true;
      this.manualAnchor = true;
    }
    if (it.aimActive && Math.hypot(it.aimX, it.aimY) >= 0.15) this.lastAimAt = t;
    // эпизод ручной дуги: управляемый разгон после спада скорости
    this.updateEpisode(t, dt, f.hands[f.caps.weaponHand!]!);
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
      const wide = dir === 'left' || dir === 'right' || dir === 'low';
      this.setW('prep', prof.prepTime * (crawling ? 0.7 : wide ? 1.35 : 1));
      copyPose(this.to, crawling ? this.crawlReadyPose(out) : this.prepPose(this.attackDir, out));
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
        if (this.manualEnabled && !crawling) {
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
        if (k >= 1) this.wState = 'guard';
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
    if (item) item.activeArc = this.wState === 'strike' || this.wState === 'side' || this.manualCut;
    const g = this.goals[hand];
    this.poseToGoal(this.cur, hand, g);
    g.strength = strength;
    g.set = true;
  }

  /**
   * Поза ручного управления: u ведёт клинок поперёк корпуса, v — по высоте.
   * Кисть смещается вместе с клинком; плоскость кромки следует за направлением ведения.
   */
  manualPose(u: number, v: number, out: number, o: WPose = _pose): WPose {
    const hammer = this.f.weaponProfile()?.kind === 'hammer';
    const vHi = hammer ? 1.1 : 1.38;
    o.lat = out * 0.12 + u * 0.26;
    o.up = v >= 0 ? 1.25 + v * (hammer ? 0.3 : 0.42) : 1.25 + v * 0.5;
    o.fwd = 0.36 + 0.14 * (1 - Math.abs(v)) - Math.abs(u) * 0.06;
    o.yaw = u * 1.3;
    o.pitch = v >= 0 ? 0.12 + v * vHi : 0.12 + v * 0.55;
    o.horiz = this.manualHoriz;
    return o;
  }

  /** Ловкость ручного ведения по весу оружия: длинный меч — 1, молот медленнее, короткий меч быстрее. */
  manualAgility(): number {
    const p = this.f.weaponProfile();
    if (!p) return 1;
    return clamp(Math.sqrt(p.maxAngVel / MANUAL.refAngVel), MANUAL.minAgility, 1.15);
  }

  /** Направление клинка для позы (мир). */
  private poseBladeDir(p: WPose, out: Vector3): Vector3 {
    const R = quatFromYaw(this.frameYaw(), _q2);
    const cp = Math.cos(p.pitch);
    return out.set(Math.sin(p.yaw) * cp, Math.sin(p.pitch), Math.cos(p.yaw) * cp).applyQuaternion(R).normalize();
  }

  /** Перенести управляющую точку к фактическому положению клинка (после отскока, отбива, упора). */
  private anchorManual(out: number): void {
    const f = this.f;
    const it = f.hands[f.caps.weaponHand!];
    if (!it) return;
    const actual = _v3.set(0, 1, 0).applyQuaternion(it.cache.rot);
    let best = -2, bu = this.manualU, bv = this.manualV;
    const tmp = mk();
    for (let i = 0; i <= 12; i++) {
      for (let j = 0; j <= 12; j++) {
        const u = -1 + i / 6, v = -1 + j / 6;
        const d = this.poseBladeDir(this.manualPose(u, v, out, tmp), _e).dot(actual);
        if (d > best) {
          best = d;
          bu = u;
          bv = v;
        }
      }
    }
    this.manualU = bu;
    this.manualV = bv;
  }

  /** Ручное ведение: наклон стика — скорость движения управляющей точки; в центре поза держится. */
  private updateManual(dt: number, t: number, out: number): void {
    const f = this.f;
    const it = f.intent;
    const item = f.hands[f.caps.weaponHand!]!;
    if (this.manualAnchor) {
      this.anchorManual(out);
      this.manualAnchor = false;
      this.manualEngagedAt = t;
    }
    this.manualMoved = false;
    const actual = _v3.set(0, 1, 0).applyQuaternion(item.cache.rot);
    const errNow = Math.acos(clamp(this.poseBladeDir(this.manualPose(this.manualU, this.manualV, out), _e).dot(actual), -1, 1));
    // клинок отлетел или упёрся: команда ведёт его от доступного положения
    if (errNow > 1.35) this.anchorManual(out);
    const m = it.aimActive ? Math.min(1, Math.hypot(it.aimX, it.aimY)) : 0;
    if (m > 0.02) {
      // малый наклон — подвести кромку, большой — разогнать дугу
      // вес оружия: тяжёлое медленнее разгоняется и сильнее отстаёт от команды
      const agility = this.manualAgility();
      const speed = (MANUAL.slow * m + MANUAL.fast * m * m * m) * agility;
      const du = (-it.aimX / Math.max(m, 1e-3)) * speed * dt;
      const dv = (it.aimY / Math.max(m, 1e-3)) * speed * dt;
      const nu = clamp(this.manualU + du, -1, 1);
      const nv = clamp(this.manualV + dv, -1, 1);
      const errNew = Math.acos(clamp(this.poseBladeDir(this.manualPose(nu, nv, out), _e).dot(actual), -1, 1));
      // ограничение расхождения цели с фактической позой (упор в предел, пол, препятствие);
      // при полном наклоне цель может опережать клинок сильнее — так разгоняется дуга
      if (errNew <= (MANUAL.lead + MANUAL.leadFull * m * m) * agility || errNew < errNow) {
        this.manualMoved = Math.abs(nu - this.manualU) + Math.abs(nv - this.manualV) > 1e-5;
        this.manualU = nu;
        this.manualV = nv;
      }
      const ax = Math.abs(du), ay = Math.abs(dv);
      if (ax + ay > 1e-5) this.manualHoriz += ((ax > ay * 1.2 ? 1 : ay > ax * 1.2 ? 0 : this.manualHoriz) - this.manualHoriz) * (1 - Math.exp(-8 * dt));
    }
    copyPose(this.to, this.manualPose(this.manualU, this.manualV, out));
    // цель ведёт клинок; без команды остаточная инерция гасится сервоприводом
    lerpPose(this.cur, this.cur, this.to, 1 - Math.exp(-30 * dt));
    // плечо и корпус догоняют руку (ранний видимый отклик)
    f.motor.twist = lerp(f.motor.twist, -this.manualU * 0.35, 1 - Math.exp(-8 * dt));
    this.leanExtra = Math.max(0, -this.manualV) * 0.12;
    if (this.manualV < -0.4) this.crouchWant = (-this.manualV - 0.4) * 0.3;
    void t;
  }

  /** Эпизод режущего движения: разгон под управлением после спада скорости кромки. */
  private updateEpisode(t: number, dt: number, item: Item): void {
    const f = this.f;
    const it = f.intent;
    const m = it.aimActive ? Math.hypot(it.aimX, it.aimY) : 0;
    // продолжать эпизод можно ~0.15 с после отпускания стика; начать новый — только при наклоне стика,
    // который действительно ведёт точку управления, и не раньше чем через 0.25 с после захвата стика
    const controlled = t - this.lastAimAt < 0.15 && this.wState === 'guard' && this.manualEnabled;
    const settled = t - this.manualEngagedAt > MANUAL.engageDelay;
    // скорость команды отделяет подведение кромки (малый наклон) от разгона дуги
    const cmd = (MANUAL.slow * m + MANUAL.fast * m * m * m) * this.manualAgility();
    const driving = cmd >= MANUAL.arcCmd && this.manualMoved && settled && this.wState === 'guard' && this.manualEnabled;
    const onFeet = f.motor.mode === 'stand';
    // скорость конца относительно корпуса: ходьба и поворот бойца замахом не считаются
    const yaw = this.frameYaw();
    _v4.subVectors(item.tip, this.frameOrigin).applyQuaternion(quatFromYaw(yaw, _q2).invert());
    const sp = this.prevLocalTipOk ? _v4.distanceTo(this.prevLocalTip) / Math.max(dt, 1e-4) : 0;
    let dy = yaw - this.prevFrameYaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    const yawRate = this.prevLocalTipOk ? Math.abs(dy) / Math.max(dt, 1e-4) : 0;
    this.prevFrameYaw = yaw;
    this.prevLocalTip.copy(_v4);
    this.prevLocalTipOk = true;
    this.localTipSpeed = sp;
    // быстрый разворот корпуса (смена курса) несёт клинок за собой — это не управляемый разгон
    if (yawRate > MANUAL.turnRate) this.turnUntil = t + 0.15;
    const turning = t < this.turnUntil;
    if (sp < MANUAL.rearmSpeed) {
      this.episodeArmed = true;
      if (this.inEpisode) this.inEpisode = false;
    }
    if (!controlled || !onFeet) this.inEpisode = false;
    else if (this.episodeArmed && driving && !turning && sp > MANUAL.arcSpeed) {
      this.episodeArmed = false;
      this.inEpisode = true;
      this.arcsStarted++;
      f.sim.newArc(f);
    }
    this.manualCut = this.inEpisode;
  }

  /** Перевод позы оружия в цель кисти (мировые позиция и ориентация). */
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
