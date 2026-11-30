import { Quaternion, Vector3 } from 'three';

export const V = (x = 0, y = 0, z = 0) => new Vector3(x, y, z);
export const UP = Object.freeze(new Vector3(0, 1, 0)) as Vector3;
export const TAU = Math.PI * 2;

export function clamp(x: number, a: number, b: number): number {
  return x < a ? a : x > b ? b : x;
}
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
export function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}
export function easeInOut(t: number): number {
  t = clamp(t, 0, 1);
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}
export function wrapAngle(a: number): number {
  while (a > Math.PI) a -= TAU;
  while (a < -Math.PI) a += TAU;
  return a;
}
/** Поворот угла a к b не более чем на maxStep. */
export function approachAngle(a: number, b: number, maxStep: number): number {
  const d = wrapAngle(b - a);
  if (Math.abs(d) <= maxStep) return b;
  return a + Math.sign(d) * maxStep;
}
export function approach(a: number, b: number, maxStep: number): number {
  if (Math.abs(b - a) <= maxStep) return b;
  return a + Math.sign(b - a) * maxStep;
}
/** Угол направления в плоскости XZ: 0 = +Z, положительный — к +X. */
export function yawOf(x: number, z: number): number {
  return Math.atan2(x, z);
}
export function dirFromYaw(yaw: number, out = new Vector3()): Vector3 {
  return out.set(Math.sin(yaw), 0, Math.cos(yaw));
}
export function quatFromYaw(yaw: number, out = new Quaternion()): Quaternion {
  return out.setFromAxisAngle(UP, yaw);
}

/** Кватернион из ортонормированного базиса (столбцы x, y, z). */
export function quatFromBasis(x: Vector3, y: Vector3, z: Vector3, out = new Quaternion()): Quaternion {
  // Matrix3 -> Matrix4-like conversion manually (three only has setFromRotationMatrix on Matrix4)
  const m11 = x.x, m12 = y.x, m13 = z.x;
  const m21 = x.y, m22 = y.y, m23 = z.y;
  const m31 = x.z, m32 = y.z, m33 = z.z;
  const trace = m11 + m22 + m33;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1.0);
    out.w = 0.25 / s;
    out.x = (m32 - m23) * s;
    out.y = (m13 - m31) * s;
    out.z = (m21 - m12) * s;
  } else if (m11 > m22 && m11 > m33) {
    const s = 2.0 * Math.sqrt(1.0 + m11 - m22 - m33);
    out.w = (m32 - m23) / s;
    out.x = 0.25 * s;
    out.y = (m12 + m21) / s;
    out.z = (m13 + m31) / s;
  } else if (m22 > m33) {
    const s = 2.0 * Math.sqrt(1.0 + m22 - m11 - m33);
    out.w = (m13 - m31) / s;
    out.x = (m12 + m21) / s;
    out.y = 0.25 * s;
    out.z = (m23 + m32) / s;
  } else {
    const s = 2.0 * Math.sqrt(1.0 + m33 - m11 - m22);
    out.w = (m21 - m12) / s;
    out.x = (m13 + m31) / s;
    out.y = (m23 + m32) / s;
    out.z = 0.25 * s;
  }
  return out.normalize();
}

/**
 * Базис по направлению оси Y и "передней" подсказке для Z.
 * yDir — куда смотрит локальная +Y, zHint — примерное направление локальной +Z.
 */
export function quatFromYZ(yDir: Vector3, zHint: Vector3, out = new Quaternion()): Quaternion {
  const y = _t1.copy(yDir).normalize();
  const z = _t2.copy(zHint).addScaledVector(y, -zHint.dot(y));
  if (z.lengthSq() < 1e-8) {
    // запасной вариант
    z.set(0, 0, 1).addScaledVector(y, -y.z);
    if (z.lengthSq() < 1e-8) z.set(1, 0, 0).addScaledVector(y, -y.x);
  }
  z.normalize();
  const x = _t3.crossVectors(y, z).normalize();
  return quatFromBasis(x, y, z, out);
}
const _t1 = new Vector3();
const _t2 = new Vector3();
const _t3 = new Vector3();

/** Вектор поворота (ось * угол) из кватерниона, кратчайший путь. */
export function rotVecFromQuat(q: Quaternion, out = new Vector3()): Vector3 {
  let { x, y, z, w } = q;
  if (w < 0) {
    x = -x; y = -y; z = -z; w = -w;
  }
  const s = Math.sqrt(x * x + y * y + z * z);
  if (s < 1e-9) return out.set(0, 0, 0);
  const angle = 2 * Math.atan2(s, w);
  const k = angle / s;
  return out.set(x * k, y * k, z * k);
}

export function quatToArray(q: Quaternion): [number, number, number, number] {
  return [q.x, q.y, q.z, q.w];
}

/** Симметричная матрица 3x3 в виде 6 чисел: xx, yy, zz, xy, xz, yz. */
export class Sym3 {
  xx = 0; yy = 0; zz = 0; xy = 0; xz = 0; yz = 0;
  reset(): this {
    this.xx = this.yy = this.zz = this.xy = this.xz = this.yz = 0;
    return this;
  }
  /** Добавить R diag(d) R^T, где R — поворот q. */
  addRotatedDiag(q: Quaternion, d: Vector3): this {
    // Столбцы R
    const c0 = _a.set(1, 0, 0).applyQuaternion(q);
    const c1 = _b.set(0, 1, 0).applyQuaternion(q);
    const c2 = _c.set(0, 0, 1).applyQuaternion(q);
    const dx = d.x, dy = d.y, dz = d.z;
    this.xx += dx * c0.x * c0.x + dy * c1.x * c1.x + dz * c2.x * c2.x;
    this.yy += dx * c0.y * c0.y + dy * c1.y * c1.y + dz * c2.y * c2.y;
    this.zz += dx * c0.z * c0.z + dy * c1.z * c1.z + dz * c2.z * c2.z;
    this.xy += dx * c0.x * c0.y + dy * c1.x * c1.y + dz * c2.x * c2.y;
    this.xz += dx * c0.x * c0.z + dy * c1.x * c1.z + dz * c2.x * c2.z;
    this.yz += dx * c0.y * c0.z + dy * c1.y * c1.z + dz * c2.y * c2.z;
    return this;
  }
  /** Теорема Штейнера: m (|r|^2 E - r r^T). */
  addPointMass(m: number, r: Vector3): this {
    const rr = r.lengthSq();
    this.xx += m * (rr - r.x * r.x);
    this.yy += m * (rr - r.y * r.y);
    this.zz += m * (rr - r.z * r.z);
    this.xy -= m * r.x * r.y;
    this.xz -= m * r.x * r.z;
    this.yz -= m * r.y * r.z;
    return this;
  }
  mulVec(v: Vector3, out = new Vector3()): Vector3 {
    const x = v.x, y = v.y, z = v.z;
    return out.set(
      this.xx * x + this.xy * y + this.xz * z,
      this.xy * x + this.yy * y + this.yz * z,
      this.xz * x + this.yz * y + this.zz * z,
    );
  }
}
const _a = new Vector3();
const _b = new Vector3();
const _c = new Vector3();

/** Детерминированный ГПСЧ (mulberry32). */
export class Rng {
  private s: number;
  constructor(seed = 1) {
    this.s = seed >>> 0 || 1;
  }
  next(): number {
    let t = (this.s += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(a: number, b: number): number {
    return a + (b - a) * this.next();
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
}

/** Расстояние между отрезками [p1,q1] и [p2,q2]; возвращает квадрат расстояния и параметры. */
export function segSegClosest(
  p1: Vector3, q1: Vector3, p2: Vector3, q2: Vector3,
  outC1: Vector3, outC2: Vector3,
): number {
  const d1x = q1.x - p1.x, d1y = q1.y - p1.y, d1z = q1.z - p1.z;
  const d2x = q2.x - p2.x, d2y = q2.y - p2.y, d2z = q2.z - p2.z;
  const rx = p1.x - p2.x, ry = p1.y - p2.y, rz = p1.z - p2.z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s: number, t: number;
  const EPS = 1e-9;
  if (a <= EPS && e <= EPS) {
    s = 0; t = 0;
  } else if (a <= EPS) {
    s = 0;
    t = clamp(f / e, 0, 1);
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= EPS) {
      t = 0;
      s = clamp(-c / a, 0, 1);
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      s = denom > EPS ? clamp((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = clamp((b - c) / a, 0, 1);
      }
    }
  }
  outC1.set(p1.x + d1x * s, p1.y + d1y * s, p1.z + d1z * s);
  outC2.set(p2.x + d2x * t, p2.y + d2y * t, p2.z + d2z * t);
  return outC1.distanceToSquared(outC2);
}
