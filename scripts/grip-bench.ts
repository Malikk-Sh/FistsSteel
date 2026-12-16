/** Compare the rendered palms with Rapier and measure the real support-hand lag separately. */
import { heroSpec, ready, run, newSim } from '../tests/helpers';
import { Texture, Vector3 } from 'three';
import { FighterView } from '../src/render/FighterView';

await ready();
for (const hand of ['left', 'right'] as const) {
  const sim = newSim(7);
  const f = sim.addFighter(heroSpec('long_sword', hand), new Vector3(), 0, 0, true);
  const item = f.hands[f.caps.weaponHand!]!,
    i = f.intent;
  const support = hand === 'left' ? 'handR' : 'handL';
  const socket = new Vector3(),
    offset = new Vector3(0, item.profile.supportGripY!, 0);
  i.swordStick = true;
  run(sim, 0.8);
  i.aimActive = true;
  i.aimSeq++;
  run(sim, 0.5);
  const view = new FighterView(f, new Texture());
  view.sync(1, 0.2);
  const ids = ['handL', 'handR', 'foreArmL', 'foreArmR', 'head', 'footL', 'footR'] as const;
  const stats = ids.map((id) => ({ id, max: 0, sum: 0, angle: 0, last: view.segs.get(id)!.group.quaternion.clone() }));
  let n = 0,
    gap = 0,
    peak = 0;
  for (const [x, y, t] of [
    [0, 1, 0.6],
    [1, 0, 0.45],
    [-1, 0, 0.45],
    [1, 0, 0.45],
    [0, 0, 1],
  ]) {
    i.aimX = x;
    i.aimY = y;
    run(sim, t, () => {
      view.sync(1, 1 / 60);
      n++;
      item.cache.localToWorld(offset, socket);
      const lag = socket.distanceTo(f.rag.seg[support].cache.pos) * 100;
      gap += lag;
      peak = Math.max(peak, lag);
      for (const s of stats) {
        const g = view.segs.get(s.id)!.group;
        const d = f.rag.seg[s.id].cache.pos.distanceTo(g.position) * 100;
        s.max = Math.max(s.max, d);
        s.sum += d;
        s.angle = Math.max(s.angle, (g.quaternion.angleTo(s.last) * 180) / Math.PI);
        s.last.copy(g.quaternion);
      }
    });
  }
  console.log(hand, support, 'socket (cm) peak/mean', peak.toFixed(2), (gap / n).toFixed(2));
  console.table(
    stats.map((s) => ({
      id: s.id,
      maxCm: +s.max.toFixed(2),
      avgCm: +(s.sum / n).toFixed(2),
      degTick: +s.angle.toFixed(2),
    })),
  );
  view.dispose();
  sim.dispose();
}
