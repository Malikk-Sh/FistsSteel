// Production build, real WebGL draws. Forced eliminations only measure transitions.
// BASE=http://localhost:4173 OUT=/tmp/arena.json node scripts/browser/endless-stress.cjs
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto((process.env.BASE || 'http://localhost:4173') + '/?capture&challenge=FS1-0000-1ZAB');
    await page.waitForFunction(() => window.__app);
    const tap = (name) => page.getByRole('button', { name, exact: true }).tap({ timeout: 15000 });
    await tap('Начать');
    const log = [];
    for (let n = 1; n <= 101; n++) {
      const row = await page.evaluate((n) => {
        const a = window.__app,
          b = a.battle,
          s = b.sim,
          r = a.renderer,
          rr = r.renderer,
          gl = rr.getContext();
        const pixel = new Uint8Array(4),
          times = [];
        const boundary = n % 5 === 1;
        let cold;
        // Flush GPU work on every measured frame. Keep the first render separate.
        for (let i = 0; i < (boundary ? 11 : 1); i++) {
          const before = performance.now();
          a.stepFrame(1 / 60);
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          const ms = +(performance.now() - before).toFixed(2);
          if (!i) cold = ms;
          else times.push(ms);
        }
        times.sort((a, b) => a - b);
        const world = s.pw.world;
        if (
          document.querySelectorAll('#hud').length !== 1 ||
          document.querySelectorAll('.lens').length !== 1 ||
          r.items.size !== s.items.length ||
          r.fighters.size !== s.fighters.length ||
          a.audio.actors.size !== s.fighters.length ||
          s.items.some((i) => i.removed || !i.body.isValid()) ||
          a.audio.stats.sources > a.audio.stats.limit
        )
          throw Error('Stale resources at ' + n);
        return {
          wave: b.cfg.offset + b.enc.waveIndex + 1,
          score: b.cfg.series.cleared,
          arena: b.cfg.arena,
          roster: s.fighters
            .map((f) => [f.spec.behavior, f.hands.L?.profile.kind || '-', f.hands.R?.profile.kind || '-'].join('/'))
            .join(' '),
          fighters: s.fighters.length,
          items: s.items.length,
          loose: s.items.filter((it) => !it.held).length,
          bodies: world.bodies.len(),
          colliders: world.colliders.len(),
          ...rr.info.memory,
          programs: rr.info.programs.length,
          calls: rr.info.render.calls,
          voices: a.audio.stats.sources,
          peak: a.audio.stats.peak,
          cold,
          p50: times[5],
          p95: times[9],
          samples: times,
        };
      }, n);
      log.push(row);
      assert.equal(row.wave, n);
      assert.equal(row.score, n - 1);
      assert.ok(row.loose <= 2);
      assert.ok(row.fighters <= 4);
      if (n % 5 === 1) console.log(JSON.stringify(row));
      if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify(log, null, 2));
      if (n === 101) break;
      const cleaned = await page.evaluate(() => {
        const a = window.__app,
          b = a.battle,
          rr = a.renderer.renderer;
        const draw = rr.render;
        // Skip only intermediate rasterisation during forced removal and the result delay.
        rr.render = (_, c) => c.updateMatrixWorld();
        try {
          for (const f of b.enc.enemies) f.leaveFight('out', 'stress', b.sim.time);
          a.stepFrame(1 / 60);
          if (b.enc.betweenWaves) {
            document.querySelector('#hud .skip').click();
            a.stepFrame(1 / 60);
            return a.battle === b && !b.enc.betweenWaves;
          }
          for (let j = 0; j < 90 && a.battle; j++) a.stepFrame(1 / 60);
          return (
            !a.battle &&
            b.sim.pw.disposed &&
            !a.audio.actors.size &&
            !a.renderer.fighters.size &&
            !a.renderer.items.size &&
            !document.querySelector('#hud,.lens') &&
            !a.input.rec.attackTouch &&
            a.input.rec.moveId === null
          );
        } finally {
          rr.render = draw;
        }
      });
      assert.ok(cleaned, 'world cleanup at ' + n);
      if (n % 5 === 0) await tap(n === 5 ? 'Короткий меч и щит' : 'Длинный меч');
    }
    assert.deepEqual(errors, []);
    const same = new Map();
    for (const row of log.filter((r) => r.wave % 5 === 1)) {
      const key = row.arena + ' ' + row.roster;
      const counts = [row.fighters, row.items, row.bodies, row.colliders, row.geometries, row.textures];
      if (same.has(key)) assert.deepEqual(counts, same.get(key), key);
      same.set(key, counts);
    }
    console.log(
      '100 transitions OK, maximum bodies and colliders',
      Math.max(...log.map((t) => t.bodies)),
      Math.max(...log.map((t) => t.colliders)),
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
