import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { ALPHABET, VERSION, type ServerMessage } from '../src/duel/Protocol';
import type { Seat } from '../src/duel/Round';
import { DuelRound } from '../src/duel/Round';
import { snapshotEncoder } from '../src/duel/Wire';
import { initPhysics } from '../src/sim/physics';
import { parseClient } from './input';
import { Room, type Peer } from './Room';

const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain',
  '.md': 'text/plain',
};
const dist = resolve('dist');
const randomCode = () => Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

export async function serve(opts: {
  port: number;
  host: string;
  origins?: string[];
  maxRooms?: number;
  measure?: (cost: number, late: number) => void;
}) {
  await initPhysics();
  // Compile Rapier's lazy paths before the first two players see the countdown.
  const warm = new DuelRound(['right', 'right'], false);
  try {
    for (let i = 0; i < 96 && warm.winner === null; i++) {
      const ax = Math.sin(i * 0.32) * 0.92;
      warm.step([
        { x: 1, z: 0, m: i < 32 ? 0.85 : 0, ax, ay: 0.2, q: 1 },
        { x: -1, z: 0, m: 0, p: i === 29 ? 1 : undefined },
      ]);
    }
  } finally {
    warm.dispose();
  }
  const rooms = new Map<string, Room>();
  const limit = opts.maxRooms ?? 8;
  const stats = { rx: 0, tx: 0, maxQueue: 0, connections: 0 };
  const http = createServer(async (req, res) => {
    const path = req.url?.split('?')[0];
    if (path === '/healthz') {
      res.end('ok');
      return;
    }
    const file = resolve(dist, path === '/' ? 'index.html' : '.' + path);
    const type = mime[extname(file)];
    if (!file.startsWith(dist + sep) || !type || !['GET', 'HEAD'].includes(req.method ?? '')) {
      res.writeHead(404).end();
      return;
    }
    try {
      const buf = await readFile(file);
      res.setHeader('Content-Type', type);
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Cache-Control', file.endsWith('.html') ? 'no-store' : 'public,max-age=3600');
      // Only our Node origin opts in. A static dist has no implicit remote server.
      res.end(
        file === resolve(dist, 'index.html')
          ? buf.toString().replace('<head>', '<head><meta name="duel-server" content="/duel">')
          : buf,
      );
    } catch {
      res.writeHead(404).end();
    }
  });
  const wss = new WebSocketServer({ noServer: true, clientTracking: true, maxPayload: 1024, perMessageDeflate: false });
  const attempts = new Map<string, { count: number; until: number }>();
  const health = new Map<WebSocket, { last: number; next: number; entered: boolean }>();
  http.on('upgrade', (req, socket, head) => {
    const origin = req.headers.origin ?? '';
    const same = origin === 'http://' + req.headers.host || origin === 'https://' + req.headers.host;
    if (req.url !== '/duel' || (!same && !opts.origins?.includes(origin)) || wss.clients.size >= limit * 3 + 12) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    const ip = req.socket.remoteAddress ?? '';
    const now = performance.now();
    let rate = attempts.get(ip);
    if (!rate || now >= rate.until) {
      if (attempts.size >= 1024 && !rate) {
        socket.destroy();
        return;
      }
      rate = { count: 0, until: now + 60000 };
      attempts.set(ip, rate);
    }
    const limited = ++rate.count > 40;
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', () => ws.terminate());
      const encode = snapshotEncoder();
      const peer: Peer = {
        send(msg: ServerMessage) {
          if (ws.readyState !== WebSocket.OPEN) return;
          if (ws.bufferedAmount > 128000) {
            ws.terminate();
            return;
          }
          const data = msg.t === 'snapshot' ? encode(msg) : Buffer.from(JSON.stringify(msg));
          ws.send(data, { binary: msg.t === 'snapshot' });
          stats.tx += data.byteLength;
          stats.maxQueue = Math.max(stats.maxQueue, ws.bufferedAmount);
        },
        queued: () => ws.bufferedAmount,
        close: () => ws.close(),
      };
      const reject = (message: string) => {
        peer.send({ t: 'error', message });
        ws.close(1008);
      };
      if (limited) {
        reject('Слишком много попыток. Повторите через минуту');
        return;
      }
      const life = { last: now, next: now + 1600, entered: false };
      health.set(ws, life);
      stats.connections++;
      let room: Room | undefined, seat: Seat | undefined;
      let budget = 120,
        last = now;
      ws.on('pong', () => (life.last = performance.now()));
      ws.on('message', (bytes, binary) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        const t = performance.now();
        budget = Math.min(120, budget + (t - last) * 0.092) - 1;
        last = t;
        if (budget < 0 || binary) {
          reject('Недопустимый поток команд');
          return;
        }
        stats.rx += Buffer.byteLength(bytes as Buffer);
        const m = parseClient(bytes.toString());
        if (!m) {
          reject('Некорректная команда');
          return;
        }
        life.last = t;
        if (m.t === 'enter' && !room) {
          if (m.version !== VERSION) {
            reject('Версия игры изменилась. Обновите страницу');
            return;
          }
          if (m.code) {
            room = rooms.get(m.code);
            if (!room) {
              reject('Комната не найдена или срок истёк');
              return;
            }
          } else {
            if (rooms.size >= limit) {
              reject('Нет свободных комнат. Попробуйте позже');
              return;
            }
            let code = randomCode();
            while (rooms.has(code)) code = randomCode();
            room = new Room(code, t);
            rooms.set(code, room);
          }
          const result = room.enter(peer, m.key, t);
          if (typeof result === 'string') {
            reject(result);
            return;
          }
          seat = result;
          life.entered = true;
        } else if (!room || seat === undefined || m.t === 'enter') reject('Сначала войдите в комнату');
        else room.receive(seat, peer, m, t);
      });
      ws.once('close', () => {
        health.delete(ws);
        if (room && seat !== undefined) room.disconnect(seat, peer, performance.now());
        room = undefined;
      });
    });
  });
  await new Promise<void>((ok, fail) => {
    http.once('error', fail);
    http.listen(opts.port, opts.host, () => {
      http.off('error', fail);
      ok();
    });
  });
  let sweep = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    for (const [code, room] of rooms) {
      room.advance(performance.now(), opts.measure);
      if (room.state.phase === 'closed') rooms.delete(code);
    }
    if (now < sweep) return;
    sweep = now + 500;
    for (const [ip, r] of attempts) if (r.until < now) attempts.delete(ip);
    for (const [ws, l] of health) {
      if (now - l.last > 5500) ws.terminate();
      else if (l.entered && now > l.next && ws.readyState === WebSocket.OPEN) {
        ws.ping();
        l.next = now + 1600;
      }
    }
  }, 4);
  return {
    rooms,
    stats,
    http,
    wss,
    async stop() {
      clearInterval(timer);
      for (const r of rooms.values()) r.close('disconnect');
      rooms.clear();
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      http.closeAllConnections();
      await new Promise<void>((ok) => http.close(() => ok()));
    },
  };
}
