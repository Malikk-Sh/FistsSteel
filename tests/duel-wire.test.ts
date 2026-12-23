import { beforeAll, expect, it } from 'vitest';
import { InputStream } from '../server/input';
import { Projection } from '../src/duel/Projection';
import { readMessage } from '../src/duel/Protocol';
import { DuelRound } from '../src/duel/Round';
import { capture, type Snapshot } from '../src/duel/Snapshot';
import { snapshotDecoder, snapshotEncoder } from '../src/duel/Wire';
import type { IntentFrame } from '../src/sim/fighter/Intent';
import { initPhysics } from '../src/sim/physics';
beforeAll(async () => {
  await initPhysics();
});

const json = (s: Snapshot) => readMessage(JSON.stringify(s)) as Snapshot;
const bytes = (a: Uint8Array) => a.slice().buffer as ArrayBuffer;

it('round-trips binary snapshots like JSON and repeats slow state only when it changes', () => {
  const d = new DuelRound(['right', 'left'], false);
  try {
    const encode = snapshotEncoder(),
      decode = snapshotDecoder();
    const sizes: number[] = [];
    const send = (s: Snapshot) => {
      const wire = encode(s);
      sizes.push(wire.byteLength);
      const got = decode(bytes(wire));
      expect(JSON.parse(JSON.stringify(got))).toEqual(JSON.parse(JSON.stringify(json(s))));
      return wire.byteLength;
    };
    const snap = () => ({ ...capture(d.sim, 1, 2, [3, 4], 0), events: [] });
    const first = send({ ...snap(), marks: [] });
    d.step([undefined, undefined]);
    d.step([undefined, undefined]);
    const quiet = send(snap());
    expect(quiet).toBeLessThan(700);
    expect(quiet).toBeLessThan(first);
    d.sim.queueBench(d.enc.hero, { kind: 'sever', seg: 'upperArmR' });
    d.step([undefined, undefined]);
    const events = d.sim.events.map((data, i) => ({ id: i + 1, tick: 3, data, ack: [0, 0] as [number, number] }));
    expect(send({ ...snap(), events })).toBeGreaterThan(quiet);
  } finally {
    d.dispose();
  }
});

const stick = (ax: number, more: Partial<IntentFrame> = {}): IntentFrame => ({ x: 0, z: 0, m: 0, ax, ay: 0, q: 1, ...more });

it('drains a backlog left by a stall without losing actions, reversals or finger travel', () => {
  const s = new InputStream();
  const sent = [0.1, 0.2, 0.3, 0.9, 0.3, 0.2, 0.1, 0].map((ax) => stick(ax, { dx: 0.1, dy: 0, sn: 0.01 }));
  sent.splice(6, 0, stick(0.15, { p: 1 }));
  sent.forEach((f, i) => s.accept(i + 1, f, 0));
  const got: IntentFrame[] = [];
  while (s.pending) got.push(s.consume(0)!);
  expect(got.length).toBeLessThan(sent.length);
  expect(got.filter((f) => f.p)).toHaveLength(1);
  expect(got.map((f) => f.ax)).toContain(0.9);
  expect(got.reduce((a, f) => a + (f.dx ?? 0), 0)).toBeCloseTo(0.8);
  expect(s.ack).toBe(sent.length);
});

it('plays jittery snapshots at a steady speed', () => {
  const server = new DuelRound(['right', 'right'], false),
    client = new DuelRound(['right', 'right'], false);
  try {
    const base = capture(server.sim, 1, 1, [0, 0], 0);
    const view = new Projection(client.sim);
    const body = Object.values(client.sim.fighters[0].rag.seg)[0].cache;
    const late = [0, 30, 5, 28, 0, 22, 10, 30];
    let n = 0,
      prev = 0,
      frozen = 0;
    for (let now = 0; now < 3000; now += 1000 / 60) {
      while ((n * 1000) / 30 + late[n % late.length] <= now) {
        const pose = base.pose.slice();
        pose[0] = n * 33; // 1 m/s along x
        view.apply({ ...base, tick: 2 * (n + 1), pose, events: [] }, (n * 1000) / 30 + late[n % late.length], () => {}, () => {});
        n++;
      }
      const x = body.prevPos.x + (body.pos.x - body.prevPos.x) * view.alpha(now);
      if (now > 1000 && x - prev < 0.008) frozen++;
      prev = x;
    }
    expect(frozen).toBe(0);
  } finally {
    server.dispose();
    client.dispose();
  }
});
