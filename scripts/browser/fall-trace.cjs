// Browser-side instrumentation only. Keep the same fighter even when the focus changes.
function fallTrace(b, fighter, view, hz, extended) {
  const { JOINTS, JointAngles } = Probe;
  const sim = b.sim, seg = fighter.rag.seg, ids = Object.keys(JOINTS);
  const a = new JointAngles(), deg = 180 / Math.PI;
  const round = (x) => Math.round(x * 1e5) / 1e5;
  const data = {
    fighter: fighter.id, hz, ticks: [], frames: [], events: [], cost: [],
    fields: ['swingDeg', 'radiusDeg', 'twistDeg', 'excessDeg', 'relativeRadSec', 'muscle', 'stopActive', 'stopAge'],
    poseFields: ['interpolatedExcessDeg', 'visibleExcessDeg'],
  };
  const display = (c, alpha) => c.prevRot.clone().slerp(c.rot, alpha);
  function frame(n, alpha) {
    const row = { n, alpha, slow: b.clock.slow, pose: {} };
    for (const id of ids) {
      const s = seg[id];
      if (!s.joint) continue;
      const p = s.pieceParent ?? seg[s.def.parent].cache;
      const parent = s.pieceParent
        ? view.pieceViews.find((x) => x.piece.cache === p).group
        : view.segs.get(s.def.parent).group;
      row.pose[id] = [
        round(a.measure(JOINTS[id], display(p, alpha), display(s.cache, alpha)).excess * deg),
        round(a.measure(JOINTS[id], parent.quaternion, view.segs.get(id).group.quaternion).excess * deg),
      ];
    }
    data.frames.push(row);
    if (b.enc.outcomeReady && !data.ready) {
      data.ready = n;
      data.readyFrame = data.frames.length;
    }
  }
  function tick(ms) {
    const n = sim.tickCount;
    const r = {
      n, frame: data.frames.length + 1, mode: fighter.motor.mode, status: fighter.status,
      over: fighter.combatOver, relaxed: round(fighter.relaxedFor), forecast: fighter.rag.tuning.predictFall,
      sleeping: seg.pelvis.cache.body.isSleeping(), pelvis: seg.pelvis.cache.pos.toArray().map(round),
      extra: seg.pelvis.cache.body.additionalSolverIterations(),
      hero: b.hero.pelvisPos().toArray().map(round), joints: {}, contacts: {}, asleep: 0,
    };
    data.cost.push(ms);
    for (const [id, s] of Object.entries(seg)) {
      if (s.cache.body.isSleeping()) r.asleep++;
      if (s.attached) {
        r.spin = Math.max(r.spin ?? 0, round(s.cache.ang.length()));
        r.speed = Math.max(r.speed ?? 0, round(s.cache.lin.length()));
      }
      if (s.joint) {
        const p = s.pieceParent ?? seg[s.def.parent].cache;
        a.measure(JOINTS[id], p.rot, s.cache.rot);
        r.joints[id] = [a.swing * deg, a.radius * deg, a.twist * deg, a.excess * deg,
          s.cache.ang.clone().sub(p.ang).length(), s.muscleScale, +s.stop.active, s.stop.duration].map(round);
      }
      sim.pw.world.contactPair(sim.pw.groundCollider, s.collider, (m) => {
        if (!m.numContacts() && !m.numSolverContacts()) return;
        const patch = r.contacts[id] ??= { impulse: 0, points: [] };
        for (let i = 0; i < m.numContacts(); i++) patch.impulse += m.contactImpulse(i);
        for (let i = 0; i < m.numSolverContacts(); i++) {
          const p = m.solverContactPoint(i);
          if (p) patch.points.push([p.x, p.y, p.z].map(round));
        }
      });
    }
    if (n >= 90 && n <= 100) {
      const state = (c) => [...c.pos, ...c.rot, ...c.lin, ...c.ang];
      r.entry = Object.fromEntries(Object.entries(seg).map(([id,s]) => [id, state(s.cache)]));
      r.weapons = sim.items.map((it) => [it.id, it.tipSpeed, ...state(it.cache)]);
    }
    for (const e of sim.events) {
      data.events.push([n, e.type, e.fighter, e.seg, e.cut, e.dir?.toArray?.(), e.pass?.toArray(), e.intensity, e.pos?.toArray()]);
    }
    data.ticks.push(r);
  }
  function finish(alpha) {
    if (extended && b.enc.outcome === 'victory') {
      const advance = () => {
        window.__app.stepFrame(1 / hz);
        frame(sim.tickCount, alpha());
      };
      for (let i = 0; i < 5 * hz && !data.ready; i++) advance();
      if (!data.ready) throw Error('missing result');
      for (let i = 0; i < 30 * hz; i++) advance();
    }
    const rows = data.ticks;
    let first = null, stable = null, wakes = 0;
    for (const r of rows) {
      if (r.sleeping) {
        first ??= r.n;
        stable ??= r.n;
      } else if (stable) {
        wakes++;
        stable = null;
      }
    }
    data.sleep = { first, stable, wakes };
    data.steps = data.events.filter(([n, type, id]) => n > data.ready && type === 'step' && id === b.hero.id).length;
    data.out = rows.find((row) => row.status !== 'active')?.n;
    data.postEvents = data.events.filter(([n]) => n > data.ready).length;
    data.attachedAwake = Object.values(seg).filter((s) => s.attached && !s.cache.body.isSleeping()).length;
    data.minY = Math.min(...rows.map((r) => r.pelvis[1]));
    data.gotUp = rows.some((r) => r.mode === 'getup');
    data.summary = {};
    for (const id of ids) {
      let peak = 0, at = null, run = 0, longest = 0, end = null, screen = null, later = 0;
      for (const row of rows) {
        const excess = row.joints[id]?.[3];
        if (excess > peak) { peak = excess; at = row.n; }
        run = excess > 10 ? run + 1 : 0;
        if (run > longest) { longest = run; end = row.n; }
        if (row.n === data.ready) screen = excess ?? null;
        if (row.n >= data.ready && excess > later) later = excess;
      }
      data.summary[id] = { peak, at, longest, end, ms: longest * 1000 / 60, screen, later };
    }
    // Serialize once instead of transferring hundreds of thousands of CDP objects.
    window.traceJSON = JSON.stringify(data);
    return { sleep: data.sleep, ready: data.ready, out: data.out, readyFrame: data.readyFrame,
      attachedAwake: data.attachedAwake, postEvents: data.postEvents, minY: data.minY, gotUp: data.gotUp, steps: data.steps, summary: data.summary,
      frames: data.frames.length, ticks: rows.length, mode: fighter.motor.mode };
  }
  return { frame, tick, finish };
}
module.exports = fallTrace;
