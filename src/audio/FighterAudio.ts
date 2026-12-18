import { voices, defaultMix } from './AudioManifest';
import type { AudioSys } from './AudioSys';
import type { Vector3 } from 'three';
import type { Fighter } from '../sim/fighter/Fighter';
import type { MotorMode } from '../sim/fighter/Motor';
import type { SimEvent } from '../sim/Simulation';
import type { BreathCycle } from '../render/IdleMotion';

type Step = Extract<SimEvent, { type: 'step' }>;
// Wet layer calibrated on the first 250 ms, including both bus gains.
const stepGain = 0.85;
const wetGain = { sand: 0.223, stone: 0.367, metal: 0.351 };
const sides = ['L', 'R'] as const;
type Probe = {
  id: number;
  position: Vector3;
  motor: { heading: number; gait: 'walk' | 'run'; mode: 'stand' };
};
const reactions = {
  effort: [0, 4, 0.48, 1],
  startled: [0, 5, 0.58, 2],
  rise: [1, 5, 0.48, 1],
  pain: [3, 8, 0.78, 3],
  fall: [3, 7, 0.6, 2],
  groan: [6, 10, 0.64, 3],
  heavy: [7, 12, 0.87, 4],
  last: [8, 12, 0.86, 5],
} as const;

export class FighterAudio {
  readonly profile;
  readonly group;
  readonly breathGroup;
  private wetSupport = { L: 0, R: 0 };
  clearSteps() {
    this.wetSupport.L = this.wetSupport.R = 0;
  }
  get position() {
    return 'position' in this.f ? this.f.position : this.f.pelvisPos();
  }
  private get head() {
    return 'position' in this.f ? this.f.position : this.f.rag.seg.head.cache.pos;
  }
  private get out() {
    return 'status' in this.f && (this.f.status !== 'active' || !!this.f.headOutcome);
  }
  private mode: MotorMode;
  private priority = 0;
  private voiced = -10;
  private gearAt = -10;
  private lastSpeed = 0;
  private turn = 0;
  private stopped = true;
  private fabricAt = -10;
  private crawlDistance = 0;
  private landed = false;
  private hopping = false;
  private final = false;
  private detached: Extract<SimEvent, { type: 'sever' }>[] = [];
  track(e: Extract<SimEvent, { type: 'sever' }>) {
    if (!e.crown && e.segs.length) this.detached.push(e);
  }
  private landPieces(a: AudioSys, f: Fighter) {
    // One entry per detached chain, consumed by its first confirmed manifold.
    for (let i = this.detached.length - 1; i >= 0; i--) {
      const e = this.detached[i],
        r = f.rag;
      const piece = e.mid ? r.pieces.find((p) => p.seg === e.seg) : undefined;
      let pos = piece && r.pw.touchesGround(piece.cache.body.collider(0)) ? piece.cache.pos : undefined;
      if (!pos)
        for (const id of e.segs) {
          const s = r.seg[id];
          if (!s.attached && r.pw.touchesGround(s.collider)) {
            pos = s.cache.pos;
            break;
          }
        }
      if (!pos) continue;
      this.detached.splice(i, 1);
      if (a.extraDetails)
        a.play('thud', {
          actor: f.id,
          pos,
          side: 'part',
          duck: false,
          rate: e.seg === 'head' ? 0.94 : 0.8,
          gain: e.seg === 'lumbar' ? 0.67 : 0.43,
          priority: 2,
        });
    }
  }
  private lastAttack?: string;
  private lastContact = -10;
  constructor(readonly f: Fighter | Probe) {
    this.profile = voices[(f.id - 1) % voices.length];
    this.group = 'vocal/' + f.id;
    this.breathGroup = 'breath/' + f.id;
    this.mode = f.motor.mode;
  }

  accept(key: string | undefined, time: number) {
    if (key && key === this.lastAttack && time - this.lastContact < 0.32) return false;
    this.lastAttack = key;
    this.lastContact = time;
    return true;
  }

  private gear(a: AudioSys, gain: number, heavy = false) {
    if (a.now - this.gearAt < 0.24) return;
    this.gearAt = a.now;
    const f = this.f;
    if ('position' in f) {
      a.play('leather', { actor: f.id, pos: f.position, gain });
      return;
    }
    let metal = false;
    for (const piece of f.armor.values()) if (!piece.broken) metal = true;
    const id = metal
      ? 'armor'
      : f.caps.shieldHand
        ? 'leather'
        : heavy || !f.caps.weaponHand
          ? 'cloth'
          : 'leather';
    a.play(id, { actor: f.id, pos: f.rag.seg.chest.cache.pos, gain });
  }

  step(a: AudioSys, e: Step, wet: boolean, steps = defaultMix.steps) {
    this.wetSupport[e.side] = 0;
    if (!steps) return;
    const { side, speed, intensity: power, surface, pos, fighter: actor } = e;
    const gait = this.f.motor.gait,
      quick = Math.min(1, speed / 3.2);
    const load = stepGain * (0.26 + 0.46 * quick + 0.39 * power + (gait === 'catch' ? 0.17 : 0));
    const rate = 0.96 + 0.08 * quick + 0.022 * Math.cos(e.yaw - this.f.motor.heading);
    const accepted = a.play(surface === 'metal' ? 'iron' : surface, {
      actor,
      pos,
      power,
      side,
      gain: load,
      rate,
      range: surface === 'metal' ? undefined : side === 'L' ? [0, 3] : [3, 6],
    });
    if (wet && accepted) {
      const gain = (load * wetGain[surface] * steps) / defaultMix.steps;
      if (a.play('puddle', { actor, pos, side, gain }) && speed < 1.3) this.wetSupport[side] = gain;
    }
    if (gait === 'catch' || gait === 'brake' || (gait === 'turn' && speed > 0.22))
      a.play('slide', { actor, pos, gain: gait === 'brake' ? 0.92 : 0.46 });
    if (quick > 0.55 || power > 0.54 || gait === 'catch') this.gear(a, load);
  }

  react(a: AudioSys, kind: keyof typeof reactions) {
    const f = this.f,
      last = kind === 'last';
    if (this.final || (!last && this.out)) return;
    const [start, end, gain, priority] = reactions[kind];
    const elapsed = a.now - this.voiced;
    if (!last && (elapsed < 0.32 || (elapsed < 1 && priority <= this.priority))) return;
    if (last) this.final = true;
    if (a.mixer!.has(this.group)) {
      if (priority <= this.priority) return;
      a.mixer!.stopGroup(this.group);
    }
    const pos = this.head;
    const played = a.play(this.profile, {
      actor: f.id,
      pos,
      gain,
      priority: a.mixer!.spatial.level(pos) < 0.52 ? 3 : 4,
      group: this.group,
      range: [start, end],
      side: last ? 'last' : undefined,
    });
    if (played) {
      a.mixer!.stopGroup(this.breathGroup, 0.08);
      this.voiced = a.now;
      this.priority = priority;
    }
  }

  breathe(a: AudioSys, motion: BreathCycle) {
    const mixer = a.mixer!;
    if (
      this.out ||
      this.final ||
      mixer.has(this.group) ||
      a.now - this.voiced < 0.95 ||
      mixer.has(this.breathGroup)
    )
      return;
    if (!motion.inhale && !motion.exhale) return;
    const state = motion.breathState;
    const gain =
      state === 'Calm'
        ? 0.18
        : state === 'Heavy'
          ? 1
          : state === 'Recovering'
            ? 0.18 + 0.72 * motion.exertion
            : 0.45 + 0.32 * motion.exertion;
    this.priority = 0;
    a.play(motion.inhale ? 'breathIn' : 'breathOut', {
      actor: this.f.id,
      pos: this.head,
      group: this.breathGroup,
      gain,
      rate: 1 + ((this.f.id % 4) - 1.5) * 0.014,
      maxDuration: motion.halfCycle * 0.96,
      range:
        state === 'Calm' ? [0, 4] : state === 'Active' ? [4, 8] : state === 'Recovering' ? [2, 6] : [8, 12],
    });
  }

  land(a: AudioSys, pos: Vector3) {
    if (this.landed) return;
    this.landed = true;
    const f = this.f;
    const force =
      'position' in f
        ? 0.83
        : Math.max(0.56, Math.min(1.25, Math.abs(f.rag.seg.chest.cache.stepLin.y) * 0.27));
    a.play('ground', { actor: f.id, pos, gain: force, rate: 0.87 });
    a.play('rustle', { actor: f.id, pos, gain: force });
    this.react(a, 'fall');
  }

  motion(a: AudioSys) {
    if ('position' in this.f) return;
    if (this.detached.length) this.landPieces(a, this.f);
    if (this.out) a.mixer!.stopGroup(this.breathGroup, 0.08);
    for (const side of sides) {
      const gain = this.wetSupport[side];
      if (!gain) continue;
      const foot = this.f.motor.feet[side];
      if (this.out || this.f.motor.mode !== 'stand' || !this.f.legOk(side) || !a.wetSteps)
        this.wetSupport[side] = 0;
      else if (foot.swing && !foot.grounded) {
        this.wetSupport[side] = 0;
        if (this.f.motor.moveVel.length() < 1.45)
          a.play('puddle', { actor: this.f.id, pos: foot.contactPoint, side, gain: gain * 0.19, rate: 1.24 });
      }
    }
    const f = this.f,
      m = f.motor,
      actor = f.id,
      pelvis = m.pelvis,
      pos = pelvis.pos;
    const speed = Math.hypot(pelvis.lin.x, pelvis.lin.z);
    // A single solver impulse is not a change of gait. Follow a short velocity
    // envelope, then consume each start/stop once with separate thresholds.
    this.lastSpeed += (speed - this.lastSpeed) * 0.22;
    const starting = this.stopped && this.lastSpeed > 1.1;
    const braking = !this.stopped && this.lastSpeed < 0.56;
    if (starting || braking) this.stopped = braking;
    if (m.mode === 'fallen' || m.mode === 'down') {
      // Stage 8 doesn't always emit 'fall'. Use an actual body/floor contact,
      // never the status transition, as the impact time.
      if (!this.landed)
        for (const id of ['chest', 'pelvis'] as const) {
          const s = f.rag.seg[id];
          if (s.attached && s.cache.pos.y < 0.36 && f.rag.pw.touchesGround(s.collider)) {
            this.land(a, s.cache.pos);
            break;
          }
        }
    } else this.landed = false;
    if (f.status !== 'active') {
      if (!this.final) {
        a.mixer!.stopGroup(this.group);
        this.final = true;
      }
      return;
    }
    if (m.mode === 'getup' && this.mode !== 'getup') {
      this.react(a, 'rise');
      a.play('rustle', { actor, pos });
      this.gear(a, 0.76, true);
    }
    if (m.mode === 'crawl' && speed > 0.22) {
      this.crawlDistance += speed / 60;
      if (this.crawlDistance > 0.35) {
        this.crawlDistance = 0;
        a.play('slide', { actor, pos });
        a.play('rustle', { actor, pos });
      }
    }
    this.mode = m.mode;
    if (m.mode !== 'stand') {
      this.hopping = false;
      return;
    }
    if (m.hopPhase === 'air') this.hopping = true;
    if (this.hopping && m.hopPhase === 'land') {
      for (const side of ['L', 'R'] as const)
        if (f.legOk(side) && m.footContact(side)) {
          this.hopping = false;
          a.play('ground', { actor, pos: f.rag.seg[side === 'L' ? 'footL' : 'footR'].cache.pos, gain: 0.81 });
          this.gear(a, 0.95);
          break;
        }
    }
    if (m.idle.active) {
      this.turn = 0;
      return;
    }
    this.turn = Math.abs(m.turnRate) > 1.9 ? this.turn + m.turnRate / 60 : this.turn * 0.8;
    const turning = Math.abs(this.turn) > 0.58;
    if (turning) this.turn = 0;
    if ((turning || braking || starting) && a.now - this.fabricAt > 0.42) {
      this.fabricAt = a.now;
      a.play('rustle', { actor, pos, gain: braking ? 0.89 : 0.49 });
      this.gear(a, 0.64, true);
    }
    if (speed > 0.4) {
      const ft = m.feet.L.slip > m.feet.R.slip ? m.feet.L : m.feet.R;
      if (ft.grounded && !ft.swing && (ft.slip > 0.022 || braking))
        a.play('slide', { actor, pos: ft.contactPoint, gain: Math.min(1, 0.32 + ft.slip * 14) });
    }
  }
}
