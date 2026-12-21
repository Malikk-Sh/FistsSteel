// Two real Chromium pointers. Check today's fixed aim pad independently of the
// legacy tap / swipe recognizer. Pass REFERENCE to compare a clean PR 27 run.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');

async function trial(browser, mirror, attackFirst) {
  const page = await browser.newPage({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(
    (process.env.BASE || 'http://localhost:4173') + '/?training=none&capture=1&hero=' + (mirror ? 'left' : 'right'),
  );
  await page.waitForFunction(() => window.__app?.battle && !document.getElementById('loading'));
  const cdp = await page.context().newCDPSession(page);
  const event = async (type, ...points) => {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touch' + type,
      touchPoints: points.map(([id, x, y]) => ({ id, x, y })),
    });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  };
  const [x, y] = await page.evaluate((mirror) => {
    const a = window.__app,
      b = a.battle,
      r = a.input.rec,
      rr = a.renderer.renderer;
    a.save.data.settings.mirrorHud = mirror;
    a.applySettings();
    rr.render = (_, camera) => camera.updateMatrixWorld();
    window.advance = (n) => {
      while (n-- > 0) a.stepFrame(1 / 60);
      return {
        move: r.stick.active,
        aim: r.aim.active,
        mag: r.stick.mag,
        px: r.aim.x,
        ax: r.aim.dx,
        arcs: b.hero.arms.arcsStarted,
        hand: b.hero.caps.weaponHand,
        support: b.hero.arms.supportHand(),
        p: b.hero.pelvisPos().toArray(),
        tick: b.sim.tickCount,
      };
    };
    advance(60);
    return [r.fixedAimX, r.fixedAimY];
  }, mirror);
  const rows = [];
  const step = async (n, move, aim) => {
    const row = await page.evaluate((n) => advance(n), n);
    assert.deepEqual([row.move, row.aim], [move, aim]);
    rows.push(row);
    return row;
  };
  const sign = mirror ? -1 : 1;
  const first = [1, mirror ? 734 : 110, 279],
    walk = [1, first[1] + sign * 61, 268];
  const grip = [2, x + sign * 56, y - 16];
  if (attackFirst) {
    await event('Start', grip);
    await step(2, false, true);
    await event('Start', grip, first);
  } else {
    await event('Start', first);
    await step(2, true, false);
    await event('Start', first, grip);
  }
  await event('Move', walk, grip);
  const start = await step(40, true, true);
  assert(start.mag > 0.5 && start.hand === (mirror ? 'L' : 'R'));
  for (let i = 1; i <= 9; i++) {
    await event('Move', walk, [2, x + sign * 56 * (1 - (2 * i) / 9), y - 16]);
    await step(1, true, true);
  }
  const strike = await step(14, true, true);
  console.log({ start, strike });
  assert(strike.ax * start.ax < 0 && strike.arcs > start.arcs);
  await event('End', [2, x - sign * 56, y - 16]);
  await step(2, true, false);
  await event('Move', [1, mirror ? 250 : 590, 270]);
  await step(3, true, false);
  await event('End');
  await step(5, false, false);
  assert.deepEqual(errors, []);
  await page.close();
  return rows;
}

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const cases = {};
    for (const mirror of [false, true])
      for (const first of [false, true]) {
        const key = (mirror ? 'left' : 'right') + '-' + (first ? 'aim' : 'move');
        cases[key] = await trial(browser, mirror, first);
        console.log(key, cases[key].at(-1));
      }
    if (process.env.REFERENCE) assert.deepEqual(cases, JSON.parse(fs.readFileSync(process.env.REFERENCE)));
    if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify(cases));
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
