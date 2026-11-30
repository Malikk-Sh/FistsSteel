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

// Ручное ведение: одна и та же запись правого стика для трёх весов.
// Отклик руки (кисть сдвинулась на 3 см), поворот клинка на 45° и пик скорости конца.
const STICK: [number, number, number][] = [[0, -0.45, 0.55], [0, 0, 0.35], [1, 0, 0.45], [0, 0, 0.35], [-1, 0, 0.45], [0, 0, 0.35], [0, -1, 0.35], [0, 0, 0.3]];
for (const weapon of ['short_sword', 'long_sword', 'hammer'] as const) {
  const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5 }, seed: 1 });
  const f = sim.addFighter({ id: 'h', behavior: 'hero', resilience: 2, dominantHand: 'right', equipment: { right: weapon } }, new Vector3(), 0, 0, true);
  for (let i = 0; i < 60; i++) sim.tick();
  const it = f.hands.R!;
  const hand = f.rag.seg.handR.cache;
  const parts: string[] = [];
  for (const [x, y, dur] of STICK) {
    const hand0 = hand.pos.clone();
    const dir0 = new Vector3(0, 1, 0).applyQuaternion(it.cache.rot);
    const t0 = sim.time;
    let tHand = -1, tHalf = -1, maxTip = 0;
    const win: number[] = [];
    for (let i = 0; i < Math.round(dur * 60); i++) {
      f.intent.aimActive = true;
      f.intent.aimX = x;
      f.intent.aimY = y;
      sim.tick();
      // пик скорости конца по скользящему среднему за 3 тика (без одиночных выбросов решателя)
      win.push(it.tipSpeed);
      if (win.length > 3) win.shift();
      if (win.length === 3) maxTip = Math.max(maxTip, (win[0] + win[1] + win[2]) / 3);
      if (tHand < 0 && hand.pos.distanceTo(hand0) >= 0.03) tHand = sim.time - t0;
      const d = new Vector3(0, 1, 0).applyQuaternion(it.cache.rot);
      if (tHalf < 0 && Math.acos(Math.max(-1, Math.min(1, d.dot(dir0)))) >= Math.PI / 4) tHalf = sim.time - t0;
    }
    if (Math.abs(x) + Math.abs(y) > 0.5) parts.push(`(${x},${y}) кисть ${(tHand * 1000).toFixed(0)} мс, 45° ${(tHalf * 1000).toFixed(0)} мс, пик ${maxTip.toFixed(1)} м/с`);
  }
  console.log(`${weapon} стик: ${parts.join('; ')}`);
  sim.dispose();
}
