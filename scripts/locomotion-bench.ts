// Fixed 60 Hz. Also runnable on PR #20, where step events had no foot ID.
import { Vector3 } from 'three';
import { ready, newSim, heroSpec, run, setMove, release } from '../tests/helpers';
import { SEG_IDS } from '../src/sim/body/skeleton';

await ready();
if (process.argv.includes('--perf')) {
  // Eight laps per batch. Only sim.tick and movement input are timed.
  const timings: number[] = [];
  for (let batch = 0; batch < 6; batch++) {
    const sim = newSim(7);
    const f = sim.addFighter(heroSpec(), new Vector3(), 0, 0, true);
    f.followNearest = f.intent.swordStick = true;
    run(sim, 2);
    const n = 8 * 240,
      start = performance.now();
    for (let i = 0; i < n; i++) {
      const a = (i * Math.PI) / 120;
      setMove(f, Math.sin(a), Math.cos(a), 0.58);
      sim.tick();
    }
    const ms = (performance.now() - start) / n;
    if (batch) timings.push(ms);
    console.log(batch, ms.toFixed(5), 'ms/tick', f.motor.fallCount, 'falls');
    sim.dispose();
  }
  console.log('median', timings.sort((a, b) => a - b)[2].toFixed(5));
  process.exit(0);
}
for (const mag of [0.25, 0.45, 0.75, 1]) {
  const sim = newSim(7);
  const f = sim.addFighter(heroSpec(), new Vector3(), 0, 0, true);
  f.followNearest = f.intent.swordStick = true;
  const m = f.motor;
  run(sim, 2);
  const foot = () => ({ loaded: false, contact: false, pending: -1, takeoff: 0, last: new Vector3(), swing: false });
  const data = { L: foot(), R: foot() };
  let slip = 0,
    contacts = 0,
    maxCOM = 0,
    steps = 0,
    early = 0,
    delay = 0,
    latency = 0,
    brake = 0,
    stop = 0,
    len = 0,
    dur = 0,
    strides = 0;
  let previous = 0,
    distance = 0,
    intervals = 0,
    elapsed = 0,
    late = 0,
    missedLoad = 0,
    afterLoad = 0;
  const last = new Vector3();
  const start = f.pelvisPos().z;
  setMove(f, 0, 1, mag);
  for (let tick = 1; tick <= 210; tick++) {
    if (tick === 91) {
      release(f);
      stop = f.pelvisPos().z;
    }
    sim.tick();
    const p = f.pelvisPos();
    if (!latency && m.pelvis.lin.z > 0.08) latency = tick;
    if (tick > 90) brake = Math.max(brake, p.z - stop);
    const com = new Vector3();
    let mass = 0;
    for (const id of SEG_IDS) {
      const s = f.rag.seg[id];
      if (s.attached) {
        com.addScaledVector(s.cache.com, s.cache.mass);
        mass += s.cache.mass;
      }
    }
    com.multiplyScalar(1 / mass);
    maxCOM = Math.max(maxCOM, Math.hypot(com.x - p.x, com.z - p.z));
    for (const e of sim.events)
      if (e.type === 'step') {
        const side = e.side ?? (m.feet.L.plant.distanceTo(e.pos) < m.feet.R.plant.distanceTo(e.pos) ? 'L' : 'R');
        data[side].pending = tick;
        steps++;
        if (!m.footContact(side)) early++;
        if (data[side].loaded) afterLoad++;
        const seg = f.rag.seg[side === 'L' ? 'footL' : 'footR'];
        let loaded = false;
        sim.pw.world.contactPair(sim.pw.groundCollider, seg.collider, (manifold) => {
          if (manifold.numSolverContacts()) loaded = true;
        });
        if (!loaded) missedLoad++;
        else if (data[side].contact) late++;
        if (tick <= 90) {
          if (previous) {
            intervals++;
            distance += Math.abs(e.pos.z - last.z);
            elapsed += tick - previous;
          }
          previous = tick;
          last.copy(e.pos);
        }
      }
    for (const side of ['L', 'R'] as const) {
      const ft = m.feet[side],
        s = data[side],
        seg = f.rag.seg[side === 'L' ? 'footL' : 'footR'],
        b = seg.cache;
      const contact = m.footContact(side);
      if (s.pending >= 0 && contact) {
        delay = Math.max(delay, tick - s.pending);
        s.pending = -1;
      }
      if (contact && !s.contact && s.takeoff && tick <= 90) {
        len += Math.hypot(s.last.x - b.pos.x, s.last.z - b.pos.z);
        dur += tick - s.takeoff;
        strides++;
      }
      if (!contact && s.contact) {
        s.last.copy(b.prevPos);
        s.takeoff = tick;
      }
      // Tangential travel of the same material point, excluding heel/toe rolling.
      if (tick <= 90 && contact && s.contact && !ft.swing && !s.swing) {
        sim.pw.world.contactPair(sim.pw.groundCollider, seg.collider, (manifold) => {
          if (!manifold.numSolverContacts()) return;
          const point = new Vector3().copy(manifold.solverContactPoint(0));
          const old = point
            .clone()
            .sub(b.pos)
            .applyQuaternion(b.rot.clone().invert())
            .applyQuaternion(b.prevRot)
            .add(b.prevPos);
          slip += Math.hypot(point.x - old.x, point.z - old.z);
          contacts++;
        });
      }
      s.loaded = false;
      if (contact)
        sim.pw.world.contactPair(sim.pw.groundCollider, seg.collider, (manifold) => {
          if (manifold.numSolverContacts()) s.loaded = true;
        });
      s.contact = contact;
      s.swing = ft.swing;
    }
  }
  console.log(
    JSON.stringify(
      {
        mag,
        metres: stop - start,
        slipCm: 100 * slip,
        contacts,
        mmTick: (1000 * slip) / contacts,
        early,
        late,
        missedLoad,
        afterLoad,
        steps,
        stepCm: (100 * distance) / intervals,
        stepMs: ((1000 / 60) * elapsed) / intervals,
        delay,
        latency,
        brakeCm: 100 * brake,
        comCm: 100 * maxCOM,
        strides,
        cm: (100 * len) / strides,
        ms: ((1000 / 60) * dur) / strides,
        falls: m.fallCount,
      },
      (_, v) => (typeof v === 'number' ? +v.toFixed(3) : v),
    ),
  );
  sim.dispose();
}
for (const [x, z] of [
  [42, 0],
  [-42, 0],
  [0, 42],
  [0, -42],
]) {
  const sim = newSim(7),
    f = sim.addFighter(heroSpec(), new Vector3(), 0, 0, true);
  f.followNearest = f.intent.swordStick = true;
  run(sim, 2);
  f.motor.setMode('fallen');
  f.rag.seg.chest.cache.body.applyImpulse({ x, y: 0, z }, true);
  for (let i = 0; i < 720 && f.motor.mode !== 'stand'; i++) sim.tick();
  console.log(x, z, f.motor.mode, (sim.time - 2).toFixed(3));
  sim.dispose();
}
