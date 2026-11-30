import { Quaternion, Vector3 } from 'three';
import type { Fighter } from '../fighter/Fighter';
import { SEG_IDS, LimbSide } from '../body/skeleton';

export type LayPose = 'back' | 'belly' | 'side';

/**
 * Стенд: уложить бойца на пол в заданной позе (поворот всего тела и предметов вокруг таза),
 * скорости обнулены, мотор переведён в «упал».
 */
export function layDown(f: Fighter, pose: LayPose, at: Vector3, yaw = 0): void {
  const q = new Quaternion();
  if (pose === 'back') q.setFromAxisAngle(new Vector3(1, 0, 0), -Math.PI / 2);
  else if (pose === 'belly') q.setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2);
  else q.setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2);
  q.premultiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw));
  const pivot = f.rag.seg.pelvis.cache.pos.clone();
  const bodies = SEG_IDS.map((id) => f.rag.seg[id].cache.body);
  for (const s of ['L', 'R'] as LimbSide[]) if (f.hands[s]) bodies.push(f.hands[s]!.body);
  const tmp = new Vector3();
  let minY = Infinity;
  const placed: { b: (typeof bodies)[number]; p: Vector3; r: Quaternion }[] = [];
  for (const b of bodies) {
    const t = b.translation();
    tmp.set(t.x, t.y, t.z).sub(pivot).applyQuaternion(q);
    const p = tmp.clone();
    const r0 = b.rotation();
    const r = q.clone().multiply(new Quaternion(r0.x, r0.y, r0.z, r0.w));
    placed.push({ b, p, r });
    minY = Math.min(minY, p.y);
  }
  for (const { b, p, r } of placed) {
    b.setTranslation({ x: at.x + p.x, y: p.y - minY + 0.12, z: at.z + p.z }, true);
    b.setRotation(r, true);
    b.setLinvel({ x: 0, y: 0, z: 0 }, true);
    b.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }
  f.rag.readAll();
  for (const s of ['L', 'R'] as LimbSide[]) f.hands[s]?.cache.read();
  f.motor.setMode('fallen');
}
