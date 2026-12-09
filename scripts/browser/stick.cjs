// Требуется Playwright с Chromium и запущенный `npm run preview -- --port 4173`.
// Запуск: OUT=<папка кадров> W=long_sword|hammer FOE=swordsman ARENA=foundry S=20 node scripts/browser/stick.cjs
// Тренировочная дуэль с ручным клинком: левый палец держит дистанцию, правый не отрывается от стика
// и ведёт клинок записанной последовательностью наклонов (подвести кромку, разогнать дугу, сменить направление).
// Пишет кадры (для видео) и журнал событий: следы, прорубы, отделения, встречи клинков.
const { chromium } = require('playwright');
const fs = require('fs');
const OUT = process.env.OUT;
const W = process.env.W || 'long_sword';
const FOE = process.env.FOE || 'swordsman';
const ARENA = process.env.ARENA || 'foundry';
const SECONDS = Number(process.env.S || 20);
const DSF = Number(process.env.DSF || 1);
const SHOTS = process.env.SHOTS !== '0';
const PASSIVE = process.env.PASSIVE === '1' ? '&passive=1' : '';
const args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
(async () => {
  if (OUT) fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ args });
  const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: DSF });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  await page.addInitScript((w) => {
    try {
      localStorage.setItem('inertsiya-klinka.save.v1', JSON.stringify({ version: 1, unlocked: 12, completed: [], weapon: w, weapons: ['long_sword', 'short_sword', 'hammer'], lastMission: 1, tutorialSeen: true, settings: { swordControl: 'relative', quality: 'high', sound: false, hitMarks: true } }));
    } catch {}
  }, W);
  await page.goto(`http://localhost:4173/?training=${FOE}&arena=${ARENA}${PASSIVE}&capture=1`);
  await page.waitForFunction(() => !document.getElementById('loading'), null, { timeout: 60000 });
  await page.evaluate((band) => { window.__band = band; }, [Number(process.env.DMIN || 1.45), Number(process.env.DMAX || 1.95)]);
  await page.evaluate(() => {
    const surf = document.getElementById('surface');
    const ev = (type, id, x, y, target = surf) => target.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: x, clientY: y, pointerType: 'touch', bubbles: true, cancelable: true, isPrimary: id === 101 }));
    const Wd = innerWidth, H = innerHeight;
    const L0 = [120, H - 100], R0 = [Wd - 220, H - 160];
    // последовательность наклонов правого стика (экран: x вправо, y вниз), длительности в секундах
    const SEQ = [
      [0, 0, 0.5], [0, 0.55, 0.45], [0, 0, 0.3], // опустить клинок к линии корпуса
      [-0.45, 0, 0.5], [0, 0, 0.25], // подвести кромку малым наклоном
      [1, 0, 0.32], [0, 0, 0.35], // разогнать дугу поперёк
      [-0.75, 0.6, 0.32], [0, 0, 0.35], // сразу обратная диагональ ниже
      [0, -1, 0.3], [0, 0, 0.3], [0, 1, 0.3], [0, 0, 0.4], // поднять и рубануть сверху
      [-1, 0, 0.32], [0, 0, 0.35], [0.8, 0.5, 0.32], [0, 0, 0.45],
    ];
    window.__ap = { left: false, right: false, seqI: 0, seqT: 0, log: [], judged: -1, parryAt: -1 };
    window.__apStep = (dt) => {
      const ap = window.__ap, a = window.__app, b = a.battle;
      if (!b) return;
      const h = b.hero, t = b.sim.time;
      if (!b.sim.combat.cutDebug) b.sim.combat.cutDebug = (w, I, seg) => ap.log.push(`${b.sim.time.toFixed(2)}   почему проруб: ${w} ${seg} I=${I.toFixed(2)}`);
      // события каждого тика (за кадр проходит два тика): обёртка шага симуляции
      if (!b.sim.__wrapped) {
        b.sim.__wrapped = true;
        const orig = b.sim.tick.bind(b.sim);
        b.sim.tick = () => {
          orig();
          const tt = b.sim.time;
          for (const e of b.sim.events) {
            if (e.type === 'hit' && e.by === h.id) ap.log.push(`${tt.toFixed(2)} hit ${e.cut || e.dmg} ${e.seg} I=${e.intensity.toFixed(2)}`);
            if (e.type === 'sever') ap.log.push(`${tt.toFixed(2)} SEVER ${e.segs.join(',')}${e.mid ? ' (по сечению)' : ''}`);
            if (e.type === 'clash') ap.log.push(`${tt.toFixed(2)} clash ${e.kind}`);
            if (e.type === 'hit' && e.fighter === h.id) ap.log.push(`${tt.toFixed(2)} hero hit by foe ${e.cut || e.dmg} ${e.seg}`);
            if (e.type === 'status') ap.log.push(`${tt.toFixed(2)} status ${e.fighter} ${e.status} ${e.reason}`);
          }
        };
      }
      const e = b.enc.enemies.find((x) => x.status === 'active');
      if (!e || b.enc.outcome) {
        if (ap.left) { ev('pointerup', 101, L0[0], L0[1]); ap.left = false; }
        if (ap.right) { ev('pointerup', 102, R0[0], R0[1]); ap.right = false; }
        return;
      }
      const hp = h.pelvisPos(), epos = e.pelvisPos();
      const dist = h.distTo(e);
      if (!ap.left) { ev('pointerdown', 101, L0[0], L0[1]); ap.left = true; }
      let mag = 0;
      if (dist > window.__band[1]) mag = 0.55;
      else if (dist < window.__band[0]) mag = -0.4;
      // направление на соперника в экранных координатах камеры
      const cam = a.renderer.rig.camera;
      const p0 = hp.clone().project(cam), p1 = epos.clone().project(cam);
      let sx = p1.x - p0.x, sy = -(p1.y - p0.y);
      const sl = Math.hypot(sx, sy) || 1;
      sx /= sl; sy /= sl;
      ev('pointermove', 101, L0[0] + sx * 56 * mag, L0[1] + sy * 56 * mag);
      // отбив: соперник начал дугу
      const ea = e.arms;
      if ((ea.wState === 'prep' || ea.wState === 'strike') && ea.swingsStarted !== ap.judged && dist < 2.6) {
        ap.judged = ea.swingsStarted;
        ap.parryAt = t + (ea.wState === 'prep' ? Math.max(0, ea.wDur - ea.wT) + 0.08 : 0.02);
      }
      if (ap.parryAt > 0 && t >= ap.parryAt) {
        ap.parryAt = -1;
        const btn = document.querySelector('#hud .parry');
        if (btn) {
          const r = btn.getBoundingClientRect();
          ev('pointerdown', 103, r.x + r.width / 2, r.y + r.height / 2, btn);
          ev('pointerup', 103, r.x + r.width / 2, r.y + r.height / 2, btn);
          ap.log.push(`${t.toFixed(2)} parry`);
        }
      }
      // правый палец не отрывается: стик ведёт клинок по записанной последовательности
      if (!ap.right) { ev('pointerdown', 102, R0[0], R0[1]); ap.right = true; }
      const s = SEQ[ap.seqI % SEQ.length];
      ev('pointermove', 102, R0[0] + s[0] * 60, R0[1] + s[1] * 60);
      ap.seqT += dt;
      if (ap.seqT >= s[2]) { ap.seqT = 0; ap.seqI++; }
    };
  });
  const fps = 30;
  const frames = Math.round(SECONDS * fps);
  let shot = 0;
  for (let i = 0; i < frames; i++) {
    await page.evaluate((dt) => { window.__apStep(dt); window.__app.stepFrame(dt); }, 1 / fps);
    if (SHOTS && OUT) await page.screenshot({ path: `${OUT}/f_${String(shot++).padStart(4, '0')}.jpg`, type: 'jpeg', quality: 86 });
  }
  // крупный план следов: камера облетает каждого бойца со следами (CLOSE=1)
  if (process.env.CLOSE === '1' && OUT) {
    for (let k = 0; k < 4; k++) {
      const ok = await page.evaluate((k) => {
        const a = window.__app, b = a.battle;
        const views = [...b.renderer.fighters.values()].filter((v) => v.marks.length > 0);
        if (!views.length) return false;
        const v = views[0];
        const p = v.fighter.pelvisPos();
        const ang = (k / 4) * Math.PI * 2;
        const cam = b.renderer.rig.camera;
        cam.position.set(p.x + Math.sin(ang) * 2.6, 1.35, p.z + Math.cos(ang) * 2.6);
        cam.lookAt(p.x, 0.72, p.z);
        cam.updateMatrixWorld(true);
        b.renderer.renderer.render(b.renderer.scene, cam);
        return true;
      }, k);
      if (!ok) break;
      await page.screenshot({ path: `${OUT}/close_${k}.jpg`, type: 'jpeg', quality: 90 });
    }
  }
  const log = await page.evaluate(() => window.__ap.log);
  console.log(log.join('\n'));
  const res = await page.evaluate(() => {
    const b = window.__app.battle;
    return { outcome: b && b.enc.outcome ? b.enc.outcome.kind || JSON.stringify(b.enc.outcome) : null, stats: b ? b.sim.combat.stats : null, marks: b ? [...b.renderer.fighters.values()].map((v) => v.marks.length) : [] };
  });
  console.log('RESULT', JSON.stringify(res));
  await browser.close();
})();
