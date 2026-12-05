// Проходимость кампании: героем управляет ИИ на «виртуальном пальце».
import { initPhysics } from '../src/sim/physics';
import { Simulation } from '../src/sim/Simulation';
import { Encounter } from '../src/sim/encounter/Encounter';
import { MISSIONS } from '../src/sim/encounter/missions';
import { AIBrain } from '../src/sim/ai/AIBrain';
import { DT } from '../src/sim/constants';
import type { ItemKind } from '../src/sim/items/profiles';

await initPhysics();
const tries = Number(process.argv[2] ?? 3);
const weapon = (process.argv[3] ?? 'long_sword') as ItemKind;
const LIMIT = Number(process.env.LIMIT ?? 240);
for (const m of MISSIONS) {
  const res: string[] = [];
  let wins = 0;
  for (let k = 0; k < tries; k++) {
    const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5 }, seed: 100 + m.id + k * 17 });
    // как в игре: цель миссии (учебное обезоруживание) передаётся в бой вместе с волнами
    const enc = Encounter.fromMission(sim, m, { id: 'hero', behavior: 'hero', resilience: 2, dominantHand: 'right', equipment: { right: weapon } }, 100 + m.id + k);
    enc.start();
    const brain = new AIBrain(enc.hero, sim, 999 + k);
    brain.startDelay = 0.5;
    const t0 = performance.now();
    let ticks = 0;
    while (!enc.outcomeReady && sim.time < LIMIT) {
      brain.update(DT, sim.time);
      enc.preTick(DT);
      sim.tick();
      enc.postTick(DT);
      ticks++;
    }
    const ms = (performance.now() - t0) / ticks;
    if (enc.outcome === 'victory') wins++;
    res.push(`${enc.outcome ?? 'timeout'}${enc.objectiveDone ? '(цель)' : ''}@${sim.time.toFixed(0)}s(${ms.toFixed(2)}ms/tick)`);
    sim.dispose();
  }
  console.log(`Бой ${String(m.id).padStart(2, '0')} ${m.title.padEnd(16)} побед ${wins}/${tries}: ${res.join(' ')}`);
}
