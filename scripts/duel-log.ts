import { Vector3 } from 'three';
import { initPhysics } from '../src/sim/physics';
import { Simulation } from '../src/sim/Simulation';
import { Encounter } from '../src/sim/encounter/Encounter';
import { missionById } from '../src/sim/encounter/missions';
import { DT } from '../src/sim/constants';

await initPhysics();
const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5 }, seed: 101 });
const m = missionById(Number(process.argv[2] ?? 1));
const enc = Encounter.fromMission(sim, m, { id: 'hero', behavior: 'hero', resilience: 2, dominantHand: 'right', equipment: { right: 'long_sword' } }, 1);
enc.start();
const hero = enc.hero;
const script = process.argv[3] ?? 'idle';
for (let i = 0; i < 60 * 12; i++) {
  const t = sim.time;
  if (script === 'drag') {
    if (t > 1 && t < 1.6) { hero.intent.active = true; hero.intent.mag = 1; hero.intent.dir.set(0.45, 0, -0.9).normalize(); }
    else if (t >= 1.6 && t < 1.9) { hero.intent.active = true; hero.intent.mag = 1; hero.intent.dir.set(1, 0, 0.2).normalize(); }
    else { hero.intent.active = false; hero.intent.mag = 0; }
  }
  enc.preTick(DT);
  sim.tick();
  enc.postTick(DT);
  for (const e of sim.events) {
    if (e.type === 'step' || e.type === 'swing') continue;
    const d: any = { ...e };
    if (d.pos) d.pos = `${d.pos.x.toFixed(2)},${d.pos.y.toFixed(2)},${d.pos.z.toFixed(2)}`;
    if (d.intensity !== undefined) d.intensity = d.intensity.toFixed(2);
    console.log(t.toFixed(2), JSON.stringify(d));
  }
  if (i % 60 === 0) {
    const f = enc.enemies[0];
    console.log(`  t=${t.toFixed(1)} hero stab=${hero.stability.toFixed(0)} mode=${hero.motor.mode} arm=${hero.arms.wState} | enemy stab=${f.stability.toFixed(0)} ai=${enc.brains.get(f.id)?.state} arm=${f.arms.wState} dist=${hero.distTo(f).toFixed(2)} tipSpeedH=${hero.hands.R?.tipSpeed.toFixed(1)} tipSpeedE=${f.hands.R?.tipSpeed.toFixed(1)}`);
  }
  if (enc.outcome) { console.log('OUTCOME', enc.outcome, enc.decisive, 't=', t.toFixed(2)); break; }
}
