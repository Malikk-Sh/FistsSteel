import { randomBytes } from 'node:crypto';
import { DuelRound, type Pair, type Seat, type Winner } from '../src/duel/Round';
import { capture, type Snapshot } from '../src/duel/Snapshot';
import type { ClientMessage, NumberedEvent, Phase, ServerMessage, State } from '../src/duel/Protocol';
import { InputStream } from './input';

export interface Peer {
  send(msg: ServerMessage): void;
  close(): void;
  queued(): number;
}
const seats = [0, 1] as const;
const both = (p: Pair<boolean>) => p[0] && p[1];
const other = (i: Seat) => (i === 0 ? 1 : 0);
const GRACE = 15000;
// About a dozen binary snapshots, i.e. ~400 ms of backlog.
const MAX_QUEUE = 8000;

// No timers or socket listeners per world. The server advances all rooms from one monotonic clock.
export class Room {
  readonly state: State = {
    phase: 'lobby',
    match: 1,
    round: 0,
    epoch: 0,
    reverse: false,
    hands: ['right', 'right'],
    online: [false, false],
    votes: [false, false],
    scores: [0, 0],
    winner: null,
    seconds: 0,
    reason: '',
  };
  private readonly keys: Pair<string | null> = [null, null];
  private readonly peers: Pair<Peer | null> = [null, null];
  private streams: Pair<InputStream> = [new InputStream(), new InputStream()];
  private pending: Pair<NumberedEvent[]> = [[], []];
  private full: Pair<boolean> = [false, false];
  private marks: NumberedEvent[] = [];
  private eventId = 0;
  private until = 0;
  private beforeLost: Phase = 'lobby';
  private remaining = 0;
  private resuming = false;
  private draws = 0;
  private tail = 0;
  private next = 0;
  private grace = 0;
  private blocked: Pair<number> = [0, 0];
  world?: DuelRound;
  maxPending = 0;
  droppedSteps = 0;
  steps = 0;
  constructor(
    readonly code: string,
    readonly created: number,
  ) {
    this.until = created + 300000;
  }
  private broadcast() {
    for (const p of this.peers) p?.send({ t: 'state', state: this.state });
  }
  private change(phase: Phase, now: number, ms = 0) {
    this.state.phase = phase;
    this.until = now + ms;
    this.state.seconds = Math.ceil(ms / 1000);
    this.broadcast();
  }
  private resetInput() {
    this.streams = [new InputStream(), new InputStream()];
    this.state.epoch++;
  }
  enter(peer: Peer, key: string | undefined, now: number): Seat | string {
    const s = this.state;
    const i = key ? this.keys.indexOf(key) : this.keys.indexOf(null);
    if (s.phase === 'closed' || (s.phase === 'lost' && now >= this.grace)) return 'Срок комнаты истёк';
    if (i !== 0 && i !== 1) return key ? 'Сессия истекла' : 'Комната занята';
    if (this.peers[i]) return 'Место открыто на другом экране';
    if (!key && s.phase !== 'lobby') return 'Комната занята';
    const token = this.keys[i] ?? randomBytes(24).toString('hex');
    this.keys[i] = token;
    this.peers[i] = peer;
    this.blocked[i] = 0;
    s.online[i] = true;
    peer.send({ t: 'seat', code: this.code, seat: i, key: token });
    // In a one-person lobby the other seat may never have been claimed.
    if (s.phase === 'lost' && seats.every((j) => !this.keys[j] || s.online[j])) {
      this.grace = 0;
      if (['fight', 'countdown', 'loading'].includes(this.beforeLost)) {
        this.resuming = true;
        this.load(now);
      } else {
        this.change(this.beforeLost, now, this.remaining);
        if (this.world) this.snapshot(true);
      }
    } else {
      this.broadcast();
      if (this.world) this.snapshot(true);
    }
    return i;
  }
  disconnect(i: Seat, peer: Peer, now: number) {
    if (this.peers[i] !== peer) return;
    const s = this.state;
    this.peers[i] = null;
    s.online[i] = false;
    if (s.phase === 'closed') return;
    if (s.phase !== 'lost') {
      this.beforeLost = s.phase;
      this.remaining = Math.max(0, this.until - now);
      this.resetInput();
      this.grace = now + GRACE;
    }
    this.change('lost', now, this.grace - now);
  }

  private load(now: number) {
    this.resetInput();
    this.state.votes = [false, false];
    this.pending = [[], []];
    this.change('loading', now, 30000);
    this.snapshot(true);
  }
  private newRound(now: number) {
    this.world?.dispose();
    const s = this.state;
    s.round++;
    s.reverse = !s.reverse;
    s.reason = '';
    s.winner = null;
    this.tail = 0;
    this.eventId = 0;
    this.marks = [];
    this.resuming = false;
    this.world = new DuelRound(s.hands, s.reverse);
    this.load(now);
  }
  receive(i: Seat, p: Peer, m: ClientMessage, now: number) {
    const s = this.state;
    if (this.peers[i] !== p || s.phase === 'closed') return;
    if (m.t === 'leave') {
      this.close('leave');
      return;
    }
    if (m.t === 'ping') {
      p.send({ t: 'pong', timestamp: m.timestamp });
      return;
    }
    if (m.t === 'enter' || m.round !== s.round || m.epoch !== s.epoch) return;
    switch (m.t) {
      case 'ready':
        if (s.phase !== 'lobby' || s.votes[i]) return;
        s.hands[i] = m.hand;
        s.votes[i] = true;
        if (both(s.votes) && both(s.online)) {
          s.reverse = true;
          this.newRound(now);
        } else this.broadcast();
        return;
      case 'loaded':
        if (s.phase !== 'loading' || s.votes[i]) return;
        s.votes[i] = true;
        if (both(s.votes)) {
          s.votes = [false, false];
          this.change('countdown', now, this.resuming ? 2000 : 3000);
        }
        return;
      case 'input':
        if (s.phase === 'fight') this.streams[i].accept(m.seq, m.frame, now);
        return;
      case 'surrender':
        if (s.phase !== 'fight') return;
        s.winner = other(i);
        s.scores[other(i)] = 2;
        s.reason = 'surrender';
        this.world?.sim.finishCombat();
        this.tail = 48;
        this.change('final', now, 120000);
        this.snapshot();
        return;
      case 'draw':
        if (s.phase !== 'drawOffer') return;
        s.reason = 'draw';
        s.votes = [false, false];
        this.change('final', now, 120000);
        return;
      case 'continue':
        if (s.phase !== 'drawOffer' || s.votes[i]) return;
        s.votes[i] = true;
        if (both(s.votes)) {
          this.draws = 0;
          this.newRound(now);
        } else this.broadcast();
        return;
      case 'rematch':
        if (s.phase !== 'final' || s.votes[i]) return;
        s.votes[i] = true;
        if (both(s.votes)) {
          this.draws = 0;
          s.match++;
          s.round = 0;
          s.scores = [0, 0];
          this.newRound(now);
        } else this.broadcast();
    }
  }

  private score(winner: Winner, now: number) {
    const s = this.state;
    s.winner = winner;
    s.votes = [false, false];
    this.tail = 48;
    if (winner === 'draw') {
      this.draws++;
      s.reason = this.world!.enc.outcome ? 'draw' : 'time';
      if (this.draws >= 3) {
        this.change('drawOffer', now, 90000);
        return;
      }
    } else {
      this.draws = 0;
      if (++s.scores[winner] === 2) {
        this.change('final', now, 120000);
        return;
      }
    }
    this.change('break', now, 3300);
  }

  private events() {
    const sim = this.world!.sim;
    for (const data of sim.events) {
      const event: NumberedEvent = {
        id: ++this.eventId,
        tick: sim.tickCount,
        data,
        ack: [this.streams[0].ack, this.streams[1].ack],
      };
      if (data.type === 'sever' || (data.type === 'hit' && data.mark)) {
        if (this.marks.length === 48) {
          const oldest = this.marks.findIndex((e) => e.data.type !== 'sever');
          this.marks.splice(Math.max(0, oldest), 1);
        }
        this.marks.push(event);
      }
      for (const i of seats) {
        if (this.pending[i].length >= 64) {
          this.pending[i] = [];
          this.full[i] = true;
        }
        if (!this.full[i]) this.pending[i].push(event);
      }
    }
  }

  private snapshot(full = false, extra = false) {
    const s = this.state;
    // Send control edges back on the very tick that consumes them.
    // Impacts go to both players. Never grow a slow socket's queue for this.
    const impact = extra && this.world!.sim.events.some(e =>
      e.type === 'hit' || e.type === 'clash' || e.type === 'sever' || e.type === 'disarm');
    let base: ReturnType<typeof capture> | undefined;
    for (const i of seats) {
      const peer = this.peers[i];
      if (!peer) continue;
      if (extra && ((!impact && !this.streams[i].urgent) || peer.queued() > 0)) continue;
      if (full) this.full[i] = true;
      if (peer.queued() > MAX_QUEUE) {
        // After ~200 ms catch up silently instead of playing an old burst of hits.
        if (++this.blocked[i] >= 6) {
          this.full[i] = true;
          this.pending[i] = [];
        }
        if (this.blocked[i] > 45) peer.close();
        continue;
      }
      this.blocked[i] = 0;
      base ??= capture(this.world!.sim, s.round, s.epoch, [this.streams[0].ack, this.streams[1].ack], this.eventId);
      const packet: Snapshot = {
        ...base,
        events: this.full[i] ? [] : this.pending[i],
        marks: this.full[i] ? this.marks : undefined,
      };
      peer.send(packet);
      this.pending[i] = [];
      this.full[i] = false;
    }
  }
  advance(now: number, measure?: (cost: number, late: number) => void) {
    const s = this.state;
    if (s.phase === 'closed') return;
    if (now - this.created >= 1800000) {
      this.close('expiry');
      return;
    }
    if (s.phase !== 'fight') {
      if (now >= this.until) {
        if (s.phase === 'countdown') {
          this.resetInput();
          this.next = now;
          this.change('fight', now);
        } else if (s.phase === 'break') {
          this.newRound(now);
          return;
        } else {
          this.close(s.phase === 'lost' || s.phase === 'loading' ? 'disconnect' : 'expiry');
          return;
        }
      } else {
        const seconds = Math.ceil((this.until - now) / 1000);
        if ((s.phase === 'countdown' || s.phase === 'lost' || s.phase === 'break') && seconds !== s.seconds) {
          s.seconds = seconds;
          this.broadcast();
        }
        if (s.phase === 'lost' || !this.tail) return;
      }
    }
    const d = this.world!;
    const dt = 1000 / 60;
    if (now - this.next > dt * 4) {
      this.droppedSteps += Math.floor((now - this.next) / dt) - 3;
      this.next = now - 3 * dt;
    }
    let count = 0;
    while (now >= this.next && count++ < 4) {
      const begin = performance.now(),
        late = now - this.next;
      this.next += dt;
      let winner: Winner | null = null;
      if (s.phase === 'fight') {
        this.maxPending = Math.max(this.maxPending, this.streams[0].pending, this.streams[1].pending);
        winner = d.step([this.streams[0].consume(now), this.streams[1].consume(now)]);
      } else if (this.tail > 0) {
        this.tail--;
        d.sim.tick();
      } else break;
      this.steps++;
      this.events();
      if (d.sim.tickCount % 2 === 0 || winner !== null || (!this.tail && s.phase !== 'fight')) this.snapshot();
      else if (s.phase === 'fight') this.snapshot(false, true);
      measure?.(performance.now() - begin, late);
      if (winner !== null) {
        this.score(winner, now);
        break;
      }
    }
  }
  close(reason: State['reason']) {
    if (this.state.phase === 'closed') return;
    this.state.reason = reason;
    this.change('closed', 0);
    this.world?.dispose();
    this.world = undefined;
    for (const i of seats) {
      this.peers[i]?.close();
      this.peers[i] = null;
      this.keys[i] = null;
    }
    this.pending = [[], []];
    this.marks = [];
  }
}
