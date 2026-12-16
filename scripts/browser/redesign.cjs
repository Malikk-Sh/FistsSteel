// Run against vite preview. SHOTS is an optional screenshot directory.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

async function run(canvas) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
    args: canvas ? ['--disable-webgl'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const errors = [];
  try {
    const phone = { width: 844, height: 390 };
    const page = await browser.newPage({ viewport: phone, hasTouch: true, isMobile: true });
    page.on('pageerror', e => errors.push(e.message));
    page.on('response', r => { if (!r.ok() && r.status() >= 400) errors.push(r.url()); });
    const tap = name => page.getByRole('button', { name, exact: true }).tap();
    const shot = async name => {
      await page.evaluate(() => document.fonts.ready);
      if (process.env.SHOTS) await page.screenshot({
        path: process.env.SHOTS + '/' + (canvas ? 'canvas-' : '') + 'ui-' + name + '.png',
      });
    };
    await page.goto((process.env.BASE || 'http://localhost:4173') + '/?capture=1');
    await page.waitForSelector('.menu');
    await page.evaluate(() => {
      window.a = window.__app;
      window.advance = (n = 1) => {
        const rr = a.renderer.renderer, draw = rr.render;
        // Update the full simulation, only rasterize the last frame in a sequence.
        for (let i = 0; i < n; i++) {
          rr.render = i === n - 1 ? draw : (_, camera) => camera.updateMatrixWorld();
          a.stepFrame(1 / 60);
        }
      };
    });
    const checkHud = async () => {
      assert.equal(await page.locator('.cap, .goal, .hint, .keys, .subtitle').count(), 0);
      assert.deepEqual(await page.locator('#aimstick, #atkzone, #stick').allTextContents(), ['', '', '']);
    };
    await shot('menu');
    assert.equal(await page.evaluate(() => !a.renderer.renderer.getContext), canvas);
    await tap('Бои');
    assert.equal(await page.locator('.mcard').count(), 12);
    assert.equal(await page.locator('.mcard:disabled').count(), 11);
    await shot('missions');
    await tap('Назад');
    await tap('Оружие');
    await page.evaluate(() => Object.assign(new Image(), { src: './art/steel.svg' }).decode());
    await shot('armory');
    await tap('Назад');
    await tap('Тренировка');
    await shot('training');
    await tap('Звук');
    await shot('audio');
    await tap('Назад');
    await page.locator('.back').tap();
    await tap('Начать');
    await page.evaluate(() => advance(5));
    await shot('fight');
    await checkHud();
    const touch = await page.context().newCDPSession(page);
    const finger = async (type, x) => {
      await touch.send('Input.dispatchTouchEvent', {
        type, touchPoints: x ? [{ x, y: 240, id: 1 }] : [],
      });
      await page.evaluate(() => advance());
    };
    await finger('touchStart', 648);
    await finger('touchMove', 683);
    assert.equal(await page.locator('#aimstick:not(.idle):visible').count(), 1);
    await checkHud();
    await finger('touchEnd');
    await tap('Пауза');
    await shot('pause');
    await tap('Настройки');
    await shot('settings');
    await page.getByLabel('Режим для левшей').check();
    await tap('Готово');
    await tap('Продолжить');
    for (const [mode, expected] of [['relative', 'stick'], ['gestures', 'sword'], ['analog', 'analog']]) {
      assert.equal(await page.evaluate(mode => {
        a.save.data.settings.swordControl = mode;
        advance(2);
        return a.input.rec.rightMode;
      }, mode), expected);
      assert.equal(await page.locator('#hud.mirror').count(), 1);
      await checkHud();
    }
    await page.evaluate(() => {
      const b = a.battle;
      b.sim.queueBench(b.hero, { kind: 'disarm', hand: 'R' });
      advance(4);
    });
    assert.equal(await page.evaluate(() => a.input.rec.rightMode), 'gesture');
    await checkHud();
    // Drive the normal post-combat delay with a sentinel cause that must never appear.
    for (const [outcome, title] of [['defeat', 'Поражение'], ['draw', 'Ничья'], ['victory', 'Победа']]) {
      await page.evaluate(outcome => {
        a.battle.enc.finish(outcome, 'HIDDEN_CAUSE');
        advance(99);
      }, outcome);
      assert.equal(await page.locator('.result-title').innerText().then(s => s.toLowerCase()), title.toLowerCase());
      assert.doesNotMatch(await page.locator('.result').textContent(), /HIDDEN_CAUSE/);
      assert.equal(await page.locator('.result-line').count(), 0);
      await shot(outcome);
      if (outcome !== 'victory') await tap('Ещё раз');
    }
    await tap('Меню');
    assert.equal(await page.locator('.primary small').textContent(), 'Бой 02');
    for (const [width, height] of [[568, 320], [667, 375], [844, 390], [1024, 768], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await shot('continue-' + width);
      assert(await page.evaluate(() => Array.from(document.querySelectorAll('.entry')).every(b =>
        b.scrollWidth <= b.clientWidth + 1 && b.getBoundingClientRect().bottom <= innerHeight + 1)), String(width));
    }
    await page.setViewportSize(phone);
    for (const id of [3, 5]) {
      await page.evaluate(id => { a.startMission(id); advance(3); }, id);
      await checkHud();
    }
    assert.deepEqual(errors, []);
    console.log(canvas ? 'Canvas' : 'WebGL 2', 'menu, progress, HUD, touch, settings and results OK');
  } finally {
    await browser.close();
  }
}
run(true).then(() => run(false)).catch(e => { console.error(e); process.exitCode = 1; });
