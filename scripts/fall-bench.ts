// Fixed commands, seed and windows for the stage 11.1 comparison. No rendering.
import { fallScene, advanceDuel } from '../tests/fallScene';
import { ready } from '../tests/helpers';

await ready();
const samples = { combat: [] as number[], fall: [] as number[], rest: [] as number[] };
function stats(values: number[]) {
  const x = values.slice().sort((a, b) => a - b);
  const at = (p: number) => +x[Math.max(0, Math.ceil(p * x.length) - 1)].toFixed(4);
  return { n: x.length, min: at(0), median: at(.5), p95: at(.95), max: at(1) };
}
const batches = [];
for (let cycle = 0; cycle < 12; cycle++) {
  const enc = fallScene();
  const foe = enc.enemies[0];
  const combat: number[] = [], fall: number[] = [], rest: number[] = [];
  let out = 0, result = 0, asleep = 0;
  try {
    for (let n = 1; n <= 840; n++) {
      const t = performance.now();
      advanceDuel(enc);
      const cost = performance.now() - t;
      if (foe.status !== 'active') out ||= n;
      if (enc.outcomeReady) result ||= n;
      if (foe.motor.pelvis.body.isSleeping()) asleep ||= n;
      if (!out) combat.push(cost);
      else if (!result) fall.push(cost);
      else if (n > 600) {
        if (!foe.motor.pelvis.body.isSleeping()) throw new Error('opponent is awake in rest window');
        rest.push(cost);
      }
    }
    if (enc.outcome !== 'victory' || !out || !result) throw new Error('duel did not finish');
    if (cycle < 2) continue;
    samples.combat.push(...combat);
    samples.fall.push(...fall);
    samples.rest.push(...rest);
    batches.push({ cycle, out, result, asleep, combat: stats(combat), fall: stats(fall), rest: stats(rest) });
  } finally { enc.sim.dispose(); }
}
console.log(JSON.stringify({ batches, ms: {
  combat: stats(samples.combat), fall: stats(samples.fall), rest: stats(samples.rest),
} }, null, 2));
