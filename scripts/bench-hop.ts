import { Vector3 } from 'three';
import { initPhysics } from '../src/sim/physics';
import { Simulation } from '../src/sim/Simulation';
import type { Resilience } from '../src/sim/fighter/profiles';

await initPhysics();
for (const res of [0, 1, 2] as Resilience[]) {
  for (const leg of ['thighL', 'thighR'] as const) {
    const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5 }, seed: 1 });
    const f = sim.addFighter({ id: 'f', behavior: 'swordsman', resilience: res, dominantHand: 'right', equipment: { right: 'long_sword' } }, new Vector3(), 0, 1);
    for (let i = 0; i < 60; i++) sim.tick();
    sim.combat.forceSever(f, leg);
    let minUp = 1;
    const start = f.pelvisPos().clone();
    for (let i = 0; i < 60 * 4; i++) {
      // ведём вперёд после 1 с
      if (sim.time > 2) { f.intent.active = true; f.intent.mag = 1; f.intent.dir.set(0, 0, 1); }
      sim.tick();
      if (sim.time > 1.3) minUp = Math.min(minUp, f.motor.uprightness());
    }
    const moved = f.pelvisPos().distanceTo(start);
    console.log(`R${res} sever ${leg}: status=${f.status} (${f.statusReason}) move=${f.caps.move} mode=${f.motor.mode} hops=${f.motor.hopCount} minUp=${minUp.toFixed(2)} pelvisY=${f.pelvisPos().y.toFixed(2)} moved=${moved.toFixed(2)}`);
    sim.dispose();
  }
}
