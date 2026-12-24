import { ATTACK_DIRS, type IntentFrame } from '../src/sim/fighter/Intent';
import { validCode, type ClientMessage } from '../src/duel/Protocol';

const record = (o: unknown): o is Record<string, unknown> => !!o && typeof o === 'object' && !Array.isArray(o);
const only = (o: object, fields: string[]) => Object.keys(o).every((k) => fields.includes(k));
const num = (n: unknown, min: number, max: number): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max;
const uint = (n: unknown) => num(n, 0, 0x7fffffff) && Number.isInteger(n);

function validFrame(f: unknown): f is IntentFrame {
  if (!record(f) || !only(f, ['x', 'z', 'm', 'k', 'p', 'r', 'u', 'd', 'ax', 'ay', 'dx', 'dy', 'sn', 'sp', 'q']))
    return false;
  if (!num(f.x, -1, 1) || !num(f.z, -1, 1) || !num(f.m, 0, 1) || (f.m > 0 && Math.hypot(f.x, f.z) < 0.001))
    return false;
  if (f.ax !== undefined || f.ay !== undefined) {
    if (!num(f.ax, -1, 1) || !num(f.ay, -1, 1) || Math.hypot(f.ax, f.ay) > 1.00001) return false;
  }
  if (f.dx !== undefined || f.dy !== undefined || f.sn !== undefined) {
    if (!num(f.dx, -4, 4) || !num(f.dy, -4, 4) || !num(f.sn, 0, 1)) return false;
  }
  return (
    (f.q === undefined || uint(f.q)) &&
    (f.sp === undefined || num(f.sp, 0, 100)) &&
    (f.k === undefined || ATTACK_DIRS.some((k) => k === f.k)) &&
    ['p', 'r', 'u', 'd'].every((k) => f[k] === undefined || f[k] === 1)
  );
}
export function parseClient(text: string): ClientMessage | null {
  let m;
  try {
    m = JSON.parse(text);
  } catch {
    return null;
  }
  if (!record(m)) return null;
  switch (m.t) {
    case 'enter':
      if (
        !only(m, ['t', 'code', 'version', 'key']) ||
        !uint(m.version) ||
        (m.code !== undefined && (typeof m.code !== 'string' || !validCode(m.code))) ||
        (m.key !== undefined && (!m.code || typeof m.key !== 'string' || !/^[a-f0-9]{48}$/.test(m.key)))
      )
        return null;
      break;
    case 'ping':
      if (!only(m, ['t', 'timestamp']) || !num(m.timestamp, 0, 1e15)) return null;
      break;
    case 'leave':
      if (!only(m, ['t'])) return null;
      break;
    default: {
      if (!uint(m.round) || !uint(m.epoch)) return null;
      const base = ['t', 'round', 'epoch'];
      switch (m.t) {
        case 'ready':
          if (!only(m, [...base, 'hand']) || (m.hand !== 'left' && m.hand !== 'right')) return null;
          break;
        case 'input':
          if (!only(m, [...base, 'seq', 'frame']) || !uint(m.seq) || !validFrame(m.frame)) return null;
          break;
        case 'loaded':
        case 'surrender':
        case 'rematch':
        case 'draw':
        case 'continue':
          if (!only(m, base)) return null;
          break;
        default:
          return null;
      }
    }
  }
  return m as ClientMessage;
}

const turns = (a: number, b: number, c: number) => (b - a) * (c - b) < 0 && Math.min(Math.abs(b - a), Math.abs(c - b)) > 0.05;

function changed(old: IntentFrame | undefined, f: IntentFrame) {
  return !!(f.k || f.p || f.u || f.d || f.dx || f.dy) || f.m !== (old?.m ?? 0) ||
    (f.m > 0 && (f.x !== old?.x || f.z !== old?.z)) || f.ax !== old?.ax || f.ay !== old?.ay ||
    f.r !== old?.r || f.q !== old?.q;
}

// Can frame a be folded into the following frame b without losing anything a player meant?
function redundant(prev: IntentFrame | undefined, a: IntentFrame, b: IntentFrame) {
  if (a.k || a.p || a.u || a.d) return false; // one-shot commands
  if (!changed(prev, a)) return true; // keepalive ahead of a press or release
  if (a.r !== b.r || a.q !== b.q || a.m > 0 !== b.m > 0 || (a.ax === undefined) !== (b.ax === undefined)) return false;
  // The first pose of a touch anchors the sword. Folding it into the first
  // swipe would turn the swipe into a stationary press.
  if (a.ax !== undefined && (prev?.ax === undefined || prev.q !== a.q)) return false;
  // Keep the far point of a swing or a step reversal.
  if (a.ax !== undefined && prev?.ax !== undefined)
    if (turns(prev.ax, a.ax, b.ax!) || turns(prev.ay!, a.ay!, b.ay!)) return false;
  return !(turns(prev ? prev.x * prev.m : 0, a.x * a.m, b.x * b.m) ||
    turns(prev ? prev.z * prev.m : 0, a.z * a.m, b.z * b.m));
}

// Reliable, in-order WebSocket. A short FIFO preserves reversals and down/up
// between physics ticks. A backlog left by a network stall is thinned out, because
// frames arrive as fast as they are consumed and it would otherwise never drain.
// Overload is rejected before accepting another command.
export class InputStream {
  ack = 0;
  urgent = false;
  private lastChange = -Infinity;
  private last = 0;
  private at = -Infinity;
  private held?: IntentFrame;
  private queue: { seq: number; frame: IntentFrame }[] = [];
  get pending() {
    return this.queue.length;
  }
  private thin() {
    for (let i = 0; i + 1 < this.queue.length; i++) {
      const a = this.queue[i].frame,
        b = this.queue[i + 1].frame;
      if (!redundant(i ? this.queue[i - 1].frame : this.held, a, b)) continue;
      // Finger travel is relative, so it is added up rather than dropped.
      if (a.dx !== undefined) {
        const sum = (x = 0, y = 0) => Math.max(-4, Math.min(4, x + y));
        this.queue[i + 1].frame = {
          ...b, dx: sum(a.dx, b.dx), dy: sum(a.dy, b.dy), sn: Math.min(1, a.sn! + (b.sn ?? 0)),
          sp: Math.max(a.sp ?? 0, b.sp ?? 0),
        };
      }
      this.queue.splice(i, 1);
      return true;
    }
    return false;
  }
  private expire(now: number) {
    if (now - this.at <= 250) return;
    this.queue.length = 0;
    this.held = undefined;
  }
  accept(seq: number, frame: IntentFrame, now: number) {
    if (seq <= this.last) return false;
    this.expire(now);
    if (this.queue.length >= 12) this.thin();
    if (this.queue.length >= 12) return false;
    this.queue.push({ seq, frame });
    this.last = seq;
    this.at = now;
    return true;
  }
  consume(now: number) {
    this.urgent = false;
    this.expire(now);
    // At 60 commands/s even a two-frame queue can stay a tick behind forever.
    // Only collapse compatible axes; the queue is bounded to 12 entries.
    while (this.queue.length > 1 && this.thin()) { /* drain redundant samples */ }
    const next = this.queue.shift();
    if (!next) return this.held;
    this.ack = next.seq;
    const old = this.held;
    const { x, z, m, ax, ay, q, r, k, p, u, d } = next.frame;
    if (changed(old, next.frame)) {
      // Prioritize starts, stops, large reversals and actions. A continuous
      // stream of small adjustments should not double snapshot traffic.
      this.urgent = !!(k || p || u || d) || now - this.lastChange > 50 ||
        (m > 0) !== ((old?.m ?? 0) > 0) || q !== old?.q || r !== old?.r ||
        (ax === undefined) !== (old?.ax === undefined) ||
        (ax ?? 0) * (old?.ax ?? 0) + (ay ?? 0) * (old?.ay ?? 0) < -0.15 ||
        (m > 0 && !!old?.m && x * old.x + z * old.z < -0.15);
      this.lastChange = now;
    }
    this.held = { x, z, m, ax, ay, q, r };
    return next.frame;
  }
}
