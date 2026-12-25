// Binary transport for snapshots. capture() and Projection keep their plain shapes; only the
// bytes on the socket differ. Control messages stay JSON text. One encoder and one decoder
// per socket: unchanged slow state is not repeated on the reliable, ordered connection.
//
// Layout (little-endian, as on every supported browser and server):
//   Int32[8]  magic, tick, round, epoch, ack0, ack1, lastEvent, counts
//   Int32[]   6 per fighter, 4 per item: values that change almost every snapshot
//   Int16[]   pose: positions in mm, quaternions * 10000 (the integers capture() makes)
//   UTF-8     optional JSON {fighters?, items?, events?, marks?}
import { revive } from './Protocol';
import type { Snapshot } from './Snapshot';

const MAGIC = 0x46535732; // "FSW2"
const HEAD = 8;
const FIGHTER = 6;
const ITEM = 4;
type ColdFighter = Omit<Snapshot['fighters'][number], 'yaw' | 'move' | 'grip' | 'feet'>;
type ColdItem = Omit<Snapshot['items'][number], 'speed' | 'blend' | 'arc' | 'arcId' | 'outside'>;
const int16 = (v: number) => (v > 32767 ? 32767 : v < -32768 ? -32768 : v);

export function snapshotEncoder() {
  const utf8 = new TextEncoder();
  let sentFighters = '',
    sentItems = '';
  return (s: Snapshot): Uint8Array => {
    const fighters = JSON.stringify(s.fighters.map(({ yaw, move, grip, feet, ...cold }) => cold));
    const items = JSON.stringify(s.items.map(({ speed, blend, arc, arcId, outside, ...cold }) => cold));
    const rest: string[] = [];
    if (fighters !== sentFighters) rest.push('"fighters":' + (sentFighters = fighters));
    if (items !== sentItems) rest.push('"items":' + (sentItems = items));
    if (s.events.length) rest.push('"events":' + JSON.stringify(s.events));
    // An empty list still matters: it tells the client to snap to this pose.
    if (s.marks) rest.push('"marks":' + JSON.stringify(s.marks));
    const json = utf8.encode(rest.length ? '{' + rest.join(',') + '}' : '');

    const ints = HEAD + s.fighters.length * FIGHTER + s.items.length * ITEM;
    const jsonAt = ints * 4 + s.pose.length * 2;
    const out = new Uint8Array(jsonAt + json.length);
    const head = new Int32Array(out.buffer, 0, ints);
    const counts = s.fighters.length | (s.items.length << 8) | (s.pose.length << 16);
    head.set([MAGIC, s.tick, s.round, s.epoch, s.ack[0], s.ack[1], s.lastEvent, counts]);
    let i = HEAD;
    for (const f of s.fighters) {
      const feet = (f.feet[0] ? 1 : 0) | (f.feet[1] ? 2 : 0);
      head.set([f.yaw, f.move[0], f.move[1], f.grip[0], f.grip[1], feet], i);
      i += FIGHTER;
    }
    for (const it of s.items) {
      head.set([it.speed, it.blend, it.arcId, (it.arc ? 1 : 0) | (it.outside ? 2 : 0)], i);
      i += ITEM;
    }
    const pose = new Int16Array(out.buffer, ints * 4, s.pose.length);
    for (let k = 0; k < pose.length; k++) pose[k] = int16(s.pose[k]);
    out.set(json, jsonAt);
    return out;
  };
}

export function snapshotDecoder() {
  const utf8 = new TextDecoder();
  let fighters: ColdFighter[] = [],
    items: ColdItem[] = [];
  return (data: ArrayBuffer): Snapshot => {
    const [magic, tick, round, epoch, ack0, ack1, lastEvent, counts] = new Int32Array(data, 0, HEAD);
    if (magic !== MAGIC) throw Error('unknown snapshot format');
    const nf = counts & 255,
      ni = (counts >> 8) & 255,
      np = counts >>> 16;
    const ints = HEAD + nf * FIGHTER + ni * ITEM;
    const head = new Int32Array(data, 0, ints);
    const jsonAt = ints * 4 + np * 2;
    const rest =
      data.byteLength > jsonAt ? JSON.parse(utf8.decode(new Uint8Array(data, jsonAt)), revive) : {};
    fighters = rest.fighters ?? fighters;
    items = rest.items ?? items;
    let i = HEAD;
    return {
      t: 'snapshot',
      round,
      epoch,
      tick,
      ack: [ack0, ack1],
      lastEvent,
      pose: Array.from(new Int16Array(data, ints * 4, np)),
      fighters: fighters.map((cold) => {
        const [yaw, moveX, moveZ, gripL, gripR, feet] = head.subarray(i, (i += FIGHTER));
        return { ...cold, yaw, move: [moveX, moveZ], grip: [gripL, gripR], feet: [!!(feet & 1), !!(feet & 2)] };
      }),
      items: items.map((cold) => {
        const [speed, blend, arcId, flags] = head.subarray(i, (i += ITEM));
        return { ...cold, speed, blend, arcId, arc: !!(flags & 1), outside: !!(flags & 2) };
      }),
      events: rest.events ?? [],
      marks: rest.marks,
    };
  };
}
