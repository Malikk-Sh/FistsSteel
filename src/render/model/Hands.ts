import { weaponRotation } from '../BladeLead';
import { Matrix4, Quaternion, Vector3, type Mesh, type Group, type BufferGeometry } from 'three';
import type { CharacterLook } from '../characterModels';
import type { Item } from '../../sim/items/Item';
import { Sculpt, tint, type Node } from './Sculpt';

export type Pose = 'grip' | 'fist' | 'free' | 'brace';

// Local +Z points towards the guard, +Y back to the wrist. The inner
// metacarpal pad is 22 mm from the axis, independent of body bulk.
export function fingers(side: number, look: CharacterLook, pose: Pose) {
  const g = new Sculpt(),
    skin = look.palette.skin;
  const closed = pose === 'grip' || pose === 'fist',
    open = pose === 'brace';
  const r = pose === 'grip' ? 32 : pose === 'fist' ? 20 : 10;
  const x = side * r;
  g.loft(skin, 12, [
    [-27, 3, 18, -15, 0.64, x * 0.8],
    [-19, 11, 34, -15, 0.88, x * 0.9],
    [-8, 14, 39, -16, 1.05, x + side * 2],
    [4, 14, 39, -16, 1, x + side * 3],
    [17, 17, 37, -16, 0.94, x],
    [31, 22, 32, -13, 0.9, x * 0.61],
    [48, 27, 29, -6, 0.94, x * 0.21],
    [62, 29, 30, -2],
    [76, 19, 21, 0, 0.91],
    [81, 3, 4],
  ]);
  const padVertices = 9 * 12 * 6;
  for (let i = 0; i < 4; i++) {
    const z = 8 - i * 18,
      rad = 10 - i * 0.55,
      len = [70, 78, 73, 59][i];
    const path: Node[] = [];
    for (const t of [0, 0.16, 0.28, 0.46, 0.54, 0.69, 0.76, 0.9, 0.97, 1]) {
      const radius = rad * (t === 1 ? 0.06 : t > 0.94 ? 0.62 : t > 0.76 ? 0.86 : t === 0.46 || t === 0.69 ? 0.9 : 1);
      const value = t === 0.46 || t === 0.69 ? 0.68 : 1;
      if (closed) {
        const angle = (t * len) / 21 - 0.23,
          d = r + (i === 3 ? -0.8 : 0);
        path.push([side * d * Math.cos(angle), -d * Math.sin(angle), z, radius, value]);
      } else {
        const a = t * (open ? 0.19 : 0.95 + i * 0.18);
        path.push([
          x - side * len * t * Math.sin(a) * 0.67,
          -12 - len * t * Math.cos(a * 0.67),
          z + (1.6 - i) * t * (open ? 11 : 2),
          radius,
          value,
        ]);
      }
    }
    g.strand(skin, 7, path);
    if (!closed) g.oval(tint(skin, 0.92), x, -14, z, 11, 13, 10, 6);
  }
  g.oval(tint(skin, 0.9), side * (closed ? 6 : 1), 32, 6, 19, 22, 16);
  g.strand(
    skin,
    8,
    closed
      ? [
          [side * 12, 43, 5, 13],
          [0, 34, 8, 14],
          [-side * r * 0.68, 26, 10, 13],
          [-side * (r + 3), 15, 9, 12, 0.9],
          [-side * (r + 10), 1, 3, 11],
          [-side * (r + 10), -11, -4, 9],
          [-side * (r + 6), -17, -9, 2],
        ]
      : [
          [side, 41, 7, 14],
          [0, 24, 16, 15],
          [-side * 12, 9, open ? 36 : 31, 12],
          [-side * 20, -8, open ? 53 : 36, 10],
          [-side * (open ? 24 : 32), -19, open ? 60 : 34, 9],
          [-side * (open ? 26 : 35), -24, open ? 63 : 30, 2],
        ],
  );
  const out = g.build();
  if (pose === 'grip') {
    // Carve the concave thenar pad against the handle. Preserve the knuckles,
    // taper the index side away from the quillons of the shorter guard.
    const p = out.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i),
        y = p.getY(i),
        z = p.getZ(i),
        d = Math.hypot(x, y);
      const k = Math.max(1, (0.0214 - 0.012 * z) / Math.max(0.0001, d));
      p.setXYZ(i, x * k, y * k, z > 0.015 ? 0.015 + (z - 0.015) * 0.32 : z);
    }
    out.computeBoundingSphere();
  }
  out.userData = { pose, padVertices };
  return out;
}

const axis = new Vector3(),
  radial = new Vector3(),
  across = new Vector3(),
  delta = new Vector3();
const inv = new Quaternion(),
  rotation = new Quaternion(),
  basis = new Matrix4();
export class Palm {
  private cache = new Map<Pose, BufferGeometry>();
  constructor(
    private side: number,
    private look: CharacterLook,
    base: BufferGeometry,
  ) {
    this.cache.set('free', base);
  }
  update(
    hand: Group,
    mesh: Mesh,
    pose: Pose,
    item: Item | null,
    support: boolean,
    alpha: number,
    blend: number,
    marked: boolean,
  ) {
    if (!marked && mesh.geometry.userData.pose !== pose) {
      let next = this.cache.get(pose);
      if (!next) this.cache.set(pose, (next = fingers(this.side, this.look, pose)));
      mesh.geometry = next;
    }
    if (!item || pose !== 'grip') {
      mesh.quaternion.identity();
      mesh.position.setScalar(0);
      return;
    }
    const c = item.cache;
    inv.copy(hand.quaternion).invert();
    weaponRotation(item, alpha, rotation);
    axis.set(0, 1, 0).applyQuaternion(rotation);
    delta
      .copy(c.prevPos)
      .lerp(c.pos, alpha)
      .addScaledVector(axis, support ? item.profile.supportGripY! : 0);
    delta.sub(hand.position).applyQuaternion(inv);
    // Keep visual correction local at full extension. Do not drag a released hand.
    mesh.position.copy(delta).clampLength(0, 0.028).multiplyScalar(blend);
    axis.applyQuaternion(inv);
    radial.set(0, 1, 0).projectOnPlane(axis);
    if (radial.lengthSq() < 0.001) radial.set(0, 0, 1).projectOnPlane(axis);
    radial.normalize();
    across.crossVectors(radial, axis);
    mesh.quaternion.identity().slerp(rotation.setFromRotationMatrix(basis.makeBasis(across, radial, axis)), blend);
  }
  dispose(current: BufferGeometry) {
    for (const g of this.cache.values()) if (g !== current) g.dispose();
    this.cache.clear();
  }
}
