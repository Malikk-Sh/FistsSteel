import { beforeAll, expect, it, vi } from 'vitest';
import { Quaternion } from 'three';
import { DuelWarmup } from '../server/DuelWarmup';
import { InputStream } from '../server/input';
import { DuelRound } from '../src/duel/Round';
import { BladeLead, weaponRotation } from '../src/render/BladeLead';
import { StepLead } from '../src/render/StepLead';
import { initPhysics } from '../src/sim/physics';

beforeAll(async () => { await initPhysics(); });

const idle = { x: 0, z: 0, m: 0 };
const walk = { x: 1, z: 0, m: 1 };
const stick = (ax: number) => ({ ...idle, ax, ay: 0, q: 1 });

it('paces idle warmup, never catches up and frees the world at the hard limit or on early exit', () => {
  const step = vi.spyOn(DuelRound.prototype, 'step').mockReturnValue(null);
  const dispose = vi.spyOn(DuelRound.prototype, 'dispose');
  const warm = new DuelWarmup();
  try {
    expect(step).toHaveBeenCalledTimes(96);
    warm.idle(1);
    warm.idle(10);
    warm.idle(5000);
    expect(step).toHaveBeenCalledTimes(98);
    for (let i = 1; i <= 300; i++) warm.idle(5000 + 50 * i);
    expect(step).toHaveBeenCalledTimes(96 + 256);
    expect(dispose).toHaveBeenCalledTimes(1);
    const early = new DuelWarmup();
    early.dispose();
    early.idle(1000);
    early.dispose();
    expect(step).toHaveBeenCalledTimes(96 + 256 + 96);
    expect(dispose).toHaveBeenCalledTimes(2);
  } finally {
    warm.dispose();
    vi.restoreAllMocks();
  }
});

it('consumes the newest compatible axis in the same tick, preserving press, turn, parry and release', () => {
  const stream = new InputStream();
  stream.accept(1, stick(0), 0);
  stream.accept(2, stick(0.25), 1);
  stream.accept(3, stick(0.5), 2);
  expect(stream.consume(3)?.ax).toBe(0);
  expect(stream.urgent).toBe(true);
  expect(stream.consume(20)?.ax).toBe(0.5);
  expect(stream.ack).toBe(3);
  expect(stream.pending).toBe(0);
  expect(stream.urgent).toBe(false);
  stream.accept(4, stick(0.8), 21);
  stream.accept(5, { ...stick(-0.2), p: 1 }, 22);
  stream.accept(6, { ...idle, q: 1 }, 23);
  expect(stream.consume(37)?.ax).toBe(0.8);
  expect(stream.consume(54)?.p).toBe(1);
  expect(stream.urgent).toBe(true);
  expect(stream.consume(71)?.ax).toBeUndefined();
  expect(stream.consume(88)?.p).toBeUndefined();
  expect(stream.ack).toBe(6);
});

it('skips idle repeats, never lets a new command revive an expired backlog', () => {
  const stream = new InputStream();
  stream.accept(1, idle, 0);
  stream.accept(2, walk, 1);
  expect(stream.consume(2)).toEqual(walk);
  expect(stream.urgent).toBe(true);
  stream.accept(3, walk, 83);
  stream.accept(4, idle, 84);
  expect(stream.consume(85)).toEqual(idle);
  expect(stream.urgent).toBe(true);
  stream.accept(5, { ...walk, p: 1 }, 86);
  stream.accept(6, idle, 400);
  expect(stream.consume(401)).toEqual(idle);
  expect(stream.ack).toBe(6);
  expect(stream.urgent).toBe(false);
});

it('limits walking feedback, brakes on release and never moves physics or the other player', () => {
  const d = new DuelRound(['right', 'left'], false);
  try {
    const lead = new StepLead(), f = d.enc.hero;
    const before = d.sim.fighters.map((a) => a.pelvisPos().clone());
    lead.sample(walk, 1, 0);
    for (let i = 1; i <= 12; i++) {
      lead.update(f, 0, 1 / 60, i * 1000 / 60);
      expect(lead.offset.length()).toBeLessThanOrEqual(0.120001);
      if (i === 4) expect(lead.offset.x).toBeGreaterThan(0.02);
    }
    expect(lead.offset.x).toBeGreaterThan(0.1);
    expect(d.sim.fighters.map((a) => a.pelvisPos())).toEqual(before);
    lead.sample(idle, 2, 200);
    for (let i = 1; i <= 13; i++) lead.update(f, 2, 1 / 60, 200 + i * 1000 / 60);
    expect(lead.offset.length()).toBeLessThan(0.05);
    lead.update(f, 2, 1 / 60, 460);
    expect(lead.offset.length()).toBe(0);
    lead.sample(walk, 3, 500);
    lead.update(f, 2, 1 / 60, 517);
    expect(lead.offset.x).toBeGreaterThan(0);
    f.motor.mode = 'fallen';
    lead.update(f, 2, 1 / 60, 534);
    expect(lead.offset.length()).toBe(0);
    expect(d.sim.tickCount).toBe(0);
  } finally { d.dispose(); }
});

it('accumulates small unconfirmed blade moves, then reconciles on ack, timeout and disarm', () => {
  const d = new DuelRound(['right', 'left'], false);
  try {
    const lead = new BladeLead(), f = d.sim.fighters[1], sword = f.hands.L!;
    const original = sword.cache.rot.clone();
    const angle = () => original.angleTo(weaponRotation(sword, 1, new Quaternion()));
    for (let i = 1; i <= 8; i++) {
      lead.sample(f, stick(0.05 * i), i, i * 16);
      lead.update(f, 0, 0.016, i * 16);
    }
    expect(angle()).toBeGreaterThan(0.06);
    expect(angle()).toBeLessThan(0.161);
    expect(sword.cache.rot).toEqual(original);
    lead.update(f, 8, 0.15, 151);
    expect(angle()).toBeLessThan(0.003);
    lead.sample(f, stick(-1), 9, 170);
    lead.update(f, 8, 0.05, 220);
    expect(angle()).toBeGreaterThan(0.1);
    lead.update(f, 8, 0.2, 421);
    expect(angle()).toBeLessThan(0.003);
    lead.sample(f, stick(1), 10, 450);
    lead.update(f, 8, 0.04, 490);
    f.releaseItem('L', 0);
    lead.update(f, 8, 0.016, 506);
    expect(angle()).toBeLessThan(0.003);
  } finally { d.dispose(); }
});
