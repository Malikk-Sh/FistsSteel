import { Quaternion, Vector3 } from 'three';
import type { BodyCache, RAPIER } from '../physics';
import type { SegId } from './skeleton';

const D = Math.PI / 180;
type Bounds = readonly [number, number];
export interface JointProfile {
  neutral: Quaternion;
  axis: 'X' | 'Y';
  x: Bounds;
  z: Bounds;
  twist: Bounds;
  soft: number;
  damping: number;
  maxTorque: number;
}

function profile(x: Bounds, z: Bounds, twist: Bounds, soft: number, damping: number, maxTorque: number, mirror = false): JointProfile {
  const rad = (a: Bounds, flip = false): Bounds => flip ? [-a[1] * D, -a[0] * D] : [a[0] * D, a[1] * D];
  // In the bind pose all segment frames coincide. Left is local +X.
  return { neutral: new Quaternion(), axis: 'Y', x: rad(x), z: rad(z, mirror), twist: rad(twist, mirror),
    soft: soft * D, damping, maxTorque };
}

function hinge(lo: number, hi: number, torque: number): JointProfile {
  return { ...profile([0, 0], [0, 0], [0, 0], 5, 28, torque), axis: 'X', twist: [lo, hi] };
}

// Combined ranges for this skeleton (no independent clavicle or forearm roll).
const shoulder = (right: boolean) => profile([-166, 68], [-62, 155], [-120, 110], 10, 30, 94, right);
const wrist = (right: boolean) => profile([-84, 108], [-91, 63], [-100, 116], 5, 42, 28, right);
const hip = (right: boolean) => profile([-131, 47], [-42, 71], [-60, 65], 8, 38, 150, right);
const ankle = (right: boolean) => profile([-62, 48], [-43, 42], [-43, 45], 5, 42, 58, right);
export const JOINTS: Record<Exclude<SegId, 'pelvis'>, JointProfile> = {
  head: profile([-49, 56], [-38, 38], [-74, 74], 7, 42, 48),
  lumbar: profile([-28, 38], [-26, 26], [-32, 32], 5, 42, 165),
  chest: profile([-34, 43], [-30, 30], [-46, 46], 6, 42, 156),
  upperArmL: shoulder(false), upperArmR: shoulder(true),
  foreArmL: hinge(-2.6, 0.05, 54), foreArmR: hinge(-2.6, 0.05, 54),
  handL: wrist(false), handR: wrist(true),
  thighL: hip(false), thighR: hip(true),
  shinL: hinge(-0.05, 2.5, 98), shinR: hinge(-0.05, 2.5, 98),
  footL: ankle(false), footR: ankle(true),
};

export function coneRadius(p: JointProfile, x: number, z: number): number {
  const a = x < 0 ? p.x[0] : p.x[1], b = z < 0 ? p.z[0] : p.z[1];
  return 1 / Math.sqrt(x * x / (a * a) + z * z / (b * b));
}
const q = new Quaternion(), axis = new Vector3(), frame = new Quaternion(), local = new Vector3();
const bounded = (x: number, range: Bounds) => Math.min(range[1], Math.max(range[0], x));

/** q = neutral · swing(XZ) · twist(Y). Angles in radians. No world Euler angles. */
export class JointAngles {
  x = 1;
  z = 0;
  swing = 0;
  radius = 0;
  twist = 0;
  excess = 0;

  read(p: JointProfile, relative: Quaternion): this {
    q.copy(p.neutral).invert().multiply(relative);
    // Canonical hemisphere, including the singular half turn.
    const hinge = p.axis === 'X';
    const u = hinge ? q.x : q.y;
    const sign = (q.w || u || q.x || q.z) < 0 ? -1 : 1;
    const n = Math.sqrt(q.w * q.w + u * u);
    this.twist = n < 1e-8 ? 0 : 2 * Math.atan2(sign * u, sign * q.w);
    if (!hinge) {
      const m = Math.sqrt(q.x * q.x + q.z * q.z);
      this.swing = 2 * Math.atan2(m, n);
      if (m < 1e-8) { this.x = 1; this.z = 0; }
      else if (n < 1e-8) { this.x = sign * q.x / m; this.z = sign * q.z / m; }
      else {
        this.x = (q.x * q.w + q.z * q.y) / (n * m);
        this.z = (q.z * q.w - q.x * q.y) / (n * m);
      }
      this.radius = coneRadius(p, this.x, this.z);
    } else this.radius = this.swing = 0;
    this.excess = Math.max(0, this.swing - this.radius, this.twist - p.twist[1], p.twist[0] - this.twist);
    return this;
  }

  measure(p: JointProfile, parent: Quaternion, child: Quaternion): this {
    return this.read(p, relative.copy(parent).invert().multiply(child));
  }
}
const relative = new Quaternion(), a = new JointAngles();

export function limitTarget(p: JointProfile, target: Quaternion): void {
  a.read(p, target);
  if (!a.excess && (p.axis !== 'X' || Math.abs(target.y) + Math.abs(target.z) < 1e-8)) return;
  const t = bounded(a.twist, p.twist) * 0.5;
  if (p.axis === 'X') target.set(Math.sin(t), 0, 0, Math.cos(t));
  else {
    const s = 0.5 * Math.min(a.swing, a.radius);
    const st = Math.sin(t), ct = Math.cos(t), ss = Math.sin(s), cs = Math.cos(s);
    target.set((a.x * ct - a.z * st) * ss, cs * st, (a.z * ct + a.x * st) * ss, cs * ct);
  }
  target.premultiply(p.neutral);
}

/** Rapier 0.21 exposes multi-axis stops on the raw set. They participate in
 * the same solver iterations as ground contact, even without muscle drives.
 * These outer component bounds supplement the directional cone. */
export function installStops(world: RAPIER.World, j: RAPIER.ImpulseJoint, p: JointProfile): void {
  if (p.axis === 'X') {
    (j as RAPIER.RevoluteImpulseJoint).setLimits(...p.twist);
  } else {
    const set = world.impulseJoints.raw;
    set.jointSetLimits(j.handle, 3, ...p.x);
    set.jointSetLimits(j.handle, 4, ...p.twist);
    set.jointSetLimits(j.handle, 5, ...p.z);
  }
}

// Inverse inertia along the constraint normal. Rapier computes these principal
// moments from collider geometry and mass, including changes after a cut.
function compliance(b: BodyCache): number {
  frame.copy(b.rot).multiply(b.ipFrame).invert();
  local.copy(axis).applyQuaternion(frame);
  return local.x ** 2 / Math.max(b.ip.x, 1e-5) + local.y ** 2 / Math.max(b.ip.y, 1e-5)
    + local.z ** 2 / Math.max(b.ip.z, 1e-5);
}

function resist(p: JointProfile, parent: BodyCache, child: BodyCache, error: number, dt: number, lookahead: number): void {
  const u = parent.body.angvel(), v = child.body.angvel();
  const speed = axis.x * (v.x - u.x) + axis.y * (v.y - u.y) + axis.z * (v.z - u.z);
  // Predict only motion towards the boundary. Never brake a return.
  const projected = error + Math.max(0, speed) * lookahead;
  if (projected <= -p.soft) return;
  const ramp = Math.min(1, 1 + projected / p.soft);
  // Unilateral brake, with a bounded inward bias beyond the boundary.
  const dv = speed + Math.min(4, Math.max(0, error) * 0.32 / dt);
  if (dv <= 0) return;
  const gain = 1 - Math.exp(-p.damping * (dt + lookahead) * ramp * ramp);
  const impulse = Math.min(p.maxTorque * dt, gain * dv / (compliance(parent) + compliance(child)));
  if (impulse < 1e-6) return;
  axis.multiplyScalar(impulse);
  parent.body.applyTorqueImpulse(axis, false);
  child.body.applyTorqueImpulse(axis.negate(), false);
}

function resistLimit(p: JointProfile, parent: BodyCache, child: BodyCache, dt: number, forecast: number): void {
  const lookahead = forecast * dt;
  const warning = p.soft + Math.min(.61, lookahead * (parent.ang.length() + child.ang.length()));
  if (p.axis === 'Y' && a.swing > a.radius - warning) {
    axis.set(a.x, 0, a.z).applyQuaternion(p.neutral).applyQuaternion(parent.rot);
    resist(p, parent, child, a.swing - a.radius, dt, lookahead);
  }
  const sign = a.twist < 0 ? -1 : 1;
  const error = sign * (a.twist - p.twist[sign < 0 ? 0 : 1]);
  if (error > -warning) {
    if (p.axis === 'X') axis.set(sign, 0, 0).applyQuaternion(parent.rot);
    else axis.set(0, sign, 0).applyQuaternion(child.rot);
    resist(p, parent, child, error, dt, lookahead);
  }
}

/** In a loaded joint (especially one pinned against the floor), a torque before
 * the solver can be cancelled by contact friction. Supply local, one-sided
 * stops for a persistent violation to the same solver that handles friction.
 * Rapier 0.21 constrains sin(angle/2) of each local quaternion component.
 * Advance a stop by at most 1.6 rad/s and release it on the way back in. */
export class ConeStop {
  private duration = 0;
  private active = false;
  private readonly lo = new Float64Array(3);
  private readonly hi = new Float64Array(3);

  update(world: RAPIER.World, j: RAPIER.ImpulseJoint, p: JointProfile, parent: BodyCache, child: BodyCache, dt: number, relaxed: boolean, forecast = 0) {
    if (child.body.isSleeping() && parent.body.isSleeping()) return;
    const r = a.measure(p, parent.rot, child.rot);
    resistLimit(p, parent, child, dt, forecast);
    if (p.axis === 'X') return;
    if (r.excess < 0.002) {
      this.duration = 0;
      if (this.active && r.swing < r.radius - p.soft && r.twist > p.twist[0] + p.soft && r.twist < p.twist[1] - p.soft) {
        installStops(world, j, p);
        this.active = false;
      }
      return;
    }
    this.duration += dt;
    if (!this.active) {
      if (this.duration < (forecast ? (forecast > 1.3 ? dt * 2 : dt) : relaxed ? .1 : .35)) return;
      this.lo[0] = p.x[0]; this.lo[1] = p.twist[0]; this.lo[2] = p.z[0];
      this.hi[0] = p.x[1]; this.hi[1] = p.twist[1]; this.hi[2] = p.z[1];
      this.active = true;
    }
    const sign = q.w < 0 ? -1 : 1;
    const swing = Math.min(r.swing, Math.max(r.radius - 0.006, r.swing - 1.6 * dt));
    const scale = r.swing > 1e-6 ? Math.sin(swing/2) / Math.sin(r.swing/2) : 1;
    const twist = bounded(r.twist, p.twist);
    const y = Math.abs(twist - r.twist) < 1e-6 ? 1 :
      Math.sin(Math.max(Math.abs(twist) - 0.006, Math.abs(r.twist) - 1.6 * dt) / 2) / Math.sin(Math.abs(r.twist)/2);
    this.set(world, j, 3, q.x * sign, scale);
    this.set(world, j, 4, q.y * sign, y);
    this.set(world, j, 5, q.z * sign, scale);
  }

  private set(world: RAPIER.World, j: RAPIER.ImpulseJoint, index: 3 | 4 | 5, component: number, scale: number) {
    const i = index - 3;
    let lo = this.lo[i], hi = this.hi[i];
    if (scale < 1 && Math.abs(component) > 0.01) {
      const bound = 2 * Math.asin(Math.min(1, Math.abs(component) * scale));
      if (component > 0) hi = Math.min(hi, bound);
      else lo = Math.max(lo, -bound);
    }
    if (this.lo[i] === lo && this.hi[i] === hi) return;
    this.lo[i] = lo;
    this.hi[i] = hi;
    world.impulseJoints.raw.jointSetLimits(j.handle, index, lo, hi);
  }
}
