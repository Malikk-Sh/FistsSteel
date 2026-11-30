// Стенд подъёма: 18 сочетаний позы (спина/живот/бок), места (центр/край) и снаряжения (меч/молот/пусто).
// Без ввода героя и без соперника. Пишем переходы режимов, контакты стоп, высоту и скорость таза.
import { Vector3 } from 'three';
import { initPhysics } from '../src/sim/physics';
import { Simulation } from '../src/sim/Simulation';
import { DT } from '../src/sim/constants';
import { layDown, LayPose } from '../src/sim/bench/layDown';
import type { ItemKind } from '../src/sim/items/profiles';

await initPhysics();
const verbose = process.argv.includes('-v');
let ok = 0, total = 0;
const rows: string[] = [];
for (const pose of ['back', 'belly', 'side'] as LayPose[]) {
  for (const where of ['center', 'edge'] as const) {
    for (const weapon of ['long_sword', 'hammer', null] as (ItemKind | null)[]) {
      const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5 }, seed: 1 });
      const f = sim.addFighter({ id: 'h', behavior: 'hero', resilience: 2, dominantHand: 'right', equipment: weapon ? { right: weapon } : {} }, new Vector3(), 0, 0, true);
      for (let i = 0; i < 30; i++) sim.tick();
      layDown(f, pose, where === 'center' ? new Vector3(0, 0, 0) : new Vector3(5.4, 0, 0.3), where === 'edge' ? Math.PI / 2 : 0);
      const t0 = sim.time;
      const log: string[] = [];
      let mode = f.motor.mode;
      let falls = 0, standAt = -1, stableAt = -1;
      let standFeet = '';
      let refall = false;
      for (let i = 0; i < Math.round(12 / DT); i++) {
        sim.tick();
        const m = f.motor.mode;
        const t = sim.time - t0;
        if (m !== mode) {
          const feet = (['footL', 'footR'] as const).map((id) => (sim.pw.touchesGround(f.rag.seg[id].collider) ? 1 : 0)).join('');
          const pel = f.rag.seg.pelvis.cache;
          log.push(`${t.toFixed(2)} ${mode}→${m} feet=${feet} pelY=${pel.pos.y.toFixed(2)} vy=${pel.lin.y.toFixed(2)}`);
          if (m === 'fallen' && mode !== 'fallen') { falls++; if (standAt >= 0) refall = true; }
          if (m === 'stand') { standAt = t; standFeet = feet; }
          mode = m;
        }
        if (standAt >= 0 && stableAt < 0 && m === 'stand' && t - standAt > 1.0) stableAt = standAt;
      }
      const good = f.motor.mode === 'stand' && !refall && standFeet !== '00';
      total++;
      if (good) ok++;
      rows.push(`${pose.padEnd(5)} ${where.padEnd(6)} ${(weapon ?? 'пусто').padEnd(10)} ${good ? 'OK  ' : 'FAIL'} стойка=${standAt >= 0 ? standAt.toFixed(2) + 'с' : '—'} стопы=${standFeet || '—'} повторных падений=${falls} ${verbose ? '| ' + log.join('; ') : ''}`);
      sim.dispose();
    }
  }
}
console.log(rows.join('\n'));
console.log(`Устойчивый подъём: ${ok}/${total}`);
