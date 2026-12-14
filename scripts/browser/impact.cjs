// Проверка сборки после npm run preview. Нужен Playwright с Chromium.
// BASE=http://localhost:4173 CHROMIUM=/usr/bin/chromium node scripts/browser/impact.cjs
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const base = process.env.BASE || 'http://localhost:4173';
const errors = [];

async function check(browser, fps, canvas) {
  const page = await browser.newPage({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });
  page.on('pageerror', e => errors.push(e.message));
  const mirror = fps === 30;
  await page.addInitScript(mirrorHud => {
    localStorage.setItem('inertsiya-klinka.save.v1', JSON.stringify({
      version: 1, unlocked: 10, settings: { sound: false, mirrorHud, quality: mirrorHud ? 'low' : 'high' },
    }));
    window.pointers = [];
    for (const t of ['pointerdown', 'pointerup', 'pointercancel']) {
      addEventListener(t, e => pointers.push([t, e.pointerId]), true);
    }
    window.vibes = [];
    Object.defineProperty(navigator, 'vibrate', { value: ms => vibes.push(ms) });
  }, mirror);
  async function load(query) {
    await page.goto(base + '/?' + query + '&capture=1');
    await page.waitForFunction(() => window.__app?.battle && !document.getElementById('loading'));
    const isWebGL = await page.evaluate(fps => {
      const app = window.__app, b = app.battle, renderer = app.renderer.renderer;
      const draw = renderer.render.bind(renderer);
      // Сохраняем обработку событий, сцену и камеру каждого шага. На GPU выводим конечный кадр.
      window.step = n => {
        renderer.render = (s, camera) => camera.updateMatrixWorld();
        for (let i = 0; i < n; i++) {
          if (i === n - 1) renderer.render = draw;
          app.stepFrame(1 / fps);
        }
      };
      window.bench = (kind, seg, target = b.enc.enemies[0]) => b.sim.queueBench(target, { kind, seg, anatomy: true });
      window.b = b;
      return !!renderer.getContext;
    }, fps);
    assert.equal(isWebGL, !canvas);
  }
  await load('training=swordsman&passive=1&perf=1');
  const cdp = await page.context().newCDPSession(page);
  const touch = async (type, pts, eventCount) => {
    await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([id, x, y]) => ({ id, x, y })) });
    await page.waitForFunction(n => pointers.length >= n, eventCount);
  };
  const x = mirror ? 196 : 648, foot = [5, mirror ? 795 : 49, 172], sword = [2, x, 240];
  await page.evaluate(f => step(f / 2), fps);
  await touch('touchStart', [sword], 1);
  await touch('touchStart', [sword, foot], 2);
  const during = await page.evaluate(([x, footX]) => {
    step(2);
    bench('sever', 'handL', b.hero);
    step(4);
    const c = b.lens.ctx;
    const clear = (x, y, w, h) => !c.getImageData(x, y, w, h).data.some(v => v);
    const rec = b.input.rec;
    return [
      b.clock.slow, rec.stick.active, rec.aim.active, !b.lens.canvas.hidden,
      clear(100, 70, 640, 250), clear(footX - 40, 132, 80, 80), clear(x - 40, 200, 80, 80),
      getComputedStyle(b.lens.canvas).pointerEvents, b.hero.status,
    ];
  }, [x, foot[1]]);
  assert.deepEqual(during, [true, true, true, true, true, true, true, 'none', 'active']);
  await touch('touchEnd', [foot], 3);
  assert(await page.evaluate(() => {
    step(4);
    return pointers[2][0] === 'pointerup' && pointers[2][1] === pointers[1][1] &&
      !b.input.rec.stick.active && b.input.rec.aim.active;
  }));
  await touch('touchEnd', [], 4);
  assert(await page.evaluate(fps => {
    step(1);
    const age = b.clock.age;
    b.setPaused(true);
    step(fps);
    if (b.clock.age !== age) return false;
    b.setPaused(false);
    step(fps * 3);
    return !b.clock.slow && b.lens.canvas.hidden && pointers[3][1] === pointers[0][1] &&
      !b.input.rec.aim.active && b.hero.arms.arcsStarted === 0;
  }, fps));
  const replay = await page.evaluate(fps => {
    b.restart();
    vibes.length = 0;
    // Подход и горизонтальная дуга свободного стика без команд стенда.
    b.replay = Array.from({ length: 240 }, (_, i) => ({
      fs: 4, x: 1, z: -0.18, m: i >= 15 && i < 43 ? 1 : 0,
      ...(i >= 20 ? { q: 1, ax: 0.94 * (1 - 2 * Math.max(0, Math.min(1, (i - 82) / 9))), ay: 0.27 } : {}),
    }));
    step(fps * 2);
    const r = b.renderer.rig;
    return [b.enc.outcome, b.enc.enemies[0].headOutcome, b.clock.slow, vibes, Math.round(b.sim.time * 60),
      r.camera.position.distanceTo(r.inputPosition) > 1];
  }, fps);
  assert.deepEqual(replay.slice(0, 4), ['victory', 'neck', true, [78]]);
  assert.equal(replay[5], true);
  assert(await page.evaluate(f => {
    step(f * 2);
    return b.enc.outcomeReady && !b.clock.slow;
  }, fps));

  await load('mission=10');
  assert(await page.evaluate(f => {
    step(3);
    const old = b.enc.enemies[0].id;
    bench('deep', 'chest');
    step(4);
    if (b.clock.slow) return false;
    bench('crown', 'head');
    step(5);
    if (!b.clock.slow) return false;
    step(f * 2);
    return b.enc.waveIndex === 1 && !b.renderer.fighterView(old) && !b.focus &&
      b.hero.focus?.status === 'active' && !b.clock.slow;
  }, fps));
  await page.close();
  console.log({ fps, canvas, replay });
  return replay;
}

(async () => {
  const runs = [];
  for (const canvas of [false, true]) {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined,
      args: canvas ? ['--disable-webgl'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
    try { runs.push(await check(browser, canvas ? 30 : 60, canvas)); }
    finally { await browser.close(); }
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(runs[0], runs[1]);
})();
