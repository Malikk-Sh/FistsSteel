// WALK=56 node --import tsx scripts/held-stick.ts  (ход левого стика в px, по умолчанию 36)
// Непрерывное касание. Все движения задаются в CSS-пикселях через TwoThumb.
import { heldRun, modes } from './held-metrics';
import { ready } from '../tests/helpers';

await ready();
const walk = Number(process.env.WALK ?? 36);
for (const mode of modes) for (const hz of [30, 60]) {
  const traces = [];
  for (const hand of ['left', 'right'] as const) for (const dir of [-1, 1]) {
    traces.push(...heldRun(mode, hz, hand, dir, 24, walk));
  }
  const motion = traces.filter(p => p.counted);
  console.log(JSON.stringify({ mode, hz, walk, n: traces.length, turns: motion.filter(p => p.turn <= 16).length,
    expectedTurns: motion.length, metres: +(motion.reduce((s, p) => s + p.along, 0) / motion.length).toFixed(2),
    pose: mode === 'free' ? null : traces.filter(p => p.aligned).length, one: traces.filter(p => p.arcs === 1).length,
    minSideCm: mode === 'reverse' || mode === 'sweep' ? Math.round(100 * Math.min(...traces.map(p => p.signedReach))) : null,
    extra: traces.filter(p => p.arcs > 1).length, none: traces.filter(p => p.arcs === 0).length,
    falls: Math.max(...traces.map(p => p.fall)) }));
}
