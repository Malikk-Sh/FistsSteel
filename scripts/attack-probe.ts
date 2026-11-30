// Быстрый стенд: удары героя по манекену явными командами, фазы и события.
import { Vector3 } from 'three';
import { initPhysics } from '../src/sim/physics';
import { Simulation } from '../src/sim/Simulation';
import { DT } from '../src/sim/constants';
import type { AttackDir } from '../src/sim/fighter/Intent';
import type { ItemKind } from '../src/sim/items/profiles';

await initPhysics();
const weapon = (process.argv[2] ?? 'long_sword') as ItemKind;
const dist = Number(process.argv[3] ?? 2.0);
for (const dir of ['center', 'high', 'low', 'left', 'right'] as AttackDir[]) {
  const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5 }, seed: 1 });
  sim.combat.graceUntil = 0;
  const hero = sim.addFighter({ id: 'hero', behavior: 'hero', resilience: 2, dominantHand: 'right', equipment: { right: weapon } }, new Vector3(0, 0, 0), 0, 0, true);
  for (let i = 0; i < 40; i++) sim.tick();
  const dummy = sim.addFighter({ id: 'd', behavior: 'dummy', resilience: 2, dominantHand: 'right', equipment: {} }, new Vector3(0, 0, dist), Math.PI, 1);
  dummy.invulnerable = true;
  for (let i = 0; i < 30; i++) sim.tick();
  hero.intent.attack = dir;
  const log: string[] = [];
  let maxTip = 0, minTipY = 9, maxTipY = -9;
  const t0 = sim.time;
  for (let i = 0; i < 70; i++) {
    sim.tick();
    const it = hero.hands.R!;
    if (hero.arms.wState === 'strike' || hero.arms.wState === 'side') {
      maxTip = Math.max(maxTip, it.tipSpeed);
      minTipY = Math.min(minTipY, it.tip.y);
      maxTipY = Math.max(maxTipY, it.tip.y);
    }
    for (const e of sim.events) {
      if (e.type === 'hit') log.push(`hit ${e.seg} I=${e.intensity.toFixed(2)} @${((sim.time - t0) * 1000).toFixed(0)}ms state=${hero.arms.wState}`);
      if (e.type === 'swing') log.push(`swing v=${e.speed.toFixed(1)} @${((sim.time - t0) * 1000).toFixed(0)}ms`);
      if (e.type === 'arc') log.push(`arc ${e.dir} @${((sim.time - t0) * 1000).toFixed(0)}ms`);
    }
  }
  console.log(`${weapon} ${dir.padEnd(6)} tipMax=${maxTip.toFixed(1)} tipY=[${minTipY.toFixed(2)},${maxTipY.toFixed(2)}] dist=${hero.distTo(dummy).toFixed(2)} | ${log.join('; ')}`);
  sim.dispose();
}
