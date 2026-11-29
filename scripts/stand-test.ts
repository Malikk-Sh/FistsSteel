import { Vector3 } from 'three';
import { initPhysics } from '../src/sim/physics';
import { Simulation } from '../src/sim/Simulation';
import { FighterSpec } from '../src/sim/fighter/profiles';

await initPhysics();
const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.4 }, seed: 1 });
const hero: FighterSpec = { id: 'hero', behavior: 'hero', resilience: 2, dominantHand: 'right', equipment: { right: 'long_sword' } };
const f = sim.addFighter(hero, new Vector3(0, 0, 0), 0, 0, true);
const log = (label: string) => {
  const p = f.rag.seg.pelvis.cache.pos;
  const up = f.motor.uprightness();
  const tip = f.hands.R ? f.hands.R.tip : new Vector3();
  console.log(`${label} t=${sim.time.toFixed(2)} mode=${f.motor.mode} pelvis=(${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)}) up=${up.toFixed(2)} S=${f.motor.support.toFixed(2)} arm=${f.arms.wState} tip=(${tip.x.toFixed(2)},${tip.y.toFixed(2)},${tip.z.toFixed(2)})`);
};
for (let i = 0; i < 120; i++) { sim.tick(); if (i % 30 === 0) log('idle'); }
log('idle-end');
// walk forward (+Z) for 1.5 s
f.intent.active = true; f.intent.mag = 1; f.intent.dir.set(0, 0, 1);
for (let i = 0; i < 90; i++) { sim.tick(); if (i % 15 === 0) log('walk+z'); }
// turn to +X
f.intent.dir.set(1, 0, 0);
for (let i = 0; i < 60; i++) { sim.tick(); if (i % 15 === 0) log('walk+x'); }
f.intent.active = false; f.intent.mag = 0;
for (let i = 0; i < 90; i++) { sim.tick(); if (i % 15 === 0) log('release'); }
log('end');
