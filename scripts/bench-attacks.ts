import { Vector3 } from 'three';
import { initPhysics } from '../src/sim/physics';
import { Simulation } from '../src/sim/Simulation';
import { Encounter } from '../src/sim/encounter/Encounter';
import { DT } from '../src/sim/constants';
import type { FighterSpec } from '../src/sim/fighter/profiles';
import type { SegId } from '../src/sim/body/skeleton';

await initPhysics();
async function scenario(name: string, spec: FighterSpec, prep: (sim: Simulation, foe: any, enc: Encounter) => void, seconds = 8) {
  const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5 }, seed: 3 });
  const enc = new Encounter(sim, { hero: { id: 'dummy', behavior: 'dummy', resilience: 2, dominantHand: 'right', equipment: {} }, waves: [{ enemies: [spec] }], maxAttackers: 1, seed: 5 });
  enc.start();
  const foe = enc.enemies[0];
  for (let i = 0; i < 40; i++) { enc.preTick(DT); sim.tick(); enc.postTick(DT); }
  prep(sim, foe, enc);
  const hits: string[] = [];
  let pickups = 0;
  for (let i = 0; i < 60 * seconds; i++) {
    enc.preTick(DT); sim.tick(); enc.postTick(DT);
    for (const e of sim.events) {
      if (e.type === 'hit' && e.by === foe.id) hits.push(`${e.source}:${e.seg}:${e.intensity.toFixed(2)}`);
      if (e.type === 'pickup') pickups++;
    }
  }
  console.log(`${name}: status=${foe.status} ${foe.statusReason} move=${foe.caps.move} weapon=${foe.caps.weaponHand} fists=${foe.caps.fistHands.join('')} kick=${foe.caps.kick} hands=${foe.hands.L?.profile.kind ?? '-'}/${foe.hands.R?.profile.kind ?? '-'} pickups=${pickups} hits=${hits.length} [${hits.slice(0, 5).join(' ')}] heroStab=${enc.hero.stability.toFixed(0)}`);
  sim.dispose();
}
const sev = (segs: SegId[]) => (sim: Simulation, foe: any) => { for (const s of segs) sim.combat.forceSever(foe, s); };
// B03: выбить оружие у мечника 0/I/II
for (const r of [0, 1, 2] as const) {
  await scenario(`B03 R${r} disarm`, { id: 's', behavior: 'swordsman', resilience: r, dominantHand: 'right', equipment: { right: 'long_sword' } }, (sim, foe) => sim.combat.forceDisarm(foe, 'R'));
}
// B01/B02
await scenario('B01 R0 sever free arm', { id: 's', behavior: 'swordsman', resilience: 0, dominantHand: 'right', equipment: { right: 'long_sword' } }, sev(['upperArmL']));
await scenario('B02 R0 sever main arm', { id: 's', behavior: 'swordsman', resilience: 0, dominantHand: 'right', equipment: { right: 'long_sword' } }, sev(['upperArmR']), 3);
// B06: ветеран меч+щит, отсечь оружейную руку
await scenario('B06 vet sword+shield sever weapon arm', { id: 'v', behavior: 'veteran', resilience: 2, dominantHand: 'right', equipment: { right: 'long_sword', left: 'round_shield' } }, sev(['upperArmR']), 10);
// B07: ветеран без рук, с двумя ногами, затем одна нога
await scenario('B07 vet no arms two legs', { id: 'v', behavior: 'veteran', resilience: 2, dominantHand: 'right', equipment: { right: 'long_sword' } }, sev(['upperArmL', 'upperArmR']));
await scenario('B07 vet no arms one leg', { id: 'v', behavior: 'veteran', resilience: 2, dominantHand: 'right', equipment: { right: 'long_sword' } }, sev(['upperArmL', 'upperArmR', 'thighL']));
await scenario('B07 vet no arms no legs', { id: 'v', behavior: 'veteran', resilience: 2, dominantHand: 'right', equipment: { right: 'long_sword' } }, sev(['upperArmL', 'upperArmR', 'thighL', 'thighR']), 2);
