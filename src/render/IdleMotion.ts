import type { Group } from 'three';
import type { Fighter } from '../sim/fighter/Fighter';
import { ARM_CHAIN, sideSign, type SegId } from '../sim/body/skeleton';

interface Pose { get(id: SegId): { group: Group } | undefined }

/** Presentation only. Group transforms are rebuilt from the interpolated bodies each frame. */
export class IdleMotion {
  private phase: number;
  private readonly rate: number;
  private weight = 0;
  private exertion = 0;

  constructor(private readonly f: Fighter) {
    this.phase = f.id * 2.4 + f.slot * 0.53;
    this.rate = 1.65 + 0.14 * Math.sin(this.phase);
  }

  update(pose: Pose, dt: number): void {
    const f = this.f, chest = pose.get('chest')!.group;
    chest.scale.setScalar(1);
    if (f.status !== 'active' || !f.rag.seg.chest.attached || f.headOutcome) {
      this.weight = 0;
      return;
    }
    const calm = f.motor.idle.active && !f.intent.aimActive && !f.arms.isAttacking() && !f.arms.isPreparing();
    const moving = f.motor.moveVel.lengthSq() > 0.5 || f.arms.isAttacking();
    this.exertion += (Number(moving) - this.exertion) * (1 - Math.exp(-dt * (moving ? 0.7 : 0.24)));
    this.phase += dt * this.rate * (1 + this.exertion * 0.58);
    this.weight += (Number(calm) - this.weight) * (1 - Math.exp(-dt * (calm ? 4 : 14)));
    if (this.weight < 0.001 || f.motor.mode !== 'stand') return;
    const k = this.weight * (1 + 0.58 * this.exertion);
    const breath = Math.sin(this.phase) * k * f.motor.style.breath;
    chest.scale.set(1 + breath * 0.006, 1 + breath * 0.003, 1 + breath * 0.012);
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
