import { Quaternion, Vector3 } from 'three';
import { ARM_CHAIN, LEG_CHAIN, sideSign, type LimbSide } from '../body/skeleton';
import { BendHistory, makeTwoBoneResult, solveTwoBone } from '../body/ik';
import { smoothstep } from '../math';
import type { Motor } from './Motor';

type Pose = 'back' | 'belly' | 'left' | 'right' | 'knees' | 'wall';
type Stage = 'brace' | 'tuck' | 'roll' | 'seek' | 'push' | 'knee' | 'load' | 'rise' | 'settle';
const X = new Vector3(1, 0, 0),
  Z = new Vector3(0, 0, 1);
const side = new Vector3(),
  front = new Vector3(),
  shoulder = new Vector3();
const target = new Vector3(),
  pole = new Vector3(),
  inv = new Quaternion();
const ik = makeTwoBoneResult(),
  sides = ['L', 'R'] as const;

/** Protective drives during a fall, followed by a contact-dependent get-up.
 * Only relative muscle targets; the sole controller supplies all root support. */
export class Recovery {
  pose: Pose = 'knees';
  stage: Stage = 'brace';
  readonly direction = new Vector3();
  private readonly bend = { L: new BendHistory(), R: new BendHistory() };
  lead: LimbSide = 'L';
  handLoaded = false;

  begin(m: Motor): void {
    const f = m.f,
      chest = f.rag.seg.chest.cache,
      p = m.pelvis.pos;
    const forward = front.copy(Z).applyQuaternion(chest.rot);
    side.copy(X).applyQuaternion(chest.rot);
    this.pose =
      Math.hypot(p.x, p.z) > f.sim.arena.radius - 0.72
        ? 'wall'
        : Math.abs(forward.y) > 0.58
          ? forward.y > 0
            ? 'back'
            : 'belly'
          : Math.abs(side.y) > 0.55
            ? side.y < 0
              ? 'left'
              : 'right'
            : 'knees';
    this.direction.copy(chest.lin).setY(0);
    if (this.direction.lengthSq() < 0.05) this.direction.copy(chest.pos).sub(p).setY(0);
    if (this.direction.lengthSq() < 0.001) this.direction.copy(forward).setY(0);
    this.direction.normalize();
    this.lead = this.direction.dot(side) < 0 ? 'R' : 'L';
    if (!f.legOk(this.lead)) this.lead = this.lead === 'L' ? 'R' : 'L';
    this.handLoaded = false;
  }

  update(m: Motor): void {
    const f = m.f,
      rag = f.rag,
      t = m.modeT,
      y = m.pelvis.pos.y;
    if (f.combatOver || f.status !== 'active' || f.arms.kickActive || f.caps.move === 'crawl') return;
    const rise = m.mode === 'getup';
    if (!rise && (t < 0.018 || t > 0.86)) return;
    if (!rise && t < 0.05) this.begin(m);
    const chest = rag.seg.chest.cache;
    const k = rise ? 1 - smoothstep(0.34, 0.77, y) : smoothstep(0, 0.14, t) * (1 - smoothstep(0.45, 0.86, t));
    if (k <= 0) {
      this.stage = 'settle';
      return;
    }
    front.copy(Z).applyQuaternion(chest.rot);
    side.copy(X).applyQuaternion(chest.rot);
    const along = this.direction.dot(front),
      lateral = this.direction.dot(side);
    if (!rise) {
      this.stage = y > 0.48 ? 'brace' : 'tuck';
      // Stagger the legs, so the downhill knee can take the first contact.
      for (const s of sides) {
        if (!f.legOk(s)) continue;
        const [thigh, shin] = LEG_CHAIN[s];
        const fold = k * (s === this.lead ? 0.88 : 0.43);
        rag.seg[shin].relTarget.setFromAxisAngle(X, 0.35 + fold);
        rag.seg[thigh].relTarget.setFromAxisAngle(X, -fold * (0.63 - 0.2 * along));
      }
      rag.seg.head.relTarget.setFromAxisAngle(X, k * (0.19 - 0.13 * along));
      rag.seg.lumbar.relTarget.setFromAxisAngle(X, k * 0.23);
    } else {
      this.stage =
        t < 0.22 && this.pose === 'back'
          ? 'roll'
          : t < 0.38
            ? 'seek'
            : y < 0.3 && this.handLoaded
              ? 'push'
              : y < 0.44
                ? 'knee'
                : y < 0.62
                  ? 'load'
                  : 'rise';
      if (this.stage === 'roll' || this.stage === 'seek') {
        const roll =
          this.pose === 'back'
            ? 0.31 * sideSign(this.lead)
            : this.pose === 'left'
              ? -0.17
              : this.pose === 'right'
                ? 0.17
                : 0;
        rag.seg.chest.relTarget.multiply(inv.setFromAxisAngle(Z, roll * (1 - smoothstep(0.1, 0.38, t))));
      }
    }
    this.handLoaded = false;
    for (const s of sides) {
      if (!f.armOk(s) || f.hands[s] || f.partial?.seg.endsWith(s)) continue;
      const sign = sideSign(s);
      if (!rise && lateral * sign < -0.5) continue;
      const [ua, fa, hd] = ARM_CHAIN[s];
      rag.jointWorld(ua, shoulder);
      const hand = rag.seg[hd];
      const palm = rag.pw.touchesGround(hand.collider);
      const elbow = rag.pw.touchesGround(rag.seg[fa].collider);
      this.handLoaded ||= palm || elbow;
      const radius = Math.hypot(shoulder.x, shoulder.z);
      const wall = radius > f.sim.arena.radius - 0.52 && shoulder.y > 0.38;
      target.copy(shoulder);
      if (wall) {
        const scale = (f.sim.arena.radius - 0.04) / radius;
        target.x *= scale;
        target.z *= scale;
        target.y -= 0.16;
      } else if (palm) {
        target.copy(hand.cache.pos);
        target.y = 0.035;
      } else {
        target.addScaledVector(side, sign * 0.17);
        if (!rise) target.addScaledVector(this.direction, along > 0 ? 0.43 : 0.26);
        else target.lerp(m.pelvis.pos, 0.32);
        target.y = 0.045;
      }
      pole.copy(side).multiplyScalar(sign).addScaledVector(front, -0.45);
      solveTwoBone(shoulder, target, f.sk.upperArmLen, f.sk.foreArmLen + f.sk.handOffset, pole, -1, ik, this.bend[s]);
      const strength = k * (rise ? 0.84 : 0.7);
      rag.seg[ua].relTarget.slerp(inv.copy(chest.rot).invert().multiply(ik.upper), strength);
      rag.seg[fa].relTarget.slerp(inv.copy(ik.upper).invert().multiply(ik.lower), strength);
      rag.seg[ua].muscleScale = rag.seg[fa].muscleScale = 0.3 + strength * 0.36;
    }
  }
}
