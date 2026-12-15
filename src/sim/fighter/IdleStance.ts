import { Vector3 } from 'three';
import { wrapAngle } from '../math';
import { CORE_SEGS, LEG_CHAIN } from '../body/skeleton';
import type { Motor } from './Motor';

const supported = [...CORE_SEGS, ...LEG_CHAIN.L, ...LEG_CHAIN.R];

/** Stationary support frame. Anchors are sampled once, not integrated from root motion. */
export class IdleStance {
  active = false;
  readonly left = new Vector3();
  readonly right = new Vector3();
  readonly center = new Vector3();
  readonly offset = new Vector3();
  private heading = 0;
  private stable = 0;
  private lost = 0;
  private arms = 0;

  private owner?: Motor;
  private calm = false;

  private damp(m: Motor, on: boolean): void {
    const f = m.f;
    this.calm = on && !f.intent.aimActive && !f.intent.attack && !f.arms.isAttacking() && !f.arms.isPreparing();
    this.owner = on ? m : undefined;
    for (const id of supported) {
      const s = m.f.rag.seg[id];
      if (!s.attached) continue;
      s.cache.body.setAngularDamping(this.calm ? 56 : on ? 36 : 0.6);
      s.cache.body.setLinearDamping(this.calm ? 20 : on ? 12 : 0.08);
    }
  }

  leave(): void {
    if (this.owner) this.damp(this.owner, false);
    this.active = false;
    this.stable = this.lost = 0;
  }

  update(m: Motor, desiredHeading: number, dt: number): void {
    const f = m.f, root = m.pelvis, p = root.pos, chest = f.rag.seg.chest.cache;
    if ((f.intent.active && f.intent.mag > 0) || m.wantVel.lengthSq() > 0.0001 ||
        m.knockVel.lengthSq() > 0.0001 || f.legCount() !== 2 || m.staggerUntil > f.sim.time ||
        f.arms.kickActive || m.feet.L.swing || m.feet.R.swing || m.uprightness() < 0.8 ||
        root.lin.lengthSq() > 0.85 ** 2 || chest.lin.lengthSq() > 1.4 ** 2) return this.leave();

    const arms = +f.armOk('L') + 2 * +f.armOk('R');
    const left = m.footContact('L'), right = m.footContact('R');
    if (this.active) {
      const calm = !f.intent.aimActive && !f.intent.attack && !f.arms.isAttacking() && !f.arms.isPreparing();
      if (calm !== this.calm) this.damp(m, true);
      this.lost = left && right ? 0 : this.lost + dt;
      if ((!left && !right) || this.lost > 0.065 || arms !== this.arms ||
          Math.abs(wrapAngle(desiredHeading - this.heading)) > 0.52 ||
          Math.hypot(p.x - this.center.x, p.z - this.center.z) > 0.19) this.leave();
      return;
    }
    if (f.arms.isAttacking() || f.arms.isPreparing() || f.intent.attack || !left || !right || Math.abs(wrapAngle(desiredHeading - m.heading)) > 0.1 ||
        m.moveVel.lengthSq() > 0.04 || root.lin.lengthSq() > 0.32 || chest.lin.lengthSq() > 0.7) {
      this.stable = 0;
      return;
    }
    this.stable += dt;
    if (this.stable < 0.22 || m.modeT < (f.intent.aimActive ? 0.75 : 1.12) || root.lin.lengthSq() > 0.11 ||
        chest.lin.lengthSq() > 0.26 || root.ang.lengthSq() > 6) return;
    f.rag.jointWorld('footL', this.left).y = 0;
    f.rag.jointWorld('footR', this.right).y = 0;
    this.center.addVectors(this.left, this.right).multiplyScalar(0.5);
    this.offset.subVectors(p, this.center).y = 0;
    if (this.offset.lengthSq() > 0.14 ** 2 || this.left.distanceTo(this.right) > f.sk.legLen) return;
    this.heading = m.heading;
    this.arms = arms;
    this.active = true;
    this.damp(m, true);
  }

  hold(m: Motor): void {
    m.feet.L.target.copy(this.left);
    m.feet.R.target.copy(this.right);
  }

  correction(m: Motor, velocity: Vector3): void {
    velocity.addVectors(this.center, this.offset).sub(m.pelvis.pos).y = 0;
    const distance = velocity.length();
    velocity.setLength(Math.min(0.52, Math.max(0, distance - 0.0008) * 14));
  }
}
