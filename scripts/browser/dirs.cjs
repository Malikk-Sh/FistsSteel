// Требуется Playwright с Chromium и запущенный `npm run preview -- --port 4173`.
// Запуск: OUT=<папка кадров> W=long_sword DSF=1.5 node scripts/browser/dirs.cjs
// Главная проверка правого стика в пустой тренировке: повернуться в четыре стороны и каждый раз провести
// кончик вправо, вверх и по диагонали; затем две обратные дуги одним касанием — на месте и на ходу.
// Сдвиг кончика меряется в пикселях экрана через камеру игры; число дуг — по счётчику эпизодов.
const { chromium } = require('playwright');
const fs = require('fs');
const OUT = process.env.OUT;
const W = process.env.W || 'long_sword';
const DSF = Number(process.env.DSF || 1);
const SHOTS = process.env.SHOTS !== '0' && !!OUT;
const args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
(async () => {
  if (OUT) fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ args });
  const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: DSF });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  await page.addInitScript((w) => {
    try {
      localStorage.setItem('inertsiya-klinka.save.v1', JSON.stringify({ version: 1, unlocked: 12, completed: [], weapon: w, weapons: ['long_sword', 'short_sword', 'hammer'], lastMission: 1, tutorialSeen: true, settings: { quality: 'high', sound: false } }));
    } catch {}
  }, W);
  await page.goto('http://localhost:4173/?training=none&arena=yard&capture=1');
  await page.waitForFunction(() => !document.getElementById('loading'), null, { timeout: 60000 });
  await page.evaluate(() => {
    const surf = document.getElementById('surface');
    window.__ev = (type, id, x, y) => surf.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: x, clientY: y, pointerType: 'touch', bubbles: true, cancelable: true, isPrimary: id === 101 }));
    window.__tipPx = () => {
      const b = window.__app.battle;
      const it = b.hero.hands.R || b.hero.hands.L;
      const cam = b.renderer.rig.camera;
      const p = it.tip.clone().project(cam);
      return { x: ((p.x + 1) / 2) * innerWidth, y: ((1 - p.y) / 2) * innerHeight };
    };
    window.__arcs = () => window.__app.battle.hero.arms.arcsStarted;
  });
  let shot = 0;
  const fps = 30;
  const step = async (n) => {
    for (let i = 0; i < n; i++) {
      await page.evaluate((dt) => window.__app.stepFrame(dt), 1 / fps);
      if (SHOTS) await page.screenshot({ path: `${OUT}/f_${String(shot++).padStart(4, '0')}.jpg`, type: 'jpeg', quality: 85 });
    }
  };
  const L0 = [120, 300], R0 = [640, 230];
  const ev = (type, id, x, y) => page.evaluate(([t, i, a, b]) => window.__ev(t, i, a, b), [type, id, x, y]);
  // правый стик: палец кладётся и ведётся (центр команды под пальцем)
  const rightMove = async (dx, dy, frames) => {
    await ev('pointermove', 102, R0[0] + dx * 60, R0[1] + dy * 60);
    await step(frames);
  };
  await step(20);
  const rows = [];
  // четыре стороны: шаг ходьбы вправо, вниз (к камере), влево, вверх (от камеры), затем стоп
  for (const [name, wx, wy] of [['вправо', 1, 0], ['к камере', 0, 1], ['влево', -1, 0], ['от камеры', 0, -1]]) {
    await ev('pointerdown', 101, L0[0], L0[1]);
    await ev('pointermove', 101, L0[0] + wx * 50, L0[1] + wy * 50);
    await step(14);
    await ev('pointerup', 101, L0[0] + wx * 50, L0[1] + wy * 50);
    await step(12);
    await ev('pointerdown', 102, R0[0], R0[1]);
    await step(2);
    const res = [];
    for (const [cmd, sx, sy] of [['вниз', 0, 0.6], ['вправо', 1, 0], ['вверх', 0, -1], ['диагональ ↘', 0.7, 0.7]]) {
      const p0 = await page.evaluate(() => window.__tipPx());
      const a0 = await page.evaluate(() => window.__arcs());
      if (process.env.TRACEDIR && cmd === 'вправо') {
        await ev('pointermove', 102, R0[0] + sx * 60, R0[1] + sy * 60);
        const tr = [];
        for (let i = 0; i < 11; i++) {
          await step(1);
          tr.push(await page.evaluate(() => {
            const b = window.__app.battle, a = b.hero.arms, p = window.__tipPx();
            const T = a.tipTargetWorld(); const h = b.hero.pelvisPos();
            const S = b.hero.rag.jointWorld(b.hero.caps.weaponHand === 'L' ? 'upperArmL' : 'upperArmR', new T.constructor());
            return `${p.x.toFixed(0)},${p.y.toFixed(0)} why=${a.blockWhy} T-pel=${(T.x - h.x).toFixed(2)},${T.y.toFixed(2)},${(T.z - h.z).toFixed(2)} |T-S|=${T.distanceTo(S).toFixed(2)} yaw=${a.frameYaw().toFixed(2)}`;
          }));
        }
        console.log(`  трасса «вправо» на курсе ${name}:\n  ` + tr.join('\n  '));
      } else await rightMove(sx, sy, 11);
      const p1 = await page.evaluate(() => window.__tipPx());
      const a1 = await page.evaluate(() => window.__arcs());
      await rightMove(0, 0, 8);
      res.push(`${cmd}: ${p1.x - p0.x >= 0 ? '+' : ''}${(p1.x - p0.x).toFixed(0)}px вправо, ${p0.y - p1.y >= 0 ? '+' : ''}${(p0.y - p1.y).toFixed(0)}px вверх, дуг ${a1 - a0}`);
    }
    await ev('pointerup', 102, R0[0], R0[1]);
    await step(10);
    rows.push(`курс «${name}»: ${res.join(' | ')}`);
  }
  // две обратные дуги одним касанием: на месте, затем на ходу
  for (const walk of [false, true]) {
    if (walk) {
      await ev('pointerdown', 101, L0[0], L0[1]);
      await ev('pointermove', 101, L0[0] + 30, L0[1] - 30);
    }
    await ev('pointerdown', 102, R0[0], R0[1]);
    // как игрок: малым наклоном вернуть кончик к середине перед корпусом
    await rightMove(-0.35, 0, 12);
    await rightMove(0, 0.3, 8);
    await rightMove(0, 0, 6);
    const a0 = await page.evaluate(() => window.__arcs());
    const trace = [];
    const traced = async (dx, dy, frames) => {
      await ev('pointermove', 102, R0[0] + dx * 60, R0[1] + dy * 60);
      for (let i = 0; i < frames; i++) {
        await step(1);
        trace.push(await page.evaluate(() => {
          const b = window.__app.battle, a = b.hero.arms, p = window.__tipPx();
          const T = a.tipTargetWorld(); const h = b.hero.pelvisPos();
          return `${p.x.toFixed(0)},${p.y.toFixed(0)} v=${a.localTipSpeed.toFixed(1)} cmd=${a.manualCmd.toFixed(1)} ep=${a.inEpisode ? 1 : 0} arcs=${a.arcsStarted} why=${a.blockWhy} T-pel=${(T.x - h.x).toFixed(2)},${T.y.toFixed(2)},${(T.z - h.z).toFixed(2)} yaw=${a.frameYaw().toFixed(2)}`;
        }));
      }
    };
    // первый взмах — в сторону, где у кончика есть ход (от того края, где он стоит), второй — обратно
    const startX = await page.evaluate(() => window.__tipPx().x);
    const first = startX > 422 ? -1 : 1;
    await traced(first, 0, 11);
    await traced(-first, 0.2, 11);
    if (process.env.TRACE) console.log((walk ? 'на ходу\n' : 'на месте\n') + trace.join('\n'));
    const a1 = await page.evaluate(() => window.__arcs());
    await rightMove(0, 0, 8);
    await ev('pointerup', 102, R0[0], R0[1]);
    if (walk) await ev('pointerup', 101, L0[0] + 30, L0[1] - 30);
    await step(10);
    rows.push(`две обратные дуги одним касанием ${walk ? 'на ходу' : 'на месте'}: дуг ${a1 - a0}`);
  }
  console.log(rows.join('\n'));
  await browser.close();
})();
