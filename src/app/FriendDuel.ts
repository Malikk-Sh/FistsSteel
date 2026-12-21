import { Vector3 } from 'three';
import { DuelUI, entry, invite, type Choice } from '../ui/Duel';
import { Connection, endpoint, session } from '../duel/Connection';
import { validCode, type State, type ServerMessage } from '../duel/Protocol';
import type { Seat } from '../duel/Round';
import type { TouchControls } from '../input/TouchControls';
import type { Battle } from './Battle';

export class FriendDuel {
  private connection?: Connection;
  private state?: State;
  private me: Seat = 0;
  private battle?: Battle;
  private readonly view: DuelUI;
  private readonly listeners = new AbortController();
  private timer = 0;
  private confirmOpen = false;
  private sent = '';
  private lastSent = 0;
  private nextSample = 0;
  private scene = '';
  private readonly point = new Vector3();
  private readonly url = endpoint();
  constructor(
    private input: TouchControls,
    parent: HTMLElement,
    private setup: (s: State, i: Seat) => Battle,
    private back: () => void,
  ) {
    this.view = new DuelUI(
      back,
      (t) => this.choose(t),
      (hand) => {
        this.connection?.send({ t: 'ready', round: 0, epoch: this.state!.epoch, hand });
      },
    );
    parent.append(this.view.root);
    const signal = this.listeners.signal;
    for (const ev of ['offline', 'pagehide']) window.addEventListener(ev, () => this.connection?.drop(), { signal });
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) this.connection?.drop();
      },
      { signal },
    );
    window.addEventListener('blur', () => this.sample(true), { signal });
  }
  start(code?: string) {
    if (code && this.url && validCode(code) && session(code)) this.join(code);
    else this.view.root.replaceChildren(entry((c) => this.join(c), this.back, !!this.url, code));
  }
  private join(code: string) {
    this.view.status('Подключение');
    this.connection = new Connection(
      this.url!,
      code,
      (m) => this.receive(m),
      () => {
        this.disable();
        this.battle?.setPaused(true);
        this.view.status('Связь потеряна');
      },
    );
    this.connection.open();
  }
  private choose(t: Choice) {
    const s = this.state!;
    this.connection?.send({ t, round: s.round, epoch: s.epoch });
  }
  private disable() {
    this.input.onDuelEdge = undefined;
    this.input.enabled = false;
    this.confirmOpen = false;
    clearInterval(this.timer);
    this.sent = '';
  }
  private enable() {
    this.input.cancelAll();
    this.input.enabled = true;
    this.input.onDuelEdge = (move) => this.sample(!move);
    this.nextSample = 0;
    this.timer = window.setInterval(() => this.sample(), 1000 / 60);
    this.sample();
  }
  private sample(urgent = false) {
    const s = this.state,
      b = this.battle;
    if (!this.input.enabled || !b || s?.phase !== 'fight' || !this.connection) return;
    // setInterval truncates 1000/60 to 16 ms. Share one clock with pointermove so that
    // continuous motion cannot outpace the 60 Hz server. Press/release always flush now.
    const now = performance.now();
    if (!urgent && now < this.nextSample) return;
    const frame = b.sampleDuel();
    // Only the axes and touch sequence persist. Finger velocity decays on every read,
    // including while stationary. Never enqueue those tiny changes as extra physics ticks.
    const { x, z, m, ax, ay, q, r } = frame;
    const signature = JSON.stringify([m && x, m && z, m, ax, ay, q, r]);
    const edge = frame.k || frame.p || frame.d || frame.u || frame.dx || frame.dy;
    if (!edge && signature === this.sent && now - this.lastSent < 80) return;
    this.nextSample = urgent ? now + 12 : Math.max(now + 12, this.nextSample + 1000 / 60);
    this.sent = signature;
    this.lastSent = now;
    const seq = this.connection.input(s, frame);
    if (seq) b.lead?.sample(b.hero, frame, seq, now);
  }
  private receive(m: ServerMessage) {
    const link = this.connection!;
    switch (m.t) {
      case 'seat':
        this.me = m.seat;
        history.replaceState(null, '', invite(m.code));
        break;
      case 'state': {
        const s = (this.state = m.state);
        this.disable();
        if (s.phase === 'loading' || (!this.battle && ['break', 'final', 'drawOffer'].includes(s.phase))) {
          // Reuse a surviving client's scene on reconnect. A refreshed tab rebuilds from marks.
          const id = [s.match, s.round].join('/');
          if (id !== this.scene) {
            this.scene = id;
            this.battle = this.setup(s, this.me);
            this.battle.hud.setVisible(false);
          }
        }
        if (this.battle) {
          this.battle.paused = ['lost', 'loading', 'countdown', 'closed'].includes(s.phase);
          this.battle.hud.setVisible(s.phase === 'fight');
        }
        if (s.phase === 'fight') this.enable();
        else this.battle?.lead?.settle();
        this.view.show(s, this.me, link.code);
        break;
      }
      case 'snapshot': {
        const s = this.state,
          b = this.battle;
        if (!s || !b || m.epoch !== s.epoch || m.round !== s.round) return;
        b.receiveDuel(m);
        if (m.marks && s.phase === 'loading') {
          // Compile/draw this specific scene before acknowledging the load barrier.
          b.frame(0);
          this.choose('loaded');
        }
        break;
      }
      case 'error':
        this.disable();
        this.battle?.setPaused(true);
        this.view.status(m.message);
        break;
    }
  }
  frame() {
    const s = this.state,
      b = this.battle;
    if (!s || !b) return;
    if (this.view.tag.isConnected) {
      const xy = b.renderer.rig.project(b.hero.rag.seg.head.cache.pos, this.point);
      this.view.tag.style.transform =
        'translate(' +
        Math.round(innerWidth * xy.x) +
        'px,' +
        Math.max(51, Math.round(innerHeight * xy.y - 28)) +
        'px) translate(-50%,-100%)';
    }
    const seconds = Math.max(0, 90 - Math.floor(b.sim.time));
    const label =
      'Раунд ' +
      s.round +
      '　 ' +
      s.scores[this.me] +
      ' : ' +
      s.scores[1 - this.me] +
      '　 ' +
      Math.floor(seconds / 60) +
      ':' +
      String(seconds % 60).padStart(2, '0');
    b.hud.setLevel(label);
  }
  surrender() {
    if (this.state?.phase !== 'fight' || this.confirmOpen) return;
    this.disable();
    this.confirmOpen = true;
    const s = this.state;
    this.connection?.input(s, { x: 0, z: 0, m: 0 });
    this.view.confirm(() => {
      this.confirmOpen = false;
      this.view.show(s, this.me, this.connection!.code);
      this.enable();
    });
  }
  orientation(portrait: boolean) {
    if (this.connection) this.connection.blocked = portrait;
    if (portrait && this.battle) this.connection?.drop();
  }
  dispose() {
    this.disable();
    this.listeners.abort();
    this.connection?.dispose();
    this.view.root.remove();
    if (this.connection) history.replaceState(null, '', invite(''));
  }
}
