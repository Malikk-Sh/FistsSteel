import { Quaternion, Vector3 } from 'three';
import type { Fighter } from '../fighter/Fighter';
import { SEG_IDS, LimbSide } from '../body/skeleton';

export type LayPose = 'back' | 'belly' | 'side';

/**
 * Стенд: уложить бойца на пол в заданной позе (поворот всего тела и предметов вокруг таза),
 * скорости обнулены, мотор переведён в «упал».
 */
export function layDown(f: Fighter, pose: LayPose, at: Vector3, yaw = 0, arenaRadius = 6.5): void {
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
  // предмет в руке не уходит в пол: оружие, смотревшее из стойки вниз после поворота, ложится горизонтально
  // от хвата (так оно легло бы при падении), иначе клинок оказался бы под полом
  for (const s of ['L', 'R'] as LimbSide[]) {
    const it = f.hands[s];
    if (!it) continue;
    const pl = placed.find((x) => x.b === it.body)!;
    const d = new Vector3(0, 1, 0).applyQuaternion(pl.r);
    if (d.y >= -0.05) continue;
    const hz = new Vector3(d.x, 0, d.z);
    if (hz.lengthSq() < 1e-6) hz.set(0, 0, 1).applyQuaternion(q).setY(0);
    if (hz.lengthSq() < 1e-6) hz.set(1, 0, 0);
    hz.normalize();
    pl.r.premultiply(new Quaternion().setFromUnitVectors(d, hz));
  }
  // у бортика поза не должна входить в стену (в бою решатель этого не допускает):
  // если звено или клинок заходят за внутреннюю грань, вся поза сдвигается к центру на глубину захода
  let maxR = 0;
  const reach = new Vector3();
  const consider = (wx: number, wz: number) => {
    maxR = Math.max(maxR, Math.hypot(at.x + wx, at.z + wz));
  };
  for (const { p } of placed) consider(p.x, p.z);
  for (const s of ['L', 'R'] as LimbSide[]) {
    const it = f.hands[s];
    if (!it) continue;
    const pl = placed.find((x) => x.b === it.body)!;
    for (const end of [it.profile.activeA, it.profile.activeB]) {
      reach.copy(end).applyQuaternion(pl.r).add(pl.p);
      consider(reach.x, reach.z);
    }
  }
  const inner = arenaRadius - 0.12;
  const shift = new Vector3();
  if (maxR > inner && at.lengthSq() > 1e-6) shift.copy(at).setY(0).normalize().multiplyScalar(-(maxR - inner));
  for (const { b, p, r } of placed) {
    b.setTranslation({ x: at.x + p.x + shift.x, y: p.y - minY + 0.12, z: at.z + p.z + shift.z }, true);
    b.setRotation(r, true);
    b.setLinvel({ x: 0, y: 0, z: 0 }, true);
    b.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }
  f.rag.readAll();
  for (const s of ['L', 'R'] as LimbSide[]) f.hands[s]?.cache.read();
  f.motor.setMode('fallen');
}
