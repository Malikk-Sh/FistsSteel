import { SEG_IDS } from '../sim/body/skeleton';
import { BodyCache } from '../sim/physics';
import type { SimEvent, Simulation } from '../sim/Simulation';
import type { Snapshot } from './Snapshot';

const TICK_MS = 1000 / 60;
const STEP_MS = 2 * TICK_MS; // one snapshot interval
const MAX_LATE_MS = 40; // most extra view delay spent on hiding network jitter

// A render-only mirror. No simulation steps, impulses or combat queries on the client.
// Existing views interpolate prevPos/pos and prevRot/rot, including weapons and grip IK.
export class Projection {
  private at = 0;
  private span = 0;
  private tick = -1;
  // Arrival time minus server time on the fastest recent path, and the cushion above it.
  private base = 0;
  private cushion = 0;
  lastEvent = 0;
  ack = 0;
  constructor(readonly sim: Simulation) {}
  alpha(now: number) {
    return this.span ? Math.min(1, Math.max(0, (now - this.at) / this.span)) : 1;
  }
  // Aim each new pose at a time derived from the server tick, not from its arrival, so that
  // an early or late packet does not change the speed of motion on screen.
  private duration(tick: number, now: number, snap: boolean) {
    const server = tick * TICK_MS;
    const offset = now - server;
    // A first pose, a full resync or the pause of a countdown starts a new clock.
    if (snap || offset - this.base > 250) {
      this.base = offset;
      this.cushion = 0;
      return snap ? 0 : STEP_MS;
    }
    this.base = Math.max(Math.min(offset, this.base + 0.5), offset - MAX_LATE_MS);
    this.cushion = Math.max(offset - this.base, this.cushion * 0.99);
    return server + this.base + STEP_MS + this.cushion - now;
  }
  apply(s: Snapshot, now: number, events: (batch: SimEvent[]) => void, restore: (e: SimEvent) => void) {
    if (s.tick < this.tick || (s.tick === this.tick && !s.marks)) return;
    const sim = this.sim;
    const delta = s.tick - this.tick;
    const snap = this.tick < 0 || delta > 5 || !!s.marks;
    const prevAlpha = this.alpha(now);
    this.span = this.duration(s.tick, now, snap);
    this.tick = sim.tickCount = s.tick;
    sim.time = s.tick / 60;
    this.at = now;
    let j = 0;
    const a = s.pose;
    const read = (c: BodyCache, first = false) => {
      c.prevPos.lerp(c.pos, prevAlpha);
      c.prevRot.slerp(c.rot, prevAlpha);
      c.lin.copy(c.pos);
      c.pos.set(a[j++] / 1000, a[j++] / 1000, a[j++] / 1000);
      c.rot.set(a[j++], a[j++], a[j++], a[j++]).normalize();
      c.lin.sub(c.pos).multiplyScalar(first || snap ? 0 : -60 / delta);
      c.stepLin.copy(c.lin);
      if (first || snap) c.markRender();
    };
    for (const [i, f] of sim.fighters.entries()) {
      const v = s.fighters[i];
      f.hands.L = f.hands.R = null;
      f.status = v.status;
      f.headOutcome = v.head;
      f.motor.mode = v.mode;
      f.motor.heading = v.yaw / 1000;
      f.motor.moveVel.set(v.move[0] / 100, 0, v.move[1] / 100);
      f.grip.L = v.grip[0];
      f.grip.R = v.grip[1];
      for (const id of SEG_IDS) {
        const g = f.rag.seg[id];
        read(g.cache);
        g.actuator = 'ok';
      }
      for (const [k, attached, cutHere, actuator, scratches, deepCuts, cutY] of v.damage)
        Object.assign(f.rag.seg[SEG_IDS[k]], { attached, cutHere, actuator, scratches, deepCuts, cutY });
      for (const [k, p] of v.pieces.entries()) {
        // The extra cache has no independent solver body. Its transform is entirely on the wire.
        const first = !f.rag.pieces[k];
        if (first) f.rag.pieces.push({ ...p, cache: new BodyCache(f.rag.seg[p.seg].cache.body) });
        read(f.rag.pieces[k].cache, first);
      }
      for (const [id, durability, broken] of v.armor) {
        const part = f.armor.get(id);
        if (part) Object.assign(part, { durability, broken });
      }
      for (const side of ['L', 'R'] as const) {
        const foot = f.motor.feet[side];
        foot.grounded = v.feet[side === 'L' ? 0 : 1];
        foot.contactPoint.copy(f.rag.seg[side === 'L' ? 'footL' : 'footR'].cache.pos).setY(0);
      }
      f.arms.reachItem = sim.items[s.items.findIndex((it) => it.id === v.reach)] ?? null;
    }
    for (const [i, it] of sim.items.entries()) {
      const o = s.items[i];
      read(it.cache);
      const f = sim.fighterById(o.owner);
      it.holder = null;
      if (f && o.hand) {
        f.hands[o.hand] = it;
        it.holder = { fighterId: f.id, slot: f.slot, hand: o.hand };
      }
      it.droppedAt = o.dropped / 60;
      it.lastHolderId = o.last;
      it.activeArc = o.arc;
      it.arcId = o.arcId;
      it.tipSpeed = o.speed / 100;
      it.gripBlend = o.blend / 1000;
      it.unreachable = o.outside;
    }
    for (const f of sim.fighters) {
      f.caps = f.computeCaps();
      f.intent.swordStick = !!f.caps.weaponHand;
    }
    if (s.marks) {
      for (const e of s.marks) if (e.id > this.lastEvent) restore(e.data);
      this.lastEvent = s.lastEvent;
    }
    let batch: SimEvent[] = [];
    let tick = -1;
    for (const event of s.events) {
      if (event.id <= this.lastEvent) continue;
      this.lastEvent = event.id;
      if (tick !== event.tick && batch.length) {
        events(batch);
        batch = [];
      }
      tick = event.tick;
      const e = event.data;
      if ('item' in e) {
        const it = sim.items[s.items.findIndex((v) => v.id === e.item)];
        if (it) e.item = it.id;
      }
      batch.push(e);
    }
    if (batch.length) events(batch);
  }
}
