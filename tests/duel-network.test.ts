import { beforeAll, expect, it } from 'vitest';
import { Room, type Peer } from '../server/Room';
import { InputStream, parseClient } from '../server/input';
import { readMessage, type ServerMessage } from '../src/duel/Protocol';
import { DuelRound, ROUND_TICKS, type Seat } from '../src/duel/Round';
import { initPhysics } from '../src/sim/physics';
import { Projection } from '../src/duel/Projection';
import { capture, type Snapshot } from '../src/duel/Snapshot';
import { serve } from '../server/server';
import { WebSocket } from 'ws';
beforeAll(async () => {
  await initPhysics();
});

class Client implements Peer {
  messages: ServerMessage[] = [];
  key = '';
  wait = 0;
  queued() {
    return this.wait;
  }
  send(msg: ServerMessage) {
    if (msg.t === 'seat') this.key = msg.key;
    this.messages.push(readMessage(JSON.stringify(msg)));
  }
  close() {}
}
function pair() {
  const room = new Room('ABCDEF', 0),
    p = [new Client(), new Client()];
  for (const i of [0, 1] as const) {
    expect(room.enter(p[i], undefined, 0)).toBe(i);
    room.receive(i, p[i], { t: 'ready', round: 0, epoch: 0, hand: 'right' }, 0);
  }
  const go = (time: number) => {
    const { round, epoch } = room.state;
    for (const i of [0, 1] as const) room.receive(i, p[i], { t: 'loaded', round, epoch }, time);
    room.advance(time + 3000);
    expect(room.state.phase).toBe('fight');
  };
  return { room, p, go };
}
const input = { x: 1, z: 0, m: 1, ax: 0.5, ay: 0, q: 1 };
it('rejects malformed, non-finite, oversized sticks, old control modes and client authority', () => {
  const send = (frame: unknown) => parseClient(JSON.stringify({ t: 'input', round: 1, epoch: 2, seq: 4, frame }));
  for (const f of [
    { by: 1 },
    { damage: 5 },
    { x: 2 },
    { q: -1 },
    { u: true },
    { d: 2 },
    { m: 2 },
    { k: 'fault' },
    { ax: 1, ay: 1 },
    { fs: 1 },
    { sn: -0.1 },
    { p: 0 },
  ])
    expect(send({ ...input, ...f })).toBeNull();
  expect(parseClient('{"t":"ping","timestamp":1e999}')).toBeNull();
  expect(parseClient('{"t":"enter","code":"IO00ll","version":1}')).toBeNull();
  expect(parseClient('{"t":"surrender","round":1,"epoch":1,"seat":1}')).toBeNull();
  expect(parseClient('{"t":"bench"}')).toBeNull();
  expect(send(input)).toBeTruthy();
});
it('preserves order and release, consumes impulses once, expires held input and bounds backlog', () => {
  const s = new InputStream();
  s.accept(1, { ...input, k: 'center', p: 1, u: 1, d: 1, dx: 0.1, dy: 0, sn: 0.012 }, 0);
  expect(s.accept(1, input, 0)).toBe(false);
  expect(s.consume(0)?.dx).toBe(0.1);
  expect(JSON.parse(JSON.stringify(s.consume(18)))).toEqual(input);
  s.accept(2, { ...input, ax: -0.5 }, 25);
  s.accept(3, { x: 1, z: 0, m: 0 }, 26);
  expect(s.consume(27)?.ax).toBe(-0.5);
  expect(s.consume(45)?.ax).toBeUndefined();
  expect(s.consume(300)).toBeUndefined();
  for (let i = 4; i < 90; i++) s.accept(i, input, 320);
  expect(s.pending).toBe(12);
});
it('ignores pre-fight, stale and duplicate commands, freezes, re-enters and ends on disconnect', () => {
  const { room: r, p, go } = pair();
  const first = r.world!;
  const cmd = { t: 'input' as const, seq: 1, round: 1, epoch: r.state.epoch, frame: input };
  try {
    r.receive(0, p[0], cmd, 1);
    go(10);
    expect(first.enc.hero.intent.active).toBe(false);
    expect(r.enter(new Client(), p[0].key, 3020)).toMatch(/экране/);
    expect(r.enter(new Client(), undefined, 3020)).toMatch(/занята/);
    r.disconnect(0, p[0], 3050);
    r.advance(7123);
    expect(first.sim.tickCount).toBe(1);
    const fresh = new Client();
    expect(r.enter(fresh, 'wrong', 7124)).toMatch(/истекла/);
    expect(r.enter(fresh, p[0].key, 7125)).toBe(0);
    p[0] = fresh;
    const { epoch, round } = r.state;
    for (const i of [0, 1] as const) r.receive(i, p[i], { t: 'loaded', round, epoch }, 7126);
    r.advance(9126);
    r.receive(0, fresh, cmd, 9130);
    r.advance(9150);
    expect(first.enc.hero.intent.active).toBe(false);
    expect(r.world).toBe(first);
    r.disconnect(1, p[1], 9160);
    r.advance(24161);
    expect(r.state.reason).toBe('disconnect');
    expect(r.state.scores).toEqual([0, 0]);
    expect(r.world).toBeUndefined();
  } finally {
    r.close('leave');
  }
});
it('swaps and scores once, ignores duplicate rematch votes and stale surrender', () => {
  const { room: r, p, go } = pair();
  try {
    let t = 0;
    for (const i of [1, 0, 1]) {
      go(t);
      const world = r.world!;
      world.sim.fighters[i].leaveFight('out', 'test', world.sim.time);
      r.advance(t + 3020);
      const scores = [...r.state.scores];
      r.advance(t + 3040);
      expect(r.state.scores).toEqual(scores);
      t += 6400;
      r.advance(t);
      if (r.state.phase === 'loading') expect(r.world!.enc.hero.pelvisPos().x > 0).toBe(r.state.reverse);
    }
    expect(r.state.scores).toEqual([2, 1]);
    expect(r.state.phase).toBe('final');
    const { round, epoch } = r.state;
    for (const i of [1, 1, 0, 0] as const) r.receive(i, p[i], { t: 'rematch', round, epoch }, t);
    expect(r.state.match).toBe(2);
    expect(r.state.round).toBe(1);
    go(t);
    r.receive(0, p[0], { t: 'surrender', round, epoch }, t + 3010);
    expect(r.state.scores).toEqual([0, 0]);
    expect(r.state.phase).toBe('fight');
  } finally {
    r.close('leave');
  }
});
it('offers a draw after three no-score rounds', () => {
  const { room: r, p, go } = pair();
  try {
    for (let t = 0; t < 19200; t += 6400) {
      go(t);
      r.world!.sim.tickCount = ROUND_TICKS - 1;
      r.advance(t + 3020);
      r.advance(t + 6400);
    }
    expect(r.state.phase).toBe('drawOffer');
    const { round, epoch } = r.state;
    r.receive(1, p[1], { t: 'draw', round, epoch }, 19201);
    expect(r.state.phase).toBe('final');
    expect(r.state.winner).toBe('draw');
    expect(r.state.scores).toEqual([0, 0]);
  } finally {
    r.close('leave');
  }
});
it('synchronizes full wounds and ownership silently and deduplicates events', () => {
  const d = new DuelRound(['right', 'left'], true),
    client = new DuelRound(['right', 'left'], true);
  try {
    const f = d.enc.hero;
    d.sim.queueBench(f, { kind: 'deep', seg: 'chest' });
    d.sim.queueBench(f, { kind: 'sever', seg: 'upperArmR' });
    d.step([undefined, undefined]);
    const marks = d.sim.events.map((data, i) => ({ tick: 1, id: i + 1, data, ack: [0, 0] as [number, number] }));
    const full = { ...capture(d.sim, 1, 2, [0, 0], marks.length), events: [], marks };
    const proj = new Projection(client.sim);
    let restored = 0,
      live = 0;
    const apply = (s: Snapshot) =>
      proj.apply(
        readMessage(JSON.stringify(s)) as Snapshot,
        100,
        (b) => (live += b.length),
        () => restored++,
      );
    apply(full);
    apply(full);
    expect(restored).toBe(marks.length);
    expect(restored).toBeGreaterThan(0);
    expect(live).toBe(0);
    expect(client.enc.hero.rag.seg.handR.attached).toBe(false);
    expect(client.sim.items.map((it) => it.holder)).toEqual(d.sim.items.map((it) => it.holder));
    const ev = { ...marks[0], id: marks.length + 1 };
    for (const tick of [3, 5]) apply({ ...full, marks: undefined, tick, events: [ev] });
    expect(live).toBe(1);
    expect(proj.alpha(117)).toBeCloseTo(0.51, 1);
  } finally {
    d.dispose();
    client.dispose();
  }
});
it('queues contacts across skipped snapshots and resets a stale view without replaying them', () => {
  const { room: r, p, go } = pair();
  try {
    go(0);
    p[1].wait = 33000;
    r.world!.sim.queueBench(r.world!.enc.hero, { kind: 'deep', seg: 'chest' });
    r.advance(3020);
    r.advance(3051);
    p[1].wait = 0;
    r.advance(3090);
    const frames = (i: Seat) => p[i].messages.filter((m): m is Snapshot => m.t === 'snapshot');
    const ids = (i: Seat) => frames(i).flatMap((f) => f.events.map((e) => e.id));
    expect(ids(0).length).toBeGreaterThan(0);
    expect(ids(1)).toEqual(ids(0));
    const old = r.world!.sim.tickCount;
    r.advance(5000);
    expect(r.world!.sim.tickCount - old).toBeLessThanOrEqual(4);
  } finally {
    r.close('leave');
  }
});
it('connects isolated WebSocket seats, rejects old versions, malformed and oversized data', async () => {
  const a = await serve({ host: '127.0.0.1', port: 0 });
  const addr = a.http.address();
  if (!addr || typeof addr === 'string') throw Error('port');
  const host = '127.0.0.1:' + addr.port;
  async function attempt(data: string) {
    const ws = new WebSocket('ws://' + host + '/duel', { origin: 'http://' + host });
    const result: string[] = [];
    ws.on('open', () => ws.send(data));
    ws.on('message', (raw) => result.push(JSON.parse(raw.toString()).message));
    ws.on('error', () => {});
    await new Promise<void>((ok) => ws.on('close', () => ok()));
    return result;
  }
  try {
    expect((await attempt('{"t":"enter","version":0}'))[0]).toMatch(/Версия/);
    expect((await attempt('{"t":"result","winner":1}'))[0]).toMatch(/Некорректная/);
    expect(await attempt('x'.repeat(1025))).toEqual([]);
    expect(a.rooms.size).toBe(0);
  } finally {
    await a.stop();
  }
});
it('restores a lone room creator before a friend has joined', () => {
  const room = new Room('ABCDEF', 0),
    owner = new Client();
  room.enter(owner, undefined, 0);
  room.disconnect(0, owner, 500);
  expect(room.enter(new Client(), owner.key, 2500)).toBe(0);
  expect(room.state.phase).toBe('lobby');
  expect(room.enter(new Client(), undefined, 3000)).toBe(1);
  room.close('leave');
});
it('resumes a backed up channel with a fresh silent snapshot without stalling its peer', () => {
  const { room, p, go } = pair();
  try {
    go(0);
    p[0].wait = 30000;
    const count = p[0].messages.length;
    for (let i = 1; i <= 16; i++) room.advance(3000 + 17 * i);
    expect(p[0].messages.length).toBe(count);
    expect(p[1].messages.length).toBeGreaterThan(count);
    p[0].wait = 0;
    room.advance(3300);
    const fresh = p[0].messages[count] as Snapshot;
    expect(fresh.tick).toBeGreaterThan(16);
    expect(fresh.marks).toBeDefined();
    expect(fresh.events).toEqual([]);
  } finally {
    room.close('leave');
  }
});

it('acknowledges control edges on odd ticks without flooding the peer or a busy socket', () => {
  const { room, p, go } = pair();
  try {
    go(0);
    room.advance(3017);
    const { round, epoch } = room.state;
    const send = (seq: number, time: number, m: number) =>
      room.receive(0, p[0], { t: 'input', seq, round, epoch, frame: { x: 1, z: 0, m } }, time);
    const latest = (i: Seat) => p[i].messages.at(-1) as Snapshot;
    send(1, 3020, 1);
    room.advance(3034);
    expect(latest(0)).toMatchObject({ t: 'snapshot', tick: 3, ack: [1, 0] });
    expect(latest(1).tick).toBe(2);
    room.advance(3051);
    send(2, 3055, 1);
    room.advance(3067);
    expect(latest(0).tick).toBe(4);
    room.advance(3084);
    p[0].wait = 1024;
    send(3, 3090, 0);
    room.advance(3101);
    expect(latest(0).tick).toBe(6);
    p[0].wait = 0;
    room.advance(3117);
    expect(latest(0)).toMatchObject({ tick: 8, ack: [3, 0] });
    expect(latest(1).tick).toBe(8);
  } finally { room.close('leave'); }
});
