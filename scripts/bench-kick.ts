import { initPhysics } from '../src/sim/physics';
import { Simulation } from '../src/sim/Simulation';
import { Encounter } from '../src/sim/encounter/Encounter';
import { DT } from '../src/sim/constants';
await initPhysics();
const legs = process.argv[2] === '1' ? ['upperArmL', 'upperArmR', 'thighL'] : ['upperArmL', 'upperArmR'];
const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5 }, seed: 3 });
const enc = new Encounter(sim, { hero: { id: 'dummy', behavior: 'dummy', resilience: 2, dominantHand: 'right', equipment: {} }, waves: [{ enemies: [{ id: 'v', behavior: 'veteran', resilience: 2, dominantHand: 'right', equipment: {} }] }], maxAttackers: 1, seed: 5 });
enc.start();
const foe = enc.enemies[0];
const br = enc.brains.get(foe.id)! as any;
for (let i = 0; i < 40; i++) { enc.preTick(DT); sim.tick(); enc.postTick(DT); }
for (const s of legs) sim.combat.forceSever(foe, s as any);
for (let i = 0; i < 60 * 6; i++) {
  enc.preTick(DT); sim.tick(); enc.postTick(DT);
  for (const e of sim.events) if (e.type === 'hit') console.log('HIT', e.source, e.seg, e.intensity.toFixed(2));
  if (i % 12 === 0) {
    const leg = foe.arms.kLeg;
    const foot = foe.rag.seg[leg === 'L' ? 'footL' : 'footR'].cache.pos;
    const hp = enc.hero.pelvisPos();
    console.log(`t=${sim.time.toFixed(2)} ai=${br.state} k=${foe.arms.kState} leg=${leg} primed=${foe.arms.primed} foot=(${foot.x.toFixed(2)},${foot.y.toFixed(2)},${foot.z.toFixed(2)}) footToHero=${Math.hypot(foot.x - hp.x, foot.z - hp.z).toFixed(2)} dist=${foe.distTo(enc.hero).toFixed(2)} mode=${foe.motor.mode} move=${foe.caps.move} pressed=${foe.intent.active} mag=${foe.intent.mag.toFixed(2)}`);
  }
}
