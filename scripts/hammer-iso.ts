import { Vector3 } from 'three';
import { initPhysics, RAPIER } from '../src/sim/physics';
import { Simulation } from '../src/sim/Simulation';
import { servoItem } from '../src/sim/fighter/ItemServo';
await initPhysics();
const weapon = (process.argv[2] ?? 'hammer') as any;
const mode = process.argv[3] ?? 'servoOnly';
const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5 }, seed: 1 });
const f = sim.addFighter({ id: 'h', behavior: 'hero', resilience: 2, dominantHand: 'right', equipment: { right: weapon } }, new Vector3(), 0, 0, true);
const arms = f.arms as any;
const pose = { lat: -0.25, up: 1.15, fwd: 0.35, yaw: 0, pitch: 0.05, horiz: 1 };
arms.guardPose = () => ({ ...pose });
arms.cur = { ...pose };
for (let i = 0; i < 90; i++) sim.tick();
// pin chest
f.rag.seg.chest.cache.body.setBodyType(RAPIER.RigidBodyType.Fixed, true);
const it = f.hands.R!;
const target = { ...pose, yaw: Math.PI / 2, lat: 0.05 };
const dir0 = new Vector3(0, 1, 0).applyQuaternion(it.cache.rot); dir0.y = 0; dir0.normalize();
arms.cur = { ...target };
const g = arms.goals.R;
arms.poseToGoal(target, 'R', g);
g.set = true; g.strength = 1;
for (let i = 0; i < 30; i++) {
  f.rag.readAll(); it.cache.read();
  for (const k of Object.keys(f.rag.seg)) (f.rag.seg as any)[k].muscleScale = mode === 'servoOnly' ? 0 : (f.rag.seg as any)[k].muscleScale;
  if (mode === 'servoOnly') { servoItem(f, 'R', 1/60); }
  // gravity comp
  it.body.applyImpulse({ x: 0, y: it.cache.mass * 11 / 60, z: 0 }, true);
  for (const id of ['upperArmR','foreArmR','handR'] as const) { const c = f.rag.seg[id].cache; c.body.applyImpulse({ x: 0, y: c.mass * 11 / 60, z: 0 }, true); }
  f.rag.applyMuscles(1/60);
  sim.pw.step();
  f.rag.readAll(); it.cache.read(); it.updateTip();
  const d = new Vector3(0, 1, 0).applyQuaternion(it.cache.rot); d.y = 0; d.normalize();
  const ang = Math.acos(Math.max(-1, Math.min(1, d.dot(dir0))));
  if (i % 3 === 0) console.log(`${Math.round((i + 1) / 60 * 1000)}ms ang=${(ang * 180 / Math.PI).toFixed(0)}° angvel=${it.cache.ang.length().toFixed(2)} handAng=${f.rag.seg.handR.cache.ang.length().toFixed(2)} uaAng=${f.rag.seg.upperArmR.cache.ang.length().toFixed(2)}`);
}
