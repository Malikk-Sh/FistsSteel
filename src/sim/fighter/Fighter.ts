import { Vector3 } from 'three';
import { fighterGroups } from '../constants';
import { BodyCache } from '../physics';
import { Ragdoll } from '../body/Ragdoll';
import {
  ARM_CHAIN, CORE_SEGS, LEG_CHAIN, LimbSide, SEG_IDS, SegId, Skeleton, buildSkeleton,
} from '../body/skeleton';
import { Item } from '../items/Item';
import { ArmorKind, ARMOR_PROFILES, ItemKind, ItemProfile } from '../items/profiles';
import { Arms } from './Arms';
import { CapResult, FighterStatus, evaluateCapabilities, isWeapon } from './capabilities';
import { Intent, makeIntent } from './Intent';
import { Motor } from './Motor';
import { servoItem } from './ItemServo';
import { BEHAVIORS, BehaviorInfo, FighterSpec, armorList, dominantSide } from './profiles';
import type { PhysicsWorld } from '../physics';

export interface SimContext {
  readonly arena: { radius: number };
  readonly time: number;
  readonly fighters: Fighter[];
  emitStep(f: Fighter, side: LimbSide, pos: Vector3, intensity: number, speed: number, yaw: number): void;
  emitHop(f: Fighter): void;
  newArc(f: Fighter): void;
  newFistArc(f: Fighter, hand: LimbSide): void;
  newKickArc(f: Fighter, leg: LimbSide): void;
  completePickup(f: Fighter, item: Item, hand: LimbSide): void;
}

export interface ArmorState {
  kind: ArmorKind;
  durability: number;
  broken: boolean;
}

export class Fighter {
  partial: { seg: SegId; until: number } | null = null;

  relaxLimb(seg: SegId) {
    if (this.status === 'active' && this.motor.mode === 'stand' && this.rag.seg[seg].attached &&
        /^(upperArm|foreArm|thigh|shin)/.test(seg)) this.partial = { seg, until: this.sim.time + 0.88 };
  }
  readonly id: number;
  readonly team: number;
  readonly spec: FighterSpec;
  readonly info: BehaviorInfo;
  readonly slot: number;
  readonly sk: Skeleton;
  readonly rag: Ragdoll;
  readonly dominant: LimbSide;
  readonly isHero: boolean;
  readonly sim: SimContext;
  readonly intent: Intent = makeIntent();
  readonly motor: Motor;
  readonly arms: Arms;
  readonly hands: Record<LimbSide, Item | null> = { L: null, R: null };
  readonly armor = new Map<SegId, ArmorState>();
  readonly grip: Record<LimbSide, number> = { L: 100, R: 100 };
  /** Полный хват: до него восстанавливается хват после паузы. */
  readonly gripMax: number;
  readonly gripPauseUntil: Record<LimbSide, number> = { L: 0, R: 0 };
  caps: CapResult;
  status: FighterStatus = 'active';
  statusReason = '';
  statusAt = 0;
  mainArmLost = false;
  focus: Fighter | null = null;
  softAimTarget: Fighter | null = null;
  lastHitAt = -10;
  /** Причина последнего значимого события (для журнала исхода). */
  lastEvent = '';
  /** Последнее событие травмы (сторона, время) для HUD. */
  lastInjury: { seg: SegId; at: number; kind: 'cut' | 'blunt' | 'sever' } | null = null;
  private bodiesTmp: BodyCache[] = [];
  private upperTmp: BodyCache[] = [];

  constructor(
    sim: SimContext, pw: PhysicsWorld, id: number, team: number, slot: number, spec: FighterSpec,
    pos: Vector3, yaw: number, isHero = false,
  ) {
    this.sim = sim;
    this.id = id;
    this.team = team;
    this.slot = slot;
    this.spec = spec;
    this.info = BEHAVIORS[spec.behavior];
    this.isHero = isHero;
    this.gripMax = spec.grip ?? 100;
    this.grip.L = this.grip.R = this.gripMax;
    this.dominant = dominantSide(spec);
    this.sk = buildSkeleton(this.info.build);
    this.rag = new Ragdoll(pw, this.sk, slot, pos, yaw);
    for (const a of armorList(spec)) {
      this.rag.seg[a.seg].collider.setCollisionGroups(fighterGroups(slot, true));
      this.armor.set(a.seg, { kind: a.item, durability: ARMOR_PROFILES[a.item].durability, broken: false });
    }
    this.caps = this.computeCaps();
    this.motor = new Motor(this, yaw);
    this.arms = new Arms(this);
    this.intent.dir.set(Math.sin(yaw), 0, Math.cos(yaw));
  }

  get name(): string {
    return this.spec.name ?? this.info.name;
  }

  armOk(s: LimbSide): boolean {
    for (const id of ARM_CHAIN[s]) {
      const g = this.rag.seg[id];
      if (!g.attached || g.actuator === 'off') return false;
    }
    return this.rag.seg.chest.attached;
  }

  legOk(s: LimbSide): boolean {
    for (const id of LEG_CHAIN[s]) {
      const g = this.rag.seg[id];
      if (!g.attached || g.actuator === 'off') return false;
    }
    return true;
  }

  legCount(): number {
    return (this.legOk('L') ? 1 : 0) + (this.legOk('R') ? 1 : 0);
  }
  armCount(): number {
    return (this.armOk('L') ? 1 : 0) + (this.armOk('R') ? 1 : 0);
  }

  /** Конечность не отделена (может быть временно отключена дробящим ударом). */
  limbAttached(kind: 'arm' | 'leg', s: LimbSide): boolean {
    const chain = kind === 'arm' ? ARM_CHAIN[s] : LEG_CHAIN[s];
    if (kind === 'arm' && !this.rag.seg.chest.attached) return false;
    return chain.every((id) => this.rag.seg[id].attached);
  }

  legChain(s: LimbSide): SegId[] {
    return LEG_CHAIN[s];
  }

  canLocomote(): boolean {
    return this.status === 'active' && this.caps.move !== 'none';
  }

  weaponProfile(): ItemProfile | null {
    const h = this.caps.weaponHand;
    if (!h) return null;
    return this.hands[h]?.profile ?? null;
  }

  heldKinds(): Record<LimbSide, ItemKind | null> {
    return { L: this.hands.L?.profile.kind ?? null, R: this.hands.R?.profile.kind ?? null };
  }

  /** Бой окончен: новые атаки и отбивы не принимаются. */
  combatOver = false;
  private relaxedFor = 0;
  private readonly restIntent = makeIntent();

  endCombat(): void {
    this.combatOver = true;
    this.arms.clearBuffer();
    this.arms.reachItem = null;
    this.arms.aimPoint = null;
    this.focus = this.softAimTarget = this.motor.lookAt = null;
    this.followNearest = false;
    this.motor.noGetup = true;
    this.motor.crouchTarget = 0;
    if (this.motor.mode === 'getup') this.motor.setMode('fallen');
    this.clearControl();
  }

  private clearControl(): void {
    // Keep the fighter's own mutable direction vector, including during replay.
    const dir = this.intent.dir;
    Object.assign(this.intent, this.restIntent);
    this.intent.dir = dir.set(0, 0, 0);
  }
  /** Стендовое обездвиживание (кнопка события): передвижение недоступно. */
  immobile = false;
  /** Стендовая мишень: устойчивость корпуса не расходуется, части не отделяются. */
  invulnerable = false;
  headOutcome: 'neck' | 'crown' | null = null;
  /** Ручное управление игрока, включая клавиатуру. У ИИ остаётся его собственный курс. */
  followNearest = false;

  computeCaps(): CapResult {
    const c = this.computeCapsRaw();
    if (this.immobile) c.move = 'none';
    if (this.status !== 'active') {
      c.status = this.status;
      c.reason = this.statusReason;
      c.move = 'none';
      c.hasAttack = false;
    }
    return c;
  }

  private computeCapsRaw(): CapResult {
    return evaluateCapabilities({
      resilience: this.spec.resilience,
      specialist: this.info.weaponSpecialist,
      dominant: this.dominant,
      armOk: { L: this.armOk('L'), R: this.armOk('R') },
      legOk: { L: this.legOk('L'), R: this.legOk('R') },
      held: this.heldKinds(),
      armAttached: { L: this.limbAttached('arm', 'L'), R: this.limbAttached('arm', 'R') },
      legAttached: { L: this.limbAttached('leg', 'L'), R: this.limbAttached('leg', 'R') },
    });
  }

  /** Пересчитать функции после изменения тела/экипировки. Возвращает true при смене статуса. */
  refreshCaps(t: number): boolean {
    if (!this.armOk(this.dominant)) {
      const lostForGood = ARM_CHAIN[this.dominant].some((id) => !this.rag.seg[id].attached || this.rag.seg[id].actuator === 'off');
      if (lostForGood) this.mainArmLost = true;
    }
    const prevWeapon = this.caps.weaponHand;
    const prevMove = this.caps.move;
    this.caps = this.computeCaps();
    if (prevWeapon !== this.caps.weaponHand || prevMove !== this.caps.move) this.arms.interrupt();
    if (this.status === 'active' && this.caps.status !== 'active') {
      return this.leaveFight(this.caps.status, this.caps.reason, t);
    }
    return false;
  }

  leaveFight(status: Exclude<FighterStatus, 'active'>, reason: string, t: number): boolean {
    if (this.status !== 'active') return false;
    this.status = status;
    this.statusReason = reason;
    this.statusAt = t;
    this.arms.interrupt();
    for (const s of ['L', 'R'] as const) if (this.hands[s]) this.releaseItem(s, t);
    this.caps = this.computeCaps();
    return true;
  }

  equip(item: Item, hand: LimbSide, snap: boolean): void {
    const hd = this.rag.seg[ARM_CHAIN[hand][2]];
    if (!hd.attached) return;
    item.attach(hd.cache.body, hd.cache.rot, hd.cache.pos, { fighterId: this.id, slot: this.slot, hand }, snap);
    this.hands[hand] = item;
    this.rag.extra[hd.id].push(item.cache);
    this.grip[hand] = this.gripMax;
  }

  releaseItem(hand: LimbSide, t: number): Item | null {
    const item = this.hands[hand];
    if (!item) return null;
    item.release(t);
    const hd = ARM_CHAIN[hand][2];
    const list = this.rag.extra[hd];
    const i = list.indexOf(item.cache);
    if (i >= 0) list.splice(i, 1);
    this.hands[hand] = null;
    this.arms.interrupt();
    return item;
  }

  coreBodies(): BodyCache[] {
    const out = this.bodiesTmp;
    out.length = 0;
    for (const id of CORE_SEGS) if (this.rag.seg[id].attached) out.push(this.rag.seg[id].cache);
    return out;
  }

  /** Тело выше ног: ядро, руки, предметы в руках. */
  upperBodies(): BodyCache[] {
    const out = this.upperTmp;
    out.length = 0;
    for (const id of SEG_IDS) {
      if (id.startsWith('thigh') || id.startsWith('shin') || id.startsWith('foot')) continue;
      const s = this.rag.seg[id];
      if (!s.attached) continue;
      out.push(s.cache);
      for (const e of this.rag.extra[id]) out.push(e);
    }
    return out;
  }

  upperMass(): number {
    let m = 0;
    for (const b of this.upperBodies()) m += b.mass;
    return m;
  }

  groupMass(list: BodyCache[]): number {
    let m = 0;
    for (const b of list) m += b.mass;
    return m;
  }

  groupCom(list: BodyCache[], out: Vector3): Vector3 {
    out.set(0, 0, 0);
    let m = 0;
    for (const b of list) {
      out.addScaledVector(b.com, b.mass);
      m += b.mass;
    }
    return m > 0 ? out.multiplyScalar(1 / m) : out;
  }

  /** Кисть, которой можно ползти (свободная рабочая). */
  crawlArmSide(): LimbSide | null {
    const free = (['L', 'R'] as LimbSide[]).filter((s) => this.armOk(s) && !this.hands[s]);
    if (free.length === 0) return null;
    if (free.length === 1) return free[0];
    return this.motor.crawlCycles % 2 === 0 ? 'L' : 'R';
  }

  /** Доля веса рук и предметов, которую держат мышцы рук (по каждой руке). */
  readonly armHold: Record<LimbSide, number> = { L: 0, R: 0 };

  /** Масса, которую должна нести опора корпуса: ядро + неудерживаемая часть рук. */
  supportMass(): number {
    let m = 0;
    for (const id of CORE_SEGS) if (this.rag.seg[id].attached) m += this.rag.seg[id].cache.mass;
    for (const s of ['L', 'R'] as LimbSide[]) {
      let am = 0;
      for (const id of ARM_CHAIN[s]) {
        const g = this.rag.seg[id];
        if (!g.attached) continue;
        am += g.cache.mass;
        for (const e of this.rag.extra[id]) am += e.mass;
      }
      m += am * (1 - this.armHold[s]);
    }
    return m;
  }

  /** Компенсация веса удерживаемых рукой частей (мышцы держат руку и предмет). */
  private holdArms(dt: number): void {
    const g = 11 * dt;
    for (const s of ['L', 'R'] as LimbSide[]) {
      const chain = ARM_CHAIN[s];
      const ua = this.rag.seg[chain[0]];
      let k = 0;
      if (this.armOk(s) && this.rag.seg.chest.attached) k = Math.min(1, Math.max(0, (ua.muscleScale - 0.2) / 0.6));
      if (this.status !== 'active') k = 0;
      this.armHold[s] = k;
      if (k <= 0) continue;
      for (const id of chain) {
        const seg = this.rag.seg[id];
        if (!seg.attached) continue;
        seg.cache.body.applyImpulse({ x: 0, y: seg.cache.mass * g * k, z: 0 }, true);
        for (const e of this.rag.extra[id]) e.body.applyImpulse({ x: 0, y: e.mass * g * k, z: 0 }, true);
      }
    }
  }

  /** Обновление перед физическим шагом. */
  prePhysics(dt: number, t: number): void {
    if (this.combatOver) this.clearControl();
    const resting = this.status !== 'active' || (this.combatOver && this.motor.mode !== 'stand');
    if (resting && !this.relaxedFor) {
      this.rag.supportLanding(false);
      if (this.status !== 'active') this.rag.beginPassiveFall();
    }
    this.relaxedFor = resting ? this.relaxedFor + dt : 0;
    if (this.relaxedFor >= 1.2 && this.relaxedFor - dt < 1.2) {
      this.motor.pelvis.body.setAdditionalSolverIterations(6);
      for (const id of SEG_IDS) {
        const s = this.rag.seg[id];
        if (!s.attached) continue;
        s.cache.body.setAngularDamping(8);
        s.cache.body.setLinearDamping(1.6);
      }
    }
    if (this.relaxedFor >= 1.2) {
      this.rag.tuning.predictFall = 0;
      // No zero impulses or posture servo waking the island. Links still protect the joints.
      for (const id of SEG_IDS) this.rag.seg[id].muscleScale = 0;
      this.rag.applyLimits(dt);
      return;
    }
    this.motor.update(dt, t);
    if (!resting) this.rag.supportLanding(this.motor.mode === 'fallen' && !this.arms.kickActive);
    this.arms.update(dt, t);
    if (this.motor.mode === 'fallen' || this.motor.mode === 'getup') this.motor.recovery.update(this.motor);
    this.holdArms(dt);
    servoItem(this, 'L', dt);
    servoItem(this, 'R', dt);
    // Лёжа мышцы только внутренние: они меняют позу, но не двигают тело как целое.
    // стоя корпус держит опорное управление; при подъёме мышцы корпуса внутренние, ноги — опорные
    this.rag.tuning.reaction = this.motor.mode === 'stand' || this.motor.mode === 'getup' ? 0 : 1;
    this.rag.tuning.reactionLegs = this.motor.mode === 'getup' ? 0 : undefined;
    const m = this.motor.mode;
    this.rag.tuning.reducedInertia = m === 'getup' || m === 'down' || (m === 'fallen' && !this.arms.kickActive) || this.status !== 'active';
    this.rag.tuning.recovery = m === 'getup' || (m === 'fallen' && !this.arms.kickActive);
    // A single mobile leg needs more anticipation, but a softer stop during a hop.
    this.rag.tuning.predictFall = !resting && this.caps.move !== 'crawl' && this.rag.tuning.recovery
      ? this.caps.move === 'hop' ? 1.4 : 1.23 : 0;
    this.rag.tuning.striding = this.motor.trackingStride;
    this.rag.tuning.damping = this.rag.tuning.recovery ? 10 : this.motor.idle.active ? 36 : undefined;
    if (resting || this.headOutcome) {
      const fade = this.headOutcome ? 0 : Math.min(1, (1.2 - this.relaxedFor) / 0.9);
      for (const id of SEG_IDS) this.rag.seg[id].muscleScale *= fade;
    }
    if (this.partial && (this.partial.until <= t || m !== 'stand' || this.status !== 'active'
        || !this.rag.seg[this.partial.seg].attached)) this.partial = null;
    this.rag.applyMuscles(dt, this.partial?.seg);
    this.motor.loadFeet(dt);
    for (const s of ['L', 'R'] as LimbSide[]) {
      const it = this.hands[s];
      if (it) it.updateGrip(dt);
      if (t >= this.gripPauseUntil[s]) this.grip[s] = Math.min(this.gripMax, this.grip[s] + 0.18 * this.gripMax * dt);
    }
    for (const id of SEG_IDS) {
      const g = this.rag.seg[id];
      if (g.actuator === 'weak' && t >= g.weakTimer) g.actuator = 'ok';
      // дробящее отключение временное: привод возвращается сначала ослабленным
      if (g.actuator === 'off' && g.attached && t >= g.offUntil) {
        g.actuator = 'weak';
        g.weakTimer = t + 1.0;
      }
      if (g.load > 0 && t >= g.loadPause) g.load = Math.max(0, g.load - 15 * dt);
    }
  }

  /** Расстояние между тазами по земле. */
  distTo(o: Fighter): number {
    const a = this.rag.seg.pelvis.cache.pos;
    const b = o.rag.seg.pelvis.cache.pos;
    return Math.hypot(a.x - b.x, a.z - b.z);
  }

  pelvisPos(): Vector3 {
    return this.rag.seg.pelvis.cache.pos;
  }

  isThreat(): boolean {
    return this.status === 'active';
  }

  dispose(): void {
    this.rag.dispose();
  }
}

export { isWeapon };
