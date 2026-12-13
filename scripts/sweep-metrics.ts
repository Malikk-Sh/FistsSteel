import { Vector3 } from 'three';
import { CameraRig } from '../src/render/CameraRig';
import { heroSpec, newSim, run } from '../tests/helpers';
import { padTrace } from './pad-trace';

export function replayStroke(hz: 30 | 60) {
  const sim = newSim(7);
  const h = sim.addFighter(heroSpec(), new Vector3(), Math.PI, 0, true);
  const a = h.intent, blade = h.hands.R!;
  const cam = new CameraRig(848 / 392);
  cam.update(0, new Vector3(), [new Vector3(0, 0, -1.8)], true);
  a.swordStick = true;
  a.aimCam = true;
  a.aimCX = cam.camera.position.x;
  a.aimCY = cam.camera.position.y;
  a.aimCZ = cam.camera.position.z;
  run(sim, 1.1);
  a.aimActive = true;
  a.aimSeq++;
  const rows = padTrace.map(([x, y], i) => {
    if (i % (60 / hz) === 0) {
      a.aimX = x / 1000;
      a.aimY = y / 1000;
    }
    if (i === 0) run(sim, 0.48);
    sim.tick();
    const tip = cam.project(blade.tip);
    return { frame: i + 346, padX: x, padY: y, x: tip.x * 848, y: tip.y * 392,
      h: blade.tip.y, grip: blade.cache.pos.y, arc: blade.activeArc };
  });
  sim.dispose();
  return rows;
}

export const passages = [[363, 395], [399, 439], [439, 475]];
export function deviation(rows: ReturnType<typeof replayStroke>, first: number, last: number) {
  const r = rows.slice(first - 346, last - 345);
  const start = r[0], end = r[r.length - 1];
  const dx = end.x - start.x, dy = end.y - start.y;
  const dist = Math.hypot(dx, dy);
  const sag = Math.max(...r.map(p => Math.abs(dx * (p.y - start.y) - dy * (p.x - start.x)))) / dist;
  return { first, last, dx: Math.round(dx), dy: Math.round(dy), sag: +sag.toFixed(1),
    deviationPct: +(sag * 100 / dist).toFixed(1), minY: +Math.min(...r.map(p => p.h)).toFixed(2),
    maxY: +Math.max(...r.map(p => p.h)).toFixed(2), active: r.filter(p => p.arc).length };
}
