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
// Считаем подтверждённые атаки, а не число задетых одним взмахом звеньев.
const stats = { fights: 0, completed: 0, firstAttack: 0, firstHead: 0, crown: 0, neck: 0, timeouts: 0 };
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
    stats.fights++;
    const attacks = new Set<string>();
    let headFinish = false;
    while (!enc.outcomeReady && sim.time < LIMIT) {
      brain.update(DT, sim.time);
      enc.preTick(DT);
      sim.tick();
      const ongoing = !enc.outcome;
      enc.postTick(DT);
      if (ongoing) for (const e of sim.events) {
        if (e.type === 'hit' && e.by >= 0 && (e.attackKey || e.source !== 'weapon')) {
          attacks.add(e.by + '/' + (e.attackKey ?? ticks));
        }
        if (e.type === 'sever' && e.seg === 'head') {
          headFinish = true;
          if ('crown' in e && e.crown) stats.crown++;
          else stats.neck++;
        }
      }
      ticks++;
    }
    const ms = (performance.now() - t0) / ticks;
    if (enc.outcome) {
      stats.completed++;
      if (attacks.size === 1) {
        stats.firstAttack++;
        if (headFinish) stats.firstHead++;
      }
    } else stats.timeouts++;
    if (enc.outcome === 'victory') wins++;
    res.push(`${enc.outcome ?? 'timeout'}${enc.objectiveDone ? '(цель)' : ''}@${sim.time.toFixed(0)}s(${ms.toFixed(2)}ms/tick)`);
    sim.dispose();
  }
  console.log(`Бой ${String(m.id).padStart(2, '0')} ${m.title.padEnd(16)} побед ${wins}/${tries}: ${res.join(' ')}`);
}
console.log(JSON.stringify(stats));
