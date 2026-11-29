import { Vector3 } from 'three';
import { initPhysics } from '../src/sim/physics';
import { Simulation } from '../src/sim/Simulation';
await initPhysics();
const weapon = (process.argv[2] ?? 'hammer') as any;
const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5 }, seed: 1 });
const f = sim.addFighter({ id: 'h', behavior: 'hero', resilience: 2, dominantHand: 'right', equipment: { right: weapon } }, new Vector3(), 0, 0, true);
const arms = f.arms as any;
const pose = { lat: -0.25, up: 1.15, fwd: 0.35, yaw: 0, pitch: 0.05, horiz: 1 };
arms.guardPose = () => ({ ...pose });
arms.cur = { ...pose };
for (let i = 0; i < 90; i++) sim.tick();
const it = f.hands.R!;
const target = { ...pose, yaw: Math.PI / 2, lat: 0.05 };
arms.guardPose = () => ({ ...target });
const dir0 = new Vector3(0, 1, 0).applyQuaternion(it.cache.rot); dir0.y = 0; dir0.normalize();
for (let i = 0; i < 40; i++) {
  sim.tick();
  arms.cur = { ...target };
  const d = new Vector3(0, 1, 0).applyQuaternion(it.cache.rot); const dy = d.y; d.y = 0; d.normalize();
  const ang = Math.acos(Math.max(-1, Math.min(1, d.dot(dir0))));
  const chestYaw = Math.atan2(new Vector3(0,0,1).applyQuaternion(f.rag.seg.chest.cache.rot).x, new Vector3(0,0,1).applyQuaternion(f.rag.seg.chest.cache.rot).z);
  if (i % 3 === 0) console.log(`${Math.round((i + 1) / 60 * 1000)}ms ang=${(ang * 180 / Math.PI).toFixed(0)}° bladeY=${dy.toFixed(2)} tip=${it.tip.y.toFixed(2)} chestYaw=${(chestYaw * 180 / Math.PI).toFixed(0)}° frameYaw=${(arms.frameYawV * 180 / Math.PI).toFixed(0)}° heading=${(f.motor.heading * 180/Math.PI).toFixed(0)} mode=${f.motor.mode} wState=${arms.wState}`);
}
