import { Vector3 } from 'three';
import { initPhysics } from '../src/sim/physics';
import { Simulation } from '../src/sim/Simulation';
import { rotVecFromQuat } from '../src/sim/math';
import { GRIP_FRAME } from '../src/sim/items/Item';
import { servoConfig } from '../src/sim/fighter/ItemServo';
servoConfig.reaction = Number(process.env.REACT ?? 0.22);
await initPhysics();
const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5 }, seed: 1 });
const f = sim.addFighter({ id: 'h', behavior: 'hero', resilience: 2, dominantHand: 'right', equipment: { right: 'hammer' } }, new Vector3(), 0, 0, true);
const it = f.hands.R!;
for (let i = 0; i < 120; i++) {
  sim.tick();
  if (i % 8 === 0) {
    const g = f.arms.goals.R;
    const tq = g.rot.clone().multiply(GRIP_FRAME);
    const err = rotVecFromQuat(tq.multiply(it.cache.rot.clone().invert())).length();
    console.log(`${i} err=${err.toFixed(2)} posErr=${g.pos.distanceTo(it.cache.pos).toFixed(2)} tipY=${it.tip.y.toFixed(2)} speed=${it.tipSpeed.toFixed(1)} chestAng=${f.rag.seg.chest.cache.ang.length().toFixed(2)} extraDriven=${f.rag.extraDriven['handR']}`);
  }
}
