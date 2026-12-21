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
  private until = 0;
  private seq = 0;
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
      this.until = 0;
      this.previousX = this.previousY = 0;
      return;
    }
    const dx = frame.ax - this.previousX,
      dy = frame.ay - this.previousY;
    if (Math.hypot(dx, dy) < 0.035) return;
    this.previousX = frame.ax;
    this.previousY = frame.ay;
    if (this.weapon !== item) {
      if (this.weapon) leads.delete(this.weapon);
      this.rot.identity();
      this.weapon = item;
      leads.set(item, this.rot);
    }
    const yaw = f.motor.heading;
    this.axis.set(-dy * Math.cos(yaw), -dx, dy * Math.sin(yaw));
    const angle = Math.min(0.09, 0.11 * this.axis.length());
    this.target.setFromAxisAngle(this.axis.normalize(), angle);
    this.until = now + 165;
    this.seq = seq;
  }
  update(f: Fighter, ack: number, dt: number, now: number) {
    if (!this.weapon) return;
    const hand = f.caps.weaponHand;
    if (!hand || f.hands[hand] !== this.weapon || f.motor.mode !== 'stand' || f.status !== 'active') {
      leads.delete(this.weapon);
      this.weapon = undefined;
      this.previousX = this.previousY = 0;
      return;
    }
    const ahead = now < this.until && ack < this.seq;
    this.rot.slerp(ahead ? this.target : this.neutral, 1 - Math.exp(-dt * (ahead ? 51 : 31)));
  }
  settle() {
    this.until = 0;
  }
}
