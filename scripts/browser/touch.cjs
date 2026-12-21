// Требуется Playwright с Chromium (npx playwright install chromium) и запущенный `npm run preview -- --port 4173`.
// Запуск: OUT=<папка для кадров> node scripts/browser/<имя>.cjs
// Реальные касания двумя пальцами через CDP: обе последовательности, свайп, отбив, случайный ввод, левша.
const { chromium } = require('playwright');
const OUT = process.env.OUT;
const args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args });
  const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  // отказ fullscreen API: игра продолжает в обычном окне
  await page.addInitScript(() => {
    Element.prototype.requestFullscreen = function () { return Promise.reject(new Error('denied')); };
    try { localStorage.setItem('inertsiya-klinka.save.v1', JSON.stringify({ version: 1, unlocked: 3, completed: [1, 2], weapon: 'long_sword', weapons: ['long_sword'], lastMission: 3, tutorialSeen: true, settings: { fullscreen: true } })); } catch {}
  });
  await page.goto((process.env.BASE || 'http://localhost:4173')+'/?mission=3');
  await page.waitForFunction(() => !document.getElementById('loading'), null, { timeout: 60000 });
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y, id]) => ({ x, y, id, radiusX: 8, radiusY: 8, force: 1 })) });
  const st = () => page.evaluate(() => {
    const b = window.__app.battle; const h = b.hero; const r = window.__app.input.rec;
    return { arcs: h.arms.arcsStarted, dir: h.arms.attackDir, parries: h.arms.cmdStats.parries, stick: r.stick.active, mag: +r.stick.mag.toFixed(2), cx: Math.round(r.stick.cx), moveId: r.moveId, attacks: r.stats.attacks, x: +h.pelvisPos().x.toFixed(2), fs: !!document.fullscreenElement, err: 0 };
  });
  await sleep(1200);
  const res = {};
  // 1) сначала ходьба, затем тап справа
  await touch('touchStart', [[110, 300, 1]]);
  for (let k = 1; k <= 6; k++) { await touch('touchMove', [[110 + k * 10, 300, 1]]); await sleep(30); }
  await sleep(400);
  const a0 = await st();
  await touch('touchStart', [[170, 300, 1], [650, 200, 2]]);
  await sleep(90);
  await touch('touchEnd', [[650, 200, 2]]); // правый палец отпущен
  await sleep(250);
  const a1 = await st();
  res.walkThenTap = { before: a0, after: a1, ok: a1.arcs === a0.arcs + 1 && a1.stick && a1.mag > 0.5 && a1.cx === a0.cx };
  await page.screenshot({ path: `${OUT}/touch_walk_tap.png` });
  // 2) свайп вверх правым пальцем при удержании левого
  await sleep(900);
  const b0 = await st();
  await touch('touchMove', [[170, 300, 1], [650, 220, 2]]);
  await touch('touchMove', [[170, 300, 1], [650, 205, 2]]);
  await touch('touchMove', [[170, 300, 1], [651, 185, 2]]);
  await touch('touchMove', [[170, 300, 1], [652, 160, 2]]);
  await sleep(60);
  await touch('touchEnd', [[652, 160, 2]]);
  await sleep(250);
  const b1 = await st();
  res.swipeUp = { arcs: [b0.arcs, b1.arcs], dir: b1.dir, ok: b1.arcs === b0.arcs + 1 && b1.dir === 'high' && b1.stick };
  // 3) отбив кнопкой при ходьбе
  await sleep(900);
  const box = await page.locator('#hud .parry').boundingBox();
  const p0 = await st();
  await touch('touchMove', [[170, 300, 1], [box.x + box.width / 2, box.y + box.height / 2, 3]]);
  await sleep(80);
  await touch('touchEnd', [[box.x + box.width / 2, box.y + box.height / 2, 3]]);
  await sleep(200);
  const p1 = await st();
  res.parryWhileWalking = { parries: [p0.parries, p1.parries], arcs: [p0.arcs, p1.arcs], ok: p1.parries === p0.parries + 1 && p1.arcs === p0.arcs && p1.stick };
  await touch('touchEnd', []);
  await sleep(500);
  // 4) сначала палец атаки, затем ходьба; атака по отпусканию, ходьба продолжается.
  // В программном рендере (SwiftShader) каждый вызов CDP ждёт кадра ~0.2–0.3 с, поэтому «короткий тап»
  // из четырёх вызовов длится >450 мс; на время этого шага порог тапа поднимается.
  await page.evaluate(() => { window.__app.input.rec.tapMaxMs = 3000; });
  const c0 = await st();
  await touch('touchStart', [[700, 180, 5]]);
  await sleep(40);
  await touch('touchStart', [[700, 180, 5], [120, 300, 6]]);
  await touch('touchMove', [[700, 180, 5], [170, 300, 6]]);
  await sleep(60);
  await touch('touchEnd', [[700, 180, 5]]);
  await sleep(250);
  const c1 = await st();
  await page.evaluate(() => { window.__app.input.rec.tapMaxMs = 500; });
  res.attackFirstThenWalk = { arcs: [c0.arcs, c1.arcs], stick: c1.stick, ok: c1.arcs === c0.arcs + 1 && c1.stick && c1.mag > 0.5 };
  // палец ходьбы пересекает границу зон — остаётся ходьбой
  for (let k = 1; k <= 12; k++) { await touch('touchMove', [[170 + k * 45, 300, 6]]); await sleep(16); }
  await sleep(100);
  const d1 = await st();
  await touch('touchEnd', []);
  await sleep(300);
  const d2 = await st();
  res.crossBoundary = { arcs: [c1.arcs, d1.arcs, d2.arcs], stickAfterRelease: d2.stick, ok: d1.arcs === c1.arcs && d2.arcs === c1.arcs && d1.stick && !d2.stick };
  // 5) десять случайных действий
  await sleep(1200);
  const e0 = await st();
  for (let k = 0; k < 3; k++) {
    await touch('touchStart', [[150, 300, 10 + k]]);
    await touch('touchMove', [[156, 297, 10 + k]]);
    await touch('touchMove', [[150, 300, 10 + k]]);
    await touch('touchEnd', []);
  }
  await touch('touchStart', [[150, 300, 20]]); await touch('touchMove', [[200, 300, 20]]); await touch('touchMove', [[100, 300, 20]]); await touch('touchEnd', []);
  await touch('touchStart', [[650, 200, 21]]); await touch('touchCancel', []);
  await touch('touchStart', [[650, 200, 22]]); await page.evaluate(() => window.__app.openPause()); await touch('touchEnd', []);
  await page.evaluate(() => { const a = window.__app; a.battle.setPaused(false); a.input.enabled = true; document.querySelector('.screen.dim')?.remove(); });
  await touch('touchStart', [[650, 200, 23]]); await sleep(700); await touch('touchEnd', []);
  await touch('touchStart', [[150, 300, 24]]); await touch('touchMove', [[150, 290, 24]]); await touch('touchEnd', []);
  await touch('touchStart', [[150, 300, 25]]); await touch('touchEnd', []);
  await sleep(400);
  const e1 = await st();
  res.accidental = { arcs: [e0.arcs, e1.arcs], parries: [e0.parries, e1.parries], ok: e1.arcs === e0.arcs && e1.parries === e0.parries };
  res.fullscreenRefused = { fullscreen: e1.fs, running: true };
  // 6) левша: зоны меняются местами
  await page.evaluate(() => { const a = window.__app; a.save.data.settings.mirrorHud = true; a.applySettings(); });
  await sleep(300);
  const f0 = await st();
  await touch('touchStart', [[740, 300, 30]]);
  await touch('touchMove', [[700, 300, 30]]);
  await sleep(100);
  await touch('touchStart', [[700, 300, 30], [200, 200, 31]]);
  await sleep(60);
  await touch('touchEnd', [[200, 200, 31]]);
  await sleep(250);
  const f1 = await st();
  await page.screenshot({ path: `${OUT}/touch_lefthanded.png` });
  await touch('touchEnd', []);
  res.leftHanded = { arcs: [f0.arcs, f1.arcs], stick: f1.stick, ok: f1.arcs === f0.arcs + 1 && f1.stick };
  for (const [k, v] of Object.entries(res)) console.log(k.padEnd(20), v.ok === undefined ? '' : (v.ok ? 'OK ' : 'FAIL'), JSON.stringify(v));
  await browser.close();
})();
