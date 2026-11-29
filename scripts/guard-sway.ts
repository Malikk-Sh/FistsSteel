import { Vector3 } from 'three';
import { initPhysics } from '../src/sim/physics';
import { Simulation } from '../src/sim/Simulation';

await initPhysics();
for (const damping of [48]) {
  for (const weapon of ['long_sword', 'hammer', 'short_sword'] as const) {
    const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5 }, seed: 1 });
    const f = sim.addFighter({ id: 'h', behavior: 'hero', resilience: 2, dominantHand: 'right', equipment: { right: weapon } }, new Vector3(), 0, 0, true);
    f.rag.tuning.damping = damping;
    let maxSp = 0, sum = 0, n = 0;
    for (let i = 0; i < 60 * 4; i++) {
      sim.tick();
      if (sim.time > 1.5) { const sp = f.hands.R!.tipSpeed; maxSp = Math.max(maxSp, sp); sum += sp; n++; }
    }
    console.log(`damping ${damping} ${weapon}: guard tip speed avg ${(sum / n).toFixed(2)} max ${maxSp.toFixed(2)} tip y ${f.hands.R!.tip.y.toFixed(2)}`);
    sim.dispose();
  }
}
