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
// 18 сочетаний матрицы и отдельно боец на одной ноге (три позы, центр, длинный меч)
const cases: { pose: LayPose; where: 'center' | 'edge'; weapon: ItemKind | null; oneLeg: boolean }[] = [];
for (const pose of ['back', 'belly', 'side'] as LayPose[]) {
  for (const where of ['center', 'edge'] as const) {
    for (const weapon of ['long_sword', 'hammer', null] as (ItemKind | null)[]) cases.push({ pose, where, weapon, oneLeg: false });
  }
}
for (const pose of ['back', 'belly', 'side'] as LayPose[]) cases.push({ pose, where: 'center', weapon: 'long_sword', oneLeg: true });
let okMatrix = 0, okLeg = 0;
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',') ?? [];
for (const { pose, where, weapon, oneLeg } of cases) {
  if (only.length && !only.every((o) => o === pose || o === where || o === (weapon ?? 'empty') || (o === 'leg' && oneLeg))) continue;
  {
    {
      const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5 }, seed: 1 });
      const f = sim.addFighter({ id: 'h', behavior: 'hero', resilience: 2, dominantHand: 'right', equipment: weapon ? { right: weapon } : {} }, new Vector3(), 0, 0, true);
      for (let i = 0; i < 30; i++) sim.tick();
      if (oneLeg) {
        sim.combat.forceSever(f, 'thighL');
        for (let i = 0; i < 30; i++) sim.tick();
      }
      layDown(f, pose, where === 'center' ? new Vector3(0, 0, 0) : new Vector3(5.4, 0, 0.3), where === 'edge' ? Math.PI / 2 : 0, sim.arena.radius);
      const pel0 = f.rag.seg.pelvis.cache.pos;
      const r0 = Math.hypot(pel0.x, pel0.z);
      const t0 = sim.time;
      const log: string[] = [];
      let mode = f.motor.mode;
      let falls = 0, standAt = -1, stableAt = -1;
      let standFeet = '';
      let standVy = 0, standY = 0;
      let refall = false;
      for (let i = 0; i < Math.round(12 / DT); i++) {
        sim.tick();
        const m = f.motor.mode;
        const t = sim.time - t0;
        if (m !== mode) {
          // отделённая стопа опорой не считается: «-»
          const feet = (['footL', 'footR'] as const).map((id) => (!f.rag.seg[id].attached ? '-' : sim.pw.touchesGround(f.rag.seg[id].collider) ? 1 : 0)).join('');
          const pel = f.rag.seg.pelvis.cache;
          log.push(`${t.toFixed(2)} ${mode}→${m} feet=${feet} pelY=${pel.pos.y.toFixed(2)} vy=${pel.lin.y.toFixed(2)}`);
          if (m === 'fallen' && mode !== 'fallen') { falls++; if (standAt >= 0) refall = true; }
          if (m === 'stand') { standAt = t; standFeet = feet; standVy = pel.lin.y; standY = pel.pos.y; }
          mode = m;
        }
        if (standAt >= 0 && stableAt < 0 && m === 'stand' && t - standAt > 1.0) stableAt = standAt;
      }
      const good = f.motor.mode === 'stand' && !refall && standFeet.includes('1');
      total++;
      if (good) {
        ok++;
        if (oneLeg) okLeg++;
        else okMatrix++;
      }
      const label = oneLeg ? 'одна нога' : (weapon ?? 'пусто');
      rows.push(`${pose.padEnd(5)} ${where.padEnd(6)} ${label.padEnd(10)} ${good ? 'OK  ' : 'FAIL'} r=${r0.toFixed(2)} стойка=${standAt >= 0 ? standAt.toFixed(2) + 'с' : '—'} стопы=${standFeet || '—'} таз=${standAt >= 0 ? standY.toFixed(2) + 'м vy=' + standVy.toFixed(2) : '—'} падений=${falls}${refall ? ' (повторное)' : ''} ${verbose ? '| ' + log.join('; ') : ''}`);
      sim.dispose();
    }
  }
}
console.log(rows.join('\n'));
console.log(`Матрица: ${okMatrix}/18, на одной ноге: ${okLeg}/3, всего ${ok}/${total}`);
