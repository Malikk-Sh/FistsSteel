// Нагрузочный прогон (раздел 13): герой, три активных врага и восемь отделённых частей, 60 с игровой логики.
import { Vector3 } from 'three';
import { initPhysics } from '../src/sim/physics';
import { Simulation } from '../src/sim/Simulation';
import { Encounter } from '../src/sim/encounter/Encounter';
import { AIBrain } from '../src/sim/ai/AIBrain';
import { DT } from '../src/sim/constants';
import type { FighterSpec } from '../src/sim/fighter/profiles';

await initPhysics();
const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5 }, seed: 9 });
const E = (b: FighterSpec['behavior'], eq: FighterSpec['equipment']): FighterSpec => ({ id: b, behavior: b, resilience: 1, dominantHand: 'right', equipment: eq });
const enc = new Encounter(sim, { hero: { id: 'hero', behavior: 'hero', resilience: 2, dominantHand: 'right', equipment: { right: 'long_sword' } }, waves: [{ enemies: [E('swordsman', { right: 'long_sword' }), E('shieldbearer', { left: 'round_shield' }), E('brawler', {})] }], maxAttackers: 2, seed: 9 });
enc.start();
const brain = new AIBrain(enc.hero, sim, 4);
for (const e of enc.enemies) e.invulnerable = true;
enc.hero.invulnerable = true;
// восемь отделённых частей: манекен на краю арены теряет кисти, стопы, предплечья и голени
const d = sim.addFighter({ id: 'd', behavior: 'dummy', resilience: 2, dominantHand: 'right', equipment: {} }, new Vector3(-4, 0, 4), 0, 1);
for (let i = 0; i < 5; i++) sim.tick();
let parts = 0;
for (const seg of ['handL', 'handR', 'footL', 'footR', 'foreArmL', 'foreArmR', 'shinL', 'shinR'] as const) {
  if (d.rag.seg[seg].attached) { sim.combat.forceSever(d, seg); parts++; }
}
console.log('отделённых частей:', parts);
const times: number[] = [];
for (let i = 0; i < 60 * 60; i++) {
  const t0 = performance.now();
  brain.update(DT, sim.time);
  enc.preTick(DT);
  sim.tick();
  enc.postTick(DT);
  times.push(performance.now() - t0);
}
times.sort((a, b) => a - b);
const p = (q: number) => times[Math.floor(times.length * q)].toFixed(2);
console.log(`Тиков: ${times.length}, тел в мире: ${sim.pw.world.bodies.len()}, активных бойцов: ${sim.fighters.length}`);
console.log(`Логика+физика на тик: p50 ${p(0.5)} мс, p95 ${p(0.95)} мс, max ${times[times.length - 1].toFixed(2)} мс (Node ${process.version}, ${(await import('os')).cpus()[0].model})`);
