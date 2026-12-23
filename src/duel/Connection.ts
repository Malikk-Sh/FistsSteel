import { VERSION, readMessage, type ClientMessage, type ServerMessage } from './Protocol';
import type { IntentFrame } from '../sim/fighter/Intent';
import type { State } from './Protocol';
import { snapshotDecoder } from './Wire';

// Only a deployment may configure the endpoint. Invitations contain no server or session key.
export function endpoint(): string | null {
  const local = document.querySelector('meta[name=duel-server]')?.getAttribute('content');
  const configured =
    local === '/duel' ? location.origin.replace(/^http/, 'ws') + '/duel' : import.meta.env.VITE_DUEL_URL;
  if (!configured || location.protocol === 'file:') return null;
  try {
    const u = new URL(configured);
    if (u.username || u.password || u.hash || u.search) return null;
    const host = u.hostname;
    const lan =
      /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(host) && /^([0-9]+\.){3}[0-9]+$/.test(host);
    const local = lan || host === 'localhost' || host === '[::1]' || host.endsWith('.local');
    return u.protocol === 'wss:' || (local && location.protocol === 'http:' && u.protocol === 'ws:') ? u.href : null;
  } catch {
    return null;
  }
}
const slot = (code: string) => 'fistssteel.duel.' + code;
export function session(code: string) {
  try {
    return sessionStorage.getItem(slot(code)) ?? undefined;
  } catch {
    return undefined;
  }
}

export class Connection {
  private socket?: WebSocket;
  private key?: string;
  private dead = false;
  private waiting = 0;
  private since = 0;
  private last = 0;
  private loading = false;
  private pingAt = 0;
  private timer = 0;
  private seq = 0;
  ping = 0;
  blocked = false;
  constructor(
    private url: string,
    public code: string,
    private receive: (m: ServerMessage) => void,
    private lost: () => void,
  ) {
    this.key = code ? session(code) : undefined;
  }
  open() {
    this.connect();
    this.timer = window.setInterval(() => {
      const now = performance.now();
      if (this.waiting && now - this.waiting > 15500) {
        this.fail('Связь потеряна');
        return;
      }
      if (!this.socket) {
        if (!this.blocked && !document.hidden && navigator.onLine && now - this.since > 700) this.connect();
      } else if (now - this.last > (this.loading ? 32000 : 6000)) this.drop();
      else if (this.key && now - this.pingAt > 1200) {
        this.pingAt = now;
        this.send({ t: 'ping', timestamp: now });
      }
    }, 250);
  }
  private connect() {
    this.since = this.last = performance.now();
    const ws = (this.socket = new WebSocket(this.url));
    ws.binaryType = 'arraybuffer';
    const decode = snapshotDecoder();
    ws.onopen = () => {
      if (ws === this.socket) this.send({ t: 'enter', version: VERSION, code: this.code || undefined, key: this.key });
    };
    ws.onmessage = (e) => {
      if (ws !== this.socket) return;
      this.last = performance.now();
      const m = typeof e.data === 'string' ? readMessage(e.data) : decode(e.data);
      if (m.t === 'pong') {
        this.ping = Math.round(this.last - m.timestamp);
        return;
      }
      if (m.t === 'error') {
        if (this.key && m.message.startsWith('Место открыто') && this.last - this.since < 1200 && !this.waiting) {
          this.drop();
          return;
        }
        this.fail(m.message);
        return;
      }
      if (m.t === 'seat') {
        this.code = m.code;
        this.key = m.key;
        this.waiting = 0;
        try {
          sessionStorage.setItem(slot(this.code), m.key);
        } catch {
          /* in-memory reconnect */
        }
      }
      if (m.t === 'state') {
        this.loading = m.state.phase === 'loading';
        if (m.state.phase === 'closed') this.dispose(false);
      }
      this.receive(m);
      // Account for synchronous shader compilation inside the load barrier.
      this.last = performance.now();
    };
    ws.onclose = () => {
      if (ws === this.socket) this.drop();
    };
  }
  send(m: ClientMessage) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(m));
  }
  input(s: State, frame: IntentFrame) {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    if (this.socket.bufferedAmount > 12000) {
      this.drop();
      return;
    }
    this.send({ t: 'input', round: s.round, epoch: s.epoch, seq: ++this.seq, frame });
    return this.seq;
  }
  drop() {
    if (this.dead || !this.socket) return;
    const ws = this.socket;
    this.socket = undefined;
    ws.close();
    if (!this.key) {
      this.fail('Сервер дуэли недоступен. Проверьте соединение');
      return;
    }
    if (!this.waiting) this.waiting = performance.now();
    this.since = performance.now();
    this.lost();
  }
  private fail(message: string) {
    this.dispose(false);
    this.receive({ t: 'error', message });
  }
  dispose(leave = true) {
    if (this.dead) return;
    this.dead = true;
    clearInterval(this.timer);
    if (leave) this.send({ t: 'leave' });
    if (this.key)
      try {
        sessionStorage.removeItem(slot(this.code));
      } catch {
        /* storage blocked */
      }
    const ws = this.socket;
    this.socket = undefined;
    ws?.close();
  }
}
