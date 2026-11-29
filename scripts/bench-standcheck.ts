import { Vector3 } from 'three';
import { initPhysics } from '../src/sim/physics';
import { Simulation } from '../src/sim/Simulation';
await initPhysics();
const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5 }, seed: 3 });
const f = sim.addFighter({ id: 'v', behavior: 'veteran', resilience: 2, dominantHand: 'right', equipment: {} }, new Vector3(0, 0, 0), 0, 1);
for (let i = 0; i < 70; i++) {
  sim.tick();
  if (i % 5 === 0) console.log(i, f.motor.mode, 'pelvisY', f.pelvisPos().y.toFixed(3), 'up', f.motor.uprightness().toFixed(2), 'crouch', f.motor.crouch.toFixed(2), 'S', f.motor.support.toFixed(2), 'ankL', f.rag.jointWorld('footL').y.toFixed(2), 'kneeAng', f.rag.seg.shinL.relTarget.x.toFixed(2));
}
