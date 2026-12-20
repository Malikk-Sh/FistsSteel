// Run from the repository root with Playwright, Chromium and a built dist.
// DIST may point to a clean worktree. No modifications to the game under test.
const { chromium } = require('playwright');
const { buildSync } = require('esbuild');
const fs = require('node:fs'),
  path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(process.env.DIST || 'dist');
const lib = buildSync({
  entryPoints: ['src/sim/body/JointLimits.ts'],
  bundle: true,
  format: 'iife',
  globalName: 'Probe',
  write: false,
}).outputFiles[0].text;
const fast =
  process.env.FAST &&
  buildSync({
    entryPoints: ['src/main.ts'],
    bundle: true,
    loader: { '.css': 'empty' },
    define: { 'import.meta.env.BASE_URL': '"./"' },
    target: 'es2022',
    write: false,
  }).outputFiles[0].text;

function experiment({ name, hz = 60, low = false, other = false, draw = 0, impulse, trace, extended }) {
  const app = window.__app,
    b = app.battle,
    sim = b.sim,
    f = other ? b.enc.enemies[0] : b.hero;
  const view = b.renderer.fighterView(f.id),
    rr = b.renderer.renderer;
  const log = trace && window.fallTrace(b, f, view, hz, extended);
  const { JOINTS, JointAngles } = Probe,
    angles = new JointAngles();
  const frames = [],
    physics = [],
    events = [],
    samples = [];
  const D = 180 / Math.PI,
    measure = (id, p, c) => angles.measure(JOINTS[id], p, c).excess * D;
  const seg = f.rag.seg,
    group = (id) => view.segs.get(id).group;
  const q = (id, a) => seg[id].cache.prevRot.clone().slerp(seg[id].cache.rot, a);
  const pt = (c, a) => c.prevPos.clone().lerp(c.pos, a);
  const v = (id) => {
    const s = seg[id];
    const parent = s.pieceParent
      ? view.pieceViews.find((x) => x.piece.cache === s.pieceParent).group
      : group(s.def.parent);
    return measure(id, parent.quaternion, group(id).quaternion);
  };
  const hand = f.caps.weaponHand !== 'L' ? 'handL' : 'handR',
    fore = seg[hand].def.parent;
  const sides = ['L', 'R'],
    ids = ['handL', 'handR', 'footL', 'footR', 'head', 'foreArmL', 'foreArmR', 'shinL', 'shinR'];
  let alpha,
    stages = [],
    lastQ,
    stopped,
    slip = 0,
    brake = 0,
    hash = 2166136261,
    simMs = 0;
  const numbers = new Float64Array(1),
    bits = new Uint32Array(numbers.buffer);
  function add(x) {
    numbers[0] = x;
    hash = Math.imul(Math.imul(hash ^ bits[0], 16777619) ^ bits[1], 16777619);
  }
  let renderMs = 0,
    measuring = false;
  const timedFrames = [];
  if (draw) {
    const render = rr.render.bind(rr);
    rr.render = (...args) => {
      if (!measuring) return args[1].updateMatrixWorld();
      const t = performance.now();
      render(...args);
      // Wait for this frame on both software renderers. Only in the timing run.
      if (rr.getContext) {
        const gl = rr.getContext();
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      } else rr.domElement.getContext('2d').getImageData(0, 0, 1, 1);
      renderMs += performance.now() - t;
    };
  }
  if (!draw) rr.render = (_s, c) => c.updateMatrixWorld();
  if (low) {
    app.save.data.settings.quality = 'low';
    app.applySettings();
  }
  const fall = !b.movement && name !== 'B';
  if (fall) {
    if (name === 'disarmed') sim.combat.forceDisarm(f, f.caps.weaponHand);
    f.motor.noGetup = name === 'A' || name === 'control';
    f.motor.setMode('fallen');
    const [x, z] = { '-X': [-impulse, 0], '+Z': [0, impulse], '-Z': [0, -impulse] }[name] || [impulse, 0];
    seg.chest.cache.body.applyImpulse({ x, y: 0, z }, true);
  } else if (!b.movement)
    b.replay = Array.from({ length: 240 }, (_, i) => ({
      fs: 4,
      x: 1,
      z: -0.18,
      m: i >= 15 && i < 43 ? 1 : 0,
      ...(i >= 20 ? { q: 1, ax: 0.94 * (1 - 2 * Math.max(0, Math.min(1, (i - 82) / 9))), ay: 0.27 } : {}),
    }));
  const sync = view.sync;
  view.sync = function (a, dt) {
    alpha = a;
    stages = [];
    return sync.call(this, a, dt);
  };
  for (const [object, method] of [
    [view, 'react'],
    [view.idleMotion, 'update'],
    [view, 'syncGrip'],
    [view, 'partialBridge'],
  ]) {
    const original = object[method];
    object[method] = function (...args) {
      if (method === 'react') stages.push(v(hand));
      if (method !== 'react' || name !== 'control') original.apply(this, args);
      stages.push(v(hand));
    };
  }
  const tick = sim.tick;
  sim.tick = function (...args) {
    const t = performance.now();
    tick.apply(sim, args);
    const elapsed = performance.now() - t;
    simMs += elapsed;
    if (log) log.tick(elapsed);
    if (pastWindow) return;
    const n = sim.tickCount;
    const record = { n, mode: f.motor.mode, ang: {}, foot: [], gait: f.motor.gait };
    for (const id of ids) {
      const s = seg[id],
        a = s.cache.rot,
        p = (s.pieceParent ?? seg[s.def.parent].cache).rot;
      // A detached head no longer has a neck constraint.
      record.ang[id] = s.joint ? measure(id, p, a) : null;
      if (JOINTS[id].axis === 'X') {
        const rel = p.clone().invert().multiply(a);
        record.ang[id + 'Axis'] = 2 * D * Math.asin(Math.min(1, Math.hypot(rel.y, rel.z)));
      }
    }
    for (const side of sides) {
      const ft = f.motor.feet[side],
        s = seg['foot' + side],
        c = s.cache,
        shin = seg['shin' + side].cache;
      const a = angles.measure(JOINTS[s.def.id], shin.rot, c.rot);
      const state = [
        ft.phase,
        +ft.grounded,
        ft.t,
        ft.load,
        ft.roll,
        ft.slip,
        a.swing * D,
        a.radius * D,
        a.twist * D,
        c.ang.clone().sub(shin.ang).length(),
        f.motor.heading,
        ft.yaw,
        angles.read(JOINTS[s.def.id], s.relTarget).swing * D,
        ...[seg.pelvis.cache, shin, c].map(({ rot }) => {
          const axis = c.pos.clone().set(0, 0, 1).applyQuaternion(rot);
          return D * Math.atan2(axis.x, axis.z);
        }),
      ];
      record.foot.push(state);
      slip += ft.slip * 100;
    }
    const pelvis = f.pelvisPos();
    if (n === 43) stopped = pelvis.clone();
    if (stopped && n <= 80)
      brake = Math.max(brake, Math.hypot(pelvis.x - stopped.x, pelvis.z - stopped.z) * 100);
    for (const a of sim.fighters) {
      for (const s of Object.values(a.rag.seg)) for (const x of [...s.cache.pos, ...s.cache.rot]) add(x);
    }
    for (const o of sim.items) for (const x of [...o.cache.pos, ...o.cache.rot]) add(x);
    for (const e of sim.events)
      // A JSON reference stores absent array fields as null.
      events.push([
        n, e.type, e.by ?? null, e.fighter ?? null, e.seg ?? null,
        e.cut ?? null, e.status ?? null, e.intensity ?? null, e.pos?.toArray?.() ?? null,
      ]);
    physics.push(record);
  };
  let gripStart, pastWindow = false;
  const begin = performance.now();
  const duration = b.movement ? 9 : name === 'disarmed' || name[0] === '+' || name[0] === '-' ? 6 : 3;
  for (let frame = 1; frame <= duration * hz; frame++) {
    measuring = !!draw && frame % draw === 0;
    const start = performance.now(),
      oldRender = renderMs,
      oldSim = simMs;
    app.stepFrame(1 / hz);
    if (measuring)
      timedFrames.push({
        frame,
        total: performance.now() - start,
        render: renderMs - oldRender,
        sim: simMs - oldSim,
      });
    const n = sim.tickCount;
    const interpolated = measure(hand, q(fore, alpha), q(hand, alpha));
    const h = group(hand),
      before = pt(seg[hand].cache, alpha);
    const gap = h.position.distanceTo(before) * 100;
    const jump = lastQ ? lastQ.angleTo(h.quaternion) * D : 0;
    lastQ = h.quaternion.clone();
    angles.measure(JOINTS[hand], group(fore).quaternion, h.quaternion);
    const row = {
      frame,
      swing: angles.swing * D,
      radius: angles.radius * D,
      twist: angles.twist * D,
      n,
      alpha,
      fine: view.fine,
      stages,
      interpolated,
      gap,
      jump,
      y: h.position.y * 100,
      dy: (before.y - h.position.y) * 100,
      vis: {},
    };
    for (const id of ids) {
      row.vis[id] = seg[id].joint ? v(id) : null;
      if (JOINTS[id].axis === 'X') {
        const rel = group(seg[id].def.parent).quaternion.clone().invert().multiply(group(id).quaternion);
        row.vis[id + 'Axis'] = 2 * D * Math.asin(Math.min(1, Math.hypot(rel.y, rel.z)));
      }
    }
    const support = f.arms.supportHand(),
      item = f.hands[f.caps.weaponHand];
    if (support && item) {
      const c = item.cache,
        offset = before.clone().set(0, item.profile.supportGripY, 0);
      const socket = offset.applyQuaternion(c.prevRot.clone().slerp(c.rot, alpha)).add(pt(c, alpha));
      const palm = seg['hand' + support].cache,
        physical = pt(palm, alpha),
        visible = group('hand' + support).position;
      const shoulder = seg['upperArm' + support].anchorParent
        .clone()
        .applyQuaternion(q('chest', alpha))
        .add(pt(seg.chest.cache, alpha));
      gripStart ??= n;
      row.grip = {
        age: n - gripStart,
        blend: view.gripBlend,
        delta: 100 * visible.distanceTo(physical),
        physical: 100 * physical.distanceTo(socket),
        visible: 100 * visible.distanceTo(socket),
        reach: 100 * (shoulder.distanceTo(socket) - f.sk.armLen - f.sk.handOffset),
      };
      if (samples.at(-1)?.n !== n) samples.push(row);
    } else gripStart = undefined;
    if (log) log.frame(n, alpha);
    frames.push(row);
  }
  pastWindow = true;
  const ms = (performance.now() - begin) / frames.length;
  function stat(rows, fn, rate = hz) {
    if (!rows.length) return null;
    let run = 0,
      longest = 0,
      count = 0;
    const values = rows.map(fn);
    for (const value of values) {
      if (value > 10) {
        run++;
        count++;
      } else run = 0;
      longest = Math.max(longest, run);
    }
    const finite = values.filter(Number.isFinite);
    if (!finite.length) return null;
    const peak = Math.max(...finite),
      at = rows[values.indexOf(peak)];
    return {
      peak,
      tick: at.n,
      p95: finite.sort((a, b) => a - b)[Math.ceil(finite.length * 0.95) - 1],
      count,
      longest,
      ms: (1000 * longest) / rate,
    };
  }
  const grip = (rows) =>
    Object.fromEntries(
      ['delta', 'visible', 'physical', 'reach'].map((id) => [id, stat(rows, (r) => r.grip[id])]),
    );
  return {
    name,
    hz,
    low,
    other,
    hand,
    alpha,
    hash: hash >>> 0,
    events,
    outcome: b.enc.outcome,
    ticks: sim.tickCount,
    slip,
    brake,
    simMs: simMs / physics.length,
    timedFrames,
    renderMs: renderMs / Math.max(1, timedFrames.length),
    canvas: !rr.getContext,
    falls: f.motor.fallCount,
    ms,
    fine: frames.filter((x) => x.fine).length,
    physical: Object.fromEntries(
      Object.keys(physics[0].ang).map((id) => [id, stat(physics, (r) => r.ang[id], 60)]),
    ),
    visual: Object.fromEntries(Object.keys(frames[0].vis).map((id) => [id, stat(frames, (r) => r.vis[id])])),
    dy: stat(frames, (r) => r.dy),
    minY: Math.min(...frames.map((x) => x.y)),
    jump: stat(frames, (r) => r.jump),
    initial: grip(samples.filter((x) => x.n <= 20)),
    grip: grip(samples.filter((x) => x.n > 20)),
    // Exclude the settling period after *each* regrip, including after getup.
    settled: grip(samples.filter((x) => x.grip.age >= 20)),
    matched: grip(samples.filter((x) => x.n > 20 && x.n <= 92)),
    reversal: grip(samples.filter((x) => x.n > 82 && x.n <= 92)),
    contacts: samples.filter((x) => x.n > 20).length,
    frames,
    physics,
    long: log ? log.finish(() => alpha) : undefined,
  };
}
async function run() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
    args: process.env.GL ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--disable-webgl'],
  });
  const results = {};
  try {
    const page = await browser.newPage({
      viewport: { width: 844, height: 390 },
      isMobile: true,
      hasTouch: true,
    });
    page.on('pageerror', (e) => console.error(e.message.slice(0, 250)));
    await page.route('http://localhost:4421/**', (r) => {
      const url = new URL(r.request().url()),
        key = url.pathname.slice(1) || 'index.html';
      if (fast && key === 'index.html')
        return r.fulfill({
          contentType: 'text/html',
          body: '<div id="app"></div><script src="/fast.js"></script>',
        });
      if (fast && key === 'fast.js') return r.fulfill({ contentType: 'text/javascript', body: fast });
      return r.fulfill({ path: path.join(root, key) });
    });
    const extended = !!(process.env.LONG || process.env.CHECK_FALL);
    const trace = extended || !!process.env.TRACE;
    const cases = (process.env.CASES || (process.env.CHECK_FALL && 'B:right:60:high:ai,-Z:right') || 'A,control,B,B:left,+X,-X,+Z,-Z').split(',');
    for (const c of cases) {
      const [name, hand, hz, quality, actor, force] = c.split(':');
      const movement = ['turn', 'shove', 'wall', 'forward', 'stop', 'reverse', 'collision'].includes(name);
      const training = movement ? 'movement' : 'swordsman';
      await page.goto(
        'http://localhost:4421/?training=' + training + '&passive=1&capture=1&hero=' + (hand || 'right'),
      );
      await page.waitForFunction(() => window.__app?.battle, {}, { timeout: 8000 });
      if (movement) await page.getByLabel('Сценарий движения').selectOption(name);
      await page.addScriptTag({ content: lib });
      if (process.env.ABLATE) {
        // Test the identical hit with the new resistance disabled only in this page.
        await page.evaluate(() => {
          for (const fighter of window.__app.battle.sim.fighters) {
            fighter.rag.beginPassiveFall = () => {};
            fighter.rag.supportLanding = () => {};
          }
        });
      }
      if (trace) await page.addScriptTag({ content: 'window.fallTrace = ' + require('./fall-trace.cjs').toString() });
      const r = await page.evaluate(experiment, {
        name,
        hz: Number(hz) || 60,
        low: quality === 'low',
        other: actor === 'ai',
        draw: Number(process.env.DRAW) || 0,
        impulse: Number(force) || 42, trace, extended: extended && name === 'B',
      });
      assert.equal(r.canvas, !process.env.GL);
      const v = r.visual[r.hand],
        p = r.physical;
      console.log(
        c,
        r.hash,
        r.ticks,
        r.fine,
        'wrist',
        v.peak.toFixed(2),
        v.count,
        'feet',
        ...['footL', 'footR'].map((id) => p[id].peak.toFixed(2)),
        'slip/brake',
        r.slip.toFixed(2),
        r.brake.toFixed(2),
        'grip',
        r.contacts,
        r.grip.delta?.p95.toFixed(2),
        r.grip.visible?.peak.toFixed(2),
      );
      if (trace) {
        const data = JSON.parse(await page.evaluate(() => window.traceJSON));
        assert(data.ticks.every((row, i) => row.n === i + 1));
        console.log(c, 'trace', r.long.ticks, 'ready', r.long.ready, 'sleep', r.long.sleep.stable,
          ...['lumbar','thighL','footL','footR','upperArmR'].map(id => {
            const s = data.summary[id];
            return id + '=' + s.peak.toFixed(2) + '/' + s.longest;
          }));
        const file = (process.env.OUT || 'poses.json').replace(/\.json$/, '') + '-' + c.replaceAll(':', '_');
        fs.writeFileSync(file + '.trace.json', JSON.stringify(data));
      }
      if (!extended && process.env.REST && name === 'B' && r.outcome === 'victory') {
        // Keep the 180-frame metrics above independent of post-result observation.
        r.rest = await page.evaluate((hz) => {
          const app = window.__app, b = app.battle;
          for (let i = 0; i < hz * 5 && !b.enc.outcomeReady; i++) app.stepFrame(1 / hz);
          const hero = b.hero, sim = b.sim;
          const start = hero.pelvisPos().clone(), last = start.clone();
          const result = { start: sim.tickCount, ticks: 0, steps: 0, max: 0, end: 0, path: 0, asleep: false };
          const tick = sim.tick;
          sim.tick = function (...args) {
            tick.apply(this, args);
            const p = hero.pelvisPos();
            result.end = 100 * Math.hypot(p.x - start.x, p.z - start.z);
            result.max = Math.max(result.max, result.end);
            result.path += 100 * Math.hypot(p.x - last.x, p.z - last.z);
            last.copy(p);
            result.ticks++;
            result.steps += sim.events.filter((e) => e.type === 'step' && e.fighter === hero.id).length;
          };
          for (let i = 0; i < hz * 30; i++) app.stepFrame(1 / hz);
          result.asleep = b.enc.enemies[0].motor.pelvis.body.isSleeping();
          return result;
        }, r.hz);
        console.log(c, 'rest', r.rest);
        assert.equal(r.rest.ticks, 1800);
        assert.equal(r.rest.steps, 0);
        assert(r.rest.max <= 2 && r.rest.asleep);
      }
      results[c] = r;
    }
    fs.writeFileSync(process.env.OUT || 'poses.json', JSON.stringify(results));
    if (process.env.PHYSICS_REFERENCE) {
      // For a render-only change the replay must have the same physical history.
      const reference = JSON.parse(fs.readFileSync(process.env.PHYSICS_REFERENCE, 'utf8'));
      for (const [id, r] of Object.entries(results)) {
        for (const key of ['hash', 'events', 'outcome', 'ticks']) {
          assert.deepEqual(r[key], reference[id][key], id + ' ' + key);
        }
      }
    }
    if (process.env.CHECK_FALL) {
      const trials = Object.values(results);
      const duels = Object.entries(results).filter(([key, x]) => x.name === 'B' && x.other && key.split(':')[1] !== 'left');
      const active = trials.filter((x) => x.name === '-Z' && !x.other);
      assert(duels.length && active.length, 'need both the opponent in B and an active -Z fall');
      for (const [key, { long: r, ticks, hz, outcome }] of duels) {
        assert.equal(outcome, 'victory', key);
        assert.equal(r.out, 93);
        assert.equal(r.ready, 172);
        assert.equal(ticks, 138, 'the original three seconds must remain separate');
        assert.equal(r.ticks, r.ready + 1800);
        assert.equal(r.frames, r.readyFrame + 30 * hz);
        assert.equal(r.steps, 0);
        assert.equal(r.postEvents, 0);
        assert(r.sleep.stable && r.sleep.stable < r.ticks - 60 && !r.sleep.wakes);
        assert.equal(r.attachedAwake, 0);
        assert(r.minY > 0 && r.out < r.ready);
        for (const id of ['lumbar', 'thighL']) {
          const s = r.summary[id];
          assert(s.peak <= 15 && s.longest <= 6 && s.screen <= 5 && s.later <= 5, id);
        }
        for (const [id, s] of Object.entries(r.summary)) {
          assert(s.longest <= 6 && s.later <= 5, 'load transferred to ' + id);
        }
      }
      for (const { long: r } of active) {
        const s = r.summary.footL;
        assert(s.peak <= 20 && s.longest <= 6);
        assert(r.gotUp && r.mode === 'stand');
      }
    }
    if (process.env.CHECK) {
      const a = results.A,
        b = results.B;
      assert(a.visual.handL.peak <= 5 && a.dy.peak > 1 && a.frames[87].jump < 10);
      assert.equal(b.outcome, 'victory');
      assert(b.slip <= 63.48 * 1.05 && b.brake <= 45.66 * 1.05);
      const left = results['B:left'];
      if (left) {
        assert(left.physical.footL.peak <= 10 && left.physical.footR.peak <= 10);
        assert(left.grip.delta.p95 <= 7.74 * 0.75 && left.grip.visible.peak <= 2);
        assert(left.slip <= 45.82 * 1.05 && left.brake <= 42.44 * 1.05);
      }
      assert(b.physical.footL.peak <= 10 && b.physical.footR.peak <= 10);
      assert.equal(b.contacts, 72);
      const release = b.frames.find((row, i) => !row.grip && b.frames[i - 1]?.grip);
      assert(release && release.jump < 30, 'snap on releasing the second hand');
      assert(b.grip.delta.p95 <= 7.29 && b.grip.visible.peak <= 2);
    }
  } finally {
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
