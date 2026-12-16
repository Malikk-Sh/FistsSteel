import { Vector3 } from 'three';
import { SEG_IDS } from '../body/skeleton';
import { GRAVITY } from '../constants';
import { clamp, smoothstep } from '../math';
import type { BodyCache } from '../physics';
import type { Motor } from './Motor';

const span = new Vector3(),
  tmp = new Vector3();

export type BalanceState =
  | 'Stable'
  | 'Leaning'
  | 'Recovering'
  | 'CompensatingStep'
  | 'Stumbling'
  | 'Falling'
  | 'Grounded'
  | 'GettingUp';

/** World-space support capsule, extrapolated mass centre and stance transfer. */
export class BalanceController {
  readonly com = new Vector3();
  readonly velocity = new Vector3();
  readonly projected = new Vector3();
  readonly capture = new Vector3();
  readonly correction = new Vector3();
  readonly nearest = new Vector3();
  mass = 0;
  contacts = 0;
  unsupported = 0;
  margin = 0;
  transfer = 0;
  stride = 0;
  flex = 0;
  lean = 0;
  state: BalanceState = 'Stable';
  readonly catchStep = new Vector3();
  private grace = 0;
  private danger = 0;
  private blocked = false;
  private add(b: BodyCache): void {
    this.mass += b.mass;
    this.com.addScaledVector(b.com, b.mass);
    this.velocity.addScaledVector(b.lin, b.mass);
  }

  measure(m: Motor, dt: number): void {
    const f = m.f;
    this.mass = 0;
    this.com.setScalar(0);
    this.velocity.setScalar(0);
    for (const id of SEG_IDS) {
      const s = f.rag.seg[id];
      if (!s.attached) continue;
      this.add(s.cache);
      for (const b of f.rag.extra[id]) this.add(b);
    }
    const inv = 1 / Math.max(this.mass, 0.001);
    this.velocity.multiplyScalar(inv);
    this.com.multiplyScalar(inv);
    this.projected.copy(this.com).setY(0);
    const { L, R } = m.feet;
    this.contacts = +L.grounded + +R.grounded;
    this.unsupported = this.contacts ? 0 : this.unsupported + dt;
    const time = Math.sqrt(clamp(this.com.y, 0.1, 1.3) / GRAVITY);
    this.capture.copy(this.projected).addScaledVector(this.velocity, time).setY(0);
    // Compare with the moving support frame. Do not treat commanded speed as a shove.
    tmp.copy(this.capture).addScaledVector(m.moveVel, -time);
    if (this.contacts === 2) {
      span.subVectors(L.contactPoint, R.contactPoint).setY(0);
      this.nearest
        .copy(R.contactPoint)
        .addScaledVector(
          span,
          clamp((tmp.dot(span) - R.contactPoint.dot(span)) / Math.max(0.0001, span.lengthSq()), 0, 1),
        );
    } else this.nearest.copy(L.grounded ? L.contactPoint : R.grounded ? R.contactPoint : m.pelvis.pos);
    this.nearest.y = 0;
    this.correction.subVectors(tmp, this.nearest);
    this.margin = (this.contacts ? 0.092 : 0) - this.correction.length();
  }

  /** Bounded recovery window. New steps cannot indefinitely extend it. */
  recover(m: Motor, dt: number): void {
    const f = m.f;
    this.catchStep.setScalar(0);
    if (m.mode !== 'stand' || f.status !== 'active') {
      this.state =
        m.mode === 'getup' ? 'GettingUp' : m.pelvis.pos.y > 0.38 || m.pelvis.lin.y < -0.65 ? 'Falling' : 'Grounded';
      this.grace = this.danger = 0;
      return;
    }
    const speedError = Math.hypot(this.velocity.x - m.moveVel.x, this.velocity.z - m.moveVel.z);
    const step = f.caps.move === 'walk' && !f.arms.kickActive && !f.arms.reachItem && !f.combatOver;
    const external =
      m.knockVel.lengthSq() > 0.075 ||
      m.staggerUntil > f.sim.time ||
      (!m.traveling &&
        m.modeT > 0.55 &&
        !f.arms.isAttacking() &&
        !f.arms.isPreparing() &&
        !f.intent.active &&
        speedError > 1.02 &&
        this.margin < -0.14 &&
        !f.intent.aimActive);
    if (!step || (!external && this.grace <= 0)) {
      this.state = this.margin < -0.11 && !m.idle.active ? 'Leaning' : 'Stable';
      this.danger = this.grace = 0;
      return;
    }
    m.idle.leave();
    if (external && this.grace <= 0) this.grace = 0.84;
    this.grace -= dt;
    const deficit = -this.margin;
    if (deficit < 0.05 && speedError < 0.36) {
      this.state = 'Recovering';
      this.grace = Math.min(this.grace, 0.18);
      this.danger = 0;
      return;
    }
    this.state = deficit > 0.35 || speedError > 1.65 ? 'Stumbling' : deficit > 0.135 ? 'CompensatingStep' : 'Leaning';
    if (this.state === 'CompensatingStep' || this.state === 'Stumbling') {
      this.catchStep.copy(this.correction).clampLength(0, 0.31);
      const p = m.pelvis.pos;
      this.blocked = Math.hypot(p.x + this.catchStep.x, p.z + this.catchStep.z) > f.sim.arena.radius - 0.24;
      for (const other of f.sim.fighters) {
        if (other === f) continue;
        const q = other.pelvisPos();
        if (Math.hypot(p.x + this.catchStep.x - q.x, p.z + this.catchStep.z - q.z) < 0.42) this.blocked = true;
      }
      if (this.blocked) this.catchStep.multiplyScalar(0.32);
      // Combat knockback already supplies a compensating step and its velocity.
      if (m.knockVel.lengthSq() > 0.0001 || m.staggerUntil > f.sim.time) this.catchStep.setScalar(0);
      const lost =
        this.unsupported > 0.19 || (deficit > 0.46 && (this.blocked || m.uprightness() < 0.79)) || deficit > 0.82;
      this.danger = lost ? this.danger + dt : Math.max(0, this.danger - dt);
      if (this.danger > 0.14) {
        m.setMode('fallen');
        this.state = 'Falling';
      }
    }
  }

  coordinate(m: Motor, dt: number, acceleration: number): void {
    if (m.mode !== 'stand' || m.gait === 'idle' || m.idle.active) {
      this.transfer = this.flex = this.stride = this.lean = 0;
      return;
    }
    const { L, R } = m.feet;
    const swing = L.swing ? L : R.swing ? R : null;
    const side = L.swing ? 1 : -1;
    const t = swing?.t ?? 0;
    const speed = m.moveVel.length();
    const weight = swing ? -side * (1 - smoothstep(0.57, 1, t)) : 0;
    const stride = swing ? -side * Math.cos(Math.PI * t) * clamp(speed * 0.48, 0, 1) : 0;
    const mix = 1 - Math.exp(-dt * 19);
    this.transfer += (weight - this.transfer) * mix;
    this.stride += (stride - this.stride) * mix;
    this.flex = 0.024 + 0.012 * Math.cos(2 * Math.PI * t) + 0.022 * Math.max(L.load, R.load);
    this.lean += (clamp(acceleration * 0.005, -0.065, 0.055) - this.lean) * mix;
  }
}
