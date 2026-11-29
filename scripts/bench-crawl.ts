import { Vector3 } from 'three';
import { initPhysics } from '../src/sim/physics';
import { Simulation } from '../src/sim/Simulation';
import type { Resilience } from '../src/sim/fighter/profiles';

await initPhysics();
for (const res of [1, 2] as Resilience[]) {
  for (const eq of ['none', 'sword'] as const) {
    const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5 }, seed: 1 });
    const f = sim.addFighter({ id: 'f', behavior: 'veteran', resilience: res, dominantHand: 'right', equipment: eq === 'sword' ? { right: 'long_sword' } : {} }, new Vector3(0, 0, -2), 0, 1);
    for (let i = 0; i < 60; i++) sim.tick();
    sim.combat.forceSever(f, 'thighL');
    for (let i = 0; i < 30; i++) sim.tick();
    sim.combat.forceSever(f, 'thighR');
    for (let i = 0; i < 90; i++) sim.tick();
    const start = f.rag.seg.chest.cache.pos.clone();
    const c0 = f.motor.crawlCycles;
    let firstCycles = -1;
    for (let i = 0; i < 60 * 6; i++) {
      f.intent.active = true; f.intent.mag = 1; f.intent.dir.set(0, 0, 1);
      sim.tick();
      if (f.motor.crawlCycles - c0 === 3 && firstCycles < 0) firstCycles = f.rag.seg.chest.cache.pos.distanceTo(start);
    }
    const moved = new Vector3().subVectors(f.rag.seg.chest.cache.pos, start); moved.y = 0;
    console.log(`R${res} ${eq}: status=${f.status} (${f.statusReason}) move=${f.caps.move} mode=${f.motor.mode} cycles=${f.motor.crawlCycles - c0} distAfter3=${firstCycles.toFixed(2)} moved=${moved.length().toFixed(2)} dirZ=${moved.z.toFixed(2)} chestY=${f.rag.seg.chest.cache.pos.y.toFixed(2)} up=${f.motor.uprightness().toFixed(2)}`);
    sim.dispose();
  }
}
