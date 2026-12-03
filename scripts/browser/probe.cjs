// Замеры правого стика по сценариям ТЗ в Chromium с эмуляцией касаний (экран 844×390, ровный шаг кадров).
// Требуется Playwright с Chromium и запущенная сборка: `npm run preview -- --port 4173`
// (прежнюю сборку для сравнения можно отдать любым статическим сервером, например на 4174).
// Запуск: BASE=http://localhost:4173 FPS=60 W=long_sword node scripts/browser/probe.cjs [stance] [down] [reverse] [duel] [duel2] [fight] [dummy] [unarmed] [arcs]
// Палец ведётся по кадрам (у каждого кадра одно событие pointermove), как у живого касания.
// fight — бой первой миссии двумя указателями «как игрок»: правый палец по видимому кончику медленно подводит клинок
// к руке мечника и бьёт быстрым ходом 36 px, иногда сразу ведёт обратно (обратный удар); левый держит дистанцию;
// на замах соперника — касание кнопки отбива. Ни ИИ героя, ни принудительного выбивания. VIDEO=папка — кадры для ролика,
// SEED=1… — другой «игрок» (пауза перед началом, длина хода 32–40 px, выдержка, порядок направлений).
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
  for (const travel of [15, 20, 25, 30, 35, 40, 45, 60]) {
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
    const rel = a.tipRel ? [a.tipRel.x, a.tipRel.y, a.tipRel.z] : null;
    return { lab, t: window.__app.battle.sim.time, tipRel: tip.y - pel.y, tgtRel: T ? T.y - pel.y : null, rel };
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
  // цель хранится в системе корпуса (высота — мировая): её сдвиг при неподвижном пальце — в мм
  const r0 = trace[firstStill].rel, r1 = trace[trace.length - 1].rel;
  const tgtDrift = r0 && r1 ? Math.hypot(r1[0] - r0[0], r1[1] - r0[1], r1[2] - r0[2]) * 1000 : null;
  const r = { down133: t133 ? t133.tipRel - base.tipRel : null, maxDown, revAt, tgtFirst, tgtDrift };
  console.log(`45 вниз → 15 вверх: за 133 мс кончик ${r.down133 >= 0 ? 'вниз' : 'вверх'} на ${Math.abs(r.down133).toFixed(0)} px; наибольший уход вниз ${maxDown.toFixed(0)} px; разворот клинка через ${revAt === null ? '—' : (revAt * 1000).toFixed(0) + ' мс'}` +
    (tgtFirst !== null ? `; цель в первом тике ${tgtFirst < 0 ? 'вверх' : 'вниз'} на ${Math.abs(tgtFirst).toFixed(1)} px; цель при неподвижном пальце за 0.4 с сдвинулась на ${tgtDrift === null ? '—' : tgtDrift.toFixed(1) + ' мм'} в системе корпуса` : ''));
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

/**
 * Бой первой миссии «как игрок» двумя указателями. Логика пальцев работает в странице по видимой картинке:
 * экранные положения кончика героя, руки соперника с мечом, дистанция и фаза удара соперника.
 */
async function fight(browser) {
  const FIGHT_S = Number(process.env.FIGHT_S || 75);
  const VIDEO = process.env.VIDEO || '';
  const { ctx, page, step } = await open(browser, 'mission=1');
  await page.evaluate(([fps, TARGET, SEED]) => {
    const b = () => window.__app.battle;
    const dt = 1 / fps;
    const R0 = [640, 225];
    // SEED > 0 — другой «игрок»: пауза перед первым касанием, длина быстрого хода 32–40 px, выдержка после удара,
    // порядок направлений (детерминированно по зерну; SEED=0 — исходный водитель)
    let rs = SEED >>> 0;
    const rnd = () => { if (!SEED) return 0.5; rs = (rs + 0x6d2b79f5) >>> 0; let x = rs; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
    const startDelay = SEED ? rnd() * 0.8 : 0;
    const dirOffset = SEED ? Math.floor(rnd() * 4) : 0;
    // подпись событий и точки касаний поверх кадра (только для записи, не часть игры)
    const ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:99999;font:600 15px system-ui,sans-serif';
    const cap = document.createElement('div');
    cap.style.cssText = 'position:absolute;left:50%;top:64px;transform:translateX(-50%);padding:4px 12px;border-radius:12px;background:rgba(20,16,12,.72);color:#ffe7b8;opacity:0;transition:none';
    ov.appendChild(cap);
    const dots = [0, 1].map(() => { const d = document.createElement('div'); d.style.cssText = 'position:absolute;width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:50%;border:2px solid rgba(255,255,255,.85);background:rgba(255,190,90,.35);display:none'; ov.appendChild(d); return d; });
    document.body.appendChild(ov);
    let capUntil = 0;
    const say = (text) => { cap.textContent = text; cap.style.opacity = '1'; capUntil = b().sim.time + 1.1; };
    const ev = window.__ev;
    const S = {
      phase: 'aim', fx: R0[0], fy: R0[1], down: false, lx: 120, ly: 300, ldown: false, n: 0, k: 0, dir: [0.6, 0.8], aimT: 0,
      strikes: 0, holdT: 0, reverse: false, parryCd: 0, foeState: 'guard', retouch: 0, lastArcs: b().hero.arms.arcsStarted,
      arcs: [], parries: 0, parryHits: 0, t0: b().sim.time, firstHit: null, events: [], len: 36, settle: 0.22,
    };
    window.__fightS = S;
    const px = window.__px;
    const foeOf = () => b().enc.enemies.find((x) => x.status === 'active') || null;
    const sim = b().sim;
    // классификация дуг героя: попадание по телу, встреча с оружием (блок) или промах
    const origTick = sim.tick.bind(sim);
    const hid = () => b().hero.id;
    sim.tick = () => {
      origTick();
      const t = sim.time;
      // новые дуги героя — по тикам: решающая дуга последнего кадра тоже в счёте
      const arcsNow = b().hero.arms.arcsStarted;
      if (arcsNow > S.lastArcs) { S.arcs.push({ t, rev: S.phase === 'reverse', hit: false, clash: false }); S.lastArcs = arcsNow; }
      for (const e of sim.events) {
        const cur = S.arcs[S.arcs.length - 1];
        const fo = b().enc.enemies[0];
        const gripNow = fo && fo.caps.weaponHand ? Math.round(fo.grip[fo.caps.weaponHand]) : 0;
        if (e.type === 'hit' && e.by === hid() && e.source === 'weapon') {
          if (cur && t - cur.t < 0.6) { cur.hit = true; cur.cut = e.cut || 'blunt'; cur.seg = e.seg; }
          if (S.firstHit === null) S.firstHit = t - S.t0;
          S.events.push({ t: t - S.t0, kind: cur && cur.rev ? 'обратный удар — попадание' : 'попадание', seg: e.seg, cut: e.cut || 'blunt', grip: gripNow, I: e.intensity });
          say(`${cur && cur.rev ? 'обратный удар — ' : ''}попадание: ${e.seg} (${e.cut === 'mark' ? 'след' : e.cut === 'deep' ? 'проруб' : e.cut === 'sever' ? 'отсечение' : 'удар'})`);
        }
        if (e.type === 'clash' && (e.attacker === hid() || e.defender === hid())) {
          if (e.kind === 'parry') {
            if (e.defender === hid()) { S.parryHits++; S.events.push({ t: t - S.t0, kind: 'отбив' }); say('отбив'); }
          } else {
            if (cur && t - cur.t < 0.6 && !cur.hit) cur.clash = true;
            S.events.push({ t: t - S.t0, kind: e.attacker === hid() ? 'блок: удар героя встретил меч' : 'блок: удар мечника встретил клинок героя', grip: gripNow, I: e.intensity });
            say(e.attacker === hid() ? 'блок: удар встретил меч соперника' : 'блок: клинок героя принял удар');
          }
        }
        if (e.type === 'disarm') { S.events.push({ t: t - S.t0, kind: 'выбивание', by: e.by === hid() ? 'герой' : e.by }); if (e.by === hid()) say('меч выбит'); }
        if (e.type === 'sever' && e.by === hid()) S.events.push({ t: t - S.t0, kind: 'отсечение', seg: e.seg });
      }
    };
    const finger = (x, y) => {
      // палец не уходит под кнопки и за край: отрыв и новое касание в центре площадки
      if (x < 470 || x > 785 || y < 70 || y > 335) {
        ev('pointerup', 102, S.fx, S.fy);
        S.down = false;
        S.retouch++;
        return;
      }
      S.fx = x; S.fy = y;
      ev('pointermove', 102, x, y);
    };
    window.__fightFrame = () => {
      const bb = b(), h = bb.hero;
      if (bb.enc.outcome) { if (S.down) { ev('pointerup', 102, S.fx, S.fy); S.down = false; } if (S.ldown) { ev('pointerup', 101, S.lx, S.ly); S.ldown = false; } return true; }
      const foe = foeOf();
      const it = window.__heroItem();
      // левый палец: дистанция 1.5–1.85 м по экранному направлению на соперника
      if (foe) {
        const dist = h.distTo(foe);
        let mag = 0;
        if (dist > 1.85) mag = 0.6; else if (dist < 1.5) mag = -0.45;
        const p0 = px(h.pelvisPos()), p1 = px(foe.pelvisPos());
        let sx = p1.x - p0.x, sy = p1.y - p0.y; const sl = Math.hypot(sx, sy) || 1; sx /= sl; sy /= sl;
        if (!S.ldown) { ev('pointerdown', 101, 120, 300); S.ldown = true; }
        S.lx = 120 + sx * 56 * mag; S.ly = 300 + sy * 56 * mag;
        ev('pointermove', 101, S.lx, S.ly);
        // отбив: соперник начал удар рядом — касание кнопки
        const fs = foe.arms.wState;
        if (fs !== S.foeState && (fs === 'strike' || fs === 'side') && dist < 2.4 && bb.sim.time > S.parryCd) {
          const btn = document.querySelector('#hud .parry');
          if (btn) { const r = btn.getBoundingClientRect(); btn.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 103, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, pointerType: 'touch', bubbles: true, cancelable: true })); btn.dispatchEvent(new PointerEvent('pointerup', { pointerId: 103, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, pointerType: 'touch', bubbles: true, cancelable: true })); }
          S.parries++;
          S.parryCd = bb.sim.time + 0.6;
        }
        S.foeState = fs;
      }
      // промах — дуга без контакта за 0.6 с
      for (const a of S.arcs) if (!a.done && bb.sim.time - a.t > 0.6) { a.done = true; if (!a.hit && !a.clash) { S.events.push({ t: a.t - S.t0, kind: a.rev ? 'обратный ход — промах' : 'промах' }); say(a.rev ? 'обратный ход мимо — промах' : 'промах'); } }
      if (bb.sim.time > capUntil) cap.style.opacity = '0';
      if (!it || !foe) return false;
      if (bb.sim.time - S.t0 < startDelay) return false;
      if (!S.down) { ev('pointerdown', 102, R0[0], R0[1]); S.down = true; S.fx = R0[0]; S.fy = R0[1]; return false; }
      const tip = px(it.tip);
      // цель: сначала корпус и ноги (знакомство с ударом), затем кисть и предплечье с мечом (выбить меч); без меча — грудь
      const wh = foe.caps.weaponHand;
      const bodyHits = S.arcs.filter((a) => a.hit).length;
      const mode = TARGET === 'mixed' ? (bodyHits >= 2 || bb.sim.time - S.t0 > 12 ? 'sword' : 'body') : TARGET;
      const bodySeg = ['chest', 'thighL', 'upperArmL', 'pelvis'][S.strikes % 4];
      const P = wh && mode === 'sword'
        ? px(foe.rag.seg[wh === 'R' ? 'handR' : 'handL'].cache.pos.clone().lerp(foe.rag.seg[wh === 'R' ? 'foreArmR' : 'foreArmL'].cache.pos, 0.4))
        : px((foe.rag.seg[bodySeg].attached ? foe.rag.seg[bodySeg] : foe.rag.seg.chest).cache.pos);
      const ph = px(h.pelvisPos()), pf = px(foe.pelvisPos());
      const side = Math.sign(pf.x - ph.x) || 1;
      if (S.phase === 'aim') {
        S.aimT += dt;
        // точка начала хода — с противоположной стороны цели по направлению удара
        const A = [P.x - S.dir[0] * 75, P.y - S.dir[1] * 75];
        const vx = A[0] - tip.x, vy = A[1] - tip.y, vl = Math.hypot(vx, vy);
        // медленный ход пальца: до 85 px/с (прицел, без дуги)
        const sp = Math.min(85 * dt, vl * 0.25);
        if (vl > 1) finger(S.fx + (vx / vl) * sp, S.fy + (vy / vl) * sp);
        if ((vl < 30 && S.aimT > 0.25) || S.aimT > 1.0) { S.phase = 'strike'; S.n = Math.max(2, Math.round(0.067 * fps)); S.k = 0; S.aimT = 0; S.len = SEED ? 32 + rnd() * 8 : 36; }
      } else if (S.phase === 'strike' || S.phase === 'reverse') {
        const len = S.phase === 'strike' ? S.len : S.len - 6;
        const d = S.phase === 'strike' ? S.dir : [-S.dir[0], -S.dir[1]];
        finger(S.fx + (d[0] * len) / S.n, S.fy + (d[1] * len) / S.n);
        S.k++;
        if (S.k >= S.n) {
          if (S.phase === 'strike' && S.reverse) { S.phase = 'reverse'; S.k = 0; }
          else { S.phase = 'settle'; S.holdT = 0; }
        }
      } else if (S.phase === 'settle') {
        S.holdT += dt;
        if (S.holdT > S.settle) {
          S.strikes++;
          S.settle = SEED ? 0.14 + rnd() * 0.16 : 0.22;
          // следующий удар: сверху наискось к сопернику, горизонтально к нему, снизу вверх; каждый второй — с обратным ходом
          const opts = [[0.45 * side, 0.89], [side, 0.15], [0.55 * side, -0.83], [-0.3 * side, 0.95]];
          S.dir = opts[(S.strikes + dirOffset) % opts.length];
          S.reverse = S.strikes % 2 === 1;
          S.phase = 'aim';
        }
      }
      dots[0].style.display = S.down ? 'block' : 'none'; dots[0].style.left = S.fx + 'px'; dots[0].style.top = S.fy + 'px';
      dots[1].style.display = S.ldown ? 'block' : 'none'; dots[1].style.left = S.lx + 'px'; dots[1].style.top = S.ly + 'px';
      return false;
    };
  }, [FPS, process.env.TARGET || 'mixed', Number(process.env.SEED || 0)]);
  const total = frames(FIGHT_S);
  const every = Math.max(1, Math.round(FPS / 30));
  let fr = 0, shot = 0;
  if (VIDEO) require('fs').mkdirSync(VIDEO, { recursive: true });
  while (fr < total) {
    const batch = VIDEO ? every : 10;
    const done = await page.evaluate(([n, dtt]) => {
      for (let i = 0; i < n; i++) {
        if (window.__fightFrame()) return true;
        window.__app.stepFrame(dtt);
      }
      return false;
    }, [batch, 1 / FPS]);
    fr += batch;
    if (VIDEO) await page.screenshot({ path: `${VIDEO}/f${String(shot++).padStart(5, '0')}.jpg`, type: 'jpeg', quality: 80 });
    if (done) {
      // итоговый экран ~1.5 с
      for (let i = 0; i < (VIDEO ? 45 : 0); i++) {
        await page.evaluate(([n, dtt]) => { for (let j = 0; j < n; j++) window.__app.stepFrame(dtt); }, [every, 1 / FPS]);
        await page.screenshot({ path: `${VIDEO}/f${String(shot++).padStart(5, '0')}.jpg`, type: 'jpeg', quality: 80 });
      }
      break;
    }
  }
  const r = await page.evaluate(() => {
    const b = window.__app.battle, S = window.__fightS;
    const arcs = S.arcs;
    return {
      dur: b.sim.time - S.t0, outcome: b.enc.outcome, outcomeAt: b.enc.outcome ? b.enc.outcomeAt - S.t0 : null, decisive: b.enc.decisive || '',
      objective: !!b.enc.objectiveDone, arcs: arcs.length, revArcs: arcs.filter((a) => a.rev).length,
      bodyHits: arcs.filter((a) => a.hit).length, revHits: arcs.filter((a) => a.rev && a.hit).length,
      blocks: arcs.filter((a) => a.clash && !a.hit).length, misses: arcs.filter((a) => a.done && !a.hit && !a.clash).length,
      allClashes: S.events.filter((e) => e.kind.startsWith('блок')).length, parryPresses: S.parries, parries: S.parryHits,
      firstHit: S.firstHit, retouch: S.retouch, strikes: S.strikes, events: S.events,
    };
  });
  console.log(`бой «как игрок» (${FPS} кадров/с): ${r.dur.toFixed(1)} с, исход ${r.outcome || '—'}${r.outcomeAt !== null ? ' через ' + r.outcomeAt.toFixed(1) + ' с' : ''}${r.decisive ? ' · ' + r.decisive : ''}; ` +
    `дуг ${r.arcs} (обратных ${r.revArcs}), попаданий по телу ${r.bodyHits} (обратным ходом ${r.revHits}), блоков ${r.blocks} (встреч оружия всего ${r.allClashes}), промахов ${r.misses}, ` +
    `отбивов ${r.parries} из ${r.parryPresses} нажатий, первое попадание ${r.firstHit === null ? '—' : r.firstHit.toFixed(1) + ' с'}, новых касаний у края ${r.retouch}`);
  for (const e of r.events) console.log(`  ${e.t.toFixed(2)} с  ${e.kind}${e.seg ? ' ' + e.seg : ''}${e.cut ? ' (' + e.cut + ')' : ''}${e.by !== undefined ? ' · ' + e.by : ''}${e.I !== undefined ? ' · сила ' + e.I.toFixed(2) : ''}${e.grip !== undefined ? ' · хват мечника ' + e.grip : ''}`);
  await ctx.close();
  return r;
}

/** Манекен: одна и та же косая линия через корпус медленно и быстро — что даёт контакт. */
async function dummy(browser) {
  const { ctx, page, step } = await open(browser, 'training=dummy&passive=1&foe=&arena=yard');
  const res = await page.evaluate(async ([fps]) => {
    const b = () => window.__app.battle;
    const dt = 1 / fps;
    const ev = window.__ev, px = window.__px;
    const h = b().hero, d = b().enc.enemies[0];
    const stepN = (n) => { for (let i = 0; i < n; i++) window.__app.stepFrame(dt); };
    // подойти на 1.45–1.6 м левым пальцем
    ev('pointerdown', 101, 120, 300);
    for (let i = 0; i < fps * 4; i++) {
      const dist = h.distTo(d);
      if (dist < 1.6) break;
      const p0 = px(h.pelvisPos()), p1 = px(d.pelvisPos());
      let sx = p1.x - p0.x, sy = p1.y - p0.y; const sl = Math.hypot(sx, sy) || 1;
      ev('pointermove', 101, 120 + (sx / sl) * 34, 300 + (sy / sl) * 34);
      stepN(1);
    }
    ev('pointerup', 101, 120, 300);
    stepN(Math.round(fps * 0.8));
    const out = {};
    const hits = [];
    const sim = b().sim;
    const orig = sim.tick.bind(sim);
    sim.tick = () => { orig(); for (const e of sim.events) if (e.type === 'hit' && e.fighter === d.id) hits.push({ t: sim.time, seg: e.seg, cut: e.cut || 'blunt', I: e.intensity }); };
    for (const mode of ['slow', 'fast']) {
      const R0 = [640, 220];
      let fx = R0[0], fy = R0[1];
      ev('pointerdown', 102, fx, fy);
      stepN(2);
      const it = window.__heroItem();
      const torso = () => px(d.rag.seg.chest.cache.pos.clone().lerp(d.rag.seg.pelvis.cache.pos, 0.5));
      // медленно подвести кончик выше корпуса
      for (let i = 0; i < fps * 1.5; i++) {
        const T = torso(), tip = px(it.tip);
        const A = [T.x - 25, T.y - 95];
        const vx = A[0] - tip.x, vy = A[1] - tip.y, vl = Math.hypot(vx, vy);
        if (vl < 12) break;
        const sp = Math.min(70 * dt, vl * 0.25);
        fx += (vx / vl) * sp; fy += (vy / vl) * sp;
        ev('pointermove', 102, fx, fy);
        stepN(1);
      }
      stepN(Math.round(fps * 0.3));
      const arcs0 = h.arms.arcsStarted, n0 = hits.length, t0 = sim.time;
      const dir = [0.25, 0.97];
      const len = mode === 'slow' ? 55 : 36;
      const frames = mode === 'slow' ? Math.round((len / 60) * fps) : Math.max(2, Math.round(0.067 * fps));
      let maxTip = 0, prev = it.tip.clone();
      for (let i = 0; i < frames; i++) {
        fx += (dir[0] * len) / frames; fy += (dir[1] * len) / frames;
        ev('pointermove', 102, fx, fy);
        stepN(1);
        maxTip = Math.max(maxTip, it.tip.distanceTo(prev) / dt); prev = it.tip.clone();
      }
      for (let i = 0; i < fps * 0.5; i++) { stepN(1); maxTip = Math.max(maxTip, it.tip.distanceTo(prev) / dt); prev = it.tip.clone(); }
      ev('pointerup', 102, fx, fy);
      out[mode] = { arcs: h.arms.arcsStarted - arcs0, hits: hits.slice(n0).map((x) => ({ t: +(x.t - t0).toFixed(3), seg: x.seg, cut: x.cut, I: +x.I.toFixed(2) })), maxTip: +maxTip.toFixed(1), finger: `${len} px за ${(frames / fps * 1000).toFixed(0)} мс` };
      stepN(Math.round(fps * 1.0));
    }
    return out;
  }, [FPS]);
  for (const mode of ['slow', 'fast']) {
    const r = res[mode];
    console.log(`манекен · ${mode === 'slow' ? 'медленно' : 'быстро'} (${r.finger}): дуг ${r.arcs}, пик кончика ${r.maxTip} м/с, контакт: ${r.hits.length ? r.hits.map((x) => `${x.seg} ${x.cut} (сила ${x.I})`).join(', ') : 'без последствий'}`);
  }
  await ctx.close();
  return res;
}

/**
 * Дуги по таблице ТЗ в пустой тренировке: четыре курса × быстрый ход вправо / вверх / по диагонали, крайние позы
 * (медленно к верхнему и нижнему пределу, затем быстрый ход обратно), обратные дуги одним касанием на месте и на ходу,
 * палец у края экрана — отрыв и новое касание в середине площадки. Сдвиг кончика — в пикселях экрана.
 */
async function arcs(browser) {
  const { ctx, page } = await open(browser, 'training=none&arena=yard');
  const res = await page.evaluate(([fps]) => {
    const b = () => window.__app.battle;
    const dt = 1 / fps;
    const ev = window.__ev;
    const h = b().hero;
    const stepN = (n) => { for (let i = 0; i < n; i++) window.__app.stepFrame(dt); };
    const nF = (s) => Math.max(1, Math.round(s * fps));
    const tip = () => window.__tip();
    const arcsNow = () => h.arms.arcsStarted;
    let fx = 640, fy = 230;
    const touch = (x = 640, y = 230) => { fx = x; fy = y; ev('pointerdown', 102, fx, fy); stepN(2); };
    const lift = () => ev('pointerup', 102, fx, fy);
    // ход пальца на (dx, dy) px за s секунд, одно событие на кадр
    const stroke = (dx, dy, s) => { const n = nF(s); for (let i = 1; i <= n; i++) { fx += dx / n; fy += dy / n; ev('pointermove', 102, fx, fy); stepN(1); } };
    const hold = (s) => stepN(nF(s));
    const meas = (fn) => { const p0 = tip(), a0 = arcsNow(); fn(); const p1 = tip(); return { dx: Math.round(p1.x - p0.x), dy: Math.round(p0.y - p1.y), arcs: arcsNow() - a0 }; };
    hold(0.7);
    const out = { headings: [], extreme: {}, reverse: [], edge: {} };
    for (const [name, wx, wy] of [['вправо', 1, 0], ['к камере', 0, 1], ['влево', -1, 0], ['от камеры', 0, -1]]) {
      ev('pointerdown', 101, 120, 300); ev('pointermove', 101, 120 + wx * 50, 300 + wy * 50); hold(0.47); ev('pointerup', 101, 120 + wx * 50, 300 + wy * 50); hold(0.4);
      touch();
      const cmds = [];
      for (const [cmd, sx, sy] of [['вправо', 35, 0], ['вверх', 0, -35], ['диагональ ↙', -25, 25]]) {
        cmds.push({ cmd, ...meas(() => { stroke(sx, sy, 0.1); hold(0.25); }) });
        hold(0.2);
      }
      lift(); hold(0.3);
      out.headings.push({ name, cmds });
    }
    // крайние позы: медленно (67 px/с) к верхнему пределу и быстрый ход вниз; медленно к нижнему и быстрый вверх
    touch();
    let a0 = arcsNow();
    for (let k = 0; k < 4; k++) { stroke(0, -40, 0.6); hold(0.1); }
    out.extreme.slowArcs = arcsNow() - a0;
    out.extreme.down = meas(() => { stroke(0, 35, 0.1); hold(0.25); });
    a0 = arcsNow();
    for (let k = 0; k < 5; k++) { stroke(0, 40, 0.6); hold(0.1); }
    out.extreme.slowArcs += arcsNow() - a0;
    out.extreme.up = meas(() => { stroke(0, -35, 0.1); hold(0.25); });
    lift(); hold(0.4);
    // обратная дуга одним касанием: на месте и на ходу
    for (const walk of [false, true]) {
      if (walk) { ev('pointerdown', 101, 120, 300); ev('pointermove', 101, 150, 270); hold(0.3); }
      touch();
      hold(0.2);
      const a = arcsNow();
      stroke(-35, 0, 0.1); stroke(35, 5, 0.1); hold(0.3);
      out.reverse.push({ walk, arcs: arcsNow() - a });
      lift();
      if (walk) ev('pointerup', 101, 150, 270);
      hold(0.4);
    }
    // палец у правого края: дошёл до края медленно, отрыв, новое касание в середине — касание не бьёт, ход продолжается
    touch(815, 230);
    const p0 = tip();
    a0 = arcsNow();
    stroke(25, 0, 0.35);
    lift(); hold(0.15);
    touch(600, 230); hold(0.2);
    out.edge.arcs = arcsNow() - a0;
    stroke(30, 0, 0.45); hold(0.2);
    out.edge.dx = Math.round(tip().x - p0.x);
    lift();
    return out;
  }, [FPS]);
  for (const r of res.headings) console.log(`курс «${r.name}»: ${r.cmds.map((c) => `${c.cmd} ${c.dx >= 0 ? '+' : ''}${c.dx} px вправо, ${c.dy >= 0 ? '+' : ''}${c.dy} px вверх, дуг ${c.arcs}`).join(' | ')}`);
  const e = res.extreme;
  console.log(`крайние позы: медленный подъём и спуск — дуг ${e.slowArcs}; от верхнего предела быстро вниз ${-e.down.dy} px, дуг ${e.down.arcs}; от нижнего быстро вверх ${e.up.dy} px, дуг ${e.up.arcs}`);
  for (const r of res.reverse) console.log(`обратная дуга одним касанием ${r.walk ? 'на ходу' : 'на месте'}: дуг ${r.arcs}`);
  console.log(`у края экрана: отрыв и новое касание — дуг ${res.edge.arcs}, кончик продолжил ход вправо на ${res.edge.dx} px`);
  await ctx.close();
  return res;
}

/** Без оружия: «Бросить» удержанием кнопки, затем тап, четыре свайпа и удержание без движения у пешки. */
async function unarmed(browser) {
  const { ctx, page } = await open(browser, 'training=dummy&passive=1&foe=&arena=yard');
  const res = await page.evaluate(async ([fps]) => {
    const b = () => window.__app.battle;
    const dt = 1 / fps;
    const ev = window.__ev, px = window.__px;
    const h = b().hero, d = b().enc.enemies[0];
    const stepN = (n) => { for (let i = 0; i < n; i++) window.__app.stepFrame(dt); };
    // бросить оружие: удержание кнопки 400 мс по настоящему времени, кадры идут
    stepN(10);
    const btn = document.querySelector('#hud .pickup');
    const label = btn ? btn.textContent : '';
    btn.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 104, pointerType: 'touch', bubbles: true, cancelable: true }));
    const t0 = performance.now();
    while (performance.now() - t0 < 470) stepN(1);
    btn.dispatchEvent(new PointerEvent('pointerup', { pointerId: 104, pointerType: 'touch', bubbles: true, cancelable: true }));
    stepN(Math.round(fps * 0.6));
    const dropped = !h.caps.weaponHand;
    // подойти на ~1 м левым пальцем
    ev('pointerdown', 101, 120, 300);
    for (let i = 0; i < fps * 5; i++) {
      if (h.distTo(d) < 1.0) break;
      const p0 = px(h.pelvisPos()), p1 = px(d.pelvisPos());
      const sx = p1.x - p0.x, sy = p1.y - p0.y, sl = Math.hypot(sx, sy) || 1;
      ev('pointermove', 101, 120 + (sx / sl) * 34, 300 + (sy / sl) * 34);
      stepN(1);
    }
    ev('pointerup', 101, 120, 300);
    stepN(Math.round(fps * 0.8));
    const hits = [];
    const sim = b().sim;
    const orig = sim.tick.bind(sim);
    sim.tick = () => { orig(); for (const e of sim.events) if (e.type === 'hit' && e.fighter === d.id && e.by === h.id) hits.push({ seg: e.seg, src: e.source, I: e.intensity }); };
    const out = [];
    const R = [640, 220];
    const gestures = [['тап', 0, 0, 3], ['свайп вверх', 0, -40, 4], ['свайп вниз', 0, 40, 4], ['свайп влево', -40, 0, 4], ['свайп вправо', 40, 0, 4], ['удержание 1 с без движения', 0, 0, 60]];
    for (const [name, gx, gy, n] of gestures) {
      const s0 = h.arms.swingsStarted, a0 = h.arms.arcsStarted, n0 = hits.length;
      ev('pointerdown', 102, R[0], R[1]);
      for (let i = 1; i <= n; i++) { ev('pointermove', 102, R[0] + (gx * i) / n, R[1] + (gy * i) / n); stepN(1); }
      ev('pointerup', 102, R[0] + gx, R[1] + gy);
      stepN(Math.round(fps * 1.1));
      out.push({ name, strikes: h.arms.swingsStarted - s0, arcs: h.arms.arcsStarted - a0, dir: h.arms.attackDir, hits: hits.slice(n0).map((x) => `${x.seg} (${x.src}, сила ${x.I.toFixed(2)})`) });
    }
    return { label, dropped, dist: h.distTo(d), out };
  }, [FPS]);
  console.log(`без оружия: кнопка «${res.label}» удержанием — оружие ${res.dropped ? 'брошено' : 'НЕ брошено'}, до пешки ${res.dist.toFixed(2)} м`);
  for (const g of res.out) console.log(`  ${g.name}: ударов ${g.strikes}${g.strikes ? ' (' + g.dir + ')' : ''}, контакт: ${g.hits.length ? g.hits.join(', ') : '—'}`);
  await ctx.close();
  return res;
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
  if (want.includes('fight')) res.fight = await fight(browser);
  if (want.includes('dummy')) res.dummy = await dummy(browser);
  if (want.includes('unarmed')) res.unarmed = await unarmed(browser);
  if (want.includes('arcs')) res.arcs = await arcs(browser);
  if (process.env.JSON) console.log('JSON ' + JSON.stringify(res));
  await browser.close();
})();
