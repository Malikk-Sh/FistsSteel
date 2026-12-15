import { Quaternion, Vector3 } from 'three';
import { quatFromBasis } from '../math';

const _d = new Vector3();
const _bend = new Vector3();
const _x = new Vector3();
const _y = new Vector3();
const _z = new Vector3();

// Only scratch vectors are shared. Each chain owns its previous bend and reach direction.
const transported = new Vector3();
const turn = new Quaternion();
const cross = new Vector3();
export class BendHistory {
  readonly bend = new Vector3();
  readonly direction = new Vector3();
  valid = false;

  stabilize(direction: Vector3, pole: Vector3, singular: boolean, dt: number): void {
    if (this.valid) {
      // Parallel transport the previous plane to the new arm/leg direction.
      if (this.direction.dot(direction) < -0.999) transported.copy(this.bend);
      else transported.copy(this.bend).applyQuaternion(turn.setFromUnitVectors(this.direction, direction));
      transported.addScaledVector(direction, -direction.dot(transported)).normalize();
      const arc = Math.atan2(cross.crossVectors(transported, pole).dot(direction), transported.dot(pole));
      const limit = (singular ? 9 : 32) * dt;
      if (Math.abs(arc) > limit) pole.copy(transported).applyAxisAngle(direction, Math.sign(arc) * limit);
    }
    this.direction.copy(direction);
    this.bend.copy(pole);
    this.valid = true;
  }
}

export interface TwoBoneResult {
  upper: Quaternion;
  lower: Quaternion;
  mid: Vector3;
  end: Vector3;
  reached: boolean;
}

/**
 * Двухзвенный IK. Кости направлены вдоль локальной -Y, шарнир — локальная ось X.
 * bendDir — куда выпирает средний стык (колено вперёд, локоть назад-наружу).
 * flexSign: +1 — сгибание даёт положительный поворот вокруг +X (колено), -1 — отрицательный (локоть).
 */
export function solveTwoBone(
  root: Vector3,
  target: Vector3,
  l1: number,
  l2: number,
  bendDir: Vector3,
  flexSign: number,
  out: TwoBoneResult,
  history?: BendHistory, dt = 1 / 60,
): TwoBoneResult {
  _d.subVectors(target, root);
  let dist = _d.length();
  const maxReach = (l1 + l2) * 0.9995;
  const minReach = Math.abs(l1 - l2) + 0.02;
  out.reached = dist >= minReach && dist <= maxReach;
  if (dist < 1e-6) {
    if (history?.valid) _d.copy(history.direction);
    else _d.set(0, -1, 0);
    dist = minReach;
  } else {
    _d.multiplyScalar(1 / dist);
  }
  dist = Math.min(Math.max(dist, minReach), maxReach);
  const a = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  _bend.copy(bendDir).addScaledVector(_d, -bendDir.dot(_d));
  const singular = _bend.lengthSq() < 0.015 || h < 0.05 * (l1 + l2);
  if (history?.valid && _bend.lengthSq() < 1e-6) {
    _bend.copy(history.bend).addScaledVector(_d, -history.bend.dot(_d));
  }
  if (_bend.lengthSq() < 1e-8) {
    // запасное направление
    _bend.set(0, 0, 1).addScaledVector(_d, -_d.z);
    if (_bend.lengthSq() < 1e-8) _bend.set(1, 0, 0).addScaledVector(_d, -_d.x);
  }
  _bend.normalize();
  history?.stabilize(_d, _bend, singular, dt);
  out.mid.copy(root).addScaledVector(_d, a).addScaledVector(_bend, h);
  out.end.copy(root).addScaledVector(_d, dist);

  // Верхняя кость: +Y = от среднего стыка к корню.
  _y.subVectors(root, out.mid).normalize();
  // Сторона "внутреннего сгиба": для колена (flex +1) голень уходит назад, т.е. +Z направлена к колену (вперёд).
  // Для локтя (flex -1) предплечье уходит в +Z, т.е. +Z противоположна выпиранию.
  _z.copy(_bend).multiplyScalar(flexSign).addScaledVector(_y, -flexSign * _bend.dot(_y));
  if (_z.lengthSq() < 1e-8) _z.set(0, 0, 1);
  _z.normalize();
  _x.crossVectors(_y, _z).normalize();
  _z.crossVectors(_x, _y).normalize();
  quatFromBasis(_x, _y, _z, out.upper);
  // Нижняя кость: та же ось X.
  _y.subVectors(out.mid, out.end).normalize();
  _z.crossVectors(_x, _y).normalize();
  quatFromBasis(_x, _y, _z, out.lower);
  return out;
}

export function makeTwoBoneResult(): TwoBoneResult {
  return { upper: new Quaternion(), lower: new Quaternion(), mid: new Vector3(), end: new Vector3(), reached: true };
}

const gripPole = new Vector3();

/** Целью служит середина ладони. При повороте кромки локти остаются снаружи и ниже плеч. */
export function solveGripArm(
  shoulder: Vector3, palm: Vector3, chest: Quaternion, side: number,
  upper: number, lower: number, handOffset: number, out: TwoBoneResult,
  history?: BendHistory, dt = 1 / 60,
): TwoBoneResult {
  gripPole.set(side * 0.72, -1, -0.22).applyQuaternion(chest);
  return solveTwoBone(shoulder, palm, upper, lower + handOffset, gripPole, -1, out, history, dt);
}
