import { initPhysics } from '../src/sim/physics';
import { Simulation } from '../src/sim/Simulation';
import { Encounter } from '../src/sim/encounter/Encounter';
import { DT } from '../src/sim/constants';
await initPhysics();
const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5 }, seed: 3 });
const enc = new Encounter(sim, { hero: { id: 'dummy', behavior: 'dummy', resilience: 2, dominantHand: 'right', equipment: {} }, waves: [{ enemies: [{ id: 'v', behavior: 'veteran', resilience: 2, dominantHand: 'right', equipment: { right: 'long_sword', left: 'round_shield' } }] }], maxAttackers: 1, seed: 5 });
enc.start();
const foe = enc.enemies[0];
const br = enc.brains.get(foe.id)! as any;
for (let i = 0; i < 40; i++) { enc.preTick(DT); sim.tick(); enc.postTick(DT); }
sim.combat.forceSever(foe, 'upperArmR');
for (let i = 0; i < 60 * 6; i++) {
  enc.preTick(DT); sim.tick(); enc.postTick(DT);
  if (i % 20 === 0) {
    const sword = sim.items.find((it) => it.profile.kind === 'long_sword')!;
    const p = foe.pelvisPos();
    console.log(`t=${sim.time.toFixed(2)} ai=${br.state} hands=${foe.hands.L?.profile.kind ?? '-'}/${foe.hands.R?.profile.kind ?? '-'} free=${foe.caps.freeHand} reach=${foe.arms.reachItem ? 'yes' : 'no'} swordHeld=${sword.held} swordDist=${Math.hypot(sword.cache.pos.x - p.x, sword.cache.pos.z - p.z).toFixed(2)} swordPos=(${sword.cache.pos.x.toFixed(2)},${sword.cache.pos.y.toFixed(2)},${sword.cache.pos.z.toFixed(2)}) unreach=${[...br.unreachable].join(',')} mode=${foe.motor.mode} dist=${foe.distTo(enc.hero).toFixed(2)} handL=${foe.rag.seg.handL.cache.pos.distanceTo(sword.cache.pos).toFixed(2)} handLy=${foe.rag.seg.handL.cache.pos.y.toFixed(2)} crouch=${foe.motor.crouch.toFixed(2)} pelvisY=${p.y.toFixed(2)} goal=${foe.arms.goals.L.set}`);
  }
}
