import { Vector3 } from 'three';
import { impactOf } from '../app/Impact';
import { BreathCycle } from '../render/IdleMotion';
import type { SimEvent } from '../sim/Simulation';
import type { Surface } from '../sim/physics';
import type { AudioSys } from './AudioSys';
import { FighterAudio } from './FighterAudio';

// A pair of fixed sound emitters. No world, bodies, combat tick or saved settings.
export class AudioProbe {
  private pos = new Vector3(0, 1, 0);
  private dir = new Vector3(0, 0, 1);
  private motor = { mode: 'stand' as const, heading: 0, gait: 'walk' as 'walk' | 'run' };
  private actors = new Map(
    [1, 2].map((id) => [id, new FighterAudio({ id, position: this.pos, motor: this.motor })]),
  );
  private cycle = new BreathCycle(1.5 * Math.PI - 0.03);
  private elapsed = 0;

  constructor(private audio: AudioSys) {}
  private event(e: SimEvent, wet = false) {
    const { main } = impactOf([e], 1);
    this.audio.probe(this.actors, e, main, wet);
  }
  swing() {
    this.event({ type: 'swing', pos: this.pos, item: 1, speed: 14, heavy: false, fighter: 1 });
  }
  contact(kind: 'mark' | 'deep' | 'sever' | 'shield' | 'armor' | 'parry') {
    const base = { pos: this.pos, dir: this.dir, intensity: 0.92 };
    if (kind === 'shield' || kind === 'parry') {
      const parry = kind === 'parry';
      this.event({
        ...base,
        type: 'clash',
        attacker: 1,
        defender: 2,
        material: parry ? 'metal' : 'shield',
        parry,
        kind: parry ? 'parry' : 'block',
        heavy: true,
      });
    } else if (kind === 'sever') {
      this.event({ ...base, type: 'sever', fighter: 2, by: 1, seg: 'foreArmL', segs: ['foreArmL'] });
    } else {
      const armored = kind === 'armor';
      this.event({
        ...base,
        type: 'hit',
        fighter: 2,
        by: 1,
        seg: 'chest',
        cut: kind === 'armor' ? undefined : kind,
        heavy: kind !== 'mark',
        intensity: kind === 'mark' ? 0.43 : 0.92,
        source: 'weapon',
        dmg: 'cut',
        armored,
        material: armored ? 'armor' : 'cloth',
        normal: this.dir,
        pass: this.dir,
        at: 0,
      });
    }
  }
  step(surface: Surface, right = false, wet = false, run = false) {
    this.motor.gait = run ? 'run' : 'walk';
    this.event(
      {
        type: 'step',
        surface,
        pos: this.pos,
        intensity: run ? 0.74 : 0.45,
        speed: run ? 3.2 : 1.55,
        yaw: 0,
        fighter: 1,
        side: right ? 'R' : 'L',
      },
      wet,
    );
  }
  fall() {
    this.event({ type: 'fall', fighter: 1, pos: this.pos });
    this.audio.splash(this.pos);
  }
  breathe(dt: number) {
    this.elapsed += dt;
    const run = this.elapsed >= 4 && this.elapsed < 10;
    const actor = this.actors.get(1)!;
    this.cycle.advance(run ? 1 : 0, dt);
    if (this.cycle.inhale || this.cycle.exhale) actor.breathe(this.audio, this.cycle);
    if (this.elapsed > 12 && this.cycle.inhale && this.cryAt === 0) this.cryAt = this.elapsed + 0.24;
    if (this.elapsed >= this.cryAt && this.cryAt > 0) {
      actor.react(this.audio, 'heavy');
      this.cryAt = Infinity;
    }
    return this.cycle.breathState;
  }
  private cryAt = 0;
}
