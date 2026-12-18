import type { Vector3, Camera } from 'three';
import type { Settings } from '../save/Save';
import { DEFAULT_SETTINGS } from '../save/Save';
import type { ArenaId } from '../render/arenas';
import type { Impact } from '../app/Impact';
import type { Fighter } from '../sim/fighter/Fighter';
import type { SimEvent } from '../sim/Simulation';
import type { IdleMotion } from '../render/IdleMotion';
import { AudioBank, type BankScene, type Range } from './AudioBank';
import { AudioMixer, type Route } from './AudioMixer';
import { AudioRandom, clips, type Cue } from './AudioManifest';
import { LegacySynth } from './LegacySynth';
import { FighterAudio } from './FighterAudio';
import { ArenaAudio } from './ArenaAudio';
import { contacts } from './CombatAudio';

export interface Play {
  actor?: number;
  pos?: Vector3;
  gain?: number;
  pan?: number;
  rate?: number;
  priority?: number;
  group?: string;
  side?: string;
  range?: Range;
  power?: number;
  heavy?: boolean;
  synth?: boolean;
  delay?: number;
  duck?: boolean;
  maxDuration?: number;
}

export class AudioSys {
  private ctx?: AudioContext;
  private synth?: LegacySynth;
  private cfg: Settings = DEFAULT_SETTINGS;
  private scene: BankScene = 'menu';
  private arena = new ArenaAudio();
  private actors = new Map<number, FighterAudio>();
  private last = new Map<string, number>();
  private enabled = true;
  private recordings = true;
  private fallbacks = 0;
  private samples = 0;
  private lastFile = '';
  private hidden = false;
  readonly rng = new AudioRandom();
  bank?: AudioBank;
  mixer?: AudioMixer;

  get now() {
    return this.ctx?.currentTime ?? 0;
  }
  get ready() {
    return this.enabled && !this.hidden && this.cfg.volume > 0 && this.ctx?.state === 'running';
  }
  private previewSynth = false;
  preview(synth: boolean) {
    if (this.scene === 'lab') this.previewSynth = synth;
  }
  get recorded() {
    return this.scene === 'lab' ? !this.previewSynth : this.recordings;
  }
  get extraDetails() {
    return this.cfg.hitMarks && this.cfg.gore === 3 && this.cfg.detailed;
  }
  get wetSteps() {
    const s = this.cfg;
    return s.hitMarks && s.gore && s.arenaBlood && s.mix.steps && s.mix.injury;
  }
  get stats() {
    return {
      ...this.bank?.stats,
      sources: this.mixer?.active.size ?? 0,
      peak: this.mixer?.peak ?? 0,
      limit: this.mixer?.limit ?? 24,
      fallbacks: this.fallbacks,
      samples: this.samples,
      lastFile: this.lastFile,
      dropped: this.mixer?.dropped ?? 0,
      stolen: this.mixer?.stolen ?? 0,
      state: this.ctx?.state ?? 'locked',
    };
  }

  configure(s: Settings) {
    if (!s.sound || !s.volume || this.recordings !== s.recordings) this.stopEffects();
    this.cfg = s;
    this.enabled = s.sound;
    this.recordings = s.recordings;
    this.mixer?.configure(s);
    if (s.sound) {
      this.resume();
      this.preload();
    }
  }

  /** Only a user gesture can construct the shared context. A rejected resume can be retried. */
  unlock() {
    if (!this.ctx) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      try {
        this.ctx = new AC();
        this.mixer = new AudioMixer(this.ctx);
        this.mixer.configure(this.cfg);
        this.bank = new AudioBank(this.ctx);
        this.synth = new LegacySynth(this.mixer, this.rng);
      } catch {
        void this.ctx?.close().catch(() => {});
        this.ctx = undefined;
        return;
      }
    }
    this.resume();
    this.preload();
  }

  suspend() {
    this.hidden = true;
    this.stopEffects();
    if (this.ctx?.state === 'running') void this.ctx.suspend().catch(() => {});
  }
  resume() {
    if (typeof document !== 'undefined' && document.hidden) return;
    this.hidden = false;
    if (this.ctx && this.ctx.state !== 'running' && this.enabled) void this.ctx.resume().catch(() => {});
  }

  private preload() {
    if (this.enabled && (this.recordings || this.scene === 'lab')) this.bank?.prepare(this.scene);
  }

  enter(scene: BankScene, fighters: readonly Fighter[] = []) {
    this.stopEffects(true);
    this.scene = scene;
    this.previewSynth = !this.recordings;
    this.actors.clear();
    this.arena.reset();
    this.mixer?.spatial.reset();
    this.roster(fighters);
    this.preload();
  }

  roster(fighters: readonly Fighter[]) {
    for (const [id, a] of this.actors)
      if (!fighters.some((f) => a.f === f)) {
        this.mixer?.stopGroup(a.group);
        this.mixer?.stopGroup(a.breathGroup);
        this.actors.delete(id);
      }
    for (const f of fighters) if (!this.actors.has(f.id)) this.actors.set(f.id, new FighterAudio(f));
  }

  stopEffects(fadeRoom = false) {
    this.mixer?.clear(fadeRoom);
    for (const actor of this.actors.values()) actor.clearSteps();
    this.last.clear();
    this.bank?.clearHistory();
    this.synth?.clear();
    this.arena.reset();
  }

  play(id: Cue, p: Play = {}): boolean {
    const mixer = this.mixer,
      ctx = this.ctx;
    if (!mixer || !ctx || !this.ready) return false;
    const c = clips[id],
      t = ctx.currentTime,
      actor = p.actor ?? -1;
    if (!this.cfg.mix[c.channel] || p.gain === 0) return false;
    const key = actor + '/' + id + '/' + (p.side ?? '');
    if (t - (this.last.get(key) ?? -5) < c.gap) return false;
    const sampleMode = !(p.synth ?? !this.recorded);
    const sample = sampleMode && this.bank?.pick(id, actor, this.rng.next(), p.range);
    const route: Route = {
      channel: c.channel,
      priority: p.priority ?? c.priority,
      gain: (p.gain ?? 1) * (0.93 + this.rng.next() * 0.14),
      pos: p.pos,
      pan: p.pan,
      group: p.group,
      loop: c.loop,
      air: id === 'swing',
    };
    const delay = Math.min(0.05, Math.max(0, p.delay ?? 0));
    if (sample) {
      const node = ctx.createBufferSource();
      node.buffer = sample.buffer;
      node.loop = !!c.loop;
      if (c.loop && sample.buffer.duration > 31.01) {
        // Some decoders keep the MP3 encoder delay and last padded frame.
        node.loopStart = Math.min(1105 / 44100, sample.buffer.duration - 31);
        node.loopEnd = node.loopStart + 31;
      }
      const slow = t < mixer.slowUntil && (c.channel === 'combat' || c.channel === 'injury');
      node.playbackRate.value =
        (c.rate[0] + this.rng.next() * (c.rate[1] - c.rate[0])) * (p.rate ?? 1) * (slow ? 0.88 : 1);
      if (p.maxDuration)
        node.playbackRate.value = Math.max(
          node.playbackRate.value,
          Math.min(1.13, sample.buffer.duration / p.maxDuration),
        );
      route.gain *= c.gain;
      if (!mixer.route(node, route)) return false;
      node.start(ctx.currentTime + delay);
      this.samples++;
      this.lastFile = sample.file;
    } else {
      if (sampleMode) this.fallbacks++;
      if (c.loop) route.gain *= 0.07;
      if (id === 'steel' || id === 'gust' || id === 'insects') route.gain *= 0.09 / 0.14;
      const accepted = mixer.accepted;
      this.synth!.play(id, route, key, p.power, p.heavy, delay);
      if (accepted === mixer.accepted) return false;
    }
    if (p.duck ?? c.priority === 5) mixer.duckSwing();
    this.last.set(key, t);
    return true;
  }

  accent(id: 'accent' | 'victory' | 'defeat' | 'bass', p: Play = {}) {
    if (!this.ready) return;
    const channel = id === 'victory' || id === 'defeat' ? 'ui' : 'combat';
    if (!this.cfg.mix[channel]) return;
    this.synth?.play(
      id,
      { channel, gain: p.gain ?? 1, priority: 5, pos: p.pos },
      String(p.actor ?? -1),
      p.power,
      p.heavy,
      p.delay,
    );
  }

  slow() {
    if (!this.ready) return;
    this.mixer?.slow(0.9);
    this.accent('accent');
  }

  listen(camera: Camera, dt: number) {
    this.mixer?.spatial.listen(camera, dt);
    this.mixer?.updatePan(dt);
  }
  environment(id: ArenaId, dt: number, synth = !this.recorded) {
    if (this.ready) this.arena.update(this, id, dt, synth);
  }

  events(
    events: SimEvent[],
    main: Impact | null,
    wet: (pos: Vector3) => boolean,
    exposed: ReadonlySet<SimEvent> | false,
  ) {
    if (!this.ready) return;
    if (events.length) contacts(this, this.actors, events, main, this.cfg, wet, exposed);
    for (const actor of this.actors.values()) actor.motion(this);
  }

  splash(pos: Vector3) {
    const s = this.cfg;
    if (s.hitMarks && s.gore && s.arenaBlood) this.play('splash', { pos });
  }

  probe(actors: Map<number, FighterAudio>, e: SimEvent, main: Impact | null, wet: boolean) {
    if (this.ready && this.scene === 'lab') contacts(this, actors, [e], main, this.cfg, () => wet, false);
  }

  frame(dt: number) {
    if (this.scene !== 'menu' && this.scene !== 'lab') this.environment(this.scene, dt);
  }
  breathe(f: Fighter, motion?: IdleMotion) {
    if (this.ready && motion && (motion.exhale || motion.inhale))
      this.actors.get(f.id)?.breathe(this, motion);
  }
}
