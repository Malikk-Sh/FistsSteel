import { Vector3 } from 'three';
import { TwoThumb } from '../src/input/TwoThumb';
import { wrapAngle } from '../src/sim/math';
import { heroSpec, newSim, run } from '../tests/helpers';

const deg = 180 / Math.PI;
export const modes = ['free', 'hold', 'noise', 'low', 'high', 'sweep', 'reverse', 'combo'] as const;

type Mode = typeof modes[number];
export function heldRun(mode: Mode, hz: number, hand: 'left' | 'right', dir: number, count = 24, walk = 36) {
  const traces = [];
  const sim = newSim(7);
  const f = sim.addFighter(heroSpec('long_sword', hand), new Vector3(), 0, 0, true);
  const blade = f.hands[f.caps.weaponHand!]!;
  const pad = new TwoThumb();
  pad.rightMode = 'analog';
  pad.setViewport(848, 392);
  const i = f.intent;
  i.swordStick = true;
  run(sim, 0.8);
  let time = 0;
  const point = (x: number, y: number) => ({ id: 2, t: time, x: pad.fixedAimX + x, y: pad.fixedAimY + y });
  const tick = () => {
    const a = pad.consumeAim(time), s = pad.stick;
    i.active = s.active;
    i.mag = s.mag;
    if (s.mag > 0) i.dir.set(s.dx, 0, s.dy).normalize();
    i.aimActive = a.active;
    i.aimSeq = a.seq;
    i.aimX = pad.aim.dx * pad.aim.mag;
    i.aimY = -pad.aim.dy * pad.aim.mag;
    i.aimDX = a.dx / pad.height;
    i.aimDY = -a.dy / pad.height;
    i.aimSpeed = a.speed / pad.height;
    i.aimSpan = a.span;
    sim.tick();
    time += 1000 / 60;
  };
  pad.down({ id: 1, x: 120, y: 240, t: time });
  const upright = mode === 'high' || mode === 'low';
  let x = upright ? 0 : -dir * 54, y = mode === 'high' ? -54 : mode === 'low' ? 54 : 0;
  if (mode !== 'free') pad.down(point(x, y));
  const seq = pad.track.seq;
  for (let n = 0; n < 36; n++) tick();
  const path = [1, 2, 3, 0, 2, 0, 3, 1];
  for (let j = 0; j < count; j++) {
    const yaw = path[(mode === 'reverse' ? Math.floor(j / 2) : j) % path.length] * dir * Math.PI / 2;
    const side = dir * (j % 2 ? -1 : 1);
    const tx = mode === 'free' || upright ? 0 : mode === 'noise' || mode === 'hold' ? -dir * 54 :
      mode === 'combo' ? [54 * dir, 0, 0, -54 * dir][j % 4] : side * 54;
    const ty = upright ? y : mode === 'combo' ? [0, -54, 54, 0][j % 4] : 0;
    const arcs = f.arms.arcsStarted;
    const steps = mode === 'reverse' ? 16 : 32;
    const before = f.pelvisPos().clone();
    let turn = steps + 1;
    for (let n = 1; n <= steps; n++) {
      // Меняем курс слева одновременно с ходом справа. В непрерывной серии нет пауз.
      if (n === 1 && (mode !== 'reverse' || j % 2 === 0)) {
        pad.move({ id: 1, x: 120 + walk * Math.sin(yaw), y: 240 + walk * Math.cos(yaw), t: time });
      }
      if (n % (60 / hz) === 0 && mode !== 'free') {
        const u = Math.min(1, n / 16);
        const jitter = mode === 'noise' ? (n % 4 < 2 ? 1.5 : -1.5) : 0;
        pad.move(point(x + u * (tx - x) + jitter, y + u * (ty - y) - jitter));
      }
      tick();
      if (turn > steps && Math.abs(wrapAngle(f.motor.heading - yaw)) * deg < 5) turn = n;
    }
    x = tx;
    y = ty;
    if (seq !== pad.track.seq || (mode !== 'free' && !pad.aim.active)) throw Error('касание потеряно');
    const v = blade.tip.clone().sub(f.pelvisPos()), angle = f.motor.heading;
    const lateral = v.z * Math.sin(angle) - v.x * Math.cos(angle);
    const signedReach = lateral * Math.sign(x);
    const aligned = x ? signedReach > 0.35 : y < 0 ? blade.tip.y > 2.2 : blade.tip.y < 0.55;
    const counted = mode !== 'reverse' || j % 2 === 0;
    const along = f.pelvisPos().clone().sub(before).dot(i.dir);
    traces.push({ arcs: f.arms.arcsStarted - arcs, aligned, turn, counted, along, signedReach, fall: f.motor.fallCount });
  }
  sim.dispose();
  return traces;
}
