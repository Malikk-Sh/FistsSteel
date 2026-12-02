// Замеры правого стика по сценариям ТЗ в Chromium с эмуляцией касаний (экран 844×390, ровный шаг кадров).
// Требуется Playwright с Chromium и запущенная сборка: `npm run preview -- --port 4173`
// (прежнюю сборку для сравнения можно отдать любым статическим сервером, например на 4174).
// Запуск: BASE=http://localhost:4173 FPS=60 W=long_sword node scripts/browser/probe.cjs [stance] [down] [reverse] [duel] [duel2]
// Палец ведётся по кадрам (у каждого кадра одно событие pointermove), как у живого касания.
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://localhost:4173';
const FPS = Number(process.env.FPS || 60);
const W = process.env.W || 'long_sword';
const HERO = process.env.HERO || 'right';
const DUEL_S = Number(process.env.DUEL_S || 20);
const args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const want = process.argv.slice(2);
const runAll = want.length === 0;

async function open(browser, query) {
  const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  await page.addInitScript((w) => {
    try {
      localStorage.setItem('inertsiya-klinka.save.v1', JSON.stringify({ version: 1, unlocked: 12, completed: [], weapon: w, weapons: ['long_sword', 'short_sword', 'hammer'], lastMission: 1, tutorialSeen: true, settings: { quality: 'low', sound: false } }));
    } catch {}
  }, W);
  await page.goto(`${BASE}/?${query}&capture=1${HERO === 'left' ? '&hero=left' : ''}`);
  await page.waitForFunction(() => !document.getElementById('loading') && window.__app && window.__app.battle, null, { timeout: 60000 });
  await page.evaluate(() => {
    const surf = document.getElementById('surface');
    window.__ev = (type, id, x, y) => surf.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: x, clientY: y, pointerType: 'touch', bubbles: true, cancelable: true, isPrimary: id === 101 }));
    const b = () => window.__app.battle;
    window.__px = (p) => {
      const q = p.clone().project(b().renderer.rig.camera);
      return { x: ((q.x + 1) / 2) * innerWidth, y: ((1 - q.y) / 2) * innerHeight };
    };
    window.__heroItem = () => { const h = b().hero; return h.caps.weaponHand ? h.hands[h.caps.weaponHand] : null; };
    window.__tip = () => { const it = window.__heroItem(); return it ? window.__px(it.tip) : null; };
    window.__pel = () => window.__px(b().hero.pelvisPos());
    window.__arcs = () => b().hero.arms.arcsStarted;
    // левый палец держит дистанцию 1.45–1.95 м по экранному направлению на соперника (как живой игрок)
    let keepDown = false;
    window.__keep = () => {
      const bb = b(), h = bb.hero;
      const e = bb.enc.enemies.find((x) => x.status === 'active');
      if (!e || bb.enc.outcome) return;
      const dist = h.distTo(e);
      let mag = 0;
      if (dist > 1.95) mag = 0.55;
      else if (dist < 1.45) mag = -0.4;
      const cam = bb.renderer.rig.camera;
      const p0 = h.pelvisPos().clone().project(cam), p1 = e.pelvisPos().clone().project(cam);
      let sx = p1.x - p0.x, sy = -(p1.y - p0.y);
      const sl = Math.hypot(sx, sy) || 1;
      sx /= sl; sy /= sl;
      if (!keepDown) { window.__ev('pointerdown', 101, 120, 300); keepDown = true; }
      window.__ev('pointermove', 101, 120 + sx * 56 * mag, 300 + sy * 56 * mag);
    };
    // журнал событий героя по тикам
    window.__log = { hits: [], clashes: [], disarms: [], severs: [] };
    const sim = b().sim;
    if (!sim.__wrapped) {
      sim.__wrapped = true;
      const orig = sim.tick.bind(sim);
      sim.tick = () => {
        orig();
        const hid = b().hero.id, t = sim.time;
        for (const e of sim.events) {
          if (e.type === 'hit' && e.by === hid && e.source === 'weapon') window.__log.hits.push({ t, seg: e.seg, cut: e.cut || e.dmg, I: e.intensity });
          if (e.type === 'clash' && (e.attacker === hid || e.defender === hid)) window.__log.clashes.push({ t, kind: e.kind, I: e.intensity });
          if (e.type === 'disarm') window.__log.disarms.push({ t, fighter: e.fighter, by: e.by });
          if (e.type === 'sever') window.__log.severs.push({ t, fighter: e.fighter, by: e.by, seg: e.seg });
        }
      };
    }
  });
  const ev = (type, id, x, y) => page.evaluate(([t, i, a, c]) => window.__ev(t, i, a, c), [type, id, x, y]);
  const step = (n = 1) => page.evaluate(([k, dt]) => { for (let i = 0; i < k; i++) window.__app.stepFrame(dt); }, [n, 1 / FPS]);
  return { ctx, page, ev, step };
}

const frames = (s) => Math.max(1, Math.round(s * FPS));
const R0 = [640, 230];
const L0 = [120, 300];

async function stance(browser) {
  const out = {};
  for (const [name, q] of [['пустая тренировка', 'training=none&arena=yard'], ['первая дуэль', 'mission=1']]) {
    const { ctx, page, step } = await open(browser, q);
    await step(frames(1.5));
    const r = await page.evaluate(() => {
      const it = window.__heroItem();
      const tip = window.__px(it.tip), grip = window.__px(it.cache.pos);
      return { tipX: tip.x, tipY: tip.y, gripY: grip.y, H: innerHeight, W: innerWidth };
    });
    out[name] = r;
    console.log(`стойка · ${name}: острие x=${r.tipX.toFixed(0)} y=${r.tipY.toFixed(0)} (${r.tipY < 0 ? `на ${(-r.tipY).toFixed(0)} px выше кадра` : `${r.tipY.toFixed(0)} px от верхней кромки`}), хват y=${r.gripY.toFixed(0)}`);
    await ctx.close();
  }
  return out;
}

async function down(browser) {
  const out = [];
  for (const travel of [25, 30, 35, 40, 45, 60]) {
    const { ctx, page, ev, step } = await open(browser, 'training=none&arena=yard');
    await step(frames(1.5));
    const t0 = await page.evaluate(() => ({ tip: window.__tip(), pel: window.__pel(), arcs: window.__arcs() }));
    await ev('pointerdown', 102, R0[0], R0[1]);
    await step(1);
    // палец уходит вниз за 5 кадров (~80 мс) и держится до 0.30 с от начала движения
    const n = frames(0.083);
    for (let i = 1; i <= n; i++) {
      await ev('pointermove', 102, R0[0], R0[1] + (travel * i) / n);
      await step(1);
    }
    await step(frames(0.30) - n);
    const t1 = await page.evaluate(() => ({ tip: window.__tip(), pel: window.__pel(), arcs: window.__arcs() }));
    await ev('pointerup', 102, R0[0], R0[1] + travel);
    await step(frames(0.2));
    const dy = (t1.tip.y - t1.pel.y) - (t0.tip.y - t0.pel.y);
    const dx = (t1.tip.x - t1.pel.x) - (t0.tip.x - t0.pel.x);
    out.push({ travel, dy, dx, arcs: t1.arcs - t0.arcs });
    console.log(`ход ${travel} px вниз, 0.30 с: кончик относительно таза ${dy >= 0 ? 'вниз' : 'вверх'} на ${Math.abs(dy).toFixed(0)} px (вбок ${dx.toFixed(0)}), дуг ${t1.arcs - t0.arcs}`);
    await ctx.close();
  }
  return out;
}

async function reverse(browser) {
  const { ctx, page, ev, step } = await open(browser, 'training=none&arena=yard');
  await step(frames(1.5));
  await ev('pointerdown', 102, R0[0], R0[1]);
  await step(1);
  const n = frames(0.083);
  for (let i = 1; i <= n; i++) {
    await ev('pointermove', 102, R0[0], R0[1] + (45 * i) / n);
    await step(1);
  }
  await step(frames(0.15));
  // 15 px вверх за 3 кадра, затем палец неподвижен
  const trace = [];
  const rec = async (label) => trace.push(await page.evaluate((lab) => {
    const a = window.__app.battle.hero.arms, tip = window.__tip(), pel = window.__pel();
    const T = a.tipTargetWorld ? window.__px(a.tipTargetWorld()) : null;
    return { lab, t: window.__app.battle.sim.time, tipRel: tip.y - pel.y, tgtRel: T ? T.y - pel.y : null };
  }, label));
  await rec('до');
  const m = 3;
  for (let i = 1; i <= m; i++) {
    await ev('pointermove', 102, R0[0], R0[1] + 45 - (15 * i) / m);
    await step(1);
    await rec(`вверх ${i}`);
  }
  for (let i = 0; i < frames(0.4); i++) {
    await step(1);
    await rec('стоит');
  }
  await ev('pointerup', 102, R0[0], R0[1] + 30);
  await ctx.close();
  const base = trace[0];
  // путь кончика вниз после разворота пальца и время до разворота фактического клинка (минимум по экрану)
  let maxDown = 0, revAt = null;
  for (const s of trace.slice(1)) {
    const d = s.tipRel - base.tipRel; // + вниз
    if (d > maxDown) maxDown = d;
  }
  for (let i = 2; i < trace.length; i++) {
    if (trace[i].tipRel < trace[i - 1].tipRel - 0.5 && revAt === null) revAt = trace[i - 1].t - base.t;
  }
  const t133 = trace.find((s) => s.t - base.t >= 0.133 - 1e-6);
  const tgtFirst = trace[1].tgtRel !== null && base.tgtRel !== null ? trace[1].tgtRel - base.tgtRel : null;
  const firstStill = trace.findIndex((s) => s.lab === 'стоит');
  const tgtDrift = trace[firstStill].tgtRel !== null ? trace[trace.length - 1].tgtRel - trace[firstStill].tgtRel : null;
  const r = { down133: t133 ? t133.tipRel - base.tipRel : null, maxDown, revAt, tgtFirst, tgtDrift };
  console.log(`45 вниз → 15 вверх: за 133 мс кончик ${r.down133 >= 0 ? 'вниз' : 'вверх'} на ${Math.abs(r.down133).toFixed(0)} px; наибольший уход вниз ${maxDown.toFixed(0)} px; разворот клинка через ${revAt === null ? '—' : (revAt * 1000).toFixed(0) + ' мс'}` +
    (tgtFirst !== null ? `; цель в первом тике ${tgtFirst < 0 ? 'вверх' : 'вниз'} на ${Math.abs(tgtFirst).toFixed(1)} px; дрейф цели при неподвижном пальце ${tgtDrift.toFixed(1)} px` : ''));
  return r;
}

/** Первая дуэль: короткое сближение, затем правый палец держит каждое направление 0.30 с и меняет диагонали. */
async function duel(browser, keepDistance) {
  const { ctx, page, ev, step } = await open(browser, 'mission=1');
  await step(frames(0.5));
  // сближение: левый палец вправо (к сопернику) ~1 с
  await ev('pointerdown', 101, L0[0], L0[1]);
  await ev('pointermove', 101, L0[0] + 50, L0[1]);
  await step(frames(1.0));
  if (!keepDistance) await ev('pointerup', 101, L0[0] + 50, L0[1]);
  const dirs = [[1, 1], [-1, -1], [-1, 1], [1, -1]];
  await ev('pointerdown', 102, R0[0], R0[1]);
  const t0 = await page.evaluate(() => ({ t: window.__app.battle.sim.time, arcs: window.__arcs() }));
  let k = 0, fr = 0, cur = [0, 0];
  const total = frames(DUEL_S);
  while (fr < total) {
    const st = await page.evaluate(() => ({ out: window.__app.battle.enc.outcome }));
    if (st.out) break;
    const d = dirs[k % dirs.length];
    const tgt = [d[0] * 0.7071 * 60, d[1] * 0.7071 * 60];
    // переход пальца к новому направлению за 3 кадра, затем удержание до 0.30 с
    const n = 3;
    for (let i = 1; i <= n; i++) {
      const x = cur[0] + ((tgt[0] - cur[0]) * i) / n, y = cur[1] + ((tgt[1] - cur[1]) * i) / n;
      await ev('pointermove', 102, R0[0] + x, R0[1] + y);
      if (keepDistance) await page.evaluate(() => window.__keep && window.__keep());
      await step(1);
      fr++;
    }
    cur = tgt;
    for (let i = n; i < frames(0.3); i++) {
      if (keepDistance) await page.evaluate(() => window.__keep && window.__keep());
      await step(1);
      fr++;
    }
    k++;
  }
  const r = await page.evaluate((t0) => {
    const b = window.__app.battle, L = window.__log;
    return {
      dur: b.sim.time - t0.t, arcs: window.__arcs() - t0.arcs, hits: L.hits.length, clashes: L.clashes.length,
      firstHit: L.hits.length ? L.hits[0].t - t0.t : null, outcome: b.enc.outcome, outcomeAt: b.enc.outcome ? b.enc.outcomeAt - t0.t : null,
      cuts: L.hits.map((h) => `${h.seg}:${h.cut}`).join(' '), disarms: L.disarms.length,
    };
  }, t0);
  console.log(`первая дуэль${keepDistance ? ' (левый палец держит дистанцию)' : ''}: ${r.dur.toFixed(1)} с, дуг ${r.arcs}, попаданий по телу ${r.hits}, столкновений оружия ${r.clashes}, первое попадание ${r.firstHit === null ? '—' : r.firstHit.toFixed(1) + ' с'}, исход ${r.outcome || '—'}${r.outcomeAt ? ' через ' + r.outcomeAt.toFixed(1) + ' с' : ''}${r.cuts ? ' · ' + r.cuts : ''}`);
  await ctx.close();
  return r;
}

(async () => {
  const browser = await chromium.launch({ args });
  const res = { base: BASE, fps: FPS, weapon: W };
  console.log(`сборка ${BASE}, ${FPS} кадров/с, ${W}, эмуляция касаний Chromium 844×390`);
  if (runAll || want.includes('stance')) res.stance = await stance(browser);
  if (runAll || want.includes('down')) res.down = await down(browser);
  if (runAll || want.includes('reverse')) res.reverse = await reverse(browser);
  if (runAll || want.includes('duel')) res.duel = await duel(browser, false);
  if (runAll || want.includes('duel2')) res.duel2 = await duel(browser, true);
  if (process.env.JSON) console.log('JSON ' + JSON.stringify(res));
  await browser.close();
})();
