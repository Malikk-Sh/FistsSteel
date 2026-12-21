import type { Simulation } from '../sim/Simulation';
import type { BodyCache } from '../sim/physics';
import type { Fighter } from '../sim/fighter/Fighter';
import type { Piece, Segment } from '../sim/body/Ragdoll';
import { SEG_IDS, type SegId } from '../sim/body/skeleton';
import type { Pair } from './Round';
import type { NumberedEvent } from './Protocol';

function body(c: BodyCache, out: number[]) {
  const p = c.pos,
    q = c.rot;
  out.push(
    Math.round(p.x * 1000),
    Math.round(p.y * 1000),
    Math.round(p.z * 1000),
    Math.round(q.x * 10000),
    Math.round(q.y * 10000),
    Math.round(q.z * 10000),
    Math.round(q.w * 10000),
  );
}
type Damage = [number, boolean, boolean, Segment['actuator'], number, number, number | null];
const piece = (p: Piece) => ({ seg: p.seg, offset: p.offset, cutY: p.cutY, r: p.r });
function actor(f: Fighter, out: number[]) {
  const damage: Damage[] = [];
  for (const [i, id] of SEG_IDS.entries()) {
    const s = f.rag.seg[id];
    body(s.cache, out);
    if (!s.attached || s.cutHere || s.actuator !== 'ok' || s.scratches || s.deepCuts || s.cutY !== null)
      damage.push([i, s.attached, s.cutHere, s.actuator, s.scratches, s.deepCuts, s.cutY]);
  }
  for (const p of f.rag.pieces) body(p.cache, out);
  const m = f.motor;
  const armor: [SegId, number, boolean][] = [];
  for (const [id, a] of f.armor) armor.push([id, a.durability, a.broken]);
  return {
    status: f.status,
    head: f.headOutcome,
    mode: m.mode,
    yaw: Math.round(m.heading * 1000),
    grip: [Math.round(f.grip.L), Math.round(f.grip.R)],
    move: [Math.round(m.moveVel.x * 100), Math.round(m.moveVel.z * 100)],
    reach: f.arms.reachItem?.id,
    feet: [m.feet.L.grounded, m.feet.R.grounded],
    damage,
    armor,
    pieces: f.rag.pieces.map(piece),
  };
}

// Complete poses every two steps. The list order also describes variable-length pieces.
// Server item ids are stable over the round and mapped into the local scene by slot.
export function capture(sim: Simulation, round: number, epoch: number, ack: Pair<number>, lastEvent: number) {
  const pose: number[] = [];
  const fighters = sim.fighters.map((f) => actor(f, pose));
  const items = sim.items.map((it) => {
    body(it.cache, pose);
    return {
      id: it.id,
      owner: it.holder?.fighterId ?? 0,
      hand: it.holder?.hand ?? null,
      arc: it.activeArc,
      arcId: it.arcId,
      dropped: Math.round(it.droppedAt * 60),
      last: it.lastHolderId,
      speed: Math.round(it.tipSpeed * 100),
      blend: Math.round(it.gripBlend * 1000),
      outside: it.unreachable,
    };
  });
  return { t: 'snapshot' as const, round, epoch, tick: sim.tickCount, ack, lastEvent, pose, fighters, items };
}
export type Snapshot = ReturnType<typeof capture> & {
  events: NumberedEvent[];
  // Present only on full (re)entry. Persistent wounds are applied silently.
  marks?: NumberedEvent[];
};
