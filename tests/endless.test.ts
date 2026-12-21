import { beforeAll, afterEach, expect, it, vi } from 'vitest';
import { Vector3, Quaternion } from 'three';
import { ready, newSim } from './helpers';
import { ArenaRecord, Series } from '../src/app/Series';
import { BREAK_SECONDS, parseCode, planRound, seriesCode } from '../src/sim/encounter/Endless';
import { MISSIONS } from '../src/sim/encounter/missions';
import { Encounter } from '../src/sim/encounter/Encounter';
import { DT } from '../src/sim/constants';
import { reachableItem } from '../src/sim/ai/AIBrain';

beforeAll(ready);
const live: Encounter[] = [];
afterEach(() => {
  for (const enc of live) enc.sim.dispose();
  live.length = 0;
  vi.unstubAllGlobals();
});
function start(round = 1) {
  const { setup } = planRound(2026, round);
  const enc = new Encounter(newSim(setup.seed), setup);
  enc.start();
  live.push(enc);
  return enc;
}
function tick(e: Encounter, n = 1) {
  for (let i = 0; i < n; i++) {
    e.preTick(DT);
    e.sim.tick();
    e.postTick(DT);
  }
}
function defeatWave(e: Encounter) {
  for (const f of e.enemies) f.leaveFight('out', 'test', e.sim.time);
  tick(e);
}
function advance(e: Encounter) {
  defeatWave(e);
  e.skipBreak();
  tick(e);
}

it('round trips the whole unsigned seed range and rejects typos and obsolete versions', () => {
  for (const seed of [0, 1, 2026, 2147483648, 4294967295]) {
    expect(parseCode(seriesCode(seed).toLowerCase())).toEqual({ seed });
  }
  expect(seriesCode(2026)).toBe('FS1-0000-1ZAB');
  for (const bad of ['', 'FS1-0000-1ZAX', 'FS2-0000-1ZAB', 'FS1-Z000-1ZAB', 'FS1-____-1234', '<a>'])
    expect(parseCode(bad)).toHaveProperty('error');
});

it('generates 1,000 waves per seed, no adjacent copies, no mission mutation, bounded groups and fixed champions', () => {
  const original = JSON.stringify(MISSIONS);
  for (const seed of [0, 2026, 4294967295, 12345]) {
    let prev = '';
    for (let i = 1; i <= 200; i++) {
      const p = planRound(seed, i);
      expect(p).toEqual(planRound(seed, i));
      expect(p.setup.waves).toHaveLength(5);
      expect(p.setup.maxAttackers).toBe(i < 3 ? 1 : 2);
      expect(p.arena).toBe(['yard', 'foundry', 'terrace'][(i - 1) % 3]);
      expect(p.setup.waves[4].enemies.map((f) => f.behavior)).toEqual([['veteran', 'heavy', 'captain'][(i - 1) % 3]]);
      for (const { enemies } of p.setup.waves) {
        const kinds = enemies.map((f) => f.behavior).sort();
        expect(kinds).not.toContain('dummy');
        expect(kinds.length).toBeGreaterThan(0);
        expect(kinds.length).toBeLessThanOrEqual(3);
        expect(kinds.join(',')).not.toBe(prev);
        prev = kinds.join(',');
      }
    }
  }
  const first = planRound(2026, 1, 'shield').setup;
  expect(first.objective).toBeUndefined();
  expect(first.waves.map((w) => w.enemies.map((f) => f.behavior))).toEqual([
    ['swordsman'],
    ['brawler', 'pawn'],
    ['shieldbearer'],
    ['swordsman', 'brawler'],
    ['veteran'],
  ]);
  expect(first.hero.equipment).toEqual({ right: 'long_sword' });
  expect(first.waves[2].enemies[0].equipment).toEqual({ left: 'round_shield', right: 'short_sword' });
  expect(planRound(1, 2).setup.waves).not.toEqual(planRound(2026, 2).setup.waves);
  expect(planRound(1, 2).setup.waves).toEqual(planRound(1, 2, 'shield').setup.waves);
  expect(planRound(1, 2, 'shield').setup.hero.equipment).toEqual({ left: 'round_shield', right: 'short_sword' });
  expect(JSON.stringify(MISSIONS)).toBe(original);
});

it('credits a wave once, keeps the same damaged hero, moves announced gates out of reach, and only skips after contact resolution', () => {
  const e = start(),
    h = e.hero,
    sword = h.hands.R;
  tick(e, 40);
  e.sim.queueBench(h, { kind: 'sever', seg: 'foreArmL' });
  defeatWave(e);
  expect(e.cleared).toBe(1);
  expect(e.countdown).toBeCloseTo(BREAK_SECONDS);
  expect(e.sim.phase).toBe('Combat');
  tick(e, 40);
  expect(e.waveIndex).toBe(0);
  expect(e.entrances).toHaveLength(2);
  const gates = e.entrances.map((p) => p.clone());
  e.skipBreak();
  e.skipBreak();
  tick(e);
  expect(e.waveIndex).toBe(1);
  expect(e.cleared).toBe(1);
  expect(e.hero).toBe(h);
  expect(h.hands.R).toBe(sword);
  expect(h.rag.seg.foreArmL.attached).toBe(false);
  for (const [k, f] of e.enemies.entries()) {
    const pos = f.pelvisPos().clone().setY(0);
    expect(pos.distanceTo(gates[k])).toBeLessThan(0.02);
    expect(pos.length()).toBeLessThan(e.sim.arena.radius - 0.9);
    expect(pos.distanceTo(e.hero.pelvisPos().clone().setY(0))).toBeGreaterThanOrEqual(3.19);
  }
  defeatWave(e);
  e.skipBreak();
  h.leaveFight('out', 'test', e.sim.time);
  tick(e);
  expect(e.outcome).toBe('defeat');
  expect(e.cleared).toBe(2);
  expect(e.waveIndex).toBe(1);
});

it('uses all contacts of this tick for a tie, even on an ordinary wave', () => {
  const e = start();
  tick(e, 45);
  for (const f of e.sim.fighters) e.sim.queueBench(f, { kind: 'sever', seg: 'head' });
  tick(e);
  expect(e.outcome).toBe('draw');
  expect(e.cleared).toBe(0);
  expect(e.sim.phase).toBe('PostCombat');
});

it('a loss or simultaneous elimination on the fifth wave still scores four', () => {
  for (const draw of [false, true]) {
    const e = start();
    for (let i = 0; i < 4; i++) advance(e);
    expect(e.waveIndex).toBe(4);
    e.hero.leaveFight('out', 'test', e.sim.time);
    if (draw) defeatWave(e);
    else tick(e);
    expect(e.outcome).toBe(draw ? 'draw' : 'defeat');
    expect(e.cleared).toBe(4);
  }
});

it('does not count the future champion blade when everyone is disarmed, cleans up Rapier and protects ongoing pickups', () => {
  const e = start(),
    s = e.sim;
  const old = e.hero.releaseItem('R', 0)!;
  old.unreachable = true;
  const spare = e.enemies[0].releaseItem('R', 0)!;
  spare.unreachable = true;
  e.hero.refreshCaps(0);
  advance(e);
  expect(old.removed && spare.removed).toBe(true);
  expect(old.body.isValid()).toBe(false);
  expect(s.items).toHaveLength(1);
  expect(s.items[0].profile.damage).toBe('cut');
  expect(reachableItem(s, e.hero, 1.3)?.item).toBe(s.items[0]);
  const item = s.items[0];
  e.hero.arms.startPickup(item, 'R');
  s.removeLooseItem(item);
  expect(item.removed).toBe(false);
  tick(e, 2);
  expect(s.items.includes(item)).toBe(true);
});

it('picks up a shield with the support hand while holding a sword, without evicting either at spawn', () => {
  const e = start(),
    h = e.hero;
  tick(e, 50);
  defeatWave(e);
  const shield = e.sim.spawnItem(
    'round_shield',
    h
      .pelvisPos()
      .clone()
      .setY(0.1)
      .add(new Vector3(0.43, 0, -0.2)),
    new Quaternion(),
  );
  expect(reachableItem(e.sim, h)?.item).toBe(shield);
  h.intent.pickup = true;
  tick(e, 90);
  expect(h.heldKinds()).toEqual({ R: 'long_sword', L: 'round_shield' });
  e.skipBreak();
  tick(e);
  expect(shield.held && shield.body.isValid()).toBe(true);
});

it('automatic timeout advances once and real stalemate closes without points', () => {
  const e = start();
  defeatWave(e);
  tick(e, Math.floor(BREAK_SECONDS / DT) - 1);
  expect(e.waveIndex).toBe(0);
  tick(e, 3);
  expect(e.waveIndex).toBe(1);
  for (const f of e.sim.fighters) for (const side of ['L', 'R'] as const) f.releaseItem(side, e.sim.time);
  for (const f of e.sim.fighters) f.refreshCaps(e.sim.time);
  for (const it of e.sim.items) it.unreachable = true;
  tick(e, 190);
  expect(e.outcome).toBe('draw');
  expect(e.decisive).toContain('пути');
  expect(e.cleared).toBe(1);
});

it('keeps only valid records, survives quota denial, ignores foreign scores and rejects double credit', () => {
  const map = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => map.get(key),
    setItem: (k: string, v: string) => map.set(k, v),
  });
  const r = new ArenaRecord(),
    run = new Series(2026, r, 888);
  expect(r.best).toBe(0);
  for (const v of [1, 1, 3, 2, 2, 3, 4, 5, 6]) run.confirm(v);
  expect([run.cleared, run.champions, new ArenaRecord().best]).toEqual([6, 1, 6]);
  expect(map.size).toBe(1);
  const key = [...map.keys()][0];
  expect(key).toBe('fistssteel.endless.v1');
  for (const value of ['{}', 'null', '"7"', '-1', '1.2', '[1]', 'not JSON', '1e40']) {
    map.set(key, value);
    expect(new ArenaRecord().best).toBe(0);
  }
  vi.stubGlobal('localStorage', {
    getItem() {
      throw Error();
    },
    setItem() {
      throw Error();
    },
  });
  const session = new ArenaRecord();
  session.credit(2);
  session.credit(1);
  expect([session.persistent, session.best]).toEqual([false, 2]);
});
