// Требуется Playwright с Chromium (npx playwright install chromium) и запущенный `npm run preview -- --port 4173`.
// Запуск: OUT=<папка для кадров> node scripts/browser/<имя>.cjs
// Первые три сцены через обычный интерфейс: меню → бой → «Дальше»; пауза и «Повторить»; «Ещё раз».
const { chromium } = require('playwright');
const OUT = process.env.OUT;
const args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const browser = await chromium.launch({ args });
  const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  await page.addInitScript(() => { try { localStorage.clear(); } catch {} });
  await page.goto('http://localhost:4173/');
  await page.waitForFunction(() => !document.getElementById('loading'), null, { timeout: 60000 });
  // автопилот в реальном времени (тот же, что для записи, но через rAF)
  await page.evaluate(() => {
    const ev = (type, id, x, y, target) => (target || document.getElementById('surface')).dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: x, clientY: y, pointerType: 'touch', bubbles: true, cancelable: true }));
    const W = innerWidth, H = innerHeight;
    const L0 = [120, H - 100], R0 = [W - 230, H - 170];
    const dirs = ['center', 'high', 'center', 'low', 'right', 'center', 'left'];
    window.__ap = { on: false, left: false, right: null, i: 0, next: 0, judged: -1, parryAt: -1 };
    const step = () => {
      const ap = window.__ap, b = window.__app.battle;
      requestAnimationFrame(step);
      if (!ap.on || !b || b.paused) return;
      const h = b.hero, t = b.sim.time;
      const foes = b.enc.enemies.filter((x) => x.status === 'active').sort((a, c) => a.distTo(h) - c.distTo(h));
      const e = foes[0];
      if (!e || b.enc.outcome || h.status !== 'active') { if (ap.left) { ev('pointerup', 101, L0[0], L0[1]); ap.left = false; } return; }
      const dist = h.distTo(e);
      const reach = h.weaponProfile() ? 2.15 : 0.95;
      if (!ap.left) { ev('pointerdown', 101, L0[0], L0[1]); ap.left = true; }
      let mag = dist > reach ? 0.6 : dist < reach - 0.6 ? -0.45 : 0;
      const hp = h.pelvisPos(), epos = e.pelvisPos();
      ev('pointermove', 101, L0[0] + (epos.x - hp.x) / dist * 60 * mag, L0[1] + (epos.z - hp.z) / dist * 60 * mag);
      const ea = e.arms;
      const busy = ea.wState === 'prep' || ea.wState === 'strike' || ea.fState === 'prep' || ea.fState === 'active';
      if (busy && ea.swingsStarted !== ap.judged && dist < 2.8) {
        ap.judged = ea.swingsStarted;
        ap.parryAt = t + (ea.wState === 'prep' ? Math.max(0, ea.wDur - ea.wT) + 0.1 : 0.03);
      }
      if (ap.parryAt > 0 && t >= ap.parryAt) {
        ap.parryAt = -1;
        const btn = document.querySelector('#hud .parry'); const r = btn.getBoundingClientRect();
        ev('pointerdown', 103, r.x + r.width / 2, r.y + r.height / 2, btn);
      }
      if (ap.right) {
        const r = ap.right; r.k++;
        const k = Math.min(1, r.k / 3);
        ev('pointermove', 102, r.x + r.dx * 40 * k, r.y + r.dy * 40 * k);
        if (r.k >= 4) { ev('pointerup', 102, r.x + r.dx * 40 * k, r.y + r.dy * 40 * k); ap.right = null; }
      } else if ((h.arms.wState === 'guard' || !h.caps.weaponHand) && dist <= reach + 0.05 && t >= ap.next && ap.parryAt < 0) {
        const dir = dirs[ap.i++ % dirs.length];
        const v = { center: [0, 0], high: [0, -1], low: [0, 1], left: [-1, 0], right: [1, 0] }[dir];
        ev('pointerdown', 102, R0[0], R0[1]);
        ap.right = { x: R0[0], y: R0[1], dx: v[0], dy: v[1], k: 0 };
        ap.next = t + 0.9;
      }
    };
    requestAnimationFrame(step);
  });
  const click = async (text) => { await page.locator('button', { hasText: text }).first().click(); };
  const waitResult = async (limit) => {
    const t0 = Date.now();
    while (Date.now() - t0 < limit) {
      const r = await page.evaluate(() => ({ res: !!document.querySelector('.screen.result'), title: document.querySelector('.result-title')?.textContent, line: document.querySelector('.result-line')?.textContent, t: window.__app.battle?.sim.time ?? 0 }));
      if (r.res) return r;
      await sleep(500);
    }
    return null;
  };
  await page.screenshot({ path: `${OUT}/ui_menu.png` });
  await click('Начать');
  await sleep(800);
  // пауза и «Повторить» в первом бою
  await page.evaluate(() => { window.__ap.on = true; });
  await sleep(2500);
  await page.locator('#hud .pause').click();
  await sleep(300);
  const paused = await page.evaluate(() => ({ paused: window.__app.battle.paused, t: window.__app.battle.sim.time }));
  await page.screenshot({ path: `${OUT}/ui_pause.png` });
  await click('Повторить');
  await sleep(400);
  const restarted = await page.evaluate(() => ({ paused: window.__app.battle.paused, t: window.__app.battle.sim.time }));
  console.log('pause', JSON.stringify(paused), 'restart', JSON.stringify(restarted));
  const results = [];
  for (let m = 1; m <= 3; m++) {
    let r = await waitResult(240000);
    let tries = 1;
    while (r && r.title !== 'Победа' && tries < 4) {
      await page.screenshot({ path: `${OUT}/ui_m${m}_try${tries}.png` });
      await click('Ещё раз');
      tries++;
      r = await waitResult(240000);
    }
    await page.screenshot({ path: `${OUT}/ui_m${m}_result.png` });
    const save = await page.evaluate(() => JSON.parse(localStorage.getItem('inertsiya-klinka.save.v1') || '{}'));
    results.push({ mission: m, tries, result: r, unlocked: save.unlocked, completed: save.completed });
    console.log(JSON.stringify(results[results.length - 1]));
    if (m < 3 && r && r.title === 'Победа') {
      await click('Дальше');
      await sleep(600);
    }
  }
  await browser.close();
})();
