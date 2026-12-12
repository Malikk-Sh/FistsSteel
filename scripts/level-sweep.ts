// node --import tsx scripts/level-sweep.ts
// Реконструкция положений ручки, без столкновений, c фиксированным ракурсом для сравнения сборок.
import { ready } from '../tests/helpers';
import { deviation, passages, replayStroke } from './sweep-metrics';

await ready();
for (const hz of [60, 30] as const) {
  const rows = replayStroke(hz);
  if (process.env.TRACE) console.log(JSON.stringify(rows));
  for (const [first, last] of passages) console.log(JSON.stringify({ hz, ...deviation(rows, first, last) }));
}
