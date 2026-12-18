import type { Group } from 'three';
import type { Fighter } from '../sim/fighter/Fighter';
import { ARM_CHAIN, sideSign, type SegId } from '../sim/body/skeleton';

interface Pose {
  get(id: SegId): { group: Group } | undefined;
}

// The sound lab feeds the same oscillator a fixed workload, without creating a simulation.
export class BreathCycle {
  private readonly rate: number;
  exertion = 0;
  inhale = false;
  exhale = false;
  breathState: 'Calm' | 'Active' | 'Heavy' | 'Recovering' = 'Calm';

  constructor(protected phase: number) {
    this.rate = 1.65 + 0.14 * Math.sin(this.phase);
  }
  get halfCycle() {
    return Math.PI / (this.rate * (1 + this.exertion * 0.85));
  }
  advance(work: number, dt: number) {
    this.exertion += (work - this.exertion) * (1 - Math.exp(-dt * (work > this.exertion ? 0.67 : 0.32)));
    this.breathState =
      work < 0.15
        ? this.exertion > 0.11
          ? 'Recovering'
          : 'Calm'
        : this.exertion > 0.68
          ? 'Heavy'
          : 'Active';
    const before = this.phase;
    this.phase += dt * this.rate * (1 + this.exertion * 0.85);
    // Expiration starts just as the ribcage reaches its widest point.
    this.exhale =
      Math.floor((this.phase - Math.PI / 2) / (2 * Math.PI)) !==
      Math.floor((before - Math.PI / 2) / (2 * Math.PI));
    this.inhale =
      Math.floor((this.phase - 1.5 * Math.PI) / (2 * Math.PI)) !==
      Math.floor((before - 1.5 * Math.PI) / (2 * Math.PI));
    // Don't catch up with a burst after a long interruption.
    if (this.exhale && this.inhale) this.exhale = this.inhale = false;
  }
}

/** Presentation only. Group transforms are rebuilt from the interpolated bodies each frame. */
export class IdleMotion extends BreathCycle {
  private weight = 0;
  constructor(private readonly f: Fighter) {
    super(f.id * 2.4 + f.slot * 0.53);
  }

  update(pose: Pose, dt: number): void {
    const f = this.f,
      chest = pose.get('chest')!.group;
    this.inhale = this.exhale = false;
    chest.scale.setScalar(1);
    if (f.status !== 'active' || !f.rag.seg.chest.attached || f.headOutcome) {
      this.weight = 0;
      return;
    }
    const calm = f.motor.idle.active && !f.intent.aimActive && !f.arms.isAttacking() && !f.arms.isPreparing();
    const mode = f.motor.mode;
    const work =
      mode === 'fallen' || mode === 'getup' || f.arms.isAttacking()
        ? 1
        : Math.min(1, f.motor.moveVel.length() / 2.9);
    this.advance(work, dt);
    const chestBreath = Math.sin(this.phase) * (1 + 0.58 * this.exertion) * f.motor.style.breath;
    chest.scale.set(1 + chestBreath * 0.006, 1 + chestBreath * 0.003, 1 + chestBreath * 0.012);
    this.weight += (Number(calm) - this.weight) * (1 - Math.exp(-dt * (calm ? 4 : 14)));
    if (this.weight < 0.001 || f.motor.mode !== 'stand') return;
    const k = this.weight * (1 + 0.58 * this.exertion);
    const breath = Math.sin(this.phase) * k * f.motor.style.breath;
    const head = pose.get('head')!.group;
    if (f.rag.seg.head.attached) {
      head.position.y += breath * 0.0012;
      head.rotateX(0.006 * breath);
      head.rotateY(0.014 * k * Math.sin(this.phase * 0.69 + Math.cos(this.phase * 0.48)));
    }
    const support = f.arms.supportHand();
    for (const side of ['L', 'R'] as const) {
      if (!f.armOk(side) || f.partial?.seg.endsWith(side)) continue;
      const arm = ARM_CHAIN[side];
      pose.get(arm[0])!.group.position.y += 0.0016 * breath;
      if (f.hands[side] || side === support) continue;
      pose.get(arm[0])!.group.rotateZ(0.006 * breath * sideSign(side));
      pose.get(arm[1])!.group.rotateX(0.009 * k * Math.sin(this.phase + 0.32));
      pose.get(arm[2])!.group.position.y += 0.002 * breath;
    }
  }
}
