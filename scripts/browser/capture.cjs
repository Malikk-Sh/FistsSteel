// Требуется Playwright с Chromium (npx playwright install chromium) и запущенный `npm run preview -- --port 4173`.
// Запуск: OUT=<папка для кадров> node scripts/browser/<имя>.cjs
// Покадровая запись альбомной дуэли: автопилот героя нажимает те же зоны и кнопки, что и игрок.
const { chromium } = require('playwright');
const OUT = process.env.OUT;
const MISSION = process.env.M || '1';
const SECONDS = Number(process.env.S || 22);
const DSF = Number(process.env.DSF || 2);
const args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
(async () => {
  const browser = await chromium.launch({ args });
  const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: DSF });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  await page.addInitScript(() => { try { localStorage.setItem('inertsiya-klinka.save.v1', JSON.stringify({ version: 1, unlocked: 3, completed: [], weapon: 'long_sword', weapons: ['long_sword'], lastMission: 1, tutorialSeen: true, settings: { quality: 'high', sound: false } })); } catch {} });
  await page.goto(`http://localhost:4173/?mission=${MISSION}&capture=1`);
  await page.waitForFunction(() => !document.getElementById('loading'), null, { timeout: 60000 });
  await page.evaluate(() => {
    const surf = document.getElementById('surface');
    const ev = (type, id, x, y, target = surf) => target.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: x, clientY: y, pointerType: 'touch', bubbles: true, cancelable: true, isPrimary: id === 101 }));
    const W = innerWidth, H = innerHeight;
    const L0 = [120, H - 100], R0 = [W - 230, H - 170];
    window.__ap = { left: false, right: null, dirIdx: 0, next: 0, judged: -1, parryAt: -1, log: [], minDist: 99 };
    const dirs = ['center', 'high', 'center', 'low', 'right', 'center', 'left'];
    window.__apStep = () => {
      const ap = window.__ap, a = window.__app, b = a.battle;
      if (!b) return;
      const h = b.hero, t = b.sim.time;
      const e = b.enc.enemies.find((x) => x.status === 'active');
      if (!e || b.enc.outcome) {
        if (ap.left) { ev('pointerup', 101, L0[0], L0[1]); ap.left = false; }
        return;
      }
      const hp = h.pelvisPos(), epos = e.pelvisPos();
      const dist = h.distTo(e);
      ap.minDist = Math.min(ap.minDist, dist);
      // левый большой палец держит джойстик всё время: подход, удержание дистанции, отход
      if (!ap.left) { ev('pointerdown', 101, L0[0], L0[1]); ap.left = true; }
      let mag = 0;
      if (dist > 2.15) mag = 0.6;
      else if (dist < 1.55) mag = -0.45;
      const dx = (epos.x - hp.x) / dist, dz = (epos.z - hp.z) / dist;
      ev('pointermove', 101, L0[0] + dx * 60 * mag, L0[1] + dz * 60 * mag);
      // отбив: соперник начал дугу — кнопка в момент, когда клинок пойдёт навстречу
      const ea = e.arms;
      if ((ea.wState === 'prep' || ea.wState === 'strike') && ea.swingsStarted !== ap.judged && dist < 2.8) {
        ap.judged = ea.swingsStarted;
        ap.parryAt = t + (ea.wState === 'prep' ? Math.max(0, ea.wDur - ea.wT) + 0.1 : 0.03);
      }
      if (ap.parryAt > 0 && t >= ap.parryAt) {
        ap.parryAt = -1;
        const btn = document.querySelector('#hud .parry');
        const r = btn.getBoundingClientRect();
        ev('pointerdown', 103, r.x + r.width / 2, r.y + r.height / 2, btn);
        ev('pointerup', 103, r.x + r.width / 2, r.y + r.height / 2, btn);
        ap.log.push(`${t.toFixed(2)} parry`);
      }
      // правый большой палец: тап или свайп, когда клинок в стойке и соперник в досягаемости
      if (ap.right) {
        const r = ap.right;
        r.k++;
        const k = Math.min(1, r.k / 3);
        ev('pointermove', 102, r.x + r.dx * 40 * k, r.y + r.dy * 40 * k);
        if (r.k >= 4) { ev('pointerup', 102, r.x + r.dx * 40 * k, r.y + r.dy * 40 * k); ap.right = null; }
      } else if (h.arms.wState === 'guard' && dist <= 2.2 && t >= ap.next && ea.wState !== 'prep' && ea.wState !== 'strike' && ap.parryAt < 0) {
        const dir = dirs[ap.dirIdx++ % dirs.length];
        const v = { center: [0, 0], high: [0, -1], low: [0, 1], left: [-1, 0], right: [1, 0] }[dir];
        ev('pointerdown', 102, R0[0], R0[1]);
        ap.right = { x: R0[0], y: R0[1], dx: v[0], dy: v[1], k: 0 };
        ap.next = t + 1.0;
        ap.log.push(`${t.toFixed(2)} attack ${dir} dist=${dist.toFixed(2)}`);
      }
    };
  });
  let shot = 0;
  const frames = Math.round(SECONDS * 30);
  let outcomeAt = -1;
  for (let i = 0; i < frames; i++) {
    await page.evaluate(() => { window.__apStep(); window.__app.stepFrame(1 / 30); });
    await page.screenshot({ path: `${OUT}/f_${String(shot++).padStart(4, '0')}.jpg`, type: 'jpeg', quality: 88 });
    if (outcomeAt < 0) {
      const o = await page.evaluate(() => window.__app.battle?.enc.outcome ?? null);
      if (o) outcomeAt = i;
    } else if (i - outcomeAt > 90) break;
  }
  const info = await page.evaluate(() => {
    const b = window.__app.battle;
    return { outcome: b.enc.outcome, decisive: b.enc.decisive, t: b.sim.time.toFixed(1), stats: b.sim.combat.stats, minDist: window.__ap.minDist.toFixed(2), hitstops: b.hitstopLog.map((x) => `${x.t.toFixed(2)}:${(x.s * 1000).toFixed(0)}ms`), log: window.__ap.log };
  });
  console.log(JSON.stringify(info, null, 1));
  console.log('frames', shot);
  await browser.close();
})();
