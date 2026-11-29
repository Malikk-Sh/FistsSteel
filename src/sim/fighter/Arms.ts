import { Quaternion, Vector3 } from 'three';
import { STRIKE_HEIGHTS } from '../constants';
import { clamp, easeInOut, lerp, quatFromBasis, quatFromYaw, smoothstep, yawOf } from '../math';
import { ARM_CHAIN, LEG_CHAIN, LimbSide, otherSide, sideSign } from '../body/skeleton';
import { makeTwoBoneResult, solveTwoBone } from '../body/ik';
import { GRIP_FRAME_INV, Item } from '../items/Item';
import type { GestureEvents } from './Intent';
import type { Fighter } from './Fighter';

export type WState = 'guard' | 'raise' | 'strike' | 'ready' | 'side' | 'recover' | 'parried';
export type FState = 'guard' | 'prep' | 'active' | 'recover';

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

const _v1 = new Vector3();
const _v2 = new Vector3();
const _v3 = new Vector3();
const _d = new Vector3();
const _n = new Vector3();
const _e = new Vector3();
const _q1 = new Quaternion();
const _q2 = new Quaternion();
const _qw = new Quaternion();
const _qFist = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.PI / 2);
const _UP = new Vector3(0, 1, 0);
const _ik = makeTwoBoneResult();

export interface HandGoal {
  pos: Vector3;
  rot: Quaternion;
  strength: number;
  set: boolean;
}

export class Arms {
  readonly f: Fighter;
  wState: WState = 'guard';
  wT = 0;
  wDur = 0.25;
  readonly from = mk();
  readonly to = mk();
  readonly cur = mk();
  sideSign = 1;
  releaseAt = -10;
  parryOpen = -10;
  parryClose = -10;
  lastWindowAt = -10;
  recoverUntil = 0;
  /** Время начала текущего удара (для ИИ: видимая подготовка). */
  strikeStartedAt = -10;
  swingsStarted = 0;
  // кулаки
  fState: FState = 'guard';
  fT = 0;
  fHand: LimbSide = 'R';
  fNextAt = 0;
  fArcSeq = 0;
  fActiveHand: LimbSide | null = null;
  primed = true;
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
  }

  /** Знак «наружу» для оружейной руки. */
  private outSign(): number {
    const h = this.f.caps.weaponHand ?? this.f.dominant;
    return sideSign(h);
  }

  heightValue(): number {
    return STRIKE_HEIGHTS[this.f.intent.height];
  }

  guardPose(out: number): WPose {
    const p = this.f.weaponProfile();
    // молот лежит на плече: головка за плечом, рукоять у груди
    if (p && p.kind === 'hammer') return mk(out * 0.12, 1.32, 0.22, out * 0.25, 2.15, 0);
    return mk(out * 0.15, 1.8, 0.1, out * -0.05, 1.72, 0);
  }
  readyPose(out: number): WPose {
    const p = this.f.weaponProfile();
    if (p && p.kind === 'hammer') return mk(out * 0.3, 1.0, 0.24, out * 0.45, 0.45, 0.3);
    return mk(out * 0.33, 1.08, 0.3, out * 0.5, 0.28, 0.35);
  }
  strikeEndPose(out: number): WPose {
    const h = this.heightValue();
    return mk(out * 0.1, h + 0.02, 0.5, out * -0.06, -0.12, 0);
  }
  sidePose(sign: number): WPose {
    const h = this.heightValue();
    return mk(sign * 0.38, h + 0.05, 0.28, sign * 1.3, -0.03, 1);
  }

  isAttacking(): boolean {
    return this.wState === 'strike' || this.wState === 'side' || this.fState === 'active' || this.kState === 'active';
  }
  isPreparing(): boolean {
    return this.fState === 'prep' || this.kState === 'prep' || (this.wState === 'strike' && this.wT < this.wDur * 0.3);
  }
  allowSoftAim(): boolean {
    return this.wState !== 'strike' && this.wState !== 'side';
  }
  parryActive(t: number): boolean {
    return t >= this.parryOpen && t <= this.parryClose;
  }

  /** Сброс при смене тела/экипировки (прерывание невозможного действия). */
  interrupt(): void {
    if (this.wState === 'strike' || this.wState === 'side') this.setW('recover', 0.2);
    this.fState = 'guard';
    this.fActiveHand = null;
    this.kState = 'guard';
    this.kActiveLeg = null;
    this.reachItem = null;
  }

  private setW(s: WState, dur: number): void {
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

  onParried(t: number): void {
    this.setW('parried', 0.28);
    this.recoverUntil = t + 0.28;
  }

  update(dt: number, t: number, ev: GestureEvents): void {
    const f = this.f;
    this.updateFrame(dt);
    this.goals.L.set = false;
    this.goals.R.set = false;
    this.slowFactor = 1;
    this.leanExtra = 0;
    this.chestLean = 0;
    this.fActiveHand = null;
    this.kActiveLeg = null;
    const mode = f.motor.mode;
    // толчок ногой из низкой позиции с опорой корпусом (нет рук, одна нога)
    if (f.status === 'active' && mode === 'fallen' && f.caps.kick === 'low') {
      this.updateKick(dt, t, ev);
      return;
    }
    if (f.status !== 'active' || mode === 'fallen' || mode === 'getup' || mode === 'down') {
      this.limpArms(mode === 'getup' ? 0.45 : f.status === 'active' ? 0.35 : 0.12);
      if (mode === 'getup' || mode === 'fallen') {
        // оружие остаётся в руке, атака сбрасывается
        if (this.wState === 'strike' || this.wState === 'side') this.setW('guard', 0.3);
      }
      return;
    }
    const caps = f.caps;
    // Подбор предмета.
    if (this.reachItem) {
      this.updateReach(dt, t);
    }
    if (caps.weaponHand) {
      this.updateWeapon(dt, t, ev);
    } else {
      // безоружный: кулаки или ноги
      if (this.wState !== 'guard') this.setW('guard', 0.2);
      if (caps.fistHands.length > 0) this.updateFists(dt, t, ev);
      else if (caps.kick !== 'none') this.updateKick(dt, t, ev);
    }
    this.updateOffHands(dt, t);
    this.applyGoals();
  }

  private updateWeapon(dt: number, t: number, ev: GestureEvents): void {
    const f = this.f;
    const prof = f.weaponProfile()!;
    const out = this.outSign();
    const crawling = f.motor.mode === 'crawl';
    // События жестов.
    if (ev.release) {
      this.releaseAt = t;
      if (prof.parry && ev.releasedMoveTime >= 0.09 && t - this.lastWindowAt >= 0.35) {
        this.parryOpen = t + prof.parry[0];
        this.parryClose = t + prof.parry[1];
        this.lastWindowAt = t;
      }
      if (this.wState !== 'parried') this.setW('raise', prof.raiseTime);
    }
    const calm = f.intent.calm;
    if (calm && ev.moveStart && (this.wState === 'guard' || this.wState === 'raise')) {
      // спокойный подход без удара: клинок опускается в готовность
      this.setW('recover', 0.35);
    } else if (ev.moveStart && (this.wState === 'guard' || this.wState === 'raise') && t >= this.recoverUntil) {
      this.setW('strike', prof.strikeTime * (crawling ? 0.7 : 1));
      copyPose(this.to, crawling ? this.crawlStrikePose(out) : this.strikeEndPose(out));
      this.strikeStartedAt = t;
      this.swingsStarted++;
      f.sim.newArc(f);
    } else if (ev.turn !== 0 && f.motor.mode === 'stand' && t >= this.recoverUntil &&
      (this.wState === 'ready' || (this.wState === 'strike' && this.wT > this.wDur * 0.6) || this.wState === 'recover')) {
      this.sideSign = ev.turn;
      this.setW('side', prof.sideTime);
      copyPose(this.to, this.sidePose(this.sideSign));
      this.strikeStartedAt = t;
      this.swingsStarted++;
      f.sim.newArc(f);
    }
    this.wT += dt;
    const k = clamp(this.wT / this.wDur, 0, 1);
    switch (this.wState) {
      case 'guard':
        copyPose(this.to, crawling ? this.crawlReadyPose(out) : this.guardPose(out));
        lerpPose(this.cur, this.cur, this.to, 1 - Math.exp(-10 * dt));
        break;
      case 'raise':
        copyPose(this.to, crawling ? this.crawlReadyPose(out) : this.guardPose(out));
        lerpPose(this.cur, this.from, this.to, easeInOut(clamp(k / 0.6, 0, 1)));
        if (k >= 1) this.wState = 'guard';
        break;
      case 'strike': {
        // цель опережает клинок: быстрый вывод к концу дуги, затем удержание, пока клинок догоняет
        const e = easeInOut(clamp(k / 0.42, 0, 1));
        lerpPose(this.cur, this.from, this.to, e);
        // дуга кисти вперёд
        this.cur.fwd += Math.sin(Math.PI * e) * 0.18;
        this.cur.up += Math.sin(Math.PI * e) * 0.05;
        this.leanExtra = 0.12 * Math.sin(Math.PI * Math.min(1, k));
        if (k >= 1) {
          this.setW('recover', prof.recovery);
          this.recoverUntil = t + prof.recovery;
        }
        break;
      }
      case 'side': {
        const e = easeInOut(clamp(k / 0.45, 0, 1));
        lerpPose(this.cur, this.from, this.to, e);
        this.cur.fwd += Math.sin(Math.PI * e) * 0.1;
        f.motor.twist = lerp(f.motor.twist, this.sideSign * 0.5, 1 - Math.exp(-14 * dt));
        if (k >= 1) {
          this.setW('recover', prof.recovery);
          this.recoverUntil = t + prof.recovery;
        }
        break;
      }
      case 'recover':
        copyPose(this.to, ev.moving ? this.readyPose(out) : this.guardPose(out));
        lerpPose(this.cur, this.from, this.to, easeInOut(k));
        if (k >= 1) this.wState = ev.moving ? 'ready' : 'guard';
        break;
      case 'ready':
        copyPose(this.to, crawling ? this.crawlReadyPose(out) : this.readyPose(out));
        lerpPose(this.cur, this.cur, this.to, 1 - Math.exp(-8 * dt));
        break;
      case 'parried':
        // ведущая рука задерживается
        if (k >= 1) this.setW('recover', 0.2);
        break;
    }
    if (this.wState !== 'side') f.motor.twist = lerp(f.motor.twist, 0, 1 - Math.exp(-6 * dt));
    if (prof.kind === 'hammer' && (this.wState === 'strike' || this.wState === 'side')) this.slowFactor = 0.75;

    const hand = f.caps.weaponHand!;
    const strength = (this.wState === 'parried' ? 0.3 : 1) * (crawling ? 0.55 : 1);
    const g = this.goals[hand];
    this.poseToGoal(this.cur, hand, g);
    g.strength = strength;
    g.set = true;
  }

  private crawlStrikePose(out: number): WPose {
    return mk(out * 0.25, 0.42, 0.55, out * 0.2, -0.05, 0.85);
  }
  private crawlReadyPose(out: number): WPose {
    return mk(out * 0.32, 0.5, 0.3, out * 0.6, 0.15, 0.8);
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

  /** Обновить систему корпуса: курс мотора с поправкой на фактический поворот груди. */
  private updateFrame(dt: number): void {
    const f = this.f;
    const chest = f.rag.seg.chest.cache;
    _v3.set(0, 0, 1).applyQuaternion(chest.rot);
    let yaw = f.motor.heading;
    if (f.motor.mode !== 'crawl' && _v3.x * _v3.x + _v3.z * _v3.z > 0.2) {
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

  private updateFists(dt: number, t: number, ev: GestureEvents): void {
    const f = this.f;
    const hands = f.caps.fistHands;
    if (ev.release) this.primed = true;
    this.fT += dt;
    const one = hands.length === 1;
    switch (this.fState) {
      case 'guard':
        if (ev.moving && this.primed && t >= this.fNextAt && !f.intent.calm) {
          // новая направленная атака доступной рукой
          let h = hands.includes(this.fHand) ? this.fHand : hands[0];
          if (hands.length === 2) h = otherSide(this.fHand);
          if (!hands.includes(h)) h = hands[0];
          this.fHand = h;
          this.fState = 'prep';
          this.fT = 0;
          this.primed = false;
          this.strikeStartedAt = t;
          this.swingsStarted++;
        }
        break;
      case 'prep':
        if (this.fT >= 0.22) {
          this.fState = 'active';
          this.fT = 0;
          f.sim.newFistArc(f, this.fHand);
        }
        break;
      case 'active':
        this.fActiveHand = this.fHand;
        if (this.fT >= 0.12) {
          this.fState = 'recover';
          this.fT = 0;
        }
        break;
      case 'recover':
        if (this.fT >= 0.3) {
          this.fState = 'guard';
          this.fT = 0;
          this.fNextAt = t + (one ? 0.12 : 0);
          if (ev.moving) this.primed = true; // серия при удержании нового направления разрешена после восстановления
        }
        break;
    }
    if (!hands.includes(this.fHand)) this.fState = 'guard';
    const crawl = f.motor.mode === 'crawl';
    for (const h of hands) {
      if (crawl && f.motor.crawlActive && f.motor.crawlArm === h && this.fState === 'guard') continue;
      if (this.reachItem && this.reachHand === h) continue;
      const g = this.goals[h];
      this.fistGoal(h, h === this.fHand ? this.fState : 'guard', this.fT, g);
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

  private fistGoal(h: LimbSide, st: FState, ft: number, g: HandGoal): void {
    const f = this.f;
    const s = sideSign(h);
    const crawl = f.motor.mode === 'crawl';
    const heights = [0.95, 1.25, 1.48];
    const ph = heights[f.intent.height];
    let p: WPose;
    if (st === 'prep') {
      const k = smoothstep(0, 0.22, ft);
      p = mk(s * lerp(0.17, 0.22, k), lerp(1.32, 1.3, k), lerp(0.28, 0.1, k));
    } else if (st === 'active') {
      const k = smoothstep(0, 0.1, ft);
      p = mk(s * lerp(0.22, 0.04, k), lerp(1.3, ph, k), lerp(0.1, 0.66, k));
    } else if (st === 'recover') {
      const k = smoothstep(0, 0.3, ft);
      p = mk(s * lerp(0.04, 0.17, k), lerp(ph, 1.32, k), lerp(0.66, 0.28, k));
    } else {
      p = mk(s * 0.17, 1.32, 0.28);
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
  private updateKick(dt: number, t: number, ev: GestureEvents): void {
    const f = this.f;
    if (ev.release) this.primed = true;
    this.kT += dt;
    const low = f.caps.kick === 'low';
    // ветеран: 0.32 / 0.15 / 0.42 с; толчок из низкой позиции чуть длиннее по активной фазе
    const prep = 0.32, act = low ? 0.24 : 0.15, rec = 0.42;
    switch (this.kState) {
      case 'guard':
        if (ev.moving && this.primed && t >= this.kNextAt && !f.intent.calm) {
          const legs: LimbSide[] = (['L', 'R'] as LimbSide[]).filter((s) => f.legOk(s));
          if (legs.length === 0) break;
          this.kLeg = legs.length === 2 ? (f.dominant) : legs[0];
          this.kState = 'prep';
          this.kT = 0;
          this.primed = false;
          this.strikeStartedAt = t;
          this.swingsStarted++;
        }
        break;
      case 'prep':
        if (this.kT >= prep) {
          this.kState = 'active';
          this.kT = 0;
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
      case 'recover':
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
        p = mk(s * 0.1, 1.18, 0.36);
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
      const scale = f.motor.mode === 'crawl' ? 1 : 1;
      g.pos.set(this.frameOrigin.x + _v1.x, p.up * scale - (f.motor.mode === 'stand' ? f.motor.crouch * 0.6 : 0), this.frameOrigin.z + _v1.z);
      g.rot.copy(R).multiply(_qFist);
      g.strength = 1;
      g.set = true;
    }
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

  private limpArms(tone: number): void {
    const rag = this.f.rag;
    for (const h of ['L', 'R'] as LimbSide[]) {
      for (const id of ARM_CHAIN[h]) {
        rag.seg[id].muscleScale = tone;
        rag.seg[id].relTarget.identity();
      }
      rag.seg[ARM_CHAIN[h][1]].relTarget.setFromAxisAngle(new Vector3(1, 0, 0), -0.6);
    }
    void LEG_CHAIN;
  }
}
