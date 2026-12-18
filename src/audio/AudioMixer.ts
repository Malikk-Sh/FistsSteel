import type { Vector3 } from 'three';
import type { Settings } from '../save/Save';
import { channelIds, type Channel, type Preset } from './AudioManifest';
import { SpatialAudio } from './SpatialAudio';
import type { ArenaId } from '../render/arenas';

export interface Route {
  channel: Channel;
  priority: number;
  gain: number;
  pos?: Vector3;
  pan?: number;
  group?: string;
  loop?: boolean;
  air?: boolean;
}
interface Active {
  priority: number;
  group?: string;
  nodes: AudioNode[];
  gain: GainNode;
  loop?: boolean;
  follow?: { pos: Vector3; gain: number; pan?: StereoPannerNode };
}

export class AudioMixer {
  readonly spatial = new SpatialAudio();
  readonly output: DynamicsCompressorNode;
  readonly master: GainNode;
  readonly buses = {} as Record<Channel, GainNode>;
  readonly air: GainNode;
  readonly active = new Map<AudioScheduledSourceNode, Active>();
  private ambience: GainNode;
  private sends: GainNode[] = [];
  private sincePan = 0;
  private echo?: DelayNode;
  private arena?: ArenaId;
  limit = 24;
  peak = 0;
  accepted = 0;
  stolen = 0;
  dropped = 0;
  preset: Preset = 'real';
  slowUntil = 0;

  constructor(readonly ctx: AudioContext) {
    this.master = ctx.createGain();
    this.output = ctx.createDynamicsCompressor();
    this.master.connect(this.output).connect(ctx.destination);
    this.output.attack.value = 0.003;
    this.output.release.value = 0.15;
    for (const id of channelIds) {
      this.buses[id] = ctx.createGain();
      this.buses[id].connect(this.master);
    }
    this.air = ctx.createGain();
    this.air.connect(this.buses.combat);
    this.ambience = ctx.createGain();
    this.ambience.connect(this.buses.ambient);
  }

  configure(s: Settings) {
    const now = this.ctx.currentTime;
    this.limit = s.preset === 'eco' || s.quality === 'low' ? 16 : 24;
    while (this.active.size > this.limit) this.evict(100);
    this.preset = s.preset;
    const night = this.preset === 'night',
      cinema = this.preset === 'cinema';
    this.output.threshold.value = night ? -29 : -14;
    this.output.ratio.value = night ? 9 : 4;
    this.output.knee.value = night ? 16 : 9;
    this.master.gain.setTargetAtTime(s.sound ? s.volume : 0, now, 0.012);
    for (const k of channelIds) {
      const factor = cinema
        ? k === 'combat'
          ? 1.18
          : k === 'ambient'
            ? 1.15
            : 1
        : night
          ? k === 'combat' || k === 'injury'
            ? 0.69
            : 1.14
          : 1;
      this.buses[k].gain.setTargetAtTime(s.mix[k] * factor, now, 0.018);
    }
    this.room(this.arena);
  }

  room(arena?: ArenaId) {
    this.arena = arena;
    for (const send of this.sends) {
      send.disconnect();
    }
    this.sends.length = 0;
    if (this.echo) {
      for (const id of ['combat', 'voices', 'steps'] as const) this.buses[id].disconnect(this.echo);
      this.echo.disconnect();
      this.echo = undefined;
    }
    if (!arena || arena === 'yard' || this.limit < 24) return;
    const tap = (this.echo = this.ctx.createDelay(0.2));
    tap.delayTime.value = arena === 'foundry' ? 0.046 : 0.073;
    for (const id of ['combat', 'voices', 'steps'] as const) this.buses[id].connect(tap);
    const gain = this.ctx.createGain();
    gain.gain.value = arena === 'foundry' ? 0.15 : 0.1;
    const reflect = this.ctx.createGain();
    reflect.gain.value = arena === 'foundry' ? 0.23 : 0.19;
    tap.connect(gain).connect(this.master);
    tap.connect(reflect).connect(tap);
    this.sends.push(gain, reflect);
  }

  slow(seconds: number) {
    const t = this.ctx.currentTime;
    this.slowUntil = t + seconds;
    const a = this.ambience.gain;
    a.cancelScheduledValues(t);
    a.setTargetAtTime(this.preset === 'cinema' ? 0.18 : 0.35, t, 0.025);
    a.setTargetAtTime(1, this.slowUntil - 0.13, 0.1);
  }

  duckSwing() {
    const now = this.ctx.currentTime;
    this.air.gain.cancelScheduledValues(now);
    this.air.gain.setTargetAtTime(0.23, now, 0.003);
    this.air.gain.setTargetAtTime(1, now + 0.06, 0.021);
  }

  has(group: string) {
    for (const v of this.active.values()) if (v.group === group) return true;
    return false;
  }

  private release(node: AudioScheduledSourceNode, stop = false) {
    const state = this.active.get(node);
    if (!state) return;
    this.active.delete(node);
    node.onended = null;
    if (stop) node.stop();
    node.disconnect();
    for (const n of state.nodes) n.disconnect();
  }

  private evict(priority: number) {
    let candidate: AudioScheduledSourceNode | undefined,
      min = priority;
    for (const [node, v] of this.active) {
      if (v.priority < min) {
        candidate = node;
        min = v.priority;
      }
    }
    if (!candidate) {
      this.dropped++;
      return false;
    }
    this.release(candidate, true);
    this.stolen++;
    return true;
  }

  /** Shared budget for decoded samples, noise bursts and oscillators. */
  route(src: AudioScheduledSourceNode, r: Route, nodes: AudioNode[] = []) {
    if (this.active.size >= this.limit && !this.evict(r.priority)) return false;
    const gain = this.ctx.createGain(),
      now = this.ctx.currentTime;
    const level = r.gain * (r.pos ? this.spatial.level(r.pos) : 1);
    gain.gain.value = r.loop ? 0 : level;
    if (r.loop) gain.gain.linearRampToValueAtTime(level, now + 0.48);
    const input = nodes.length ? nodes[nodes.length - 1] : src;
    input.connect(gain);
    nodes.push(gain);
    let tail: AudioNode = gain;
    let stereo: StereoPannerNode | undefined;
    const pan = r.pan ?? (r.pos ? this.spatial.pan(r.pos, this.preset) : 0);
    if (
      (Math.abs(pan) > (this.limit === 16 ? 0.18 : 0.015) ||
        (r.pos && this.limit === 24 && (r.channel === 'voices' || r.channel === 'breathing'))) &&
      this.ctx.createStereoPanner
    ) {
      stereo = this.ctx.createStereoPanner();
      stereo.pan.value = pan;
      tail = gain.connect(stereo);
      nodes.push(stereo);
    }
    tail.connect(r.air ? this.air : r.channel === 'ambient' ? this.ambience : this.buses[r.channel]);
    // Long vocals track the moving fighter. Impacts stay at their world contact.
    const follow =
      r.pos && (r.channel === 'voices' || r.channel === 'breathing') && this.limit === 24
        ? { pos: r.pos, gain: r.gain, pan: stereo }
        : undefined;
    this.accepted++;
    this.active.set(src, { priority: r.priority, group: r.group, nodes, gain, loop: r.loop, follow });
    this.peak = Math.max(this.peak, this.active.size);
    src.onended = () => this.release(src);
    return true;
  }

  updatePan(dt: number) {
    this.sincePan += dt;
    if (this.limit < 24 || this.sincePan < 0.05) return;
    this.sincePan = 0;
    const t = this.ctx.currentTime;
    for (const { follow, gain } of this.active.values())
      if (follow) {
        gain.gain.setTargetAtTime(follow.gain * this.spatial.level(follow.pos), t, 0.043);
        follow.pan?.pan.setTargetAtTime(this.spatial.pan(follow.pos, this.preset), t, 0.043);
      }
  }

  stopGroup(group: string, fade = 0) {
    for (const [src, v] of this.active)
      if (v.group === group) {
        if (!fade) this.release(src, true);
        else {
          const t = this.ctx.currentTime,
            g = v.gain.gain;
          g.cancelScheduledValues(t);
          g.setValueAtTime(g.value, t);
          g.linearRampToValueAtTime(0, t + fade);
          v.group = undefined;
          v.follow = undefined;
          src.stop(t + fade);
        }
      }
  }

  clear(fadeRoom = false) {
    if (fadeRoom) this.stopGroup('room', 0.25);
    for (const [src, v] of this.active) if (!fadeRoom || !v.loop) this.release(src, true);
    this.slowUntil = 0;
    for (const g of [this.ambience.gain, this.air.gain]) {
      g.cancelScheduledValues(this.ctx.currentTime);
      g.value = 1;
    }
    this.room(undefined);
  }
}
