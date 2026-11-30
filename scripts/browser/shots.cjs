// Требуется Playwright с Chromium (npx playwright install chromium) и запущенный `npm run preview -- --port 4173`.
// Запуск: OUT=<папка для кадров> node scripts/browser/<имя>.cjs
// Скриншоты экранов в альбомных размерах, поворот в портрет, режим левши.
const { chromium } = require('playwright');
const OUT = process.env.OUT;
const URL = process.env.URL || 'http://localhost:4173/';
const args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
(async () => {
  const browser = await chromium.launch({ args });
  const sizes = [[640, 360], [844, 390], [932, 430]];
  for (const [w, h] of sizes) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
    await page.goto(URL);
    await page.waitForFunction(() => !document.getElementById('loading'), null, { timeout: 60000 });
    await page.waitForTimeout(800);
    await page.screenshot({ path: `${OUT}/menu_${w}x${h}.png` });
    await page.evaluate(() => window.__app.showSettings('menu'));
    await page.waitForTimeout(200);
    await page.screenshot({ path: `${OUT}/settings_${w}x${h}.png` });
    await page.evaluate(() => window.__app.showMissions());
    await page.waitForTimeout(200);
    await page.screenshot({ path: `${OUT}/missions_${w}x${h}.png` });
    await page.evaluate(() => window.__app.startMission(1));
    await page.waitForTimeout(2500);
    await page.screenshot({ path: `${OUT}/battle_${w}x${h}.png` });
    const info = await page.evaluate(() => {
      const b = window.__app.battle; const h = b.hero; const e = b.enc.enemies[0];
      const rig = b.renderer ? null : null;
      return { dist: h.distTo(e).toFixed(2), t: b.sim.time.toFixed(2) };
    });
    console.log(w, h, JSON.stringify(info));
    await ctx.close();
  }
  // портрет на телефоне: просьба повернуть, бой на паузе
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.goto(URL + '?mission=1');
  await page.waitForFunction(() => !document.getElementById('loading'), null, { timeout: 60000 });
  await page.waitForTimeout(1000);
  const st = await page.evaluate(() => ({ rotate: !!document.querySelector('.rotate'), paused: window.__app.battle?.paused, t: window.__app.battle?.sim.time }));
  await page.screenshot({ path: `${OUT}/portrait_390x844.png` });
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(800);
  const st2 = await page.evaluate(() => ({ rotate: !!document.querySelector('.rotate'), paused: window.__app.battle?.paused, t: window.__app.battle?.sim.time }));
  console.log('portrait', JSON.stringify(st), '-> landscape', JSON.stringify(st2));
  await page.screenshot({ path: `${OUT}/after_rotate_844x390.png` });
  await ctx.close();
  await browser.close();
})();
