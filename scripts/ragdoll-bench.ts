/** Reproducible 60 Hz simulation probe. No render frames, no time scaling. */
import { ready, newSim, heroSpec, spec } from '../tests/helpers';
import { Encounter } from '../src/sim/encounter/Encounter';
import { DT } from '../src/sim/constants';
import { SEG_IDS } from '../src/sim/body/skeleton';
import type { Fighter } from '../src/sim/fighter/Fighter';

await ready();
function scene(solo = false) {
  const sim = newSim(7);
  const enc = new Encounter(sim, {
    hero: heroSpec(), waves: [{ enemies: solo ? [] : [spec('swordsman', 0, { right: 'long_sword' })] }],
    maxAttackers: 1, seed: 7, passiveEnemies: true, practice: solo,
  });
  enc.start();
  enc.hero.followNearest = enc.hero.intent.swordStick = true;
  function tick() { enc.preTick(DT); sim.tick(); enc.postTick(DT); }
  for (let i = 0; i < 120; i++) tick();
  return { sim, enc, tick };
}

function track(f: Fighter) {
  const start = f.pelvisPos().clone(), last = start.clone();
  let end = 0, max = 0, path = 0, steps = 0, both = 0, n = 0, idle = 0;
  return () => {
    const p = f.pelvisPos();
    n++;
    end = Math.hypot(p.x - start.x, p.z - start.z) * 100;
    max = Math.max(end, max);
    path += Math.hypot(p.x - last.x, p.z - last.z) * 100;
    last.copy(p);
    for (const e of f.sim.events) if (e.type === 'step' && e.fighter === f.id) steps++;
    if (f.motor.footContact('L') && f.motor.footContact('R')) both++;
    if (f.motor.idle?.active) idle++;
    return { end, max, path, steps, both: both / n, idle: idle / n, sleeping: SEG_IDS.filter(id => f.rag.seg[id].cache.body.isSleeping()).length };
  };
}
const report = (name: string, value: unknown) => console.log(name, JSON.stringify(value, (_, v) => typeof v === 'number' ? +v.toFixed(4) : v));
for (const name of ['solo', 'duel', 'result']) {
  const { sim, enc, tick } = scene(name === 'solo');
  if (name === 'result') {
    sim.queueBench(enc.enemies[0], { kind: 'sever', seg: 'head', anatomy: true });
    for (let i = 0; !enc.outcomeReady && i < 300; i++) tick();
    if (!enc.outcomeReady) throw Error('missing outcome');
  }
  const tracks = sim.fighters.map(track);
  const t = performance.now();
  for (let i = 1; i <= (name === 'result' ? 1800 : 3600); i++) {
    tick();
    const samples = tracks.map(read => read());
    if ([600, 1800, 3600].includes(i)) report(name + i / 60, { samples, msPerTick: (performance.now() - t) / i });
  }
  sim.dispose();
}
// Optional, so the same probe also runs on the PR #19 tree without JointLimits.
const profiles = process.argv.includes('--limits') ? await import('../src/sim/body/JointLimits') : null;
const measure = profiles && new profiles.JointAngles();
for (const [x, z] of [[42, 0], [-42, 0], [0, 42], [0, -42]]) {
  const { sim, enc, tick } = scene(true);
  const f = enc.hero;
  f.motor.noGetup = true;
  f.motor.setMode('fallen');
  f.rag.seg.chest.cache.body.applyImpulse({ x, y: 0, z }, true);
  const peak: Record<string, number> = {};
  let deviation = 0, residual = 0, lastSecond = 0, jump = 0;
  let joint: string = '', frame = 0;
  for (let i = 0; i < 300; i++) {
    tick();
    for (const id of SEG_IDS) {
      const s = f.rag.seg[id];
      if (id === 'pelvis' || !s.def.parent) continue;
      if (profiles && measure) {
        const over = measure.measure(profiles.JOINTS[id], f.rag.seg[s.def.parent].cache.rot, s.cache.rot).excess * 180 / Math.PI;
        if (over > deviation) { deviation = over; joint = id; frame = i + 1; }
        if (i === 299) residual = Math.max(residual, over);
        if (i >= 240) lastSecond = Math.max(lastSecond, over);
        jump = Math.max(jump, s.cache.prevRot.angleTo(s.cache.rot) * 180 / Math.PI);
      }
      const a = s.cache.rot.angleTo(f.rag.seg[s.def.parent].cache.rot) * 180 / Math.PI;
      const key = id.replace(/[LR]$/, '');
      peak[key] = Math.max(peak[key] || 0, a);
    }
  }
  report('fall' + x + '/' + z, peak);
  if (profiles) report('limits' + x + '/' + z, { joint, frame, deviation, lastSecond, residual, jump });
  sim.dispose();
}
