// BASE + optional CHROMIUM, SHOTS. Run on a production build, viewport 844×390.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const base = process.env.BASE || 'http://localhost:4173';
const out = process.env.SHOTS;
async function test(canvas) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
    args: canvas ? ['--disable-webgl'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const tap = (name) => page.getByRole('button', { name, exact: true }).tap({ timeout: 15000 });
    const shot = async (key) => out && page.screenshot({ path: out + '/' + (canvas ? 'canvas-' : '') + key + '.png' });
    await page.goto(base + '/?capture=1');
    await page.waitForFunction(() => window.__app && !document.getElementById('loading'));
    await tap('Тренировка');
    await shot('menu');
    await tap('Движение');
    const renderer = await page.evaluate(() => {
      const a = window.__app,
        rr = a.renderer.renderer,
        draw = rr.render.bind(rr);
      // Advance the identical scene/clock/inspector; only rasterise the last frame in a batch.
      window.go = (frames, hz = 60) => {
        rr.render = (_s, c) => c.updateMatrixWorld();
        for (let n = 0; n < frames; n++) {
          if (n === frames - 1) rr.render = draw;
          a.stepFrame(1 / hz);
        }
        rr.render = draw;
        return a.battle.sim.tickCount;
      };
      return !rr.getContext;
    });
    assert.equal(renderer, canvas);
    const step = (n, hz) => page.evaluate(([n, hz]) => go(n, hz), [n, hz]);
    const select = page.getByLabel('Сценарий движения');
    const keys = await select.locator('option').evaluateAll((nodes) => nodes.map((o) => o.value));
    assert.equal(keys.length, 16);
    assert.equal(await step(104), 104);
    await shot('side');
    await tap('Пауза');
    assert.equal(await step(5), 104);
    await tap('+1 тик');
    assert.equal(await step(4), 105);
    await tap('Спереди');
    await step(1);
    await shot('front');
    await tap('Сверху');
    await step(1);
    await shot('top');
    await tap('Скрыть линии');
    await step(1);
    assert.equal(await page.locator('.physics-debug canvas').isVisible(), false);
    await tap('Показать линии');
    await tap('Сбоку');
    await tap('Заново');
    for (const hz of [30, 60, 120]) {
      await tap('Заново');
      assert.equal(await step(hz * 2, hz), 120);
    }
    await page.getByLabel('Скорость движения').selectOption('0.25');
    assert.equal(await step(60), 135);
    await page.getByLabel('Скорость движения').selectOption('1');
    for (const key of keys) {
      await select.selectOption(key);
      const n = ['forward', 'rear', 'left', 'right'].includes(key) ? 107 : key === 'wall' ? 265 : 112;
      assert.equal(await step(n), n);
      const current = await page.evaluate(() => {
        const b = window.__app.battle,
          m = b.hero.motor;
        return [b.movement.trial.id, b.sim.fighters.length, m.gait, m.mode, m.balance.state];
      });
      console.log(canvas ? 'Canvas' : 'WebGL', current);
      assert.equal(current[0], key);
      assert.equal(current[1], key === 'collision' ? 2 : 1);
      if (['forward', 'rear', 'left', 'right'].includes(key)) assert.equal(current[3], 'fallen');
      if (['wall', 'collision', 'turn', 'run', 'right'].includes(key)) await shot(key);
    }
    await tap('Назад');
    assert.equal(await page.locator('.motion-lab').count(), 0);
    if (canvas) {
      // Smoke each real mission with its own setup, arena, AI and views.
      for (let id = 1; id <= 12; id++) {
        await page.evaluate((id) => window.__app.startMission(id), id);
        assert.equal(await step(120), 120);
        const info = await page.evaluate(() => {
          const b = window.__app.battle;
          return [
            b.cfg.missionId,
            b.enc.enemies.length,
            b.enc.waveIndex,
            b.sim.fighters.every((f) => Number.isFinite(f.pelvisPos().y)),
          ];
        });
        console.log('Mission', info);
        assert(info[0] === id && info[1] > 0 && info[3]);
      }
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
(async () => {
  await test(false);
  await test(true);
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
