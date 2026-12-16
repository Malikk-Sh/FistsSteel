import { voices } from './AudioManifest';
import type { AudioSys } from './AudioSys';
import type { Vector3 } from 'three';
import type { Fighter } from '../sim/fighter/Fighter';
import type { MotorMode } from '../sim/fighter/Motor';
import type { SimEvent } from '../sim/Simulation';
import type { IdleMotion } from '../render/IdleMotion';

type Step = Extract<SimEvent, { type: 'step' }>;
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
  private lastAttack?: string;
  private lastContact = -10;
  constructor(readonly f: Fighter) {
    this.profile = voices[(f.id - 1) % voices.length];
    this.group = 'vocal/' + f.id;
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
    let metal = !!f.caps.shieldHand;
    for (const piece of f.armor.values()) if (!piece.broken) metal = true;
    const id = metal ? 'armor' : heavy || !f.caps.weaponHand ? 'cloth' : 'leather';
    a.play(id, { actor: f.id, pos: f.rag.seg.chest.cache.pos, gain });
  }

  step(a: AudioSys, e: Step, wet: boolean) {
    const { side, speed, intensity: power, surface, pos, fighter: actor } = e;
    const gait = this.f.motor.gait,
      quick = Math.min(1, speed / 3.2);
    const load = 0.26 + 0.46 * quick + 0.39 * power + (gait === 'catch' ? 0.17 : 0);
    const rate = 0.96 + 0.08 * quick + 0.022 * Math.cos(e.yaw - this.f.motor.heading);
    a.play(surface === 'metal' ? 'iron' : surface, {
      actor,
      pos,
      power,
      side,
      gain: load,
      rate,
      range: surface === 'metal' ? undefined : side === 'L' ? [0, 3] : [3, 6],
    });
    if (wet) a.play('puddle', { actor, pos, side, gain: load });
    if (gait === 'catch' || gait === 'brake' || (gait === 'turn' && speed > 0.22))
      a.play('slide', { actor, pos, gain: gait === 'brake' ? 0.92 : 0.46 });
    if (quick > 0.55 || power > 0.54 || gait === 'catch') this.gear(a, load);
  }

  react(a: AudioSys, kind: keyof typeof reactions) {
    const f = this.f,
      last = kind === 'last';
    if (this.final || (!last && (f.status !== 'active' || f.headOutcome))) return;
    const [start, end, gain, priority] = reactions[kind];
    const elapsed = a.now - this.voiced;
    if (!last && (elapsed < 0.32 || (elapsed < 1 && priority <= this.priority))) return;
    if (last) this.final = true;
    if (a.mixer!.has(this.group)) {
      if (priority <= this.priority) return;
      a.mixer!.stopGroup(this.group);
    }
    const pos = f.rag.seg.head.cache.pos;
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
      this.voiced = a.now;
      this.priority = priority;
    }
  }

  breathe(a: AudioSys, motion: IdleMotion) {
    if (this.f.status !== 'active' || this.final || a.mixer!.has(this.group) || a.now - this.voiced < 0.95) return;
    const state = motion.breathState;
    const gain = state === 'Calm' ? 0.18 : state === 'Heavy' ? 1 : 0.45 + 0.32 * motion.exertion;
    this.priority = 0;
    a.play('breath', {
      actor: this.f.id,
      pos: this.f.rag.seg.head.cache.pos,
      group: this.group,
      gain,
      rate: 1 + ((this.f.id % 4) - 1.5) * 0.014,
      range: state === 'Calm' ? [0, 5] : state === 'Active' ? [5, 10] : state === 'Recovering' ? [2, 8] : [9, 15],
    });
  }

  land(a: AudioSys, pos: Vector3) {
    if (this.landed) return;
    this.landed = true;
    const f = this.f;
    const force = Math.max(0.56, Math.min(1.25, Math.abs(f.rag.seg.chest.cache.stepLin.y) * 0.27));
    a.play('ground', { actor: f.id, pos, gain: force, rate: 0.87 });
    a.play('rustle', { actor: f.id, pos, gain: force });
    this.react(a, 'fall');
  }

  motion(a: AudioSys) {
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
