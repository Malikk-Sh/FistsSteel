// Замеры правого стика по сценариям ТЗ в Chromium с эмуляцией касаний (экран 844×390, ровный шаг кадров).
// Требуется Playwright с Chromium и запущенная сборка: `npm run preview -- --port 4173`
// (прежнюю сборку для сравнения можно отдать любым статическим сервером, например на 4174).
// Запуск: BASE=http://localhost:4173 FPS=60 W=long_sword node scripts/browser/probe.cjs [stance] [down] [reverse] [duel] [duel2] [fight] [dummy] [unarmed] [arcs] [pickup] [replay]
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
  if (process.env.DBG) {
    page.on('console', (m) => console.log('PAGE', m.text()));
    await page.addInitScript(() => { window.__DBG = true; });
  }
  await page.addInitScript((w) => {
    try {
      localStorage.setItem('inertsiya-klinka.save.v1', JSON.stringify({ version: 1, unlocked: 12, completed: [], weapon: w, weapons: ['long_sword', 'short_sword', 'hammer'], lastMission: 1, tutorialSeen: true, settings: { swordControl: 'relative', quality: 'low', sound: false } }));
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
    const side = window.__app.battle.hero.caps.weaponHand;
    const T = side ? window.__px(a.goals[side].pos) : null;
    const rel = a.handRel?.toArray() ?? null;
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
  // цель кисти хранится относительно плеча: её сдвиг при неподвижном пальце — в мм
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
  // MODE=tech — точный технический прогон: цель по костям, отбив по внутреннему состоянию атаки соперника;
  // MODE=view — оценка удобства: цель по видимому силуэту, отбив по видимому замаху с реакцией человека.
  const MODE = process.env.MODE || 'tech';
  // E2E=1 — касания через сенсорные события браузера (CDP): браузер сам находит элемент под пальцем.
  const E2E = process.env.E2E === '1';
  const MISSION = Number(process.env.MISSION || 1);
  const { ctx, page } = await open(browser, `mission=${MISSION}`);
  const cdp = E2E ? await ctx.newCDPSession(page) : null;
  await page.evaluate(([fps, TARGET, SEED, MODE, CAPS, TRACEZ]) => {
    const b = () => window.__app.battle;
    const dt = 1 / fps;
    const R0 = [640, 225];
    const L0 = [120, 300];
    // SEED > 0 — другой «игрок»: пауза перед первым касанием, длина быстрого хода 32–40 px, выдержка после удара,
    // порядок направлений (детерминированно по зерну; SEED=0 — исходный водитель)
    let rs = SEED >>> 0;
    const rnd = () => { if (!SEED) return 0.5; rs = (rs + 0x6d2b79f5) >>> 0; let x = rs; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
    const startDelay = SEED ? rnd() * 0.8 : 0;
    const dirOffset = SEED ? Math.floor(rnd() * 4) : 0;
    // точки касаний поверх кадра (только для записи); подписи событий — лишь по запросу, не поверх персонажей
    const ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:99999;font:600 15px system-ui,sans-serif';
    const cap = document.createElement('div');
    cap.style.cssText = 'position:absolute;left:50%;top:64px;transform:translateX(-50%);padding:4px 12px;border-radius:12px;background:rgba(20,16,12,.72);color:#ffe7b8;opacity:0;transition:none';
    ov.appendChild(cap);
    const dots = [0, 1].map(() => { const d = document.createElement('div'); d.style.cssText = 'position:absolute;width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:50%;border:2px solid rgba(255,255,255,.85);background:rgba(255,190,90,.35);display:none'; ov.appendChild(d); return d; });
    document.body.appendChild(ov);
    let capUntil = 0;
    const say = (text) => { if (!CAPS) return; cap.textContent = text; cap.style.opacity = '1'; capUntil = b().sim.time + 1.1; };
    // указатели, которые реально получила страница: одновременно и по сторонам экрана
    const PT = { active: new Map(), max: 0, maxLeft: 0, maxRight: 0, downs: 0, offPad: [] };
    const onDown = (e) => {
      PT.active.set(e.pointerId, e.clientX);
      PT.downs++;
      PT.max = Math.max(PT.max, PT.active.size);
      let l = 0, r = 0;
      for (const x of PT.active.values()) { if (x < innerWidth / 2) l++; else r++; }
      PT.maxLeft = Math.max(PT.maxLeft, l);
      PT.maxRight = Math.max(PT.maxRight, r);
    };
    const onUp = (e) => PT.active.delete(e.pointerId);
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onUp, true);
    // желаемое положение двух пальцев после кадра: L — левый (ход), R — правый (оружие и кнопки)
    const F = { L: { down: false, x: L0[0], y: L0[1] }, R: { down: false, x: R0[0], y: R0[1] } };
    // синтетическая доставка: событие уходит элементу под пальцем, дальнейшие — тому же элементу (захват касания)
    const cur = { L: { down: false, x: 0, y: 0, el: null }, R: { down: false, x: 0, y: 0, el: null } };
    const send = (type, id, x, y, el) => el.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: x, clientY: y, pointerType: 'touch', bubbles: true, cancelable: true, isPrimary: id === 101 }));
    window.__applyFingers = () => {
      for (const k of ['L', 'R']) {
        const want = F[k], c = cur[k], id = k === 'L' ? 101 : 102;
        if (want.down && !c.down) {
          const el = document.elementFromPoint(want.x, want.y) || document.body;
          c.el = el; c.down = true; c.x = want.x; c.y = want.y;
          send('pointerdown', id, want.x, want.y, el);
        } else if (want.down && c.down && (want.x !== c.x || want.y !== c.y)) {
          c.x = want.x; c.y = want.y;
          send('pointermove', id, want.x, want.y, c.el);
        } else if (!want.down && c.down) {
          c.down = false;
          send('pointerup', id, c.x, c.y, c.el);
          c.el = null;
        }
      }
    };
    window.__fingers = () => JSON.parse(JSON.stringify(F));
    const S = {
      phase: 'aim', n: 0, k: 0, dir: [0.6, 0.8], aimT: 0, strikes: 0, holdT: 0, reverse: false, parryCd: 0, foeState: 'guard',
      retouch: 0, lastArcs: b().hero.arms.arcsStarted, arcs: [], parries: 0, parryHits: 0, t0: b().sim.time, firstHit: null,
      events: [], len: 36, settle: 0.22, btn: null, btnT: 0, wrongEl: 0, returnAt: -10, liftAt: -10, phantom: 0, anchor: [], anchorList: [], anchorWait: false, windup: -10,
      foeTipPrev: null, missCause: {}, stale: 0, offTicks: 0, padDowns: 0, seqChanges: 0, seqSeen: b().hero.intent.aimSeq,
      parryCmd0: b().hero.arms.cmdStats.parries, miss: [],
    };
    window.__fightS = S;
    if (TRACEZ) S.zs = [];
    window.__fightPT = PT;
    const px = window.__px;
    const foeOf = () => b().enc.enemies.find((x) => x.status === 'active') || null;
    const sim = b().sim;
    const h0 = b().hero;
    // рабочая точка: конец клинка, у молота — центр головки (та же точка, что ведёт палец и распознаёт дугу)
    const work = () => { const it = window.__heroItem(); return it ? h0.arms.ctrlWorld(it) : null; };
    const cam = () => b().renderer.rig.camera;
    // ближайшая к рабочей точке часть тела соперника: расстояние до капсулы и смещение в осях камеры
    const nearBody = (P, foe) => {
      let best = { d: Infinity, seg: '', off: null };
      for (const id in foe.rag.seg) {
        const sg = foe.rag.seg[id];
        if (!sg.attached) continue;
        const a = sg.def.hitA.clone().applyQuaternion(sg.cache.rot).add(sg.cache.pos);
        const bb = sg.def.hitB.clone().applyQuaternion(sg.cache.rot).add(sg.cache.pos);
        const ab = bb.clone().sub(a);
        const u = Math.max(0, Math.min(1, P.clone().sub(a).dot(ab) / Math.max(ab.lengthSq(), 1e-9)));
        const q = a.clone().addScaledVector(ab, u);
        const d = q.distanceTo(P) - sg.def.hitR;
        if (d < best.d) best = { d, seg: id, off: q.sub(P) };
      }
      return best;
    };
    // классификация дуг героя: попадание по телу, встреча с оружием (блок) или промах; у промаха — причина
    const origTick = sim.tick.bind(sim);
    const hid = () => b().hero.id;
    sim.tick = () => {
      origTick();
      const t = sim.time;
      const h = b().hero;
      const arcsNow = h.arms.arcsStarted;
      if (arcsNow > S.lastArcs) {
        // окно прежней дуги кончается там, где началась новая
        const prev = S.arcs[S.arcs.length - 1];
        if (prev && !prev.closed) prev.closed = t;
        // дуга без быстрого хода пальца сразу после возвращения на площадку — фантомная
        const settle = S.phase === 'return' || (S.phase === 'aim' && t - S.returnAt < 0.3);
        const d = S.phase === 'reverse' ? [-S.dir[0], -S.dir[1]] : S.dir.slice();
        // глубина (от камеры) рабочей точки и груди соперника относительно груди героя в начале дуги
        const fo0 = foeOf(), P0 = work();
        let tipZ = 0, foeZ = 0;
        if (fo0 && P0) {
          const D = new P0.constructor(0, 0, -1).applyQuaternion(cam().quaternion);
          const hc = h.rag.seg.chest.cache.pos;
          tipZ = P0.clone().sub(hc).dot(D);
          foeZ = fo0.rag.seg.chest.cache.pos.clone().sub(hc).dot(D);
        }
        S.arcs.push({ t, rev: S.phase === 'reverse', phase: S.phase, down: F.R.down, sinceLift: t - S.liftAt, sinceTouch: t - S.returnAt, dir: d, hit: false, clash: false, near: Infinity, nearSeg: '', off: null, acc: 0, lostCmd: 0, lifted: false, phantom: settle, assist: 0, dist: fo0 ? h.distTo(fo0) : 0, tipZ, foeZ });
        if (settle) S.phantom++;
        S.lastArcs = arcsNow;
      }
      const cur = S.arcs[S.arcs.length - 1];
      const foe = foeOf();
      if (cur && !cur.closed && t - cur.t < 0.6 && foe) {
        const P = work();
        if (P) {
          const nb = nearBody(P, foe);
          if (nb.d < cur.near) { cur.near = nb.d; cur.nearSeg = nb.seg; cur.off = nb.off; cur.nearT = t; }
        }
        // команда пальца в ходе удара: принятый ход цели и потерянный на упорах остаток
        if (S.phase === 'strike' || S.phase === 'reverse') { cur.acc += h.arms.manualCmd * dt; cur.lostCmd += h.arms.dropped; }
        // подводка глубины в этой дуге: суммарный сдвиг цели вдоль луча взгляда
        cur.assist += Math.abs(h.arms.depthAssist || 0);
      }
      // захват: правый палец ушёл с площадки (к кнопке, на кнопке, обратно) — площадка не должна держать касание
      const offPad = S.phase === 'parry' || (S.phase === 'return' && !F.R.down);
      if (offPad) { S.offTicks++; if (h.intent.aimActive) S.stale++; }
      if (h.intent.aimSeq !== S.seqSeen) { S.seqSeen = h.intent.aimSeq; S.seqChanges++; }
      // возврат: первое касание после отбива подхватывает текущее положение — цель там же, где кисть
      // (в тике, где отбив переходит в стойку, ручное ведение ещё не работало — замер со второго тика стойки)
      const guardNow = h.arms.wState === 'guard';
      if (S.anchorWait && t > S.returnAt + dt * 1.5 && guardNow && S.guardPrev && h.intent.aimActive) {
        const side = h.caps.weaponHand;
        if (side) {
          const P = h.rag.seg[side === 'R' ? 'handR' : 'handL'].cache.pos;
          const T = h.arms.goals[side].pos;
          S.anchor.push(T.distanceTo(P));
          S.anchorList.push({ t: +(t - S.t0).toFixed(2), d: +T.distanceTo(P).toFixed(3), ws: h.arms.wState, mode: h.motor.mode, manual: !!h.arms.manualEnabled });
        }
        S.anchorWait = false;
      }
      S.guardPrev = guardNow;
      // ряд глубин (от камеры, относительно груди героя): цель рабочей точки, рабочая точка, грудь соперника; курс к сопернику
      if (S.zs && (S.zt = (S.zt || 0) + 1) % 6 === 0 && foe) {
        const P = work();
        if (P) {
          const D = new P.constructor(0, 0, -1).applyQuaternion(cam().quaternion);
          const hc = h.rag.seg.chest.cache.pos;
          const T = h.arms.tipTargetWorld();
          const fc = foe.rag.seg.chest.cache.pos;
          const hd = Math.atan2(fc.x - hc.x, fc.z - hc.z);
          let he = h.motor.heading - hd; while (he > Math.PI) he -= 2 * Math.PI; while (he < -Math.PI) he += 2 * Math.PI;
          S.zs.push([+(t - S.t0).toFixed(2), Math.round(T.clone().sub(hc).dot(D) * 100), Math.round(P.clone().sub(hc).dot(D) * 100), Math.round(fc.clone().sub(hc).dot(D) * 100), Math.round(he * 57.3), h.arms.wState[0] + (h.intent.aimActive ? '' : '-') + S.phase[0]]);
        }
      }
      for (const e of sim.events) {
        const fo = b().enc.enemies[0];
        const gripNow = fo && fo.caps.weaponHand ? Math.round(fo.grip[fo.caps.weaponHand]) : 0;
        if (e.type === 'hit' && e.by === hid() && e.source === 'weapon') {
          if (cur && t - cur.t < 0.6) { cur.hit = true; cur.cut = e.cut || 'blunt'; cur.seg = e.seg; }
          if (S.firstHit === null) S.firstHit = t - S.t0;
          // скорость соперника в момент попадания (попадание по движущейся цели)
          const vf = sim.fighters.find((x) => x.id === e.fighter);
          const fl = vf ? vf.rag.seg.pelvis.cache.lin : null;
          S.events.push({ t: t - S.t0, kind: cur && cur.rev ? 'обратный удар — попадание' : 'попадание', seg: e.seg, cut: e.cut || 'blunt', grip: gripNow, I: e.intensity, fv: fl ? Math.hypot(fl.x, fl.z) : undefined });
          say(`${cur && cur.rev ? 'обратный удар — ' : ''}попадание: ${e.seg}`);
        }
        if (e.type === 'clash' && (e.attacker === hid() || e.defender === hid())) {
          if (e.kind === 'parry') {
            if (e.defender === hid()) { S.parryHits++; S.events.push({ t: t - S.t0, kind: 'отбив' }); say('отбив'); }
          } else {
            if (cur && t - cur.t < 0.6 && !cur.hit) cur.clash = true;
            S.events.push({ t: t - S.t0, kind: e.attacker === hid() ? (e.material === 'shield' ? 'блок: удар героя встретил щит' : 'блок: удар героя встретил оружие') : 'блок: удар соперника встретил оружие героя', grip: gripNow, I: e.intensity });
          }
        }
        // кто потерял оружие: обезоруженный герой в этом зонде не подбирает его, и бой дальше идёт без дуг
        if (e.type === 'disarm') S.events.push({ t: t - S.t0, kind: e.fighter === hid() ? 'выбивание (обезоружен герой)' : 'выбивание (обезоружен соперник)', by: e.by === hid() ? 'герой' : e.by });
        if (e.type === 'sever' && e.by === hid()) S.events.push({ t: t - S.t0, kind: 'отсечение', seg: e.seg });
      }
    };
    // причина промаха: ранний блок, потеря команды, короткий ход, затем главная ось расхождения в ближайшей точке
    // причина промаха: ранний блок, потеря команды (палец сорвался, ход съели упоры), затем главная составляющая
    // расхождения в ближайшей к телу точке, в осях камеры: вдоль хода — короткий ход, поперёк — высота или сторона,
    // от камеры — глубина
    const classify = (a) => {
      if (a.clash) return { cause: 'ранний блок' };
      if (a.lifted || a.lostCmd > a.acc) return { cause: 'потеря команды' };
      if (!a.off) return { cause: 'нет цели' };
      const c = cam();
      const V3 = c.position.constructor;
      const R = new V3(1, 0, 0).applyQuaternion(c.quaternion);
      const U = new V3(0, 1, 0).applyQuaternion(c.quaternion);
      const D = new V3(0, 0, -1).applyQuaternion(c.quaternion);
      const r = a.off.dot(R), u = a.off.dot(U), z = a.off.dot(D);
      const dl = Math.hypot(a.dir[0], a.dir[1]) || 1;
      const dx = a.dir[0] / dl, dy = -a.dir[1] / dl;
      const along = r * dx + u * dy;
      const pr = r - along * dx, pu = u - along * dy;
      const parts = { along: Math.max(0, along), depth: Math.abs(z), height: Math.abs(pu), side: Math.abs(pr) };
      const cm = { r: +(r * 100).toFixed(0), u: +(u * 100).toFixed(0), z: +(z * 100).toFixed(0) };
      if (a.near < 0.03) return { cause: 'касание без засчитанного удара', cm };
      const top = Object.entries(parts).sort((x, y) => y[1] - x[1])[0][0];
      return { cause: { along: 'короткий ход', depth: 'расхождение по глубине', height: 'неверная высота', side: 'мимо в сторону' }[top], cm };
    };
    const fingerTo = (x, y) => {
      // палец не уходит под кнопки и за край: отрыв и новое касание в центре площадки
      if (x < 470 || x > 785 || y < 70 || y > 300) {
        const a = S.arcs[S.arcs.length - 1];
        if ((S.phase === 'strike' || S.phase === 'reverse') && a && !a.closed) a.lifted = true;
        F.R.down = false;
        S.liftAt = sim.time;
        S.retouch++;
        S.phase = 'return';
        S.btnT = 0;
        return;
      }
      F.R.x = x; F.R.y = y;
    };
    const parryBtn = () => document.querySelector('#hud .parry');
    window.__fightPlan = () => {
      const bb = b(), h = bb.hero;
      if (bb.enc.outcome) { F.R.down = false; F.L.down = false; return true; }
      const foe = foeOf();
      const it = window.__heroItem();
      const t = bb.sim.time;
      // левый палец: дистанция 1.5–1.85 м по экранному направлению на соперника
      if (foe) {
        const dist = h.distTo(foe);
        let mag = 0;
        if (dist > 1.85) mag = 0.6; else if (dist < 1.5) mag = -0.45;
        const p0 = px(h.pelvisPos()), p1 = px(foe.pelvisPos());
        let sx = p1.x - p0.x, sy = p1.y - p0.y; const sl = Math.hypot(sx, sy) || 1; sx /= sl; sy /= sl;
        F.L.down = true;
        F.L.x = L0[0] + sx * 56 * mag; F.L.y = L0[1] + sy * 56 * mag;
        // сигнал отбива: технический — начало удара соперника по состоянию; видимый — замах оружия на экране,
        // нажатие через время реакции человека (0.25 с)
        let trigger = false;
        if (MODE === 'tech') {
          const fs = foe.arms.wState;
          trigger = fs !== S.foeState && (fs === 'strike' || fs === 'side') && dist < 2.4;
          S.foeState = fs;
        } else {
          const fi = foe.caps.weaponHand ? foe.hands[foe.caps.weaponHand] : null;
          if (fi) {
            const tp = px(fi.tip), hd = px(foe.rag.seg.head.cache.pos);
            const prev = S.foeTipPrev;
            S.foeTipPrev = tp;
            // замах виден: кончик оружия соперника над головой или быстро уходит назад, прочь от героя
            const away = prev ? (tp.x - prev.x) * Math.sign(p1.x - p0.x) / dt : 0;
            const up = tp.y < hd.y - 12;
            if ((up || away > 220) && t - S.windup > 0.8 && dist < 2.6) S.windup = t;
            trigger = S.windup > 0 && Math.abs(t - (S.windup + 0.25)) < dt * 0.5;
          }
        }
        if (trigger && t > S.parryCd && S.phase !== 'parry' && S.phase !== 'return') {
          // правый палец уходит с площадки на видимую кнопку отбива (около 0.1 с хода пальца)
          F.R.down = false;
          S.phase = 'parry';
          S.btnT = 0;
          S.parries++;
          S.parryCd = t + 0.6;
        }
      }
      // промах — дуга без контакта за 0.6 с; причина — по ближайшей точке к телу
      for (const a of S.arcs) if (!a.done && t - a.t > 0.6) {
        a.done = true;
        if (!a.hit && !a.clash) {
          const k = classify(a);
          a.cause = k.cause;
          S.missCause[a.cause] = (S.missCause[a.cause] || 0) + 1;
          const off = k.cm ? `; до ${a.nearSeg} ${(a.near * 100).toFixed(0)} см на ${(a.nearT - S.t0).toFixed(2)} с: вправо ${k.cm.r}, вверх ${k.cm.u}, вглубь ${k.cm.z} см` : '';
          S.miss.push({ t: a.t - S.t0, rev: a.rev, cause: a.cause, seg: a.nearSeg, near: a.near, cm: k.cm || null, acc: a.acc, lost: a.lostCmd, dir: a.dir });
          S.events.push({ t: a.t - S.t0, kind: (a.rev ? 'обратный ход — промах' : 'промах') + ` (${a.cause}${off}; ход цели ${(a.acc * 100).toFixed(0)} см, потеряно ${(a.lostCmd * 100).toFixed(0)} см)` });
        }
      }
      if (t > capUntil) cap.style.opacity = '0';
      dots[0].style.display = F.R.down ? 'block' : 'none'; dots[0].style.left = F.R.x + 'px'; dots[0].style.top = F.R.y + 'px';
      dots[1].style.display = F.L.down ? 'block' : 'none'; dots[1].style.left = F.L.x + 'px'; dots[1].style.top = F.L.y + 'px';
      if (!it || !foe) return false;
      if (t - S.t0 < startDelay) return false;
      // отбив: ход пальца к кнопке, касание видимой кнопки (проверка элемента под пальцем), отпускание, возврат
      if (S.phase === 'parry') {
        S.btnT += dt;
        const btn = parryBtn();
        if (btn && S.btnT >= 0.1 && !F.R.down && !S.btn) {
          const r = btn.getBoundingClientRect();
          const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
          const el = document.elementFromPoint(cx, cy);
          if (!el || !(el === btn || btn.contains(el))) S.wrongEl++;
          F.R.down = true; F.R.x = cx; F.R.y = cy;
          S.btn = { at: S.btnT };
        } else if (S.btn && S.btnT >= S.btn.at + 0.06 && F.R.down) {
          F.R.down = false;
        } else if (S.btn && !F.R.down && S.btnT >= S.btn.at + 0.16) {
          S.btn = null;
          S.phase = 'return';
          S.btnT = 0;
        }
        return false;
      }
      // возврат пальца на площадку: новое касание подхватывает текущую позу, фантомного удара нет
      if (S.phase === 'return') {
        S.btnT += dt;
        if (!F.R.down && S.btnT >= 0.1) {
          F.R.down = true; F.R.x = R0[0]; F.R.y = R0[1];
          S.padDowns++;
          S.returnAt = t;
          S.anchorWait = true;
        } else if (F.R.down && t - S.returnAt >= 0.12) {
          S.phase = 'aim';
          S.aimT = 0;
        }
        return false;
      }
      if (!F.R.down) { F.R.down = true; F.R.x = R0[0]; F.R.y = R0[1]; S.padDowns++; return false; }
      const W = work();
      const tip = px(W);
      // цель: сначала корпус и ноги (знакомство с ударом), затем кисть и предплечье с мечом (выбить меч); без меча — грудь
      const wh = foe.caps.weaponHand;
      const bodyHits = S.arcs.filter((a) => a.hit).length;
      const mode = TARGET === 'mixed' ? (bodyHits >= 2 || t - S.t0 > 12 ? 'sword' : 'body') : TARGET;
      const bodySeg = ['chest', 'thighL', 'upperArmL', 'pelvis'][S.strikes % 4];
      let P;
      if (MODE === 'view') {
        // видимый силуэт: середина груди-таза или видимая кисть с оружием
        if (wh && mode === 'sword') P = px(foe.hands[wh].cache.pos);
        else P = px(foe.rag.seg.chest.cache.pos.clone().lerp(foe.rag.seg.pelvis.cache.pos, 0.5));
      } else {
        P = wh && mode === 'sword'
          ? px(foe.rag.seg[wh === 'R' ? 'handR' : 'handL'].cache.pos.clone().lerp(foe.rag.seg[wh === 'R' ? 'foreArmR' : 'foreArmL'].cache.pos, 0.4))
          : px((foe.rag.seg[bodySeg].attached ? foe.rag.seg[bodySeg] : foe.rag.seg.chest).cache.pos);
      }
      const ph = px(h.pelvisPos()), pf = px(foe.pelvisPos());
      const side = Math.sign(pf.x - ph.x) || 1;
      if (S.phase === 'aim') {
        S.aimT += dt;
        // точка начала хода — с противоположной стороны цели по направлению удара
        const A = [P.x - S.dir[0] * 75, P.y - S.dir[1] * 75];
        const vx = A[0] - tip.x, vy = A[1] - tip.y, vl = Math.hypot(vx, vy);
        // медленный ход пальца: до 85 px/с (прицел, без дуги)
        const sp = Math.min(85 * dt, vl * 0.25);
        if (vl > 1) fingerTo(F.R.x + (vx / vl) * sp, F.R.y + (vy / vl) * sp);
        if ((vl < 30 && S.aimT > 0.25) || S.aimT > 1.0) { S.phase = 'strike'; S.n = Math.max(2, Math.round(0.067 * fps)); S.k = 0; S.aimT = 0; S.len = SEED ? 32 + rnd() * 8 : 36; }
      } else if (S.phase === 'strike' || S.phase === 'reverse') {
        const len = S.phase === 'strike' ? S.len : S.len - 6;
        const d = S.phase === 'strike' ? S.dir : [-S.dir[0], -S.dir[1]];
        fingerTo(F.R.x + (d[0] * len) / S.n, F.R.y + (d[1] * len) / S.n);
        S.k++;
        if (S.phase !== 'return' && S.k >= S.n) {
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
      return false;
    };
    // кадр: план пальцев и синтетическая доставка (в режиме E2E доставляет браузер — вызывается только план)
    window.__fightFrame = () => { const done = window.__fightPlan(); window.__applyFingers(); return done; };
  }, [FPS, process.env.TARGET || 'mixed', Number(process.env.SEED || 0), MODE, process.env.CAPS === '1', process.env.TRACEZ === '1']);
  const total = frames(FIGHT_S);
  const every = Math.max(1, Math.round(FPS / 30));
  let fr = 0, shot = 0;
  if (VIDEO) require('fs').mkdirSync(VIDEO, { recursive: true });
  // E2E: последнее отправленное браузеру состояние касаний
  const sent = { L: { down: false, x: 0, y: 0 }, R: { down: false, x: 0, y: 0 } };
  const pt = (k) => ({ x: sent[k].x, y: sent[k].y, id: k === 'L' ? 1 : 2, radiusX: 8, radiusY: 8, force: 1 });
  const pts = () => ['L', 'R'].filter((k) => sent[k].down).map(pt);
  const cdpApply = async (want) => {
    // CDP: touchEnd отпускает перечисленные точки — только отпускаемый палец (со списком оставшихся отпускался бы
    // другой палец, а этот «переезжал» бы к следующему касанию одним ходом); touchStart и touchMove — все активные
    for (const k of ['L', 'R']) if (sent[k].down && !want[k].down) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [pt(k)] }); sent[k].down = false; }
    for (const k of ['L', 'R']) if (!sent[k].down && want[k].down) { sent[k] = { ...want[k] }; await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts() }); }
    let moved = false;
    for (const k of ['L', 'R']) if (sent[k].down && (sent[k].x !== want[k].x || sent[k].y !== want[k].y)) { sent[k].x = want[k].x; sent[k].y = want[k].y; moved = true; }
    if (moved) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts() });
  };
  while (fr < total) {
    let done;
    if (E2E) {
      done = await page.evaluate(() => window.__fightPlan());
      await cdpApply(await page.evaluate(() => window.__fingers()));
      await page.evaluate((dtt) => window.__app.stepFrame(dtt), 1 / FPS);
      fr += 1;
      if (VIDEO && fr % every === 0) await page.screenshot({ path: `${VIDEO}/f${String(shot++).padStart(5, '0')}.jpg`, type: 'jpeg', quality: 80 });
    } else {
      const batch = VIDEO ? every : 10;
      done = await page.evaluate(([n, dtt]) => {
        for (let i = 0; i < n; i++) {
          if (window.__fightFrame()) return true;
          window.__app.stepFrame(dtt);
        }
        return false;
      }, [batch, 1 / FPS]);
      fr += batch;
      if (VIDEO) await page.screenshot({ path: `${VIDEO}/f${String(shot++).padStart(5, '0')}.jpg`, type: 'jpeg', quality: 80 });
    }
    if (done) {
      if (E2E) await cdpApply({ L: { down: false }, R: { down: false } });
      else await page.evaluate(() => window.__applyFingers());
      // итоговый экран ~1.5 с
      for (let i = 0; i < (VIDEO ? 45 : 0); i++) {
        await page.evaluate(([n, dtt]) => { for (let j = 0; j < n; j++) window.__app.stepFrame(dtt); }, [every, 1 / FPS]);
        await page.screenshot({ path: `${VIDEO}/f${String(shot++).padStart(5, '0')}.jpg`, type: 'jpeg', quality: 80 });
      }
      break;
    }
  }
  const r = await page.evaluate(() => {
    const b = window.__app.battle, S = window.__fightS, PT = window.__fightPT;
    const arcs = S.arcs;
    return {
      dur: b.sim.time - S.t0, outcome: b.enc.outcome, outcomeAt: b.enc.outcome ? b.enc.outcomeAt - S.t0 : null, decisive: b.enc.decisive || '',
      objective: !!b.enc.objectiveDone, arcs: arcs.length, revArcs: arcs.filter((a) => a.rev).length,
      bodyHits: arcs.filter((a) => a.hit).length, revHits: arcs.filter((a) => a.rev && a.hit).length,
      coreHits: arcs.filter((a) => a.hit && ['chest', 'lumbar', 'pelvis', 'head'].includes(a.seg)).length,
      blocks: arcs.filter((a) => a.clash && !a.hit).length, misses: arcs.filter((a) => a.done && !a.hit && !a.clash).length,
      allClashes: S.events.filter((e) => e.kind.startsWith('блок')).length, parryPresses: S.parries, parries: S.parryHits,
      firstHit: S.firstHit, retouch: S.retouch, strikes: S.strikes, events: S.events, missCause: S.missCause,
      pointers: { max: PT.max, maxLeft: PT.maxLeft, maxRight: PT.maxRight, downs: PT.downs }, wrongEl: S.wrongEl, phantom: S.phantom,
      anchor: S.anchor.length ? Math.max(...S.anchor) : 0, anchors: S.anchor.length, stale: S.stale, offTicks: S.offTicks,
      padDowns: S.padDowns, seqChanges: S.seqChanges, parryCmd: b.hero.arms.cmdStats.parries - S.parryCmd0, miss: S.miss, zs: S.zs || null,
      // подводка глубины: в скольких дугах цель сдвигалась вдоль луча взгляда; дистанция до соперника в начале дуги
      assisted: arcs.filter((a) => a.assist > 0.01).length,
      assistedHits: arcs.filter((a) => a.assist > 0.01 && (a.hit || a.clash)).length,
      plainHits: arcs.filter((a) => !(a.assist > 0.01) && (a.hit || a.clash)).length,
      distMed: (() => { const d = arcs.map((a) => a.dist).filter((x) => x > 0).sort((x, y) => x - y); return d.length ? d[Math.floor(d.length / 2)] : 0; })(),
      tipZMed: (() => { const d = arcs.map((a) => a.tipZ).sort((x, y) => x - y); return d.length ? d[Math.floor(d.length / 2)] : 0; })(),
      foeZMed: (() => { const d = arcs.map((a) => a.foeZ).sort((x, y) => x - y); return d.length ? d[Math.floor(d.length / 2)] : 0; })(),
      gapZMed: (() => { const d = arcs.map((a) => a.foeZ - a.tipZ).sort((x, y) => x - y); return d.length ? d[Math.floor(d.length / 2)] : 0; })(),
      // по дугам (для разбора промаха; печатается с JSON=1): начало, дистанция, подводка, контакт, ближайшее звено
      arcList: arcs.map((a) => ({ t: +a.t.toFixed(2), rev: a.rev, dist: +a.dist.toFixed(2), assist: +a.assist.toFixed(3), hit: a.hit, clash: a.clash, near: +(a.near === Infinity ? -1 : a.near).toFixed(2), nearSeg: a.nearSeg, tipZ: +a.tipZ.toFixed(2), foeZ: +a.foeZ.toFixed(2), phase: a.phase, down: a.down, phantom: a.phantom, sinceLift: +a.sinceLift.toFixed(2), sinceTouch: +a.sinceTouch.toFixed(2) })),
      anchorList: S.anchorList,
    };
  });
  console.log(`бой «как игрок» (${FPS} кадров/с, ${MODE === 'view' ? 'по видимому' : 'технический'}${E2E ? ', касания через браузер' : ''}, миссия ${MISSION}): ${r.dur.toFixed(1)} с, исход ${r.outcome || '—'}${r.outcomeAt !== null ? ' через ' + r.outcomeAt.toFixed(1) + ' с' : ''}${r.decisive ? ' · ' + r.decisive : ''}; ` +
    `дуг ${r.arcs} (обратных ${r.revArcs}), попаданий по телу ${r.bodyHits} (по корпусу ${r.coreHits}, обратным ходом ${r.revHits}), блоков ${r.blocks} (встреч оружия всего ${r.allClashes}), промахов ${r.misses}, ` +
    `отбивов ${r.parries} из ${r.parryPresses} нажатий, первое попадание ${r.firstHit === null ? '—' : r.firstHit.toFixed(1) + ' с'}, новых касаний у края ${r.retouch}` +
    (() => { const lost = r.events.find((e) => e.kind === 'выбивание (обезоружен герой)'); return lost ? `; героя обезоружили на ${lost.t.toFixed(1)} с (оружие в этом зонде не подбирается)` : ''; })());
  console.log(`  указатели: одновременно не больше ${r.pointers.max} (слева ${r.pointers.maxLeft}, справа ${r.pointers.maxRight}), касаний ${r.pointers.downs}; кнопка не под пальцем ${r.wrongEl}; нажатий отбива дошло до героя ${r.parryCmd} из ${r.parryPresses}`);
  console.log(`  захват: палец вне площадки ${r.offTicks} тиков, площадка держала касание ${r.stale}; касаний площадки ${r.padDowns}, новых касаний у героя ${r.seqChanges}; фантомных дуг после возврата ${r.phantom}; цель при возврате от кисти до ${(r.anchor * 100).toFixed(1)} см (${r.anchors} возвратов)`);
  console.log(`  причины промахов: ${Object.entries(r.missCause).map(([k, v]) => `${k} ${v}`).join(', ') || '—'}`);
  console.log(`  подводка глубины: в ${r.assisted} из ${r.arcs} дуг (из них с контактом ${r.assistedHits}; без подводки с контактом ${r.plainHits}); дистанция в начале дуги, медиана ${r.distMed.toFixed(2)} м; глубина от камеры относительно груди героя (медианы): рабочая точка ${(r.tipZMed * 100).toFixed(0)} см, грудь соперника ${(r.foeZMed * 100).toFixed(0)} см, соперник глубже рабочей точки на ${(r.gapZMed * 100).toFixed(0)} см`);
  if (r.zs) console.log('  ряд глубин (t, цель, рабочая точка, грудь соперника — см от груди героя вдоль взгляда; курс−направление на соперника, °; состояние): ' + r.zs.map((z) => z.join(' ')).join(' | '));
  for (const e of r.events) console.log(`  ${e.t.toFixed(2)} с  ${e.kind}${e.seg ? ' ' + e.seg : ''}${e.cut ? ' (' + e.cut + ')' : ''}${e.by !== undefined ? ' · ' + e.by : ''}${e.I !== undefined ? ' · сила ' + e.I.toFixed(2) : ''}${e.grip !== undefined ? ' · хват соперника ' + e.grip : ''}${e.fv !== undefined ? ' · соперник движется ' + e.fv.toFixed(2) + ' м/с' : ''}`);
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

/**
 * Подбор после выбивания (раздел 3 ТЗ): оружие выбито из руки героя и отлетает; левый палец ведёт героя к нему,
 * правый палец уходит с площадки на видимую кнопку «Взять», отпускает её и возвращается. Проверка: не больше двух
 * указателей, кнопка под пальцем, после подбора оружие не дёргается к старой цели и не даёт дуги, новое касание
 * подхватывает текущую позу (цель = рабочая точка), ход пальца сразу двигает оружие.
 */
async function pickup(browser) {
  const { ctx, page } = await open(browser, 'training=dummy&passive=1&foe=&arena=yard');
  const res = await page.evaluate(([fps]) => {
    const b = () => window.__app.battle;
    const dt = 1 / fps;
    const px = window.__px;
    const sim = b().sim, h = b().hero;
    const PT = { active: new Map(), max: 0, maxL: 0, maxR: 0 };
    window.addEventListener('pointerdown', (e) => {
      PT.active.set(e.pointerId, e.clientX);
      PT.max = Math.max(PT.max, PT.active.size);
      let l = 0, r = 0;
      for (const x of PT.active.values()) { if (x < innerWidth / 2) l++; else r++; }
      PT.maxL = Math.max(PT.maxL, l); PT.maxR = Math.max(PT.maxR, r);
    }, true);
    window.addEventListener('pointerup', (e) => PT.active.delete(e.pointerId), true);
    // доставка как у живого касания: элемент под пальцем при касании, дальше — тот же элемент
    const cur = { L: null, R: null };
    const finger = (k, type, x, y) => {
      const id = k === 'L' ? 101 : 102;
      let el = cur[k];
      if (type === 'pointerdown') { el = document.elementFromPoint(x, y) || document.body; cur[k] = el; }
      el.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: x, clientY: y, pointerType: 'touch', bubbles: true, cancelable: true, isPrimary: id === 101 }));
      if (type === 'pointerup') cur[k] = null;
      return el;
    };
    const arcsLog = [];
    const orig = sim.tick.bind(sim);
    sim.tick = () => { orig(); for (const e of sim.events) if (e.type === 'pickup' && e.fighter === h.id) arcsLog.push({ t: sim.time, kind: 'pickup' }); };
    const stepN = (n) => { for (let i = 0; i < n; i++) window.__app.stepFrame(dt); };
    const out = {};
    stepN(30);
    const R0 = [640, 225];
    // правый палец держит клинок и чуть поднимает его (ручная цель не совпадает со стойкой)
    finger('R', 'pointerdown', R0[0], R0[1]); stepN(4);
    for (let i = 1; i <= 12; i++) { finger('R', 'pointermove', R0[0] - i, R0[1] - i * 2); stepN(1); }
    stepN(20);
    const hand = h.caps.weaponHand;
    const it = h.hands[hand];
    out.kind = it.profile.kind;
    // выбивание: оружие уходит из кисти и отлетает вбок-назад (как от сильного удара мишени)
    const cam = b().renderer.rig.camera;
    const Rx = new cam.position.constructor(1, 0, 0).applyQuaternion(cam.quaternion);
    Rx.y = 0; Rx.normalize();
    // тот же путь, что у выбивания в бою: освобождение кисти, отброс предмета, пересчёт возможностей
    const dir = Rx.clone().multiplyScalar(-1);
    h.releaseItem(hand, sim.time);
    sim.combat.flingItem(it, dir);
    // отлёт дальше досягаемости: до оружия нужно дойти
    const m = it.cache.mass;
    it.cache.body.applyImpulse({ x: dir.x * m * 2.2, y: m * 0.8, z: dir.z * m * 2.2 }, true);
    h.refreshCaps(sim.time);
    sim.events.push({ type: 'disarm', fighter: h.id, item: it.id, pos: it.cache.pos.clone(), dir, by: -1 });
    // палец на площадке уже не ведёт оружие — отпускает
    finger('R', 'pointerup', R0[0] - 12, R0[1] - 24);
    stepN(Math.round(fps * 1.2));
    const flat = () => Math.hypot(it.cache.pos.x - h.pelvisPos().x, it.cache.pos.z - h.pelvisPos().z);
    out.landDist = flat();
    // левый палец ведёт к лежащему оружию по экрану, пока не появится «Взять»
    const btn = document.querySelector('#hud .pickup');
    const visible = () => btn && !btn.classList.contains('hidden') && /Взять/.test(btn.textContent) && btn.getBoundingClientRect().width > 0;
    finger('L', 'pointerdown', 120, 300);
    let walkT = 0;
    for (let i = 0; i < fps * 6 && !visible(); i++) {
      const p0 = px(h.pelvisPos()), p1 = px(it.cache.pos);
      const sx = p1.x - p0.x, sy = p1.y - p0.y, sl = Math.hypot(sx, sy) || 1;
      finger('L', 'pointermove', 120 + (sx / sl) * 40, 300 + (sy / sl) * 40);
      stepN(1);
      walkT += dt;
    }
    finger('L', 'pointerup', 120, 300);
    out.walkT = walkT;
    out.btnVisible = visible();
    out.nearDist = flat();
    stepN(8);
    // правый палец: видимая кнопка «Взять» — касание, отпускание
    const r = btn.getBoundingClientRect();
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
    const under = document.elementFromPoint(cx, cy);
    out.btnUnder = !!under && (under === btn || btn.contains(under));
    out.btnRect = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    finger('R', 'pointerdown', cx, cy); stepN(4); finger('R', 'pointerup', cx, cy);
    let tookT = -1;
    for (let i = 0; i < fps * 3; i++) { stepN(1); if (h.hands[hand] === it || h.hands[otherSideOf(hand)] === it) { tookT = (i + 1) * dt; break; } }
    function otherSideOf(x) { return x === 'L' ? 'R' : 'L'; }
    out.tookT = tookT;
    out.arcs0 = h.arms.arcsStarted;
    // после подбора без касания: оружие не должно уходить к старой цели рывком и давать дугу
    let maxV = 0;
    const P0 = h.arms.ctrlWorld(it).clone();
    out.trace = [];
    for (let i = 0; i < Math.round(fps * 0.8); i++) {
      stepN(1);
      maxV = Math.max(maxV, it.tipSpeed);
      if (i % (window.__DBG ? 3 : 6) === 0) {
        const hd = h.rag.seg[hand === 'R' ? 'handR' : 'handL'].cache.pos, g = h.arms.goals[hand];
        const c = h.arms.cur;
        out.trace.push(`${(i * dt).toFixed(2)}:${h.arms.wState[0]}${h.hands.L === it ? 'L' : h.hands.R === it ? 'R' : '-'} v${it.tipSpeed.toFixed(1)} y${h.arms.ctrlWorld(it).y.toFixed(2)} cr${h.motor.crouch.toFixed(2)} hd${h.motor.heading.toFixed(2)} fy${h.arms.frameYaw().toFixed(2)} goal-hand ${g.pos.distanceTo(hd).toFixed(2)} cur(${['lat', 'up', 'fwd', 'yaw', 'pitch'].map((k) => c[k].toFixed(2)).join(',')}) grip${(h.grip[hand] ?? 0).toFixed(0)}\n`);
      }
    }
    out.afterTake = { arcs: h.arms.arcsStarted - out.arcs0, maxTipSpeed: maxV, moved: h.arms.ctrlWorld(it).distanceTo(P0), height: h.arms.ctrlWorld(it).y };
    // правый палец возвращается на площадку: новое касание подхватывает текущую позу
    const a1 = h.arms.arcsStarted;
    const Pb = h.arms.ctrlWorld(it).clone();
    out.touchV = it.tipSpeed;
    out.touchWs = h.arms.wState + (h.arms.templateMode ? '/шаблон' : '');
    finger('R', 'pointerdown', R0[0], R0[1]); stepN(1);
    out.anchor = h.arms.tipTargetWorld().distanceTo(h.arms.ctrlWorld(it));
    out.anchorSeries = [];
    for (let k = 2; k <= 12; k++) { stepN(1); if (k === 2 || k === 5 || k === 12) out.anchorSeries.push(`t+${k} ${(h.arms.tipTargetWorld().distanceTo(h.arms.ctrlWorld(it)) * 100).toFixed(1)} см`); }
    stepN(Math.round(fps * 0.4) - 11);
    out.hold = { drift: h.arms.ctrlWorld(it).distanceTo(Pb), arcs: h.arms.arcsStarted - a1 };
    // ход пальца вправо 36 px за 4 кадра — оружие идёт сразу
    const Ps = h.arms.ctrlWorld(it).clone();
    const s0 = px(Ps);
    for (let i = 1; i <= 4; i++) { finger('R', 'pointermove', R0[0] + i * 9, R0[1]); stepN(1); }
    stepN(Math.round(fps * 0.25));
    const s1 = px(h.arms.ctrlWorld(it));
    out.stroke = { dx: s1.x - s0.x, dy: s1.y - s0.y, arcs: h.arms.arcsStarted - a1 };
    finger('R', 'pointerup', R0[0] + 36, R0[1]);
    stepN(10);
    out.pointers = { max: PT.max, maxL: PT.maxL, maxR: PT.maxR };
    return out;
  }, [FPS]);
  console.log(`подбор (${res.kind}): оружие выбито, лежит в ${res.landDist.toFixed(2)} м; левый палец довёл за ${res.walkT.toFixed(2)} с до ${res.nearDist.toFixed(2)} м, «Взять» ${res.btnVisible ? 'видна' : 'НЕ видна'} (${res.btnRect.w}×${res.btnRect.h} px), под пальцем ${res.btnUnder ? 'кнопка' : 'НЕ кнопка'}; ` +
    `оружие в руке через ${res.tookT < 0 ? '— (не взято)' : res.tookT.toFixed(2) + ' с'}`);
  if (process.env.DBG) console.log('  ' + res.trace.join('  '));
  console.log(`  после подбора без касания 0.8 с: дуг ${res.afterTake.arcs}, макс. скорость рабочей точки ${res.afterTake.maxTipSpeed.toFixed(2)} м/с, сдвиг ${(res.afterTake.moved * 100).toFixed(0)} см, высота ${res.afterTake.height.toFixed(2)} м`);
  console.log(`  новое касание (оружие перед ним: ${res.touchWs}, ${res.touchV.toFixed(2)} м/с): цель от рабочей точки в тике касания ${(res.anchor * 100).toFixed(1)} см (${res.anchorSeries.join(', ')}), за 0.4 с без движения пальца сдвиг ${(res.hold.drift * 100).toFixed(1)} см, дуг ${res.hold.arcs}; ход 36 px вправо → рабочая точка ${res.stroke.dx.toFixed(0)} px по x, ${res.stroke.dy.toFixed(0)} px по y, дуг ${res.stroke.arcs}`);
  console.log(`  указатели: одновременно не больше ${res.pointers.max} (слева ${res.pointers.maxL}, справа ${res.pointers.maxR})`);
  await ctx.close();
  return res;
}

// replay — одна и та же запись касаний с метками времени (мс, 120 Гц — частота событий сенсорного экрана) на пассивном
// манекене при 60 и 30 кадрах/с: подход левым пальцем, прицеливание, удар, обратный удар без отрыва, слабый проход кромкой,
// правый палец уходит на видимую кнопку отбива и возвращается, удар вниз. События получают своё время (как от браузера),
// игра обрабатывает их по кадрам. Сравниваются дуги и попадания (время, часть тела, результат) и путь рабочей точки.
async function replay(browser) {
  // TAPES=n — n записей с разбросом по зерну (сдвиг моментов ±40 мс, длина быстрого хода 32–40 px), каждая при 60 и 30 кадрах/с
  const TAPES = Number(process.env.TAPES || 1);
  const makeTape = (seed) => {
    let rs = seed >>> 0;
    const rnd = () => { if (!seed) return 0.5; rs = (rs + 0x6d2b79f5) >>> 0; let x = rs; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
    const j = () => Math.round((rnd() - 0.5) * 80);
    const len = () => Math.round(32 + rnd() * 8);
    const tl = [];
    const strokes = [];
    const at = (t, type, id, x, y) => tl.push({ t, type, id, x, y });
    const move = (t0, t1, id, x0, y0, x1, y1, kind) => {
      const n = Math.max(1, Math.round((t1 - t0) / (1000 / 120)));
      for (let k = 1; k <= n; k++) at(t0 + ((t1 - t0) * k) / n, 'pointermove', id, x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n);
      if (kind) strokes.push({ kind, t0: t0 / 1000, t1: t1 / 1000 });
    };
    // левый палец: подход к манекену
    const a = 700 + j();
    at(a, 'pointerdown', 101, 120, 300); move(a, a + 80, 101, 120, 300, 170, 300); at(a + 500 + j(), 'pointerup', 101, 170, 300);
    // правый палец: касание, прицел вверх 40 px за 0.4 с, удар вправо за 70 мс и сразу обратно, слабый проход вниз 55 px за 0.92 с
    const r = 1900 + j();
    at(r, 'pointerdown', 102, 640, 230);
    move(r + 100, r + 500, 102, 640, 230, 640, 190, 'slow');
    const s1 = r + 800 + j(), L1 = len();
    move(s1, s1 + 70, 102, 640, 190, 640 + L1, 190, 'fast');
    move(s1 + 70, s1 + 140, 102, 640 + L1, 190, 640, 190, 'fast');
    const w = s1 + 600;
    move(w, w + 917, 102, 640, 190, 640, 245, 'slow');
    at(w + 1300, 'pointerup', 102, 640, 245);
    // кнопка отбива (центр видимой кнопки) и возврат на площадку: удар вниз за 70 мс
    const pb = w + 1600 + j();
    at(pb, 'pointerdown', 102, -1, -1); at(pb + 100, 'pointerup', 102, -1, -1);
    const rt = pb + 400, L2 = len();
    at(rt, 'pointerdown', 102, 640, 200); move(rt + 100, rt + 170, 102, 640, 200, 640, 200 + L2, 'fast'); at(rt + 500, 'pointerup', 102, 640, 200 + L2);
    return { tl, strokes, end: rt + 1300 };
  };
  // REF=shift — проверка чувствительности: второй прогон не 30 кадров/с, а те же 60 с записью, сдвинутой на один тик
  // (как ход второй половины кадра при 30 кадрах/с): так видно, сколько расхождения даёт сама задержка на тик
  const SHIFT_REF = process.env.REF === 'shift';
  const runTape = async (tape, fps, shiftMs = 0) => {
    // SCENE=empty — та же запись без манекена: расхождение 30/60 самого управления, без касаний клинка с телом
    const { ctx, page } = await open(browser, process.env.SCENE === 'empty' ? 'training=none&arena=yard' : 'training=dummy&passive=1&foe=&arena=yard');
    const out = await page.evaluate(([fps, tl, END, SH]) => {
      const app = window.__app, b = app.battle, sim = b.sim, h = b.hero;
      const btn = document.querySelector('#hud .parry');
      const r = btn.getBoundingClientRect();
      const bc = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      // время события — своё (как timeStamp браузера); тики игры читают часы кадра
      let evT = null;
      const clock0 = app.input.clock;
      const t0 = app.captureMs, st0 = sim.time;
      app.input.clock = () => (evT !== null ? evT : app.captureMs);
      const target = {};
      const out = { arcs: [], hits: [], parries: 0, path: [], btn: { w: Math.round(r.width), h: Math.round(r.height) }, wrongEl: 0 };
      const dt = 1 / fps;
      let k = 0, ms = 0, frame = 0;
      const every = Math.round(fps / 10);
      const hand = h.caps.weaponHand, it = h.hands[hand];
      // события и дуги — по каждому тику (при 30 кадрах/с в кадре два тика); повтор того же результата по той же
      // части в пределах 0.1 с (манекен тренировки) считается одним попаданием
      const tick0 = sim.tick.bind(sim);
      sim.tick = (...args) => {
        const a0 = h.arms.arcsStarted;
        const r = tick0(...args);
        const tt = +(sim.time - st0).toFixed(3);
        if (h.arms.arcsStarted > a0) out.arcs.push(tt);
        for (const e of sim.events) {
          if (e.type === 'hit' && e.by === h.id) {
            const cut = e.cut || 'blunt';
            if (!out.hits.some((q) => q.seg === e.seg && q.cut === cut && tt - q.t < 0.1)) out.hits.push({ t: tt, seg: e.seg, cut, I: +e.intensity.toFixed(2) });
          }
          if (e.type === 'parry' && e.fighter === h.id) out.parries++;
        }
        return r;
      };
      while (ms < END) {
        while (k < tl.length && tl[k].t + SH <= ms + 1e-6) {
          const e = tl[k++];
          const x = e.x < 0 ? bc.x : e.x, y = e.y < 0 ? bc.y : e.y;
          evT = t0 + e.t + SH;
          if (e.type === 'pointerdown') {
            target[e.id] = document.elementFromPoint(x, y);
            if (e.x < 0 && target[e.id] !== btn && !btn.contains(target[e.id])) out.wrongEl++;
          }
          const el = target[e.id] || document.getElementById('surface');
          el.dispatchEvent(new PointerEvent(e.type, { pointerId: e.id, clientX: x, clientY: y, pointerType: 'touch', bubbles: true, cancelable: true, isPrimary: e.id === 101 }));
          if (e.type === 'pointerup') delete target[e.id];
          evT = null;
        }
        app.stepFrame(dt);
        ms += dt * 1000;
        // путь — каждые 100 мс игрового времени (одинаковые моменты при 30 и 60 кадрах/с)
        if (++frame % every === 0) {
          const p = h.arms.ctrlWorld ? h.arms.ctrlWorld(it) : it.tip;
          const pel = h.pelvisPos();
          out.path.push([+(sim.time - st0).toFixed(3), +p.x.toFixed(3), +p.y.toFixed(3), +p.z.toFixed(3), +pel.x.toFixed(3), +pel.z.toFixed(3), +h.motor.heading.toFixed(3)]);
        }
      }
      app.input.clock = clock0;
      sim.tick = tick0;
      out.cmd = h.arms.cmdStats ? { ...h.arms.cmdStats } : null;
      return out;
    }, [fps, tape.tl, tape.end, shiftMs]);
    await ctx.close();
    // дуги по ходам: дуга достаётся самому раннему уже начатому ходу без дуги, если началась не позже 0.25 с после его
    // конца (удар и обратный ход идут вплотную, а дуга стартует через 50–100 мс после начала хода), иначе — последнему
    out.per = tape.strokes.map(() => 0);
    for (const t of out.arcs) {
      const open = tape.strokes.map((st, k) => k).filter((k) => tape.strokes[k].t0 <= t + 1e-6 && t <= tape.strokes[k].t1 + 0.25);
      if (!open.length) continue;
      const free = open.find((k) => out.per[k] === 0);
      out.per[free !== undefined ? free : open[open.length - 1]]++;
    }
    return out;
  };
  const sum = { 60: { fast: 0, fastArc: 0, slowFalse: 0, hits: 0, arcs: 0 }, 30: { fast: 0, fastArc: 0, slowFalse: 0, hits: 0, arcs: 0 } };
  let maxAll = 0, wrongEl = 0, btnSz = '';
  const tapes = [];
  for (let n = 0; n < TAPES; n++) {
    const tape = makeTape(n);
    const runs = {};
    for (const fps of [60, 30]) {
      runs[fps] = fps === 30 && SHIFT_REF ? await runTape(tape, 60, 1000 / 60) : await runTape(tape, fps);
      const x = runs[fps], S = sum[fps];
      tape.strokes.forEach((st, i) => { if (st.kind === 'fast') { S.fast++; if (x.per[i] > 0) S.fastArc++; } else if (x.per[i] > 0) S.slowFalse++; });
      S.hits += x.hits.length; S.arcs += x.arcs.length;
      wrongEl += x.wrongEl; btnSz = `${x.btn.w}×${x.btn.h}`;
    }
    const a = runs[60], c = runs[30];
    // до первого касания тела в любом из двух прогонов: после него реакция манекена меняет сцену, и расхождение
    // перестаёт описывать само управление
    const firstHit = Math.min(a.hits.length ? a.hits[0].t : Infinity, c.hits.length ? c.hits[0].t : Infinity);
    let maxD = 0, maxAt = 0, pelD = 0, preD = 0, preAt = 0;
    for (let i = 0; i < Math.min(a.path.length, c.path.length); i++) {
      const d = Math.hypot(a.path[i][1] - c.path[i][1], a.path[i][2] - c.path[i][2], a.path[i][3] - c.path[i][3]);
      if (d > maxD) { maxD = d; maxAt = a.path[i][0]; }
      if (a.path[i][0] < firstHit - 1e-6 && d > preD) { preD = d; preAt = a.path[i][0]; }
      pelD = Math.max(pelD, Math.hypot(a.path[i][4] - c.path[i][4], a.path[i][5] - c.path[i][5]));
    }
    maxAll = Math.max(maxAll, maxD);
    const fmtH = (x) => x.hits.map((q) => `${q.t.toFixed(2)} ${q.seg} ${q.cut}`).join('; ') || '—';
    const kinds = tape.strokes.map((st) => st.kind === 'fast' ? 'Б' : 'м').join('');
    const L2 = SHIFT_REF ? '60 со сдвигом на тик' : '30';
    console.log(`запись ${n} (${tape.tl.length} событий, ходы ${kinds}): дуги по ходам 60 [${a.per.join(' ')}] / ${L2} [${c.per.join(' ')}]; попадания 60: ${fmtH(a)} · ${L2}: ${fmtH(c)}; расхождение рабочей точки до ${(maxD * 100).toFixed(0)} см (t ${maxAt.toFixed(1)} с)${Number.isFinite(firstHit) ? `, до первого попадания до ${(preD * 100).toFixed(0)} см (t ${preAt.toFixed(1)} с)` : ''}, таза до ${(pelD * 100).toFixed(1)} см`);
    if (process.env.PATHS) for (let i = 0; i < Math.min(a.path.length, c.path.length); i++) console.log('   ', a.path[i].join(' '), '|', c.path[i].slice(1).join(' '));
    tapes.push({ per60: a.per, per30: c.per, hits60: a.hits, hits30: c.hits, maxD });
  }
  for (const fps of [60, 30]) {
    const S = sum[fps];
    console.log(`  итого ${fps === 30 && SHIFT_REF ? '60 кадров/с со сдвигом записи на тик' : fps + ' кадров/с'}: быстрых ходов с дугой ${S.fastArc} из ${S.fast}, медленных ходов с ложной дугой ${S.slowFalse}, дуг ${S.arcs}, попаданий ${S.hits}`);
  }
  console.log(`  кнопка отбива ${btnSz} px, нажатий мимо кнопки ${wrongEl}; наибольшее расхождение рабочей точки ${SHIFT_REF ? '60 и 60 со сдвигом на тик' : '30/60'} ${(maxAll * 100).toFixed(0)} см`);
  return { tapes, sum };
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
  if (want.includes('pickup')) res.pickup = await pickup(browser);
  if (want.includes('replay')) res.replay = await replay(browser);
  if (process.env.JSON) console.log('JSON ' + JSON.stringify(res));
  await browser.close();
})();
