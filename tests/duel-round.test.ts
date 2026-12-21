import { beforeAll, expect, it } from 'vitest';
import { initPhysics } from '../src/sim/physics';
import { DuelRound, ROUND_TICKS } from '../src/duel/Round';
import type { IntentFrame } from '../src/sim/fighter/Intent';

beforeAll(async () => {
  await initPhysics();
});

it.each([
  [9, 0, 0],
  [0, 11, 1],
  [8, 11, 0],
])('two manual sticks %i / %i can finish, winner %i', (a, b, winner) => {
  const d = new DuelRound(['right', 'right'], false);
  try {
    expect(d.enc.brains.size).toBe(0);
    const hits = new Set<number>();
    const disarms: [number, number][] = [];
    for (let t = 0; t < 400 && d.winner === null; t++) {
      const command = (i: number, sweep: number): IntentFrame | undefined => {
        if (!sweep) return;
        const me = d.sim.fighters[i],
          other = d.sim.fighters[1 - i];
        const src = me.pelvisPos(),
          dst = other.pelvisPos(),
          dist = me.distTo(other);
        const ay = dst.y < 0.6 ? -0.78 : 0.27;
        return {
          x: dst.x - src.x,
          z: dst.z - src.z,
          m: dist > 1.3 ? Math.min(1, (dist - 1.3) * 2 + 0.25) : 0,
          fs: 4,
          q: 1,
          ay,
          ax: Math.sqrt(1 - ay * ay) * Math.sin((Math.PI * (t + 2)) / sweep),
        };
      };
      d.step([command(0, a), command(1, b)]);
      if (!t) for (const f of d.sim.fighters) expect(f.arms.freeSword).toBe(true);
      for (const e of d.sim.events) {
        if (e.type === 'hit') hits.add(e.by);
        if (e.type === 'disarm') disarms.push([e.by, e.fighter]);
      }
    }
    expect(d.winner).toBe(winner);
    if (a && b) expect(hits.size).toBe(2);
    else expect(disarms).toContainEqual([winner + 1, 2 - winner]);
    const tick = d.sim.tickCount;
    expect(d.step([undefined, undefined])).toBe(winner);
    expect(d.sim.tickCount).toBe(tick);
  } finally {
    d.dispose();
  }
});
it('swaps sides without changing the leading hand, draws on simultaneous loss or time', () => {
  for (const swap of [false, true]) {
    const d = new DuelRound(['left', 'right'], swap);
    try {
      expect(d.enc.hero.pelvisPos().x > 0).toBe(swap);
      expect(d.enc.hero.hands.L?.profile.kind).toBe('long_sword');
      if (swap) d.sim.tickCount = ROUND_TICKS - 1;
      else for (const f of d.sim.fighters) f.leaveFight('out', 'test', 0);
      expect(d.step([undefined, undefined])).toBe('draw');
    } finally {
      d.dispose();
    }
  }
});

it.each([0, 1])('seat %i can parry an actual moving blade', (seat) => {
  const d = new DuelRound(['right', 'right'], false);
  let parried = false;
  try {
    for (let tick = 0; tick < 65; tick++) {
      const command = (i: number): IntentFrame =>
        i === seat
          ? { x: 0, z: 0, m: 0, p: tick === 30 ? 1 : undefined }
          : {
              x: i ? -1 : 1,
              z: 0,
              m: tick < 41 ? 1 : 0,
              ax: Math.sqrt(1 - 0.27 ** 2) * Math.sin((Math.PI * (tick + 2)) / 9),
              ay: 0.27,
              q: 1,
            };
      d.step([command(0), command(1)]);
      if (d.sim.events.some((e) => e.type === 'clash' && e.parry && e.defender === seat + 1)) parried = true;
    }
    expect(parried).toBe(true);
  } finally {
    d.dispose();
  }
});
it.each([0, 1])('seat %i can drop, punch, retrieve the sword and regrip', (seat) => {
  const d = new DuelRound(['right', 'right'], false);
  const player = d.sim.fighters[seat],
    sword = d.sim.items[seat];
  let punched = false,
    taken = false;
  try {
    for (let t = 0; t < 190; t++) {
      const target = sword.cache.pos,
        p = player.pelvisPos(),
        dist = Math.hypot(target.x - p.x, target.z - p.z);
      const f: IntentFrame = {
        x: target.x - p.x,
        z: target.z - p.z,
        m: t > 80 && dist > 0.9 ? 1 : 0,
        d: t === 0 ? 1 : undefined,
        k: t === 9 ? 'center' : undefined,
        u: t > 80 && t % 20 === 1 ? 1 : undefined,
      };
      d.step(seat ? [undefined, f] : [f, undefined]);
      punched ||= player.arms.fState === 'active';
      taken ||= d.sim.events.some((e) => e.type === 'pickup' && e.fighter === seat + 1);
    }
    expect(punched && taken).toBe(true);
    expect(sword.holder?.fighterId).toBe(seat + 1);
    expect(sword.gripBlend).toBe(1);
    expect(player.arms.freeSword).toBe(true);
  } finally {
    d.dispose();
  }
});
it.each([true, false])('both players can cross the centre in screen axes, reverse=%s', (swap) => {
  const d = new DuelRound(['left', 'right'], swap);
  try {
    for (let t = 0; t < 150; t++) {
      const cmd = (i: number) => {
        const x = (swap ? -1 : 1) * (i ? -1 : 1);
        return { x, z: t < 40 ? x * 0.94 : 0, m: 1 };
      };
      d.step([cmd(0), cmd(1)]);
    }
    const [a, b] = d.sim.fighters;
    expect(a.pelvisPos().x * (swap ? -1 : 1)).toBeGreaterThan(2);
    expect(b.pelvisPos().x * (swap ? 1 : -1)).toBeGreaterThan(2);
  } finally {
    d.dispose();
  }
});
