import { Vector3 } from 'three';
import { MOVE_ACCEL_TIME, MOVE_BRAKE_TIME, MOVE_SPEED } from '../sim/constants';
import type { Fighter } from '../sim/fighter/Fighter';
import type { IntentFrame } from '../sim/fighter/Intent';

// A short visual head start for the local fighter. The server still owns the
// root transform, collisions and all combat. Never feed this back into a pose.
const HORIZON = 0.06;
const LIMIT = 0.12;

export class StepLead {
  readonly offset = new Vector3();
  private readonly axis = new Vector3();
  private readonly velocity = new Vector3();
  private readonly change = new Vector3();
  private seq = 0;
  private until = 0;

  sample(frame: IntentFrame, seq: number, now: number) {
    const { x, z, m } = frame;
    this.until = now + 250;
    // A repeat of the same axis does not start a new prediction.
    if (this.axis.x === x * m && this.axis.z === z * m) return;
    this.axis.set(x * m, 0, z * m);
    this.seq = seq;
  }

  update(f: Fighter, ack: number, dt: number, now: number) {
    if (now > this.until || f.status !== 'active' || f.motor.mode !== 'stand' || f.caps.move !== 'walk') {
      this.reset();
      return;
    }
    const step = Math.min(dt, 1 / 30);
    const target = this.change.copy(this.axis).multiplyScalar(MOVE_SPEED);
    if (ack >= this.seq && target.lengthSq()) {
      // As soon as this direction is confirmed, follow the server's speed.
      // Do not turn a knockback or a lateral push into an extra step.
      const speed = target.length();
      target.normalize();
      target.multiplyScalar(Math.max(0, Math.min(speed, target.dot(f.motor.moveVel))));
    }
    const time = target.lengthSq() > this.velocity.lengthSq() ? MOVE_ACCEL_TIME : MOVE_BRAKE_TIME;
    this.velocity.add(target.sub(this.velocity).clampLength(0, step * MOVE_SPEED / time));
    this.offset.lerp(this.change.copy(this.velocity).multiplyScalar(HORIZON), 1 - Math.exp(-step / HORIZON));

    // Limit separation from the confirmed model at the rim and up close.
    const pos = f.pelvisPos();
    let limit = Math.min(LIMIT, f.sim.arena.radius - 0.28 - Math.hypot(pos.x, pos.z));
    for (const other of f.sim.fighters) {
      if (other !== f) limit = Math.min(limit, (f.distTo(other) - 0.8) * 0.2);
    }
    this.offset.clampLength(0, Math.max(0, limit));
    if (!this.axis.lengthSq() && this.offset.lengthSq() < 1e-8) this.reset();
  }

  reset() {
    this.axis.setScalar(0);
    this.velocity.setScalar(0);
    this.offset.setScalar(0);
    this.seq = this.until = 0;
  }
}
