import { beforeAll, expect, it } from 'vitest';
import { JointAngles, JOINTS } from '../src/sim/body/JointLimits';
import { SEG_IDS } from '../src/sim/body/skeleton';
import { ready } from './helpers';
import { fallScene, advanceDuel } from './fallScene';

beforeAll(ready);

it('tracks every surviving joint from the decisive swing through thirty seconds under the result', () => {
  const enc = fallScene();
  const foe = enc.enemies[0], sim = enc.sim;
  const angles = new JointAngles();
  const runs = new Map<string, number>();
  let longest = 0, peak = 0, after = 0, sleep = 0, readyAt = 0, wakes = 0, hits = 0, steps = 0;
  try {
    for (let n = 1; n <= (readyAt ? readyAt + 1800 : 360); n++) {
      advanceDuel(enc);
      if (enc.outcomeReady && !readyAt) readyAt = n;
      if (foe.motor.pelvis.body.isSleeping()) sleep ||= n;
      else if (sleep) wakes++;
      for (const e of sim.events) {
        if (e.type === 'hit') hits++;
        if (readyAt && e.type === 'step') steps++;
      }
      for (const id of SEG_IDS) {
        const s = foe.rag.seg[id];
        if (!s.joint || !s.def.parent || id === 'pelvis') continue;
        const parent = s.pieceParent ?? foe.rag.seg[s.def.parent].cache;
        const excess = angles.measure(JOINTS[id], parent.rot, s.cache.rot).excess * 180 / Math.PI;
        const count = excess > 10 ? (runs.get(id) ?? 0) + 1 : 0;
        runs.set(id, count);
        longest = Math.max(longest, count);
        peak = Math.max(peak, excess);
        if (readyAt) after = Math.max(after, excess);
      }
    }
    expect(enc.enemies[0]).toBe(foe);
    expect(foe.status).toBe('out');
    expect(enc.outcome).toBe('victory');
    expect(readyAt).toBe(172);
    expect(sim.tickCount).toBe(readyAt + 1800);
    expect(peak).toBeLessThanOrEqual(15);
    expect(longest).toBeLessThanOrEqual(6);
    expect(after).toBeLessThanOrEqual(5);
    expect(hits).toBe(1);
    expect(steps).toBe(0);
    expect(sleep).toBeGreaterThan(0);
    expect(wakes).toBe(0);
    for (const s of Object.values(foe.rag.seg)) {
      if (s.attached) expect(s.cache.body.isSleeping()).toBe(true);
    }
    expect(enc.hero.motor.pelvis.body.isDynamic()).toBe(true);
  } finally { sim.dispose(); }
});

it('supports a trapped ankle only during the fall and resets the solver for getup', () => {
  const enc = fallScene();
  const f = enc.hero, sim = enc.sim, a = new JointAngles();
  let peak = 0, run = 0, longest = 0, extra = 0;
  try {
    f.intent.swordStick = true;
    f.motor.setMode('fallen');
    f.rag.seg.chest.cache.body.applyImpulse({ x: 0, y: 0, z: -42 }, true);
    for (let n = 0; n < 360; n++) {
      sim.tick();
      const s = f.rag.seg;
      const excess = a.measure(JOINTS.footL, s.shinL.cache.rot, s.footL.cache.rot).excess * 180 / Math.PI;
      peak = Math.max(peak, excess);
      run = excess > 10 ? run + 1 : 0;
      longest = Math.max(longest, run);
      if (f.motor.pelvis.body.additionalSolverIterations()) {
        expect(f.motor.mode).toBe('fallen');
        extra++;
      }
    }
    expect(peak).toBeLessThanOrEqual(20);
    expect(longest).toBeLessThanOrEqual(6);
    expect(extra).toBeGreaterThan(0);
    expect(f.motor.modeLog.some((r) => r.to === 'getup')).toBe(true);
    expect(f.motor.mode).toBe('stand');
    expect(f.motor.pelvis.body.additionalSolverIterations()).toBe(0);
  } finally { sim.dispose(); }
});
