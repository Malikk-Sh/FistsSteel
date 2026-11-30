import { Vector3 } from 'three';
import { initPhysics } from '../src/sim/physics';
import { Simulation } from '../src/sim/Simulation';
import type { WPose } from '../src/sim/fighter/Arms';

await initPhysics();
for (const weapon of ['short_sword', 'long_sword', 'hammer'] as const) {
  const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5 }, seed: 1 });
  const f = sim.addFighter({ id: 'h', behavior: 'hero', resilience: 2, dominantHand: 'right', equipment: { right: weapon } }, new Vector3(), 0, 0, true);
  const arms = f.arms as any;
  // зафиксировать позу готовности: клинок вперёд, горизонтально
  const pose: WPose = { lat: -0.25, up: 1.15, fwd: 0.35, yaw: 0, pitch: 0.05, horiz: 1 };
  arms.wState = 'guard';
  const origGuard = arms.guardPose.bind(arms);
  arms.guardPose = () => ({ ...pose });
  arms.cur = { ...pose };
  for (let i = 0; i < 90; i++) sim.tick();
  const it = f.hands.R!;
  const dir0 = new Vector3(0, 1, 0).applyQuaternion(it.cache.rot); dir0.y = 0; dir0.normalize();
  // ступенька: поворот цели на 90° к левому боку
  const target = { ...pose, yaw: Math.PI / 2, lat: Number(process.env.LAT ?? -0.25) };
  arms.guardPose = () => ({ ...target });
  arms.cur = { ...target };
  let tHalf = -1, tFull = -1, maxTip = 0;
  const t0 = sim.time;
  for (let i = 0; i < 60; i++) {
    sim.tick();
    arms.cur = { ...target };
    const d = new Vector3(0, 1, 0).applyQuaternion(it.cache.rot); d.y = 0; d.normalize();
    const ang = Math.acos(Math.max(-1, Math.min(1, d.dot(dir0))));
    maxTip = Math.max(maxTip, it.tipSpeed);
    if (tHalf < 0 && ang >= Math.PI / 4) tHalf = sim.time - t0;
    if (tFull < 0 && ang >= Math.PI / 2 * 0.95) tFull = sim.time - t0;
  }
  console.log(`${weapon}: half-rotation ${(tHalf * 1000).toFixed(0)} ms, 95% ${(tFull * 1000).toFixed(0)} ms, max tip ${maxTip.toFixed(1)} m/s`);
  void origGuard;
  sim.dispose();
}
