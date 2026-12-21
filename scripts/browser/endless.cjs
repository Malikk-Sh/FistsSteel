// BASE + optional CHROMIUM, SHOTS, INPUTS (IntentFrame recording from endless-play.ts).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const base = process.env.BASE || 'http://localhost:4173';
const code = 'FS1-0000-1ZAB',
  key = 'inertsiya-klinka.save.v1';
const viewport = { width: 844, height: 390 };
async function run(canvas, low) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
    args: canvas ? ['--disable-webgl'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const label = (canvas ? 'canvas' : 'webgl') + (low ? '-low' : '-high');
  try {
    const p = await browser.newPage({ viewport, isMobile: true, hasTouch: true });
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    const tap = (t) => p.getByRole('button', { name: t, exact: true }).tap({ timeout: 15000 });
    const shot = async (n) =>
      process.env.SHOTS && p.screenshot({ path: process.env.SHOTS + '/' + label + '-' + n + '.png' });
    await p.addInitScript(
      ({ key, low }) => {
        if (!localStorage.getItem(key))
          localStorage.setItem(
            key,
            JSON.stringify({
              version: 1,
              unlocked: 12,
              lastMission: 7,
              completed: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
              weapon: 'long_sword',
              weapons: ['long_sword'],
              tutorialSeen: true,
              settings: {
                quality: low ? 'low' : 'high',
                mirrorHud: low,
                arcadeFinish: false,
                partialCuts: true,
                slowMotion: false,
                sound: false,
                fullscreen: false,
              },
            }),
          );
        Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
      },
      { key, low },
    );
    const load = async (q = '') => {
      await p.goto(base + '/?capture&' + q);
      await p.waitForFunction(() => window.__app);
      await p.evaluate(() => {
        const a = window.__app,
          rr = a.renderer.renderer,
          draw = rr.render.bind(rr);
        window.advance = (n, hz = 60) => {
          rr.render = (_, c) => c.updateMatrixWorld();
          for (let i = 0; i < n; i++) {
            if (i === n - 1) rr.render = draw;
            a.stepFrame(1 / hz);
          }
          rr.render = draw;
          return a.battle?.sim.tickCount;
        };
        window.clearOpponents = () => {
          const b = a.battle;
          for (const f of b.enc.enemies) f.leaveFight('out', 'test', b.sim.time);
          advance(1);
        };
      });
    };
    await load();
    const original = await p.evaluate((k) => [localStorage.getItem(k), JSON.stringify(__app.save.data)], key);
    await tap('Бесконечная арена');
    await tap('Ввести код');
    for (const s of ['FS2-0000-1ZAB', 'FS1-0000-1ZAX', code]) {
      await p.locator('input').fill(s);
      await tap('Проверить');
      if (s !== code) assert.ok(await p.getByRole('alert').innerText());
    }
    await tap('Начать');
    const advance = (n, hz = 60) => p.evaluate(([n, hz]) => advance(n, hz), [n, hz]);
    assert.deepEqual(
      await p.evaluate(() => {
        const a = __app,
          b = a.battle;
        return [
          a.renderer.quality,
          !!a.renderer.renderer.getContext,
          b.cfg.series.code,
          b.sim.partialCuts,
          b.slowMotion,
          b.cfg.setup.arcadeFinish,
          b.hero.dominant,
        ];
      }),
      [low ? 'low' : 'high', !canvas, code, false, true, true, 'R'],
    );
    assert.equal(await advance(10, 30), 20);
    assert.equal(await advance(20, 120), 30);
    assert.equal(await advance(15, 60), 45);
    const cdp = await p.context().newCDPSession(p);
    const points = await p.evaluate((m) => {
      const r = __app.input.rec;
      return [
        { x: m ? 738 : 106, y: 290, id: 1 },
        { x: r.fixedAimX, y: r.fixedAimY, id: 2 },
      ];
    }, low);
    const touch = async (type) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touch' + type, touchPoints: type === 'End' ? [] : points });
      await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    };
    await touch('Start');
    await advance(2);
    points[0].x += 43;
    points[1].y -= 49;
    await touch('Move');
    await advance(8);
    assert.deepEqual(await p.evaluate(() => [__app.input.rec.stick.active, __app.input.rec.aim.active]), [true, true]);
    await shot('two');
    await touch('End');
    await advance(2);
    await p.evaluate(() => clearOpponents());
    await shot('preview');
    assert.equal(await p.evaluate(() => __app.record.best), 1);
    const tick = await p.evaluate(() => __app.battle.sim.tickCount);
    await tap('Пауза');
    assert.equal(await p.getByRole('button', { name: 'Повторить', exact: true }).count(), 0);
    assert.equal(await advance(210), tick);
    await tap('Продолжить');
    await p.setViewportSize({ width: 390, height: 844 });
    await p.locator('.rotate').waitFor();
    assert.equal(await advance(210), tick);
    await p.setViewportSize(viewport);
    await p.locator('.rotate').waitFor({ state: 'detached' });
    // Simulate visibility dispatch without relying on headless tabs going into the background.
    await p.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    assert.equal(await advance(210), tick);
    await tap('Продолжить');
    await p.locator('.skip').tap();
    await advance(2);
    assert.deepEqual(
      await p.evaluate(() => [
        __app.battle.enc.waveIndex,
        __app.battle.enc.enemies.length,
        __app.battle.cfg.series.cleared,
      ]),
      [1, 2, 1],
    );
    await tap('Пауза');
    await tap('Завершить серию');
    await tap('Вызвать друга');
    assert.match(await p.locator('textarea').inputValue(), /challenge=FS1-0000-1ZAB&score=1/);
    await tap('Те же волны');
    assert.deepEqual(
      await p.evaluate(() => [
        __app.battle.cfg.series.code,
        __app.battle.cfg.series.cleared,
        __app.battle.enc.waveIndex,
      ]),
      [code, 0, 0],
    );
    await p.evaluate(() => {
      const b = __app.battle;
      for (const f of b.sim.fighters) f.leaveFight('out', 'test', b.sim.time);
      advance(100);
    });
    assert.match(await p.locator('body').innerText(), /Ничья/);
    await tap('Новая серия');
    assert.notEqual(await p.evaluate(() => __app.battle.cfg.series.code), code);
    await p.evaluate(() => {
      clearOpponents();
      advance(160);
      clearOpponents();
    });
    await load('challenge=' + code + '&score=87&mission=1');
    assert.deepEqual(await p.evaluate(() => [__app.record.best, __app.battle, __app.screen]), [2, null, 'endless']);
    await tap('Начать');
    await p.evaluate(() => {
      for (let i = 0; i < 5; i++) {
        clearOpponents();
        if (i < 4) {
          document.querySelector('.skip').click();
          advance(1);
        }
      }
      advance(90);
    });
    await shot('rest');
    assert.deepEqual(await p.evaluate(() => [__app.series.cleared, __app.battle, __app.renderer.sim]), [5, null, null]);
    await tap('Завершить серию');
    await tap('Меню');
    assert.equal(await p.getByRole('button', { name: 'Продолжить', exact: true }).count(), 1);
    assert.deepEqual(
      await p.evaluate((k) => [localStorage.getItem(k), JSON.stringify(__app.save.data)], key),
      original,
    );
    assert.equal(await p.evaluate(() => __app.failStreak.size), 0);
    if (process.env.INPUTS && !low && !canvas) {
      await load('challenge=' + code);
      await tap('Начать');
      // No forced outcomes, normal input frames through Battle.heroIntent and active AI.
      const data = JSON.parse(fs.readFileSync(process.env.INPUTS, 'utf8'));
      const times = await p.evaluate((input) => {
        const a = __app,
          b = a.battle;
        b.replay = input;
        const rr = a.renderer.renderer,
          draw = rr.render;
        const times = [];
        rr.render = (_, c) => c.updateMatrixWorld();
        try {
          for (let j = 0; j < 3200 && a.battle; j++) {
            a.stepFrame(1 / 60);
            if (b.enc.cleared > times.length) times.push(b.sim.tickCount);
          }
        } finally {
          rr.render = draw;
        }
        return times;
      }, data.frames);
      assert.deepEqual(times, data.waves);
      await tap('Короткий меч и щит');
      await advance(35);
      assert.deepEqual(
        await p.evaluate(() => {
          const b = __app.battle;
          return [b.cfg.arena, b.cfg.offset, b.hero.heldKinds(), b.cfg.series.cleared, b.cfg.series.champions];
        }),
        ['foundry', 5, { R: 'short_sword', L: 'round_shield' }, 5, 1],
      );
      await shot('wave6');
      console.log('Unforced round', times);
    }
    assert.deepEqual(errors, []);
    console.log(label, 'OK');
  } finally {
    await browser.close();
  }
}
(async () => {
  for (const canvas of [true, false]) for (const low of [false, true]) await run(canvas, low);
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
