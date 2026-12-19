import { Quaternion, Vector3 } from 'three';
import {
  BACK_SPEED_FACTOR, COMBAT_RANGE, GRAVITY, MOVE_ACCEL_TIME, MOVE_BRAKE_TIME, MOVE_SPEED,
  SIDE_SPEED_FACTOR, SOFT_AIM_MAX, SOFT_AIM_SECTOR,
} from '../constants';
import {
  approach, approachAngle, clamp, dirFromYaw, quatFromBasis, quatFromYaw, rotVecFromQuat, smoothstep, wrapAngle, yawOf,
} from '../math';
import { BodyCache } from '../physics';
import { LEG_CHAIN, LimbSide, SegId, sideSign } from '../body/skeleton';
import { BendHistory, makeTwoBoneResult, solveTwoBone } from '../body/ik';
import type { Fighter } from './Fighter';
import { movementStyle } from './MovementStyle';
import { Recovery } from './Recovery';
import { BalanceController } from './BalanceController';
import { FootCycle, type Gait } from './FootCycle';
import { IdleStance } from './IdleStance';
import { isFirstStickReplay } from './Intent';

export type MotorMode = 'stand' | 'fallen' | 'getup' | 'crawl' | 'down';

/** Подбор: дальше этого (по полу от таза, м) рука не достаёт лежащий предмет — шаг к нему. */
const REACH_STEP = 0.75;

const _v1 = new Vector3();
const _v2 = new Vector3();
const _v3 = new Vector3();
const _fwd = new Vector3();
const _q1 = new Quaternion();
const _q2 = new Quaternion();
const _q3 = new Quaternion();
const _qLean = new Quaternion();
const _side = new Vector3();
const _X = new Vector3(1, 0, 0);
const _Y = new Vector3(0, 1, 0);
const _ik = makeTwoBoneResult();

export class Motor {
  private readonly bend = { L: new BendHistory(), R: new BendHistory() };
  readonly f: Fighter;
  readonly idle = new IdleStance();
  readonly balance = new BalanceController();
  readonly style: ReturnType<typeof movementStyle>;
  readonly recovery = new Recovery();
  mode: MotorMode = 'stand';
  heading: number;
  readonly moveVel = new Vector3();
  support = 1;
  lean = 0;
  /** Поворот корпуса от рук (рад, + к левому боку). */
  twist = 0;
  /** Приседание (м). */
  crouch = 0;
  crouchTarget = 0;
  modeT = 0;
  fallCount = 0;
  /** Ослабление баланса после сильного удара. */
  staggerUntil = 0;
  readonly feet: Record<LimbSide, FootCycle>;
  gait: Gait = 'idle';
  // Amount of forward free running. Aiming, sidesteps and turning need a shorter plant.
  sprint = 0;
  private travelTime = 0;
  private loadedStride = false;
  get traveling() { return this.travelTime > 0; }
  private accel = 0;
  /** Направление для взгляда и мягкого наведения. */
  lookAt: Vector3 | null = null;
  /** Последний «желаемый» вектор движения (для ИИ/анимаций). */
  readonly wantVel = new Vector3();
  // прыжки на одной ноге
  hopPhase: 'ground' | 'crouch' | 'air' | 'land' = 'ground';
  hopT = 0;
  hopCount = 0;
  airborne = false;
  // ползание
  crawlArm: LimbSide | null = null;
  crawlPhase: 'reach' | 'pull' | 'rest' = 'rest';
  crawlT = 0;
  readonly crawlAnchor = new Vector3();
  crawlCycles = 0;
  readonly crawlHandTarget = new Vector3();
  crawlActive = false;
  /** Пройденный путь (для отладки и проверок). */
  distance = 0;
  /** Журнал переходов режимов (стенд подъёма). */
  readonly modeLog: { t: number; from: MotorMode; to: MotorMode }[] = [];
  /** Бой окончен: боец не поднимается и не тянется в стойку. */
  noGetup = false;
  private getupPlanned = false;
  private getupStable = 0;
  private stoodAt = -10;
  private readonly getupPlant: Record<LimbSide, Vector3> = { L: new Vector3(), R: new Vector3() };
  private readonly getupFrom: Record<LimbSide, Vector3> = { L: new Vector3(), R: new Vector3() };
  private getupFromT: Record<LimbSide, number> = { L: 0, R: 0 };
  private readonly getupCenter = new Vector3();
  /** Скорость отшага после сильного попадания: переставляет опорную стопу, затухает. */
  readonly knockVel = new Vector3();
  /** Последняя скорость мягкого разведения (для стенда). */
  readonly sepVel = new Vector3();
  /** Угловая скорость курса, отдельно от вращения оружия в руках. */
  turnRate = 0;
  facing: number | null = null;
  private gazeLead = 0;
  private shoulderLead = 0;
  private hipLag = 0;
  private pivot = 0;
  private braced = false;
  private readonly lastPelvis = new Vector3();

  constructor(f: Fighter, yaw: number) {
    this.f = f;
    this.style = movementStyle(f);
    this.heading = yaw;
    const mk = (side: LimbSide): FootCycle => {
      const ank = f.rag.jointWorld(LEG_CHAIN[side][2], new Vector3());
      ank.y = 0;
      return new FootCycle(side, ank, yaw);
    };
    this.feet = { L: mk('L'), R: mk('R') };
    this.lastPelvis.copy(f.rag.seg.pelvis.cache.pos);
  }

  get pelvis(): BodyCache {
    return this.f.rag.seg.pelvis.cache;
  }

  setMode(m: MotorMode): void {
    if (this.mode === m) return;
    this.idle.leave();
    const prev = this.mode;
    this.braced = false;
    this.mode = m;
    this.gazeLead = this.shoulderLead = this.hipLag = this.pivot = 0;
    this.travelTime = this.sprint = 0;
    this.loadedStride = false;
    this.gait = 'idle';
    this.feet.L.reset(this.heading);
    this.feet.R.reset(this.heading);
    const recovering = m === 'fallen' || m === 'getup';
    if (recovering !== (prev === 'fallen' || prev === 'getup')) {
      for (const b of this.f.coreBodies()) b.body.setAngularDamping(recovering ? 7 : 0.6);
    }
    this.modeT = 0;
    this.modeLog.push({ t: this.f.sim.time, from: prev, to: m });
    if (this.modeLog.length > 40) this.modeLog.shift();
    if (m === 'fallen') {
      this.fallCount++;
      this.knockVel.set(0, 0, 0);
      this.crouchTarget = 0;
    }
    if (m === 'getup') {
      this.recovery.begin(this);
      this.getupPlanned = false;
      this.getupStable = 0;
    }
    if (m === 'stand') {
      // переставить ступни под текущую позу
      for (const s of ['L', 'R'] as LimbSide[]) {
        const ft = this.feet[s];
        const a = this.f.rag.jointWorld(LEG_CHAIN[s][2], _v1);
        ft.plant.set(a.x, 0, a.z);
        ft.swing = false;
      }
      this.hopPhase = 'ground';
      this.hopT = 0;
      // стойка начинается с той высоты, на которой боец поднялся: без рывка к полному росту
      if (prev === 'getup') {
        this.stoodAt = this.f.sim.time;
        this.crouch = clamp(this.f.sk.standPelvisY - this.pelvis.pos.y, 0, 0.45);
      }
    }
  }

  /** Резкое вращение и скольжение корпуса затухли. */
  coreSettled(): boolean {
    for (const b of this.f.coreBodies()) {
      if (b.ang.lengthSq() > 2.5 * 2.5 || b.lin.lengthSq() > 0.9 * 0.9) return false;
    }
    return true;
  }

  /** Фактический контакт стопы с полом (по контактам физики, не по высоте). */
  footContact(s: LimbSide): boolean {
    const seg = this.f.rag.seg[LEG_CHAIN[s][2]];
    return seg.attached && this.f.rag.pw.touchesGround(seg.collider);
  }

  /** Главный шаг мотора перед физикой. */
  update(dt: number, t: number): void {
    const f = this.f;
    this.turnRate = 0;
    this.balance.measure(this, dt);
    this.balance.recover(this, dt);
    this.modeT += dt;
    const p = this.pelvis.pos;
    this.distance += Math.hypot(p.x - this.lastPelvis.x, p.z - this.lastPelvis.z);
    this.lastPelvis.copy(p);

    if (f.status !== 'active') {
      this.idle.leave();
      this.updateDown(dt, t);
      return;
    }
    const move = f.caps.move;
    // Переходы режимов.
    if (this.mode === 'stand') {
      // толчок одной ногой выполняется из низкой позиции: боец опускается на землю
      if (f.arms.kickActive && f.caps.kick === 'low') this.setMode('fallen');
      else if (move === 'crawl') this.setMode('fallen');
      else if (move === 'none' && f.legCount() === 0) this.setMode('fallen');
      else if (this.checkFall(t)) this.setMode('fallen');
    } else if (this.mode === 'fallen') {
      // подъём — только после того, как затухло резкое вращение и скольжение
      const settled = this.coreSettled();
      const wait = f.isHero ? 0.9 : f.spec.resilience >= 2 ? 1.0 : 1.4;
      if (move === 'crawl' && this.modeT > 0.7) this.setMode('crawl');
      else if ((move === 'walk' || move === 'hop') && this.modeT > wait && settled && !this.noGetup && !f.arms.kickActive &&
        !(f.caps.kick === 'low' && f.focus && f.distTo(f.focus) < 1.2 && !f.isHero)) this.setMode('getup');
    } else if (this.mode === 'getup') {
      if (move !== 'walk' && move !== 'hop') this.setMode('fallen');
      // переход в стойку и неудачная попытка решаются внутри updateGetup по фактической опоре
    } else if (this.mode === 'crawl') {
      if (move === 'walk' || move === 'hop') this.setMode('getup');
    }

    switch (this.mode) {
      case 'stand':
        this.updateStand(dt, t);
        break;
      case 'fallen':
        this.updateFallen(dt);
        break;
      case 'getup':
        this.updateGetup(dt, t);
        break;
      case 'crawl':
        this.updateCrawl(dt, t);
        break;
      default:
        this.updateFallen(dt);
    }
  }

  uprightness(): number {
    const chest = this.f.rag.seg.chest.cache;
    return _v1.set(0, 1, 0).applyQuaternion(chest.rot).y;
  }

  private checkFall(t: number): boolean {
    const up = this.uprightness();
    const py = this.pelvis.pos.y;
    const sk = this.f.sk;
    // намеренный наклон (подбор, удар) не считается падением
    const intended = Math.cos(Math.min(1.3, this.lean + this.f.arms.chestLean * 0.95));
    if (up < intended - 0.5) return true;
    if (py < (sk.standPelvisY - this.crouch) * 0.55 && !this.airborne) return true;
    if (t < this.staggerUntil && up < 0.7) return true;
    return false;
  }

  private faceTarget(): Fighter | null {
    const f = this.f;
    return f.isHero && f.spec.behavior === 'hero' && !f.intent.legacyStickMode
      && (f.intent.swordStick || f.intent.guidedSword || !f.caps.weaponHand || f.followNearest)
      && f.weaponProfile()?.kind !== 'hammer' ? f.focus : null;
  }

  /** Желаемое направление/скорость с учётом правил развёрнутости к угрозе. */
  private computeLocomotion(dt: number, speedScale: number): { desiredHeading: number; maxSpeed: number } {
    const f = this.f;
    const it = f.intent;
    const p = this.pelvis.pos;
    let desiredHeading = this.heading;
    let maxSpeed = 0;
    const want = this.wantVel.set(0, 0, 0);
    if (f.combatOver) {
      this.sepVel.set(0, 0, 0);
      this.twist = approach(this.twist, 0, dt * 3);
      return { desiredHeading, maxSpeed };
    }
    // У игрока шаг в осях экрана и взгляд на ближайшего соперника независимы.
    // Сохраняем отдельные правила движения ИИ и старых записей.
    const freeSword = f.arms.freeSword;
    const face = this.faceTarget();
    const threat = freeSword || face ? null : f.focus;
    let threatDir: Vector3 | null = null;
    let threatDist = Infinity;
    if (threat) {
      const tp = threat.rag.seg.pelvis.cache.pos;
      _v3.set(tp.x - p.x, 0, tp.z - p.z);
      threatDist = _v3.length();
      if (threatDist > 1e-3) threatDir = _v3.clone().multiplyScalar(1 / threatDist);
    }
    const canMove = f.canLocomote();
    if (canMove && it.active && it.mag > 0) {
      const d = it.dir;
      let factor = 1;
      if (threatDir && threatDist < COMBAT_RANGE) {
        const cos = d.x * threatDir.x + d.z * threatDir.z;
        const ang = Math.acos(clamp(cos, -1, 1));
        if (ang >= (110 * Math.PI) / 180) {
          // шаг назад: грудь развёрнута к противнику
          factor = BACK_SPEED_FACTOR;
          desiredHeading = yawOf(threatDir.x, threatDir.z);
        } else if (ang > (70 * Math.PI) / 180) {
          factor = SIDE_SPEED_FACTOR;
          desiredHeading = yawOf(threatDir.x, threatDir.z);
        } else {
          desiredHeading = yawOf(d.x, d.z);
        }
      } else {
        desiredHeading = yawOf(d.x, d.z);
      }
      maxSpeed = MOVE_SPEED * factor * it.mag * speedScale * (f.spec.speed ?? 1);
      want.copy(d).multiplyScalar(maxSpeed);
      // мягкое наведение: не больше 12°
      if (!face && !freeSword && f.softAimTarget && f.arms.allowSoftAim()) {
        const tp = f.softAimTarget.rag.seg.pelvis.cache.pos;
        const ty = yawOf(tp.x - p.x, tp.z - p.z);
        const dy = wrapAngle(ty - desiredHeading);
        if (Math.abs(dy) < SOFT_AIM_SECTOR / 2) desiredHeading += clamp(dy, -SOFT_AIM_MAX, SOFT_AIM_MAX);
      }
    } else if (threatDir && threatDist < COMBAT_RANGE * 1.4 && canMove) {
      // в покое разворачиваемся к ближайшей угрозе
      const ty = yawOf(threatDir.x, threatDir.z);
      desiredHeading = approachAngle(this.heading, ty, 3.0 * dt);
    }
    if (it.legacyStickMode === 'walk' && it.aimActive && canMove && f.arms.wState === 'guard' && Math.abs(it.aimX) > 0.08) {
      // Ранние повторы записывали боковой ход правого стика как разворот всего бойца.
      const weight = Math.min(1, Math.abs(it.aimX));
      const x = it.aimRX * it.aimX + it.aimRZ * it.aimY;
      const z = it.aimRZ * it.aimX - it.aimRX * it.aimY;
      desiredHeading += wrapAngle(yawOf(x, z) - desiredHeading) * weight;
    }
    if (face) {
      const o = face.pelvisPos();
      if (Math.hypot(o.x - p.x, o.z - p.z) > 0.02) desiredHeading = yawOf(o.x - p.x, o.z - p.z);
    }
    // подбор: тянущийся к предмету боец разворачивается к нему (и при противнике рядом), а если рука не достаёт —
    // делает к нему шаг. «Взять» срабатывает везде, где кнопка доступна: сбоку, сзади, на краю досягаемости
    const reach = f.arms.reachItem;
    if (reach && canMove) {
      const ip = reach.cache.pos;
      const dx = ip.x - p.x, dz = ip.z - p.z;
      const d = Math.hypot(dx, dz);
      if (d > 1e-3) {
        desiredHeading = yawOf(dx, dz);
        if (d > REACH_STEP) {
          maxSpeed = MOVE_SPEED * 0.6 * speedScale * (f.spec.speed ?? 1);
          want.set(dx / d, 0, dz / d).multiplyScalar(maxSpeed);
        }
      }
    }
    // во время подготовки и активной дуги курс держит атака: смена направления меняет только шаг
    if (f.arms.yawLocked()) desiredHeading = f.arms.attackYaw;
    if (canMove) this.applySeparation(want);
    return { desiredHeading, maxSpeed };
  }

  /**
   * Мягкое расхождение тазов на близкой дистанции: подход к соседу гасится,
   * при слишком тесном контакте добавляется отшаг. Лежащие и ползущие тела учитываются
   * по тазу и груди. Скорость уходит в шаговый планировщик — видны опорные шаги.
   */
  private applySeparation(want: Vector3): void {
    const f = this.f;
    const p = this.pelvis.pos;
    const sep = this.sepVel.set(0, 0, 0);
    for (const o of f.sim.fighters) {
      if (o === f) continue;
      const lying = o.motor.mode !== 'stand' || o.status !== 'active';
      const minD = lying ? 0.55 : 0.74;
      for (const id of lying ? (['pelvis', 'chest'] as SegId[]) : (['pelvis'] as SegId[])) {
        const sg = o.rag.seg[id];
        if (!sg.attached) continue;
        const q = sg.cache.pos;
        const dx = q.x - p.x, dz = q.z - p.z;
        const d = Math.hypot(dx, dz);
        if (d > minD + 0.3 || d < 1e-4) continue;
        const nx = dx / d, nz = dz / d;
        // гасим составляющую подхода
        const ap = want.x * nx + want.z * nz;
        if (ap > 0) {
          const k = clamp((minD + 0.3 - d) / 0.3, 0, 1);
          want.x -= nx * ap * k;
          want.z -= nz * ap * k;
        }
        if (d < minD) {
          const k = (minD - d) / minD;
          sep.x -= nx * k * 3.2;
          sep.z -= nz * k * 3.2;
        }
      }
    }
    const sl = Math.hypot(sep.x, sep.z);
    if (sl > 1.6) sep.multiplyScalar(1.6 / sl);
    want.add(sep);
  }

  /**
   * Сильное попадание: отшаг по направлению удара (видна перестановка опорной стопы). jolt — мгновенная доля
   * скорости (м/с): тяжёлый тупой удар сразу сбивает шаг и переносит вес цели, а не только задаёт отшаг через разгон.
   */
  knock(dir: Vector3, speed: number, jolt = 0): void {
    if (speed > 0 || jolt > 0) this.idle.leave();
    if (jolt > 0) {
      this.moveVel.x += dir.x * jolt;
      this.moveVel.z += dir.z * jolt;
      const l = Math.hypot(this.moveVel.x, this.moveVel.z);
      if (l > MOVE_SPEED) this.moveVel.multiplyScalar(MOVE_SPEED / l);
    }
    const s = Math.min(speed, 2.2);
    this.knockVel.x += dir.x * s;
    this.knockVel.z += dir.z * s;
    const l = Math.hypot(this.knockVel.x, this.knockVel.z);
    if (l > 2.4) this.knockVel.multiplyScalar(2.4 / l);
  }

  private updateStand(dt: number, t: number): void {
    const f = this.f;
    const hop = f.caps.move === 'hop';
    // Не совмещать первый разворот и толчок со сменой позы рук на выходе из подъёма.
    const balance = smoothstep(0, 0.28, t - this.stoodAt);
    const loc = this.computeLocomotion(dt, hop ? 0.42 : 1);
    if (this.facing !== null && !f.combatOver) loc.desiredHeading = this.facing;
    if (!hop && this.balance.catchStep.lengthSq() > 0) {
      this.wantVel.addScaledVector(this.balance.catchStep, 1.8 * this.style.recovery);
      this.travelTime = .25;
    }
    if (balance < 1) this.wantVel.multiplyScalar(balance);
    if (this.knockVel.lengthSq() > 1e-4) {
      this.wantVel.add(this.knockVel);
      this.knockVel.multiplyScalar(Math.exp(-5 * dt));
    }
    // разгон/торможение
    const accel = MOVE_SPEED / MOVE_ACCEL_TIME;
    const brake = MOVE_SPEED / MOVE_BRAKE_TIME;
    _v1.copy(this.wantVel).sub(this.moveVel);
    const speeding = this.wantVel.lengthSq() > this.moveVel.lengthSq();
    const maxDv = (speeding ? accel : brake) * dt;
    if (_v1.length() > maxDv) _v1.setLength(maxDv);
    const was = this.moveVel.length();
    this.moveVel.add(_v1);
    this.accel += ((this.moveVel.length() - was) / dt - this.accel) * .28;
    if (f.arms.slowFactor < 1) this.moveVel.multiplyScalar(1 - (1 - f.arms.slowFactor) * 0.15);
    this.idle.update(this, loc.desiredHeading, dt);
    const holdStance = f.intent.swordStick && !isFirstStickReplay(f.intent) && f.intent.aimActive && this.wantVel.lengthSq() < 1e-4;
    // В покое корпус держится над опорой: таз мягко возвращается к центру стоп.
    if (!this.idle.active && !hop && this.wantVel.lengthSq() < 1e-4 && this.moveVel.lengthSq() < 0.09) {
      let n = 0;
      _v2.set(0, 0, 0);
      for (const s of ['L', 'R'] as LimbSide[]) {
        if (!f.legOk(s) || this.feet[s].swing) continue;
        _v2.add(this.feet[s].plant);
        n++;
      }
      if (n === 2) {
        _v2.multiplyScalar(0.5);
        const p = this.pelvis.pos;
        _v3.set(_v2.x - p.x, 0, _v2.z - p.z).multiplyScalar(2.5);
        if (_v3.length() > 0.5) _v3.setLength(0.5);
        // Во время взмаха восстанавливаем центр опоры до того, как планировщик перенесёт за кистью стопу.
        this.moveVel.lerp(_v3, holdStance ? 1 - Math.exp(-70 * dt) : 1 - Math.exp(-6 * dt));
      }
    }
    // При смене направления кисть начинает дугу сразу, а таз успевает переставить опорную ногу.
    const lastHeading = this.heading;
    const stickTurn = f.intent.legacyStickMode === 'walk' && f.intent.aimActive;
    this.heading = approachAngle(this.heading, loc.desiredHeading, (stickTurn ? 8 : 13) * balance * dt);
    const delta = wrapAngle(this.heading - lastHeading);
    this.turnRate = delta / dt;
    const turn = wrapAngle(loc.desiredHeading - lastHeading);
    const pivoting = !hop && !f.combatOver && !f.arms.reachItem && !f.arms.kickActive &&
      (Math.abs(turn) > .52 || this.facing !== null && Math.abs(turn) > .04);
    this.pivot = pivoting ? .33 : Math.max(0, this.pivot - dt);
    // Limited muscle co-contraction until angular momentum subsides.
    const brace = this.pivot > 0 && !this.idle.active;
    if (brace !== this.braced) {
      this.braced = brace;
      if (!this.idle.active) for (const body of f.coreBodies()) body.body.setAngularDamping(brace ? 6 : .6);
    }
    if (this.pivot || this.travelTime) {
      this.gazeLead = approach(this.gazeLead, clamp(turn, -.65, .65), dt * 10);
      this.shoulderLead = approach(this.shoulderLead, this.gazeLead * .36, dt * 3);
      this.hipLag = approach(clamp(this.hipLag + delta, -.43, .43), 0, dt * (this.pivot ? 7 : 10));
    } else this.gazeLead = this.shoulderLead = this.hipLag = 0;

    // A fast approach in a duel has to brake into weapon range. Carry
    // clearance through the last step after release. A wide pivot has its
    // own shorter steps and softer drive. Leave ordinary running alone.
    if (!this.travelTime || this.pivot) this.loadedStride = false;
    if (!this.pivot && f.intent.active && f.intent.mag > .8 && f.focus
        && f.distTo(f.focus) < COMBAT_RANGE) this.loadedStride = true;
    if (hop || f.arms.kickActive || f.arms.reachItem) this.travelTime = 0;
    else if (f.intent.active && f.intent.mag > 0) this.travelTime = .45;
    else if (this.pivot) this.travelTime = .32;
    else this.travelTime = Math.max(0, this.travelTime - dt);
    if (!this.travelTime || this.idle.active) this.gait = 'idle';
    // Опора: хотя бы одна рабочая стопа у земли.
    let grounded = 0;
    for (const s of ['L', 'R'] as LimbSide[]) {
      const ft = this.feet[s];
      if (!f.legOk(s)) {
        ft.grounded = false;
        continue;
      }
      const ank = f.rag.jointWorld(LEG_CHAIN[s][2], _v1);
      if (ank.y < 0.24) grounded++;
    }
    if (hop) {
      this.updateHop(dt, t, grounded > 0);
    } else {
      this.airborne = false;
      const st = grounded > 0 && (!this.travelTime || this.balance.unsupported < .09) ? 1 : 0;
      this.airborne = this.travelTime > 0 && this.balance.unsupported > .065 && this.modeT > .08;
      this.support = approach(this.support, st, dt * 6);
      if (this.idle.active) {
        this.moveVel.set(0, 0, 0);
        this.idle.hold(this);
        this.solveLegs(dirFromYaw(this.heading, _fwd));
      } else this.updateFeetWalk(dt, holdStance);
    }
    this.sprint = (this.gait === 'fast' || this.gait === 'run') && !f.intent.aimActive && !f.arms.isAttacking()
      ? smoothstep(.75 * MOVE_SPEED, .95 * MOVE_SPEED, this.wantVel.length()) *
        smoothstep(2.15, 3.2, this.moveVel.length())
      : 0;
    this.balance.coordinate(this, dt, this.accel);
    const speed = Math.hypot(this.moveVel.x, this.moveVel.z);
    this.lean = approach(this.lean, clamp(speed * 0.045 * (this.travelTime ? this.style.lean : 1) + this.balance.lean, -.055, .185) + this.f.arms.leanExtra + this.f.arms.chestLean * 0.35, dt * 2.5);
    const crouch = Math.max(this.crouchTarget, f.arms.crouchWant, this.balance.flex + (this.gait === 'brake' ? clamp(-this.accel * .0025,0,.045) : 0));
    // Let the knees absorb the descent after a deep reach. Demanding full
    // extension while the pelvis is still dropping can unload both soles.
    const compressing = this.crouch > .2 && crouch < this.crouch && this.pelvis.lin.y < -.35;
    this.crouch = approach(this.crouch, hop ? Math.min(.10, crouch) : crouch, dt * (hop ? 4 : compressing ? .8 : 1.6));
    // в прыжке корпус сохраняет позу собственными мышцами, опоры нет
    this.applyRoot(dt, t, this.support, this.airborne ? 0.55 : this.support);
    this.applySpine();
  }

  confirmSteps(dt: number): void {
    this.feet.L.confirm(this, dt);
    this.feet.R.confirm(this, dt);
  }

  loadFeet(dt: number): void {
    if (this.gait === 'idle' || this.mode !== 'stand' || this.f.arms.kickActive || this.f.caps.move !== 'walk') return;
    const { L, R } = this.feet;
    const shift = this.balance.transfer * .42;
    // An unloaded heel can pivot. Full traction here torques the knee during a reversal.
    const grip = this.pivot ? .45 : 1;
    L.support(this, dt, grip * (R.grounded ? .5 + shift : 1));
    R.support(this, dt, grip * (L.grounded ? .5 - shift : 1));
  }

  get trackingStride(): boolean {
    return this.mode === 'stand' && this.gait !== 'idle' && this.loadedStride
      && this.f.caps.move === 'walk' && !this.f.arms.kickActive;
  }

  /** Шаговый планировщик для двух ног. */
  private updateFeetWalk(dt: number, holdStance: boolean): void {
    const f = this.f;
    const p = this.pelvis.pos;
    const speed = Math.hypot(this.moveVel.x, this.moveVel.z);
    const fwd = dirFromYaw(this.heading, _fwd);
    const left = _v2.set(fwd.z, 0, -fwd.x); // +X локально при heading=0
    const width = f.sk.hipX * 1.25 * (this.travelTime ? this.style.width : 1);
    const actual = Math.hypot(this.pelvis.lin.x, this.pelvis.lin.z);
    const pace = .7 * speed + .3 * Math.min(actual, 4);
    const along = this.moveVel.dot(fwd) / Math.max(.01, speed);
    const back = smoothstep(.3, .92, -along);
    if (speed > .05 && along < -.3) this.loadedStride = false;
    const lateral = smoothstep(.6, .95, Math.abs(this.moveVel.dot(left)) / Math.max(.01, speed));
    if (this.travelTime > 0) this.gait = !f.intent.active || this.accel < -6 ? 'brake' :
      lateral > .7 ? 'side' : back > .65 ? 'back' : Math.abs(along) < .89 ? 'diagonal' :
      pace < 1 ? 'slow' : pace < 2 ? 'walk' : pace < 2.85 ? 'fast' : 'run';
    if (this.pivot && this.travelTime) this.gait = 'turn';
    if (this.balance.catchStep.lengthSq() > 0) this.gait = 'catch';
    const stanceBack = speed < 0.4 ? 0.1 : 0.03;
    // На бегу быстрее переносим ногу и ставим её ближе к тазу. Далёкая
    // цель предыдущего шага при реверсе резко разгибала колено и подбрасывала героя.
    const running = smoothstep(1.7, 3.2, pace);
    const lead = !this.travelTime ? .16 : this.style.stride * (.16 - running * .065 - .027 * lateral - .018 * back);
    const ideal = (s: LimbSide, out: Vector3) => {
      const sx = sideSign(s);
      // ведущая рука — та же сторона ноги чуть сзади (боевая стойка)
      const z = s === f.dominant ? -stanceBack : stanceBack;
      return out
        .set(p.x, 0, p.z)
        .addScaledVector(left, sx * width)
        .addScaledVector(fwd, z)
        .addScaledVector(this.moveVel, lead)
        .add(this.balance.catchStep);
    };
    const kicking = f.arms.kickActive;
    const swinging = this.feet.L.swing || this.feet.R.swing;
    // Стоящий боец может перенести вес внутри опоры, не начиная новый шаг за каждым взмахом.
    const midX = (this.feet.L.plant.x + this.feet.R.plant.x) * 0.5;
    const midZ = (this.feet.L.plant.z + this.feet.R.plant.z) * 0.5;
    const span = _v1.subVectors(this.feet.L.plant, this.feet.R.plant);
    const balanced = holdStance && f.intent.legacyStickMode !== 'screenArc' && speed < 0.5
      && Math.hypot(p.x - midX, p.z - midZ) < 0.22
      && span.dot(left) > 0 && span.lengthSq() < f.sk.legLen ** 2;
    if (!swinging && !kicking && !balanced) {
      let best: FootCycle | null = null;
      let bestErr = 0;
      for (const s of ['L', 'R'] as LimbSide[]) {
        if (!f.legOk(s)) continue;
        const ft = this.feet[s];
        const yawError = Math.abs(wrapAngle(this.heading + sideSign(s) * .12 - ft.yaw));
        const err = ideal(s, _v1).distanceTo(ft.plant) + (this.pivot ? .24 * yawError : 0);
        if (err > bestErr) {
          bestErr = err;
          best = ft;
        }
      }
      const thr = holdStance && speed < 0.3 ? 0.28 : speed > 0.3 ? 0.11 : 0.14;
      if (best && bestErr > thr) {
        const dur = this.pivot ? .15 : !this.travelTime ? clamp(.3 - speed * .04, .16, .3) : clamp(this.style.period * (.37 - pace * .066 - .018 * lateral - .012 * back - .001 * Math.abs(this.accel)), .158, .36);
        const lift = !this.travelTime ? clamp(.07 + speed * .03, .07, .15) : clamp(this.style.lift * (.066 + .04 * pace + .012 * lateral + .001 * Math.abs(this.accel)), .065, .195);
        best.begin(this, dur, lift, this.travelTime ? .012 + .042 * lateral : 0);
        ideal(best.side, best.to).addScaledVector(this.moveVel, dur * 0.55);
        best.bound(f.sim.arena.radius - .3);
      }
    }
    for (const s of ['L', 'R'] as LimbSide[]) {
      const ft = this.feet[s];
      if (!f.legOk(s)) continue;
      if (kicking && f.arms.kLeg === s) {
        ft.swing = false;
        ft.target.copy(f.arms.kickFoot);
        if (f.arms.kState === 'recover' && f.arms.kT > 0.3) ft.plant.set(ft.target.x, 0, ft.target.z);
        continue;
      }
      if (ft.swing) {
        ft.t += dt / (this.pivot ? Math.min(ft.dur, .17) : ft.dur);
        // цель приземления обновляем, пока шаг в первой половине
        if (ft.t < 0.5) {
          ideal(s, _v1).addScaledVector(this.moveVel, ft.dur * (1 - ft.t) * 0.55);
          ft.to.lerp(_v1, 0.25);
        }
        if (this.gait === 'brake' && ft.t < .82) {
          ideal(s,_v1).addScaledVector(this.pelvis.lin,.075).setY(0);
          ft.to.lerp(_v1, .2);
        }
        ft.bound(f.sim.arena.radius - .3);
        ft.t = Math.min(1, ft.t);
        if (!ft.bow) ft.lift = clamp(.07 + speed * .03, .07, .15);
        ft.travel(this.heading, back);
      } else {
        ft.target.copy(ft.plant);
      }
    }
    this.solveLegs(fwd);
  }

  /** Прыжки на одной ноге (стойкость I и II). */
  private updateHop(dt: number, t: number, grounded: boolean): void {
    const f = this.f;
    const side: LimbSide = f.legOk('L') ? 'L' : 'R';
    const other: LimbSide = side === 'L' ? 'R' : 'L';
    const ft = this.feet[side];
    const p = this.pelvis.pos;
    const fwd = dirFromYaw(this.heading, _fwd);
    const left = _v2.set(fwd.z, 0, -fwd.x);
    const wantsMove = this.wantVel.lengthSq() > 0.05;
    this.hopT += dt;
    switch (this.hopPhase) {
      case 'ground':
        this.airborne = false;
        this.support = approach(this.support, grounded ? 1 : 0, dt * 6);
        this.crouchTarget = 0.02;
        if (wantsMove && grounded && this.hopT > 0.08 && t - this.stoodAt > 0.32 && p.y > f.sk.standPelvisY * 0.86 && this.uprightness() > 0.75 && this.pelvis.lin.y > -0.5) {
          this.hopPhase = 'crouch';
          this.hopT = 0;
        }
        break;
      case 'crouch':
        this.support = 1;
        this.crouchTarget = 0.1;
        if (this.hopT > 0.12) {
          // отталкивание
          const up = 1.72;
          _v1.set(0, 0, 0);
          const v = this.pelvis.lin;
          _v1.set(this.wantVel.x * 0.85 - v.x, up - v.y, this.wantVel.z * 0.85 - v.z);
          f.rag.pushGroup(f.upperBodies(), _v1);
          for (const s of [f.legChain(side)]) for (const id of s) f.rag.pushGroup([f.rag.seg[id].cache], _v1.clone().multiplyScalar(0.6));
          this.hopPhase = 'air';
          this.hopT = 0;
          this.airborne = true;
          this.hopCount++;
          f.sim.emitHop(f);
        }
        break;
      case 'air':
        this.support = 0;
        this.crouchTarget = 0;
        // в воздухе повторное отталкивание запрещено
        if (this.hopT > 0.1 && grounded && this.pelvis.lin.y <= -0.35) {
          this.hopPhase = 'land';
          this.hopT = 0;
          this.airborne = false;
        } else if (this.hopT > 1.2) {
          this.hopPhase = 'land';
          this.hopT = 0;
          this.airborne = false;
        }
        break;
      case 'land':
        // Снимаем скорость приземления за несколько тиков, прежде чем снова согнуть колено.
        this.support = approach(this.support, grounded ? 1 : 0, dt * 26);
        this.crouchTarget = 0.055;
        if (this.hopT > 0.12) {
          this.hopPhase = 'ground';
          this.hopT = 0;
        }
        break;
    }
    // Стопа: под тазом, со смещением к оставшейся стороне.
    const sx = sideSign(side);
    if (this.hopPhase === 'air') {
      ft.target.set(p.x, 0, p.z).addScaledVector(left, sx * 0.05).addScaledVector(this.moveVel, 0.12);
      ft.target.y = 0.06;
    } else {
      if (this.hopPhase === 'land' && this.hopT < dt * 1.5) {
        ft.plant.set(p.x, 0, p.z).addScaledVector(left, sx * 0.04);
      }
      if (this.hopPhase === 'ground' || this.hopPhase === 'crouch') {
        // В том числе при разгоне: не оставлять опору позади, пока тело ещё не готово к прыжку.
        _v1.set(p.x, 0, p.z).addScaledVector(left, sx * 0.03);
        if (_v1.distanceTo(ft.plant) > 0.14) ft.plant.lerp(_v1, 1 - Math.exp(-22 * dt));
      }
      ft.target.copy(ft.plant);
    }
    this.feet[other].target.set(p.x, 0.45, p.z).addScaledVector(fwd, -0.15).addScaledVector(left, -sx * 0.12);
    // горизонтальная тяга таза к опорной стопе (баланс на одной ноге)
    if (this.hopPhase !== 'air' && grounded) {
      _v1.set(ft.plant.x - p.x, 0, ft.plant.z - p.z).addScaledVector(left, -sx * 0.02);
      const k = wantsMove ? 0.0 : 0.5;
      this.moveVel.lerp(_v1.multiplyScalar(4), k * dt * 4);
    }
    this.solveLegs(fwd);
  }

  /** Опорное управление корпусом: поза, вертикальная опора, горизонтальная тяга. */
  applyRoot(dt: number, t: number, S: number, posture = S, maxVy = Infinity, maxW = Infinity): void {
    if (S <= 0.001 && posture <= 0.001) return;
    const f = this.f;
    const rag = f.rag;
    const pel = this.pelvis;
    const stagger = t < this.staggerUntil ? 0.35 : 1;
    // Поза таза.
    const stride = this.mode === 'stand' ? this.balance.stride : 0;
    quatFromYaw(this.heading - this.hipLag - stride * .09, _q1);
    _qLean.setFromAxisAngle(_X, this.lean);
    _q1.multiply(_qLean);
    _q2.copy(pel.rot).invert();
    _q3.copy(_q1).multiply(_q2);
    const e = rotVecFromQuat(_q3, _v1);
    const w = pel.ang;
    const freq = 13;
    const kp = freq * freq, kd = 2 * freq;
    const denom = 1 + kp * dt * dt + kd * dt;
    const dw = _v2.copy(e).addScaledVector(w, -dt).multiplyScalar(kp).addScaledVector(w, -kd).multiplyScalar(dt / denom);
    if (this.mode === 'stand' && f.arms.freeSword && f.intent.active && f.intent.mag > 0 && stagger === 1 && S > 0) {
      // На быстром повороте гасим только крен и наклон. При оглушении,
      // падении или подъёме действует обычная физика равновесия.
      const turn = Math.max(smoothstep(0.16, 0.94, Math.abs(e.y)), smoothstep(2, 7, Math.abs(w.y)));
      const up = _v3.set(0, 1, 0).applyQuaternion(pel.rot);
      const k = this.pivot ? 28 : 25;
      dw.x += turn * (-up.z * k - w.x) * (1 - Math.exp(-dt * k));
      dw.z += turn * (up.x * k - w.z) * (1 - Math.exp(-dt * k));
      if (this.pivot) {
        const chest = rag.seg.chest.cache;
        up.set(0,1,0).applyQuaternion(chest.rot);
        const brace = smoothstep(.04, .35, 1-up.y) * .58;
        dw.x -= brace * (up.z * 12 + chest.ang.x);
        dw.z += brace * (up.x * 12 - chest.ang.z);
      }
    }
    // At low backward speed the toes can stay loaded well into the swing.
    // Damp the resulting pitch/roll oscillation without opposing a knock or turn.
    if (this.gait === 'back' && stagger === 1 && this.knockVel.lengthSq() < .001 && this.balance.contacts) {
      const damp = (1 - smoothstep(.85,1.25,this.wantVel.length())) * (1 - Math.exp(-dt * 13));
      dw.x -= damp * w.x;
      dw.z -= damp * w.z;
    }
    if (maxW < Infinity) {
      // ограничение угловой скорости выравнивания (подъём: без рывка корпуса)
      _v3.copy(w).add(dw);
      if (_v3.length() > maxW) dw.copy(_v3.setLength(maxW)).sub(w);
    }
    const core = f.coreBodies();
    // поворот вокруг таза: бёдра остаются над стопами
    rag.rotateGroup(core, this.airborne && this.travelTime ? this.balance.com : pel.com, dw, 2600 * Math.max(S, posture) * stagger * f.sk.build.strength * dt);
    if (S <= 0.001) return;

    // Вертикаль.
    const upperMass = f.supportMass();
    const coreMass = f.groupMass(core);
    const yT = f.sk.standPelvisY - this.crouch;
    const y = pel.pos.y;
    const vy = pel.lin.y;
    const fv = 10;
    const kpv = fv * fv, kdv = 2 * fv;
    let dvy = ((kpv * (yT - y - dt * vy) - kdv * vy) * dt) / (1 + kpv * dt * dt + kdv * dt);
    const landing = this.mode === 'stand' && f.caps.move === 'hop' && this.hopPhase === 'land';
    dvy = clamp(dvy, -6 * dt, (landing ? 27 : 14) * dt);
    if (this.travelTime && this.balance.contacts && y < yT - .12 && vy < -.35 && stagger === 1) {
      dvy += Math.min(20 * dt, (-vy - .35) * .32);
    }
    if (vy + dvy > maxVy) dvy = Math.max(-6 * dt, maxVy - vy);
    if (this.airborne) dvy = 0;
    const g = this.airborne ? 0 : GRAVITY * dt;
    const totalDvY = (g + dvy) * S;
    // Горизонталь.
    _v3.set(this.moveVel.x - pel.lin.x, 0, this.moveVel.z - pel.lin.z);
    if (this.idle.active) {
      this.idle.correction(this, _v3);
      _v3.x -= pel.lin.x;
      _v3.z -= pel.lin.z;
    }
    if (this.balance.state === 'Leaning' && !this.travelTime && !this.idle.active && this.knockVel.lengthSq() < .0001 && this.balance.margin < -.125 && this.balance.velocity.lengthSq() > 1.5 && !f.arms.isAttacking()) {
      _v3.addScaledVector(this.balance.correction, -.46);
    }
    if (this.travelTime) {
      const sway = this.balance.transfer * .105;
      _v3.x += Math.cos(this.heading) * sway;
      _v3.z -= Math.sin(this.heading) * sway;
    }
    const kh = 1 - Math.exp(-(this.idle.active ? 44 : this.travelTime ? 26 + 24 * this.sprint : 16) * dt);
    _v3.multiplyScalar(kh);
    if (this.travelTime && this.accel > 0) _v3.addScaledVector(this.moveVel, Math.min(1, this.accel * dt / Math.max(.05, this.moveVel.length())));
    if (this.gait === 'brake' && !f.intent.active && this.accel < -1) {
      _v3.addScaledVector(this.balance.velocity, -Math.min(.115, -this.accel * .007)).setY(0);
    }
    // The advancing leg pushes back on the hips. Correct a measured speed
    // shortfall only under load, within the same root acceleration limit.
    if (this.sprint && this.balance.contacts) {
      const speed = this.moveVel.length();
      const loss = speed - this.balance.velocity.dot(this.moveVel) / speed;
      _v3.addScaledVector(this.moveVel, this.sprint * clamp(loss, 0, .4) * .4);
    }
    const aMax = 28 * dt;
    if (_v3.length() > aMax) _v3.setLength(aMax);
    if (this.airborne) _v3.set(0, 0, 0);
    _v3.multiplyScalar(S * stagger);
    _v3.y = totalDvY;
    // распределяем по ядру так, чтобы суммарный импульс соответствовал массе верхней части
    _v3.multiplyScalar(upperMass / Math.max(coreMass, 1e-3));
    rag.pushGroup(core, _v3);
  }

  /** Цели позвоночника и головы. */
  applySpine(): void {
    const f = this.f;
    const rag = f.rag;
    const stride = this.mode === 'stand' ? this.balance.stride : 0;
    const tw = this.twist + stride * .16 * this.style.shoulders + this.shoulderLead;
    _q1.setFromAxisAngle(_Y, tw * 0.35);
    _q2.setFromAxisAngle(_X, this.lean * 0.4 + this.f.arms.chestLean * 0.4);
    rag.seg.lumbar.relTarget.copy(_q1).multiply(_q2);
    _q1.setFromAxisAngle(_Y, tw * 0.65);
    _q2.setFromAxisAngle(_X, this.lean * 0.6 + this.f.arms.chestLean * 0.6);
    rag.seg.chest.relTarget.copy(_q1).multiply(_q2);
    // голова смотрит на цель
    let hy = -tw * .6 + stride * .03 + this.gazeLead;
    let hp = -0.08 - (this.mode === 'stand' ? this.balance.lean * .8 : 0);
    if (this.lookAt) {
      const head = rag.seg.head.cache.pos;
      const chest = rag.seg.chest.cache;
      const cy = yawOf(_v1.set(0, 0, 1).applyQuaternion(chest.rot).x, _v1.z);
      const ty = yawOf(this.lookAt.x - head.x, this.lookAt.z - head.z);
      hy = clamp(wrapAngle(ty - cy), -1.0, 1.0);
      const dist = Math.hypot(this.lookAt.x - head.x, this.lookAt.z - head.z);
      hp = clamp(Math.atan2(head.y - this.lookAt.y, Math.max(dist, 0.3)), -0.3, 0.6);
    }
    _q1.setFromAxisAngle(_Y, hy);
    _q2.setFromAxisAngle(_X, hp);
    rag.seg.head.relTarget.copy(_q1).multiply(_q2);
    for (const id of ['lumbar', 'chest', 'head'] as SegId[]) rag.seg[id].muscleScale = this.mode === 'stand' ? 1 : rag.seg[id].muscleScale;
  }

  /** IK ног к целям ступней. */
  solveLegs(fwd: Vector3): void {
    const f = this.f;
    const rag = f.rag;
    const sk = f.sk;
    const pel = rag.seg.pelvis.cache;
    const pelInv = _q3.copy(pel.rot).invert();
    // The knee follows the femur while the gaze may already face the other way.
    const facing = _side.set(0,0,1).applyQuaternion(pel.rot);
    const yaw = yawOf(facing.x,facing.z);
    const lag = wrapAngle(this.heading - yaw);
    const turning = this.pivot > 0 && this.mode === 'stand';
    if (turning) dirFromYaw(yaw + clamp(lag,-.5,.5), fwd);
    for (const s of ['L', 'R'] as LimbSide[]) {
      const [th, sn, ft] = LEG_CHAIN[s];
      if (!rag.seg[th].attached) continue;
      if ((this.mode === 'getup' || f.caps.move === 'hop') && !f.legOk(s)) {
        // У повреждённой цепи нет опорной стопы. Старая цель могла остаться далеко за спиной.
        rag.seg[th].relTarget.setFromAxisAngle(_X, -0.34);
        rag.seg[sn].relTarget.setFromAxisAngle(_X, 0.72);
        for (const id of [th, sn, ft]) rag.seg[id].muscleScale = 0.2;
        continue;
      }
      const hip = rag.jointWorld(th, _v1);
      // IK от желаемой высоты таза: колени сгибаются заранее, тело опускается (приседание, приземление)
      if (this.mode === 'stand' || this.mode === 'getup' || this.mode === 'down') {
        const yT = sk.standPelvisY - this.crouch;
        hip.y += clamp(yT - pel.pos.y, -0.45, 0) * 0.85;
      }
      const foot = this.feet[s];
      const target = _v2.copy(foot.target);
      target.y += sk.ankleY;
      // колено вперёд и немного наружу
      const bend = _v3.copy(fwd).addScaledVector(_side.copy(_X).applyQuaternion(pel.rot), sideSign(s) * 0.15);
      solveTwoBone(hip, target, sk.thighLen, sk.shinLen, bend, 1, _ik, this.bend[s]);
      // бедро относительно фактического таза
      rag.seg[th].relTarget.copy(pelInv).multiply(_ik.upper);
      const upInv = _q1.copy(_ik.upper).invert();
      rag.seg[sn].relTarget.copy(upInv).multiply(_ik.lower);
      // стопа: горизонтально, по курсу
      const walking = this.gait !== 'idle' && this.mode === 'stand';
      const footYaw = turning ? yaw + clamp(wrapAngle(foot.yaw - yaw),-.65,.65) :
        walking ? foot.yaw : this.heading + sideSign(s) * .12;
      quatFromYaw(footYaw, _q2);
      if (foot.swing) {
        _qLean.setFromAxisAngle(_X, walking ? foot.roll : -0.25 * Math.sin(Math.PI * foot.t));
        _q2.multiply(_qLean);
      }
      const loInv = _q1.copy(_ik.lower).invert();
      rag.seg[ft].relTarget.copy(loInv).multiply(_q2);
      // Release the world-horizontal sole target while the shin swings past it.
      // Keep some roll even at mid-swing and restore the landing yaw before loading.
      // Backward steps already reverse their heel roll. Keep the toe available
      // for braking there, instead of pointing it down along the shin.
      if (foot.swing && this.trackingStride) {
        rag.seg[ft].relTarget.slerp(_q2.identity(), 0.97 * Math.sin(Math.PI * foot.t));
      }
      const tone = turning ? 1 - .55 * smoothstep(.5,1.8,Math.abs(lag)) : 1;
      for (const id of [th, sn, ft]) rag.seg[id].muscleScale = tone;
    }
  }

  private updateFallen(dt: number): void {
    const f = this.f;
    this.support = 0;
    this.airborne = false;
    this.moveVel.multiplyScalar(0.9);
    // расслабленная поза с остаточным тонусом
    const tone = f.status === 'active' ? 0.35 : 0.12;
    this.relaxPose(tone);
    // толчок ногой лёжа: оставшаяся нога выносится к цели
    if (f.status === 'active' && f.arms.kickActive && f.legOk(f.arms.kLeg)) {
      const s = f.arms.kLeg;
      const [th, sn, ft] = LEG_CHAIN[s];
      const hip = f.rag.jointWorld(th, _v1);
      const pel = f.rag.seg.pelvis.cache;
      solveTwoBone(hip, _v2.copy(f.arms.kickFoot).setY(Math.max(0.12, f.arms.kickFoot.y)), f.sk.thighLen, f.sk.shinLen, _Y, 1, _ik, this.bend[s]);
      f.rag.seg[th].relTarget.copy(_q3.copy(pel.rot).invert()).multiply(_ik.upper);
      f.rag.seg[sn].relTarget.copy(_q1.copy(_ik.upper).invert()).multiply(_ik.lower);
      f.rag.seg[ft].relTarget.copy(_q1.copy(_ik.lower).invert()).multiply(quatFromYaw(this.heading, _q2));
      for (const id of [th, sn, ft]) f.rag.seg[id].muscleScale = 1;
      // толчок с опорой корпусом: стопа выносится к цели, корпус упирается в землю
      const foot = f.rag.seg[ft].cache;
      const tgt = _v2.copy(f.arms.kickFoot);
      tgt.y = Math.max(0.15, tgt.y);
      _v3.subVectors(tgt, foot.pos);
      const dist = _v3.length();
      // корпус упирается в землю (трение), толчок не отбрасывает его назад
      for (const b of f.coreBodies()) {
        const kf = 1 - Math.exp(-14 * dt);
        b.body.applyImpulse({ x: -b.lin.x * b.mass * kf, y: 0, z: -b.lin.z * b.mass * kf }, true);
      }
      if (dist > 0.03) {
        const want = Math.min(10, dist * 20);
        _v3.multiplyScalar(want / dist).sub(foot.lin).multiplyScalar(1 - Math.exp(-18 * dt));
        const mass = foot.mass + f.rag.seg[sn].cache.mass * 0.6;
        const imp = _v3.multiplyScalar(mass);
        const maxImp = 420 * dt;
        if (imp.length() > maxImp) imp.setLength(maxImp);
        foot.body.applyImpulse(imp, true);
      }
    }
    this.heading = yawOf(_v1.set(0, 0, 1).applyQuaternion(f.rag.seg.pelvis.cache.rot).x, _v1.z);
  }

  relaxPose(tone: number): void {
    const rag = this.f.rag;
    for (const id of Object.keys(rag.seg) as SegId[]) {
      const s = rag.seg[id];
      s.muscleScale = tone;
      s.relTarget.identity();
    }
    // слегка согнутые колени и локти
    for (const s of ['L', 'R'] as LimbSide[]) {
      rag.seg[s === 'L' ? 'shinL' : 'shinR'].relTarget.setFromAxisAngle(_X, 0.35);
      rag.seg[s === 'L' ? 'foreArmL' : 'foreArmR'].relTarget.setFromAxisAngle(_X, -0.5);
    }
  }

  /**
   * Подъём: стопы ставятся в достижимые точки на полу и фиксируются; вес переносится только на
   * стопы с фактическим контактом; таз поднимается с ограниченной скоростью. Стойка включается,
   * когда несколько тиков подряд есть опора, таз над ней и скорости корпуса малы.
   * Неудачная попытка возвращает бойца на землю, чтобы он осел перед следующей.
   */
  private updateGetup(dt: number, t: number): void {
    const f = this.f;
    const pel = this.pelvis;
    const p = pel.pos;
    const sk = f.sk;
    const hop = f.caps.move === 'hop';
    const legs = (['L', 'R'] as LimbSide[]).filter((s) => f.legOk(s));
    if (!this.getupPlanned) {
      // курс — по направлению таза на земле (на спине — от таза к голове)
      const chestF = _v1.set(0, 0, 1).applyQuaternion(pel.rot);
      const chestU = _v2.set(0, 1, 0).applyQuaternion(pel.rot);
      // На спине голова лежит позади стоп. Не требуем ещё и оборота вокруг вертикали.
      const dir = Math.abs(chestF.y) > 0.6 ? chestU.multiplyScalar(-Math.sign(chestF.y)) : chestF;
      if (dir.x * dir.x + dir.z * dir.z > 0.05) this.heading = yawOf(dir.x, dir.z);
      // У бортика оставляем место для подъёма руки, чтобы предмет не упёрся в стену.
      const r = Math.hypot(p.x, p.z);
      const hand = f.caps.weaponHand;
      const clearance = hand ? (f.hands[hand]?.profile.reach ?? 0) + 0.65 : 0;
      if (r > f.sim.arena.radius - clearance) {
        const inward = yawOf(-p.x, -p.z);
        this.heading = inward + clamp(wrapAngle(this.heading - inward), -1.45, 1.45);
      }
      this.planGetupFeet(legs, hop);
      this.getupPlanned = true;
    }
    const k = smoothstep(0.15, 1.1, this.modeT);
    const fwd = dirFromYaw(this.heading, _fwd);
    let contacts = 0;
    for (const s of legs) {
      const ft = this.feet[s];
      ft.swing = false;
      const c = this.footContact(s);
      ft.grounded = c;
      if (c) contacts++;
      // точка постановки зафиксирована; унесённую стопу без опоры перепланируем отдельным шагом
      const ank = f.rag.jointWorld(LEG_CHAIN[s][2], _v2);
      if (!c && this.modeT > 0.9 && Math.hypot(ank.x - this.getupPlant[s].x, ank.z - this.getupPlant[s].z) > 0.45) this.planGetupFeet([s], hop);
      ft.plant.copy(this.getupPlant[s]);
      // Draw a knee under the body first. With one working leg no second plant is awaited.
      const delay = hop || s === this.recovery.lead ? 0 : this.recovery.pose === 'back' ? .14 : .08;
      const tk = smoothstep(0, 0.5, this.modeT - this.getupFromT[s] - delay);
      ft.target.lerpVectors(this.getupFrom[s], ft.plant, tk);
      // Небольшой прижим стопы при переносе веса, плавно уходит при выпрямлении.
      ft.target.y = this.getupFrom[s].y * (1 - tk) - tk * 0.055 * (1 - smoothstep(0.5, 0.8, p.y));
      if (!c && p.y < 0.68 && this.modeT > 0.75) {
        // Если колено сложилось под корпусом и стопа висит, сначала вынести её из-под таза.
        const reach = smoothstep(0.75, 1.15, this.modeT) * (1 - smoothstep(0.28, 0.68, p.y));
        ft.target.addScaledVector(fwd, 0.20 * reach);
        ft.target.y -= 0.24 * reach;
        // Guide the foot down with an internal force pair. No upward root support before contact.
        const sole = f.rag.seg[LEG_CHAIN[s][2]].cache;
        const impulse = Math.min(230 * dt, Math.max(0, (sole.pos.y - sk.ankleY + 0.08) * 18 + sole.lin.y) * sole.mass * 0.85) * reach;
        if (impulse > 1e-5) {
          sole.body.applyImpulse(_v1.set(0, -impulse, 0), true);
          pel.body.applyImpulse(_v1.negate(), true);
        }
      }
    }
    const need = hop ? 1 : Math.min(2, legs.length);
    const sup = legs.length > 0 ? contacts / legs.length : 0;
    this.support = approach(this.support, sup * k * (hop ? 0.85 : 1), 6 * dt);
    // таз над центром опоры
    _v3.set(this.getupCenter.x - p.x, 0, this.getupCenter.z - p.z).multiplyScalar(2);
    if (_v3.length() > 0.5) _v3.setLength(0.5);
    if (!hop && contacts === 1 && p.y < .57) {
      const loaded = this.getupPlant[this.feet.L.grounded ? 'L' : 'R'];
      _v3.addScaledVector(_v1.subVectors(loaded,this.getupCenter),.8);
    }
    this.moveVel.copy(_v3);
    this.crouch = (1 - k) * 0.45;
    this.lean = (1 - k) * 0.5;
    this.twist = 0;
    this.solveLegs(fwd);
    // ноги подводятся мягко: сильный привод ног без опоры подбрасывает корпус
    const legTone = 0.4 + 0.35 * this.support;
    for (const s of legs) for (const id of LEG_CHAIN[s]) f.rag.seg[id].muscleScale = legTone;
    // вертикаль — только при фактической опоре и с ограничением скорости подъёма таза
    this.applyRoot(dt, t, contacts ? this.support : 0, Math.max(this.support, 0.45 * k), 0.9, 2.4);
    this.applySpine();
    for (const id of ['lumbar', 'chest', 'head'] as SegId[]) f.rag.seg[id].muscleScale = 0.5 + 0.5 * k;
    // стойка: опора, таз высоко и над опорой, скорости малы — несколько тиков подряд
    const hv = Math.hypot(pel.lin.x, pel.lin.z);
    const overSupport = Math.hypot(p.x - this.getupCenter.x, p.z - this.getupCenter.z) < (hop ? 0.22 : 0.3);
    // опора: хотя бы одна стопа в контакте, вторая (если есть) у самого пола
    let lowFeet = true;
    for (const s of legs) if (f.rag.jointWorld(LEG_CHAIN[s][2], _v2).y > sk.ankleY + 0.1) lowFeet = false;
    const supported = hop ? contacts >= 1 : contacts >= need || (contacts >= 1 && lowFeet);
    const up = this.uprightness();
    const ok = supported && up > 0.8 && p.y > sk.standPelvisY * 0.8 &&
      Math.abs(pel.lin.y) < 0.5 && hv < 0.7 && pel.ang.length() < 2 && overSupport;
    this.getupStable = ok ? this.getupStable + 1 : 0;
    if (this.getupStable >= 6) this.setMode('stand');
    // неудачная попытка: корпус так и не выпрямился — осесть и попробовать снова
    else if ((this.modeT > 3.5 && (up < 0.6 || p.y < sk.standPelvisY * 0.5)) || this.modeT > 6) this.setMode('fallen');
  }

  /** Достижимые точки постановки стоп на полу у таза (внутри арены, в стороне от других тел). */
  private planGetupFeet(legs: LimbSide[], hop: boolean): void {
    const f = this.f;
    const p = this.pelvis.pos;
    const fwd = dirFromYaw(this.heading, _fwd);
    const left = _v2.set(fwd.z, 0, -fwd.x);
    const R = f.sim.arena.radius - 0.4;
    for (const s of legs) {
      const ank = f.rag.jointWorld(LEG_CHAIN[s][2], _v1);
      this.getupFrom[s].set(ank.x, Math.max(0, ank.y - f.sk.ankleY), ank.z);
      this.getupFromT[s] = this.modeT;
      const w = hop ? 0.03 : f.sk.hipX * 1.15;
      const pl = this.getupPlant[s].set(p.x, 0, p.z).addScaledVector(left, sideSign(s) * w).addScaledVector(fwd, 0.04);
      const r = Math.hypot(pl.x, pl.z);
      if (r > R) pl.multiplyScalar(R / r);
      // не ставить стопу на чужое тело
      for (const o of f.sim.fighters) {
        if (o === f) continue;
        for (const id of ['pelvis', 'chest'] as SegId[]) {
          const q = o.rag.seg[id];
          if (!q.attached) continue;
          const dx = pl.x - q.cache.pos.x, dz = pl.z - q.cache.pos.z;
          const d = Math.hypot(dx, dz);
          if (d < 0.3 && d > 1e-4) pl.x += (dx / d) * (0.3 - d), pl.z += (dz / d) * (0.3 - d);
        }
      }
    }
    // центр опоры — середина поставленных стоп
    this.getupCenter.set(0, 0, 0);
    let n = 0;
    for (const s of (['L', 'R'] as LimbSide[]).filter((x) => f.legOk(x))) {
      this.getupCenter.add(this.getupPlant[s]);
      n++;
    }
    if (n > 0) this.getupCenter.multiplyScalar(1 / n);
  }

  /** Ползание: свободная кисть цепляется за поверхность и подтягивает корпус. */
  private updateCrawl(dt: number, t: number): void {
    const f = this.f;
    const rag = f.rag;
    this.support = 0;
    this.airborne = false;
    // направление ползания
    const it = f.intent;
    const wants = f.canLocomote() && it.active && it.mag > 0;
    const freeSword = f.arms.freeSword;
    const face = this.faceTarget();
    if (face) {
      const target = face.pelvisPos(), p = this.pelvis.pos;
      this.heading = approachAngle(this.heading, yawOf(target.x - p.x, target.z - p.z), 2.5 * dt);
    } else if (wants) this.heading = approachAngle(this.heading, yawOf(it.dir.x, it.dir.z), 2.5 * dt);
    else if (!freeSword && f.focus) {
      const tp = f.focus.rag.seg.pelvis.cache.pos;
      const p = this.pelvis.pos;
      this.heading = approachAngle(this.heading, yawOf(tp.x - p.x, tp.z - p.z), 1.2 * dt);
    }
    // корпус: ничком, поясница и грудь прямые; ноги/культи расслаблены
    this.relaxPose(0.3);
    for (const id of ['lumbar', 'chest'] as SegId[]) {
      rag.seg[id].muscleScale = 0.6;
      rag.seg[id].relTarget.identity();
    }
    // голова приподнята
    rag.seg.head.relTarget.setFromAxisAngle(_X, -0.6);
    rag.seg.head.muscleScale = 0.6;

    // Лёгкое ориентирование корпуса лицом вниз и по курсу — только при опоре кистью.
    const anchored = this.crawlPhase === 'pull';
    const chest = rag.seg.chest.cache;
    // целевая поза груди: лежит ничком (локальная +Y вдоль курса, +Z вниз)
    const fwd = dirFromYaw(this.heading, _fwd);
    const target = _q1;
    {
      // базис: локальная +Y — по курсу, +Z — вниз (ничком)
      const y = _v2.copy(fwd);
      const z = _v3.set(0, -1, 0);
      const x = _v1.crossVectors(y, z).normalize();
      quatFromBasis(x, y, z, target);
    }
    _q2.copy(chest.rot).invert();
    _q3.copy(target).multiply(_q2);
    const e = rotVecFromQuat(_q3, _v1);
    const fr = 8;
    const kp = fr * fr, kd = 2 * fr;
    const dw = _v2.copy(e).addScaledVector(chest.ang, -dt).multiplyScalar(kp).addScaledVector(chest.ang, -kd).multiplyScalar(dt / (1 + kp * dt * dt + kd * dt));
    const core = f.coreBodies();
    // корпус удерживается ничком по курсу (без подъёма — опоры нет)
    rag.rotateGroup(core, f.groupCom(core, _v3), dw, (anchored ? 220 : 150) * dt);

    // Цикл руки.
    const arm = f.crawlArmSide();
    this.crawlActive = !!arm && wants;
    if (!arm) {
      this.crawlPhase = 'rest';
      return;
    }
    const pullDir = face && wants ? it.dir : fwd;
    const two = f.armOk('L') && f.armOk('R') && !f.hands.L && !f.hands.R;
    const shoulder = rag.jointWorld(arm === 'L' ? 'upperArmL' : 'upperArmR', new Vector3());
    const chestH = Math.max(0.12, chest.pos.y);
    this.crawlT += dt;
    // с одной рукой цикл медленнее
    const reachT = two ? 0.34 : 0.42;
    const pullT = two ? 0.44 : 0.5;
    const restT = two ? 0.04 : 0.2;
    if (!wants) {
      this.crawlPhase = 'rest';
      this.crawlHandTarget.copy(shoulder).addScaledVector(fwd, 0.25);
      this.crawlHandTarget.y = 0.06;
      this.crawlArm = arm;
      return;
    }
    if (this.crawlArm !== arm) {
      this.crawlArm = arm;
      this.crawlPhase = 'reach';
      this.crawlT = 0;
    }
    if (this.crawlPhase === 'rest' && this.crawlT > restT) {
      this.crawlPhase = 'reach';
      this.crawlT = 0;
    }
    if (this.crawlPhase === 'reach') {
      const k = smoothstep(0, 1, this.crawlT / reachT);
      this.crawlHandTarget.copy(shoulder).addScaledVector(pullDir, 0.2 + 0.55 * k);
      this.crawlHandTarget.y = 0.05 + 0.18 * Math.sin(Math.PI * k) + chestH * 0.0;
      const hand = rag.seg[arm === 'L' ? 'handL' : 'handR'].cache.pos;
      const lead = (hand.x - shoulder.x) * pullDir.x + (hand.z - shoulder.z) * pullDir.z;
      // Do not pull against a hand still behind the shoulder during a turn.
      if (this.crawlT >= reachT && lead > 0.16 && hand.y < 0.16) {
        this.crawlPhase = 'pull';
        this.crawlT = 0;
        this.crawlAnchor.set(hand.x, Math.max(hand.y, 0.04), hand.z);
      } else if (this.crawlT > reachT * 2 && lead > 0.16) {
        this.crawlPhase = 'pull';
        this.crawlT = 0;
        this.crawlAnchor.set(hand.x, 0.05, hand.z);
      } else if (this.crawlT > reachT * 2.2) {
        this.crawlPhase = 'rest';
        this.crawlT = 0;
      }
    } else if (this.crawlPhase === 'pull') {
      // кисть держит опору, корпус подтягивается к ней
      this.crawlHandTarget.copy(this.crawlAnchor);
      const handSeg = rag.seg[arm === 'L' ? 'handL' : 'handR'].cache;
      _v1.subVectors(this.crawlAnchor, handSeg.pos).multiplyScalar(12 * dt * handSeg.mass * 3);
      handSeg.body.applyImpulse(_v1, true);
      // подтягивание по курсу: тяга только пока кисть держит опору (реальный контакт)
      const gripping = handSeg.pos.distanceTo(this.crawlAnchor) < 0.3 && handSeg.pos.y < 0.25;
      _v1.set(pullDir.x, 0, pullDir.z);
      const vel = chest.lin.x * _v1.x + chest.lin.z * _v1.z;
      const shoulderAhead = (this.crawlAnchor.x - shoulder.x) * pullDir.x + (this.crawlAnchor.z - shoulder.z) * pullDir.z;
      const dist = Math.max(0, shoulderAhead);
      if (gripping && shoulderAhead > -0.05) {
        const want = two ? 1.25 : 1.05;
        const dv = clamp(want - vel, 0, 2.5) * (1 - Math.exp(-16 * dt));
        rag.pushGroup(f.coreBodies(), _v1.multiplyScalar(dv));
      }
      if (this.crawlT >= pullT || dist <= 0.02) {
        this.crawlPhase = 'rest';
        this.crawlT = 0;
        this.crawlCycles++;
      }
    }
    // трение лежащего корпуса вне фазы подтягивания
    if (this.crawlPhase !== 'pull') {
      for (const b of f.coreBodies()) {
        const k = 1 - Math.exp(-7 * dt);
        b.body.applyImpulse({ x: -b.lin.x * b.mass * k, y: 0, z: -b.lin.z * b.mass * k }, true);
      }
    }
  }

  /** Сдался / выбыл. */
  private updateDown(dt: number, t: number): void {
    const f = this.f;
    this.airborne = false;
    if (f.status === 'surrendered' && f.legCount() >= 1 && this.mode !== 'fallen') {
      // становится на колени: опора снижается
      this.mode = 'down';
      this.crouchTarget = 0.42;
      this.crouch = approach(this.crouch, this.crouchTarget, dt * 0.8);
      this.moveVel.multiplyScalar(0.85);
      this.lean = approach(this.lean, 0.35, dt);
      this.twist = 0;
      const fwd = dirFromYaw(this.heading, _fwd);
      const p = this.pelvis.pos;
      const left = _v2.set(fwd.z, 0, -fwd.x);
      for (const s of ['L', 'R'] as LimbSide[]) {
        const ft = this.feet[s];
        ft.swing = false;
        ft.target.set(p.x, 0, p.z).addScaledVector(left, sideSign(s) * 0.12).addScaledVector(fwd, -0.25);
      }
      this.solveLegs(fwd);
      this.support = approach(this.support, this.uprightness() > 0.6 ? 0.6 : 0, dt * 2);
      if (this.support > 0.05) this.applyRoot(dt, t, this.support);
      this.applySpine();
      if (this.uprightness() < 0.5) this.mode = 'fallen';
      return;
    }
    this.setMode('fallen');
    this.updateFallen(dt);
  }
}
