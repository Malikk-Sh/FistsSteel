import { Vector3, Quaternion } from 'three';
import { initPhysics } from '../src/sim/physics';
import { Simulation } from '../src/sim/Simulation';

await initPhysics();
const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5 }, seed: 3 });
const f = sim.addFighter({ id: 'v', behavior: 'veteran', resilience: 2, dominantHand: 'right', equipment: {} }, new Vector3(0, 0, 0), 0, 1);
const it = sim.spawnItem('long_sword', new Vector3(0.25, 0.05, 0.6), new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2));
for (let i = 0; i < 60; i++) sim.tick();
f.intent.pickup = true;
for (let i = 0; i < 60 * 3; i++) {
  sim.tick();
  if (i === 1) f.intent.pickup = false;
  if (i % 10 === 0) {
    const h = f.rag.seg.handL.cache.pos;
    const hr = f.rag.seg.handR.cache.pos;
    console.log(`t=${sim.time.toFixed(2)} reach=${f.arms.reachItem ? f.arms.reachHand : '-'} crouch=${f.motor.crouch.toFixed(2)} pelvisY=${f.pelvisPos().y.toFixed(2)} chestY=${f.rag.seg.chest.cache.pos.y.toFixed(2)} grip=(${it.cache.pos.x.toFixed(2)},${it.cache.pos.y.toFixed(2)},${it.cache.pos.z.toFixed(2)}) handL=(${h.x.toFixed(2)},${h.y.toFixed(2)},${h.z.toFixed(2)}) dL=${h.distanceTo(it.cache.pos).toFixed(2)} dR=${hr.distanceTo(it.cache.pos).toFixed(2)} held=${it.held} up=${f.motor.uprightness().toFixed(2)} mode=${f.motor.mode}`);
  }
}
// joint integrity check
let maxGap = 0, worst = '';
for (const id of Object.keys(f.rag.seg) as any[]) {
  const s = f.rag.seg[id];
  if (!f.sk.defs[id].parent) continue;
  const a = f.rag.jointWorld(id);
  const b = s.cache.localToWorld(s.anchorSelf);
  const g = a.distanceTo(b);
  if (g > maxGap) { maxGap = g; worst = id; }
}
console.log('max joint gap', maxGap.toFixed(3), worst);
