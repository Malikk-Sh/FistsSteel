import { Quaternion, Vector3 } from 'three';
import { LEG_CHAIN, sideSign, type LimbSide } from '../body/skeleton';
import { clamp, smoothstep, wrapAngle, yawOf } from '../math';
import type { Motor } from './Motor';

export type Gait =
  | 'idle'
  | 'slow'
  | 'walk'
  | 'fast'
  | 'run'
  | 'side'
  | 'back'
  | 'diagonal'
  | 'turn'
  | 'catch'
  | 'brake';
type Phase = 'support' | 'transfer' | 'heel' | 'toe' | 'swing' | 'approach' | 'touch' | 'load';
const delta = new Vector3(),
  inv = new Quaternion(),
  dir = new Vector3();

export class FootCycle {
  readonly plant = new Vector3();
  readonly from = new Vector3();
  readonly to = new Vector3();
  readonly target = new Vector3();
  readonly contactPoint = new Vector3();
  private readonly patch = new Vector3();
  private readonly pin = new Vector3();
  private readonly local = new Vector3();
  grounded = false;
  swing = false;
  t = 0;
  dur = 0.25;
  phase: Phase = 'support';
  yaw: number;
  roll = 0;
  lift = 0;
  bow = 0;
  slip = 0;
  load = 0;
  private air = 0;
  private waiting = false;
  private overrun = 0;
  private startYaw = 0;

  constructor(
    readonly side: LimbSide,
    ankle: Vector3,
    heading: number,
  ) {
    this.plant.copy(ankle);
    this.from.copy(ankle);
    this.to.copy(ankle);
    this.target.copy(ankle);
    this.yaw = heading + sideSign(side) * 0.12;
  }

  reset(heading: number): void {
    this.swing = this.waiting = this.grounded = false;
    this.air = this.load = this.roll = this.slip = 0;
    this.phase = 'support';
    this.yaw = heading + sideSign(this.side) * 0.12;
  }

  begin(m: Motor, duration: number, height: number, arc: number): void {
    this.swing = this.waiting = true;
    this.air = this.overrun = this.t = this.load = 0;
    this.dur = duration;
    this.startYaw = this.yaw;
    this.lift = height;
    this.bow = arc * sideSign(this.side);
    if (arc) m.f.rag.jointWorld(LEG_CHAIN[this.side][2], this.from).y = 0;
    else this.from.copy(this.plant);
  }

  bound(radius: number): void {
    const d = this.to.lengthSq();
    if (d > radius * radius) this.to.multiplyScalar(radius / Math.sqrt(d));
  }

  path(t: number, heading: number, out: Vector3): Vector3 {
    const k = this.bow ? smoothstep(0.09, 0.94, t) : smoothstep(0, 1, t);
    const arc = Math.sin(Math.PI * (this.bow ? smoothstep(0.06, 1, t) : t));
    out.lerpVectors(this.from, this.to, k);
    out.x += Math.cos(heading) * this.bow * arc;
    out.z -= Math.sin(heading) * this.bow * arc;
    out.y = arc * this.lift;
    return out;
  }

  travel(heading: number, backward: number): void {
    const t = this.t;
    const k = this.bow ? smoothstep(0.09, 0.94, t) : smoothstep(0, 1, t);
    const yaw = heading + sideSign(this.side) * 0.12;
    this.yaw = this.startYaw + wrapAngle(yaw - this.startYaw) * k;
    this.path(t, heading, this.target);
    this.roll =
      (0.3 * Math.sin(Math.PI * smoothstep(0.07, 0.55, t)) - 0.18 * Math.sin(Math.PI * smoothstep(0.5, 1, t))) *
      (1 - 1.6 * backward);
    if (this.waiting)
      this.phase = t < 0.09 ? 'transfer' : t < 0.18 ? 'heel' : t < 0.3 ? 'toe' : t < 0.76 ? 'swing' : 'approach';
    if (t >= 1) {
      this.swing = false;
      this.plant.copy(this.to);
      this.roll = 0;
    }
  }

  /** Only the first loaded contact after flight can consume this stride. */
  confirm(m: Motor, dt: number): void {
    const f = m.f,
      seg = f.rag.seg[LEG_CHAIN[this.side][2]],
      b = seg.cache;
    if (
      m.mode !== 'stand' ||
      !f.legOk(this.side) ||
      (f.arms.kickActive && f.arms.kLeg === this.side) ||
      f.caps.move === 'hop'
    ) {
      this.reset(m.heading);
      return;
    }
    const last = this.grounded;
    this.grounded = m.footContact(this.side);
    this.slip = 0;
    this.load = Math.max(0, this.load - dt * 10);
    // A shuffle without takeoff is silent. Do not let a missed landing fire
    // on an unrelated loss of support much later.
    if (this.waiting && !this.swing && ((!this.air && this.grounded) || (this.overrun += dt) > 0.16)) {
      this.waiting = false;
    }
    if (!this.waiting) this.phase = this.load > 0 ? 'load' : 'support';
    if (!this.grounded) {
      if (this.waiting) this.air++;
      return;
    }
    if (!last || (this.waiting && this.air)) {
      if (!f.rag.pw.solePoint(seg.collider, this.contactPoint)) {
        this.grounded = false;
        return;
      }
      this.pin.copy(this.contactPoint);
      this.local.subVectors(this.pin, b.pos).applyQuaternion(inv.copy(b.rot).invert());
    } else {
      this.contactPoint.copy(this.local).applyQuaternion(b.rot).add(b.pos);
      // During roll the original heel anchor may be off the ground.
      // Compare the same material point at the current loaded patch in both poses.
      if (!this.swing && m.gait !== 'idle' && f.rag.pw.solePoint(seg.collider, this.patch)) {
        delta
          .subVectors(this.patch, b.pos)
          .applyQuaternion(inv.copy(b.rot).invert())
          .applyQuaternion(b.prevRot)
          .add(b.prevPos)
          .sub(this.patch);
        this.slip = Math.hypot(delta.x, delta.z);
      }
    }
    if (!this.waiting || !this.air || this.t < 0.38) return;
    this.waiting = false;
    this.load = 1;
    // A toe that stayed loaded through lift-off can take weight, but cannot land twice.
    if (last) {
      this.phase = 'load';
      return;
    }
    this.phase = 'touch';
    const speed = Math.hypot(m.pelvis.lin.x, m.pelvis.lin.z);
    const intensity = clamp(0.12 + speed * 0.09 + Math.max(0, -b.stepLin.y) * 0.23, 0.12, 1);
    dir.set(0, 0, 1).applyQuaternion(b.rot);
    f.sim.emitStep(f, this.side, this.contactPoint, intensity, speed, yawOf(dir.x, dir.z));
  }

  /** Finite ground reaction. The leg takes up the load supplied by the root servo.
   * Use live velocity after joint drives, never edit positions or zero velocities. */
  support(m: Motor, dt: number, share: number): void {
    const leg = LEG_CHAIN[this.side],
      foot = m.f.rag.seg[leg[2]].cache;
    if (this.swing && this.t > 0.09 && this.waiting) {
      // Internal hip/foot pair. Track the moving ankle, then slow the foot before contact.
      const v = foot.body.linvel();
      const fwd = dir.set(0, 0, 1).applyQuaternion(foot.rot);
      delta.subVectors(this.target, foot.pos).addScaledVector(fwd, 0.055);
      delta.y = this.target.y + 0.044 - foot.pos.y;
      delta.multiplyScalar(32);
      // A jogging foot must overtake the pelvis, then shed its speed before loading.
      if (m.sprint) delta.addScaledVector(m.moveVel, 2.5 * (m.sprint * (1 - smoothstep(0.72, 1, this.t))));
      delta.x -= v.x;
      delta.y -= v.y;
      delta.z -= v.z;
      delta.multiplyScalar(0.82).clampLength(0, dt * 290);
      foot.body.applyImpulse(delta, true);
      m.pelvis.body.applyImpulse(delta.negate(), true);
      return;
    }
    if (!this.grounded) return;
    const v = foot.body.velocityAtPoint(this.contactPoint);
    // A short peak in ground reaction absorbs the landing, then returns to stance load.
    const limit = share * dt * (485 + 400 * this.load) * smoothstep(0.02, 0.26, m.modeT);
    delta.subVectors(this.pin, this.contactPoint).setY(0).clampLength(0, 0.045).multiplyScalar(15);
    delta.x -= v.x;
    delta.z -= v.z;
    delta.multiplyScalar(2.4 + 2 * this.load).clampLength(0, limit * 0.88);
    delta.y = -limit * 0.58;
    foot.body.applyImpulse(delta, true);
  }
}
