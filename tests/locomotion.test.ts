import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { BattleClock } from '../src/app/Impact';
import { DT } from '../src/sim/constants';
import { Encounter } from '../src/sim/encounter/Encounter';
import { MISSIONS } from '../src/sim/encounter/missions';
import { MotionTrial, TRIALS, freeHands, type Trial } from '../src/sim/bench/MotionTrial';
import { encounterVsDummy, heroSpec, newSim, ready, release, run, runEnc, setMove, spec } from './helpers';

beforeAll(ready);

describe.each(['left', 'right'] as const)('Stage 8 · %s lead', (hand) => {
  it.each([0.25, 0.45, 0.75, 1])(
    'walks in eight directions at stick %f with contact-synchronous steps',
    (mag) => {
      for (let i = 0; i < 8; i++) {
        const sim = newSim(7);
        try {
          const f = sim.addFighter(heroSpec('long_sword', hand), new Vector3(), 0, 0, true);
          const m = f.motor;
          f.followNearest = f.intent.swordStick = true;
          run(sim, 2);
          m.facing = 0;
          const x = Math.sin((i * Math.PI) / 4),
            z = Math.cos((i * Math.PI) / 4);
          const start = f.pelvisPos().clone();
          const previous = { L: m.feet.L.grounded, R: m.feet.R.grounded };
          const wasSwing = { L: false, R: false };
          const point = new Vector3();
          let steps = 0,
            latency = 0,
            slip = 0,
            samples = 0;
          setMove(f, x, z, mag);
          for (let t = 1; t <= 210; t++) {
            if (t === 91) release(f);
            sim.tick();
            if (!latency && m.pelvis.lin.x * x + m.pelvis.lin.z * z > 0.08) latency = t;
            for (const e of sim.events) {
              if (e.type !== 'step') continue;
              const s = e.side;
              expect(e.fighter).toBe(f.id);
              expect(m.footContact(s)).toBe(true);
              expect(previous[s], 'late or duplicate ' + s + ' ' + i + ' tick ' + t).toBe(false);
              expect(sim.pw.solePoint(f.rag.seg[s === 'L' ? 'footL' : 'footR'].collider, point)).toBe(true);
              expect(point.distanceTo(e.pos)).toBeLessThan(1e-6);
              expect(m.feet[s].phase).toBe('touch');
              expect(e.intensity).toBeGreaterThan(0);
              expect(e.intensity).toBeLessThanOrEqual(1);
              expect(e.speed).toBeGreaterThanOrEqual(0);
              expect(e.surface).toBe('sand');
              previous[s] = true;
              steps++;
            }
            for (const s of ['L', 'R'] as const) {
              const ft = m.feet[s];
              if (t <= 90 && previous[s] && ft.grounded && !ft.swing && !wasSwing[s] && ft.phase !== 'touch') {
                slip += ft.slip;
                samples++;
              }
              // Proximity contacts may precede the first load-bearing solver point.
              previous[s] = sim.pw.solePoint(f.rag.seg[s === 'L' ? 'footL' : 'footR'].collider, point);
              wasSwing[s] = ft.swing;
            }
          }
          const label = 'direction ' + i;
          expect(m.fallCount, label).toBe(0);
          expect(steps, label).toBeGreaterThan(1);
          expect(latency, label).toBeGreaterThan(0);
          expect(latency, label).toBeLessThanOrEqual(12);
          expect(slip / samples, label).toBeLessThan(0.028);
          const delta = f.pelvisPos().clone().sub(start);
          expect(delta.x * x + delta.z * z, label).toBeGreaterThan(mag * 2);
        } finally {
          sim.dispose();
        }
      }
    },
    30000,
  );
});

function trialScene(id: Trial) {
  const sim = newSim(7);
  const enc = new Encounter(sim, {
    hero: heroSpec(freeHands(id) ? null : 'long_sword'),
    waves: [{ enemies: id === 'collision' ? [spec('swordsman', 2)] : [] }],
    practice: true,
    passiveEnemies: true,
    maxAttackers: 1,
    seed: 7,
  });
  enc.start();
  enc.hero.followNearest = enc.hero.intent.swordStick = true;
  const trial = new MotionTrial(id);
  const tick = () => {
    enc.preTick(DT);
    trial.beforeTick(enc);
    sim.tick();
    enc.postTick(DT);
  };
  return { enc, sim, tick, m: enc.hero.motor };
}

describe('Stage 8 · training rig', () => {
  it.each(Object.keys(TRIALS) as Trial[])('completes %s and comes to rest', (id) => {
    const { enc, sim, tick, m } = trialScene(id);
    const states = new Set(),
      gaits = new Set(),
      stages = new Set();
    const axis = new Vector3();
    let closest = Infinity,
      tilt = 0,
      steps = 0,
      fell = 0,
      stood = 0;
    for (let n = 0; n < 600; n++) {
      tick();
      if (n < 78) continue;
      states.add(m.balance.state);
      gaits.add(m.gait);
      if (m.mode === 'fallen') {
        fell ||= n;
        const y = axis.set(1, 0, 0).applyQuaternion(enc.hero.rag.seg.chest.cache.rot).y;
        if (Math.abs(y) > Math.abs(tilt)) tilt = y;
      }
      if (m.mode === 'getup') stages.add(m.recovery.stage);
      if (fell && m.mode === 'stand') stood ||= n;
      if (id === 'collision') closest = Math.min(closest, enc.hero.distTo(enc.enemies[0]));
      steps += sim.events.filter((e) => e.type === 'step' && e.fighter === enc.hero.id).length;
    }
    expect(m.mode).toBe('stand');
    expect(m.idle.active).toBe(true);
    if (freeHands(id) || id === 'wall') {
      expect(m.fallCount).toBe(1);
      expect(stood - fell).toBeGreaterThan(60);
      expect(stood - fell).toBeLessThan(300);
      expect(states.has('GettingUp')).toBe(true);
      expect(stages.has('seek') && stages.has('settle')).toBe(true);
      if (id === 'wall') expect(m.recovery.pose).toBe('wall');
      if (id === 'forward') expect(m.recovery.pose).toBe('belly');
      if (id === 'rear') expect(m.recovery.pose).toBe('back');
      if (id === 'left' || id === 'right') expect(tilt * (id === 'left' ? -1 : 1)).toBeGreaterThan(0.7);
    } else {
      expect(m.fallCount).toBe(0);
      expect(steps).toBeGreaterThan(0);
      if (id === 'collision') expect(closest).toBeLessThan(0.55);
      if (id === 'quarter' || id === 'turn') expect(gaits.has('turn')).toBe(true);
      if (id === 'shove') expect(gaits.has('catch') && states.has('Recovering')).toBe(true);
      if (['side', 'back', 'run'].includes(id)) expect(gaits.has(id)).toBe(true);
      if (id === 'stop') expect(gaits.has('brake')).toBe(true);
    }
    sim.dispose();
  });

  it('replays the same reversal and contacts at 30, 60 and 120 Hz', () => {
    const trace = (hz: number) => {
      const { tick, sim, m } = trialScene('reverse'),
        clock = new BattleClock();
      const events: string[] = [];
      for (let n = 0; n < 5 * hz; n++)
        clock.advance(1 / hz, () => {
          tick();
          for (const e of sim.events) if (e.type === 'step') events.push(sim.tickCount + e.side);
        });
      const result = { ticks: sim.tickCount, events, pos: m.pelvis.pos.toArray() };
      sim.dispose();
      return result;
    };
    const normal = trace(60);
    expect(normal.ticks).toBe(300);
    expect(normal.events.length).toBeGreaterThan(4);
    expect(trace(30)).toEqual(normal);
    expect(trace(120)).toEqual(normal);
  });

  it('counts only attached mass, with a working foot after separation', () => {
    const sim = newSim(),
      f = sim.addFighter(heroSpec(null), new Vector3(), 0, 0, true);
    run(sim, 1);
    const mass = f.motor.balance.mass;
    f.rag.sever('thighL');
    run(sim, 1);
    expect(f.motor.balance.mass).toBeLessThan(mass - f.rag.seg.footL.cache.mass);
    expect(f.motor.footContact('L')).toBe(false);
    expect(f.legCount()).toBe(1);
    expect(Number.isFinite(f.motor.balance.com.y)).toBe(true);
    sim.dispose();
  });

  it.each(['pawn', 'swordsman', 'heavy', 'captain'] as const)('drives an AI body with the %s build', (behavior) => {
    const sim = newSim(),
      f = sim.addFighter(spec(behavior, 2), new Vector3(), 0, 1);
    run(sim, 1);
    setMove(f, 0, 1, 0.75);
    run(sim, 1.4);
    expect(f.pelvisPos().z).toBeGreaterThan(1);
    expect(f.motor.fallCount).toBe(0);
    sim.dispose();
  });

  it('absorbs a low pickup after retreating without collapsing', () => {
    const { sim, enc, foe } = encounterVsDummy(spec('swordsman', 2, { right: 'long_sword' }));
    runEnc(enc, 0.7);
    sim.combat.forceDisarm(foe, 'R');
    expect(foe.hands.R).toBeNull();
    runEnc(enc, 5);
    expect(foe.hands.R || foe.hands.L).toBeTruthy();
    expect(foe.motor.fallCount).toBe(0);
    sim.dispose();
  });

  it.each(MISSIONS)('keeps mission $id and its wave transitions live', (mission) => {
    const sim = newSim(7),
      enc = Encounter.fromMission(sim, mission, heroSpec(), 7);
    enc.start();
    for (let i = 0; i < mission.waves.length; i++) {
      expect(enc.waveIndex).toBe(i);
      runEnc(enc, 0.6);
      for (const f of enc.enemies) {
        expect(Number.isFinite(f.motor.balance.capture.x)).toBe(true);
        expect(f.motor.balance.mass).toBeGreaterThan(1);
        if (i < mission.waves.length - 1) sim.queueBench(f, { kind: 'sever', seg: 'head', anatomy: true });
      }
      if (i < mission.waves.length - 1) runEnc(enc, 1.45);
    }
    sim.dispose();
  });
});
