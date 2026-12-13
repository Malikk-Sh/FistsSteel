import { beforeAll, describe, expect, it } from 'vitest';
import { heldRun } from '../scripts/held-metrics';
import { ready } from './helpers';

beforeAll(ready);

describe('Два стика, одно непрерывное касание справа', () => {
  it.each([30, 60])('повороты и шаг без ложных взмахов при %i Гц', hz => {
    const free = heldRun('free', hz, 'right', 1, 8);
    const hold = heldRun('noise', hz, 'right', 1, 8);
    expect(hold.map(p => p.turn)).toEqual(free.map(p => p.turn));
    expect(hold.every(p => p.turn <= 16 && p.aligned && p.arcs === 0 && !p.fall)).toBe(true);
    const distance = (rows: typeof free) => rows.reduce((a, p) => a + p.along, 0);
    expect(distance(hold)).toBeGreaterThan(distance(free) * 0.9);
  });
  it.each([30, 60])('серия с реверсом без пауз при %i Гц', hz => {
    const rows = heldRun('reverse', hz, 'left', -1, 16);
    for (const p of rows) {
      expect(p.turn).toBeLessThanOrEqual(16);
      expect(p.arcs).toBe(1);
      expect(p.signedReach).toBeGreaterThan(0);
      expect(p.fall).toBe(0);
    }
    expect(rows.filter(p => p.aligned).length).toBeGreaterThanOrEqual(15);
  });
  it.each(['high', 'low', 'combo'] as const)('полный ход левого стика при правом в режиме %s', mode => {
    const rows = heldRun(mode, 30, 'right', 1, 12, 56);
    for (const p of rows) {
      expect(p.turn).toBeLessThanOrEqual(16);
      expect(p.arcs).toBe(mode === 'combo' ? 1 : 0);
      expect(p.fall).toBe(0);
      expect(p.aligned).toBe(true);
    }
  });
});
