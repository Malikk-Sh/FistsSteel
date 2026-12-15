// Run against vite preview with BASE=http://localhost:4173 and optional CHROMIUM, SHOTS.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const base = process.env.BASE || 'http://localhost:4173';

async function run(canvas) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined,
    args: canvas ? ['--disable-webgl'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });
    page.on('pageerror', e => errors.push(e.message));
    const tap = name => page.getByRole('button', { name, exact: true }).tap({ timeout: 5000 });
    const shot = async name => {
      if (process.env.SHOTS) await page.screenshot({path: process.env.SHOTS + '/' + name + '.png'});
    };
    for (const hz of canvas ? [30, 120] : [60]) {
      await page.goto(base + '/?training=swordsman&passive=1&capture=1');
      await page.waitForFunction(() => window.__app?.battle && !document.getElementById('loading'));
      assert.equal(await page.evaluate(hz => {
        const app = window.__app, b = app.battle;
        const rr = b.renderer.renderer, draw = rr.render.bind(rr);
        // Keep the game clock, view interpolation and HUD live. Draw the final frame of each batch.
        window.advance = (frames, visible = true) => {
          rr.render = (s,c) => c.updateMatrixWorld();
          for (let i = 0; i < frames; i++) {
            if (visible && i === frames - 1) rr.render = draw;
            app.stepFrame(1 / hz);
          }
          rr.render = draw;
          return b.sim.tickCount;
        };
        advance(2 * hz);
        return !rr.getContext;
      }, hz), canvas);
      if (!canvas) {
        await shot('training');
        await tap('Стенд ▸');
        await tap('Physics Debug');
        await page.evaluate(() => advance(2));
        const panel = page.locator('.physics-readout pre');
        assert.match(await panel.innerText(), /IdleStance да/);
        await shot('debug');
        await page.getByLabel('Сустав').selectOption('footL');
        await page.getByLabel('Боец для физики').selectOption('1');
        await page.evaluate(() => advance(2));
        assert.match(await panel.innerText(), /45°/);
        await shot('debugfoot');
        await tap('×');
        await tap('Стенд ▸');
        await tap('Шаг: выкл');
        const t = await page.evaluate(() => advance(3));
        await tap('+1 тик');
        assert.equal(await page.evaluate(() => advance(3)), t + 1);
        await tap('Сброс');
        await tap('Шаг: вкл');
        await page.evaluate(() => advance(120));
      }
      const result = await page.evaluate(hz => {
        const b = window.__app.battle, sim = b.sim;
        function track() {
          const points = sim.fighters.map(f => f.pelvisPos().clone());
          const last = points.map(p => p.clone());
          const traces = points.map(() => ({ end: 0, max: 0, path: 0, steps: 0, ticks: 0 }));
          const tick = sim.tick;
          sim.tick = function () {
            tick.call(sim);
            sim.fighters.forEach((f,i) => {
              const m = traces[i], p = f.pelvisPos();
              m.end = Math.hypot(p.x - points[i].x, p.z - points[i].z) * 100;
              m.max = Math.max(m.end, m.max);
              m.path += Math.hypot(p.x - last[i].x, p.z - last[i].z) * 100;
              last[i].copy(p);
              m.steps += sim.events.filter(e => e.type === 'step' && e.fighter === f.id).length;
              m.ticks++;
            });
          };
          advance(30 * hz);
          sim.tick = tick;
          return traces;
        }
        const pair = track();
        const opponent = b.enc.enemies[0];
        sim.queueBench(opponent, { kind:'sever', seg:'head', anatomy:true });
        for (let i = 0; !b.enc.outcomeReady && i < hz * 10; i++) advance(1, false);
        const after = track();
        return { hz, pair, after, phase:sim.phase, result:b.enc.outcome, sleeping:opponent.motor.pelvis.body.isSleeping() };
      }, hz);
      console.log(JSON.stringify(result));
      assert.equal(result.phase, 'PostCombat');
      assert.equal(result.result, 'victory');
      assert(result.sleeping);
      for (const m of [...result.pair, result.after[0]]) {
        assert.equal(m.ticks, 1800);
        assert.equal(m.steps, 0);
        assert(m.max <= 2 && m.path < 40);
      }
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
}
(async () => { await run(false); await run(true); })().catch(e => { console.error(e); process.exitCode = 1; });
