// Feed only player commands to the real 60 Hz simulation. No forced damage or status.
import { writeFileSync } from 'node:fs';
import { initPhysics } from '../src/sim/physics';
import { planRound, seriesCode } from '../src/sim/encounter/Endless';
import { Encounter } from '../src/sim/encounter/Encounter';
import { Simulation } from '../src/sim/Simulation';
import { frameToIntent, type IntentFrame } from '../src/sim/fighter/Intent';
import { DT } from '../src/sim/constants';

await initPhysics();
const seed = Number(process.env.SEED ?? 2026);
const { setup } = planRound(seed, 1);
const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5, surface: 'sand' }, seed: setup.seed });
const enc = new Encounter(sim, setup);
enc.start();
const h = enc.hero;
h.followNearest = true;
const frames: IntentFrame[] = [],
  waves: number[] = [];
const sweep = Number(process.env.SWEEP ?? 9);
const distance = Number(process.env.DISTANCE ?? 1.43);
try {
  for (let t = 0; t < 60 * 90 && !enc.outcome; t++) {
    const foe = enc.enemies.filter((f) => f.status === 'active').sort((a, b) => a.distTo(h) - b.distTo(h))[0],
      p = h.pelvisPos();
    const target = foe?.pelvisPos() ?? p,
      dist = foe?.distTo(h) ?? 0;
    const f: IntentFrame = {
      x: target.x - p.x,
      z: target.z - p.z,
      m: dist > distance ? Math.min(1, (dist - distance) * 2 + 0.25) : 0,
      fs: 4,
    };
    if (!h.caps.weaponHand) {
      const item = sim.items
        .filter((i) => !i.held && i.profile.damage === 'cut')
        .sort((a, b) => a.cache.pos.distanceToSquared(p) - b.cache.pos.distanceToSquared(p))[0];
      if (item) {
        f.u = 1;
        f.x = item.cache.pos.x - p.x;
        f.z = item.cache.pos.z - p.z;
        f.m = Math.hypot(f.x, f.z) > 0.65 ? 1 : 0;
      }
    } else if (foe && dist < 3.6) {
      const height = target.y < 0.6 ? -0.72 : 0.26;
      f.ax = Math.sqrt(1 - height * height) * Math.sin((Math.PI * (t + 2)) / sweep);
      f.ay = height;
      f.q = 1;
    }
    frames.push(f);
    frameToIntent(f, h.intent);
    enc.preTick(DT);
    sim.tick();
    enc.postTick(DT);
    if (enc.cleared > waves.length) waves.push(sim.tickCount);
  }
  console.log({
    code: seriesCode(seed),
    sweep,
    distance,
    result: enc.outcome ?? 'timeout',
    waves,
    ticks: frames.length,
  });
  if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify({ seed, waves, frames }));
} finally {
  sim.dispose();
}
