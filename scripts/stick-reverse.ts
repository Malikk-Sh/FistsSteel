// node --import tsx scripts/stick-reverse.ts
// Обратный ход сразу или через 100 мс. Положение острия поперёк курса относительно таза, без контактов.
import { Vector3 } from 'three';
import { heroSpec, newSim, ready, run, setMove } from '../tests/helpers';

await ready();
for (const walking of [false, true]) for (const pause of [0, 6]) {
  const trials = [];
  for (const hand of ['left', 'right'] as const) for (let k = 0; k < 8; k++) {
    for (const freq of [30, 60]) for (const side of [-1, 1]) {
      const sim = newSim(7), yaw = Math.PI / 4 * k;
      const f = sim.addFighter(heroSpec('long_sword', hand), new Vector3(), yaw, 0, true);
      const item = f.hands[f.caps.weaponHand!]!, a = f.intent;
      a.swordStick = true;
      run(sim, 0.8);
      a.aimActive = true;
      a.aimSeq++;
      a.aimX = side * 0.9;
      if (walking) setMove(f, Math.sin(yaw), Math.cos(yaw), 0.54);
      run(sim, 0.5);
      const right = new Vector3(-Math.cos(yaw), 0, Math.sin(yaw));
      const x = () => item.tip.clone().sub(f.pelvisPos()).dot(right);
      for (let i = 1; i <= 16; i++) {
        if (i % (60 / freq) === 0) a.aimX = side * 0.9 * (1 - 2 * i / 16);
        sim.tick();
      }
      run(sim, pause / 60);
      const start = x(), n = f.arms.arcsStarted;
      let prev = start, drift = 0, first = 0;
      for (let i = 1; i <= 34; i++) {
        if (i % (60 / freq) === 0) a.aimX = side * 0.9 * (2 * Math.min(i / 16, 1) - 1);
        sim.tick();
        const p = x();
        if ((p - prev) * side > 0.012 && !first) first = i;
        prev = p;
        drift = Math.max(drift, (start - p) * side);
      }
      trials.push({ frames: first || Infinity, drift: Math.round(drift * 100),
        right: (x() - start) * side > 0.08, arcs: f.arms.arcsStarted - n });
      sim.dispose();
    }
  }
  const q = (key: 'frames' | 'drift', k: number) => trials.map(p => p[key]).sort((a, b) => a - b)[Math.floor((trials.length - 1) * k)];
  console.log(JSON.stringify({ walking, pause, count: trials.length, ok: trials.filter(p => p.right).length,
    one: trials.filter(p => p.arcs === 1).length, ticks50: q('frames', 0.5), ticks90: q('frames', 0.9),
    cm50: q('drift', 0.5), cm90: q('drift', 0.9) }));
}
