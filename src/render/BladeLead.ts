import { Quaternion, Vector3 } from 'three';
import type { Fighter } from '../sim/fighter/Fighter';
import type { Item } from '../sim/items/Item';
import type { IntentFrame } from '../sim/fighter/Intent';

// Only a local rendered grip can have a lead. Physics poses and hit testing never see it.
const leads = new WeakMap<Item, Quaternion>();
export function weaponRotation(item: Item, alpha: number, out: Quaternion) {
  out.copy(item.cache.prevRot).slerp(item.cache.rot, alpha);
  const lead = leads.get(item);
  if (lead) out.premultiply(lead);
  return out;
}

export class BladeLead {
  private axis = new Vector3();
  private target = new Quaternion();
  private rot = new Quaternion();
  private previousX = 0;
  private previousY = 0;
  private readonly pending: { dx: number; dy: number; seq: number; at: number }[] = [];
  private weapon?: Item;
  private readonly neutral = new Quaternion();

  sample(f: Fighter, frame: IntentFrame, seq: number, now: number) {
    const hand = f.caps.weaponHand;
    const item = hand && f.hands[hand];
    if (
      !item ||
      frame.ax === undefined ||
      frame.ay === undefined ||
      frame.d ||
      frame.p ||
      f.motor.mode !== 'stand' ||
      f.status !== 'active' ||
      item.gripBlend < 1
    ) {
      this.settle();
      this.previousX = this.previousY = 0;
      return;
    }
    const dx = frame.ax - this.previousX,
      dy = frame.ay - this.previousY;
    if (Math.hypot(dx, dy) < 0.012) return;
    this.previousX = frame.ax;
    this.previousY = frame.ay;
    if (this.weapon !== item) {
      if (this.weapon) leads.delete(this.weapon);
      this.settle();
      this.rot.identity();
      this.weapon = item;
      leads.set(item, this.rot);
    }
    // Slow continuous finger motion used to replace the entire lead with
    // just the last tiny delta. Keep only the unconfirmed part of this swing.
    const last = this.pending.at(-1);
    if (last && last.dx * dx + last.dy * dy < 0) this.settle();
    if (this.pending.length >= 16) this.pending.shift();
    this.pending.push({ dx, dy, seq, at: now });
  }
  update(f: Fighter, ack: number, dt: number, now: number) {
    if (!this.weapon) return;
    const hand = f.caps.weaponHand;
    if (!hand || f.hands[hand] !== this.weapon || f.motor.mode !== 'stand' || f.status !== 'active') {
      leads.delete(this.weapon);
      this.weapon = undefined;
      this.settle();
      this.previousX = this.previousY = 0;
      return;
    }
    while (this.pending.length && (this.pending[0].seq <= ack || now - this.pending[0].at > 200))
      this.pending.shift();
    const ahead = this.pending.length > 0;
    if (ahead) {
      let dx = 0, dy = 0;
      for (const delta of this.pending) {
        dx += delta.dx;
        dy += delta.dy;
      }
      const yaw = f.motor.heading;
      this.axis.set(-dy * Math.cos(yaw), -dx, dy * Math.sin(yaw));
      const angle = Math.min(0.16, 0.24 * this.axis.length());
      this.target.setFromAxisAngle(this.axis.normalize(), angle);
    }
    this.rot.slerp(ahead ? this.target : this.neutral, 1 - Math.exp(-dt * (ahead ? 51 : 31)));
  }
  settle() {
    this.pending.length = 0;
  }
}
