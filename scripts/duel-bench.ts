import { WebSocket } from 'ws';
import { strict as assert } from 'node:assert';
import { setTimeout as sleep } from 'node:timers/promises';
import { serve } from '../server/server';
import { VERSION, type ClientMessage, type ServerMessage, type State } from '../src/duel/Protocol';
import type { Snapshot } from '../src/duel/Snapshot';
import { snapshotDecoder } from '../src/duel/Wire';
import type { IntentFrame } from '../src/sim/fighter/Intent';

const costs: number[] = [],
  lag: number[] = [];
const app = await serve({
  host: '127.0.0.1',
  port: 0,
  measure: (t, d) => {
    costs.push(t);
    lag.push(d);
  },
});
const addr = app.http.address();
if (!addr || typeof addr === 'string') throw Error('port');
const origin = 'http://127.0.0.1:' + addr.port;
const stat = (a: number[]) => {
  const sorted = a.slice().sort((x, y) => x - y);
  return [0.5, 0.95, 1].map((k) => +sorted[Math.ceil(k * a.length) - 1].toFixed(3));
};
const wait = async (test: () => boolean) => {
  for (let i = 0; i < 500; i++) {
    if (test()) return;
    await sleep(20);
  }
  throw Error('timeout');
};
class Phone {
  socket = new WebSocket(origin.replace('http:', 'ws:') + '/duel', { origin });
  state?: State;
  code = '';
  frame?: Snapshot;
  seq = 0;
  events: number[] = [];
  private decode = snapshotDecoder();
  constructor(code?: string) {
    this.socket.on('open', () => this.send({ t: 'enter', code, version: VERSION }));
    this.socket.on('message', (raw: Buffer, binary) => {
      const m: ServerMessage = binary ? this.decode(new Uint8Array(raw).buffer) : JSON.parse(raw.toString());
      if (m.t === 'error') throw Error(m.message);
      if (m.t === 'seat') this.code = m.code;
      if (m.t === 'state') {
        this.state = m.state;
        if (m.state.phase === 'loading') this.send({ t: 'loaded', epoch: m.state.epoch, round: m.state.round });
      }
      if (m.t === 'snapshot') {
        this.frame = m;
        this.events.push(...m.events.map((e) => e.id));
      }
    });
  }
  send(m: ClientMessage) {
    this.socket.send(JSON.stringify(m));
  }
  ready() {
    this.send({ t: 'ready', round: 0, epoch: 0, hand: 'right' });
  }
  input(frame: IntentFrame) {
    const s = this.state!;
    this.send({ t: 'input', round: s.round, epoch: s.epoch, seq: ++this.seq, frame });
  }
}
async function pair() {
  const a = new Phone();
  await wait(() => !!a.code);
  const b = new Phone(a.code);
  await wait(() => !!b.code);
  a.ready();
  b.ready();
  await wait(() => a.state?.phase === 'countdown');
  return [a, b];
}
const memory = () => {
  global.gc?.();
  const { heapUsed, rss, external } = process.memoryUsage();
  return {
    heapUsed,
    rss,
    external,
    rooms: app.rooms.size,
    sockets: app.wss.clients.size,
    worlds: [...app.rooms.values()].filter((r) => !!r.world).length,
  };
};
try {
  const [a, b] = await Promise.all([pair(), pair()]);
  assert.notEqual(a[0].code, b[0].code);
  await wait(() => [...a, ...b].every((p) => p.state?.phase === 'fight'));
  const rooms = [...app.rooms.values()];
  const begin = performance.now(),
    tx = app.stats.tx,
    rx = app.stats.rx;
  let frames = 0;
  for (let n = 0; n < 360; n++) {
    // Stationary reaches, one exchange, and a drop in room B only.
    for (const [i, p] of [...a, ...b].entries()) {
      if (p.state?.phase === 'fight') {
        const axis = Math.sin(((n + i) * Math.PI) / 8);
        p.input({
          x: i % 2 ? -1 : 1,
          z: 0,
          m: i < 2 && n > 240 && n < 274 ? 0.9 : 0,
          q: 1,
          ax: axis * 0.95,
          ay: 0.16,
          d: n === 250 && i === 2 ? 1 : undefined,
        });
        frames++;
      }
    }
    await sleep(Math.max(1, begin + ((n + 1) * 1000) / 60 - performance.now()));
  }
  const elapsed = (performance.now() - begin) / 1000;
  const traffic = {
    perSeatRx: Math.round((app.stats.rx - rx) / elapsed / 4),
    perSeatTx: Math.round((app.stats.tx - tx) / elapsed / 4),
  };
  assert.equal(b[0].frame!.items[0].owner, 0);
  assert.equal(b[0].frame!.items[1].owner, 2);
  assert.ok(a[0].frame!.items.every((it) => !b[0].frame!.items.some((j) => j.id === it.id)));
  for (const pair of [a, b]) {
    assert.equal(new Set(pair[0].events).size, pair[0].events.length);
    assert.deepEqual(
      pair[0].frame!.items.map((it) => it.owner),
      pair[1].frame!.items.map((it) => it.owner),
    );
  }
  const result = {
    frames,
    elapsed,
    traffic,
    steps: rooms.map((r) => r.steps),
    cost: stat(costs),
    lag: stat(lag),
    maxInput: rooms.map((r) => r.maxPending),
    maxBuffered: app.stats.maxQueue,
    dropped: rooms.map((r) => r.droppedSteps),
    events: [...a, ...b].map((p) => p.events.length),
  };
  a[0].send({ t: 'leave' });
  await wait(() => app.rooms.size === 1);
  assert.equal(b[0].state!.phase, 'fight');
  b[0].send({ t: 'leave' });
  await wait(() => !app.rooms.size && !app.wss.clients.size);
  assert.ok(rooms.every((r) => !r.world));
  const history = [memory()];
  for (let k = 1; k <= 15; k++) {
    const [host] = await pair();
    host.send({ t: 'leave' });
    await wait(() => !app.rooms.size && !app.wss.clients.size);
    if (k % 5 === 0) history.push(memory());
  }
  console.log(JSON.stringify({ result, history }, null, 2));
} finally {
  await app.stop();
}
