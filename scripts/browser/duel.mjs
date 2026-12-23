// node --import tsx scripts/browser/duel.mjs  (CHROMIUM, SHOTS, VIDEO, WEBGL=1)
import { chromium } from 'playwright';
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { serve } from '../../server/server.ts';
import { wireScript } from './wire.mjs';
const host = process.env.DUEL_TEST_HOST || '127.0.0.1';
const app = await serve({ host, port: 0 });
const base = 'http://' + host + ':' + app.http.address().port;
const shots = process.env.SHOTS,
  video = process.env.VIDEO;
for (const dir of [shots, video]) if (dir) mkdirSync(dir, { recursive: true });
const errors = [];
const launch = () =>
  chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
    args: [
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      ...(process.env.WEBGL ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--disable-webgl']),
    ],
  });
const browser = await launch();
const click = (p, name) => p.getByRole('button', { name, exact: true }).click();
const wait = (p, phase) =>
  p.waitForFunction((ph) => window.__app?.duel?.state?.phase === ph, phase, {
    timeout: process.env.WEBGL ? 36000 : 16000,
  });
const shot = async (p, id) => shots && p.screenshot({ path: shots + '/' + id + '.png' });
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function client(id) {
  const page = await browser.newPage({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(12000);
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.log('error', id, e.message.slice(0, 200));
  });
  await page.addInitScript(wireScript);
  await page.addInitScript(() => {
    const key = 'inertsiya-klinka.save.v1';
    if (!localStorage.getItem(key))
      localStorage.setItem(
        key,
        JSON.stringify({
          version: 1,
          settings: { quality: 'low', fullscreen: false, sound: false },
        }),
      );
    window.receipts = [];
    const WS = window.WebSocket;
    window.WebSocket = class extends WS {
      constructor(...args) {
        super(...args);
        const decode = window.Wire.snapshotDecoder();
        this.addEventListener('message', (e) => {
          const m = typeof e.data === 'string' ? JSON.parse(e.data) : decode(e.data);
          if (m.t === 'state') window.st = m.state;
          if (m.t !== 'snapshot') return;
          for (const ev of m.events) window.receipts.push([m.round, ev.id, ev.data.type]);
          window.last = m;
        });
      }
    };
  });
  return page;
}
const a = await client(0),
  b = await client(1);
const both = (fn) => Promise.all([a, b].map(fn));
const film = [];
async function record(p, id) {
  const c = await p.context().newCDPSession(p);
  const frames = [];
  c.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    void c.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    const name = id + '-' + frames.length + '.jpg';
    writeFileSync(video + '/' + name, Buffer.from(data, 'base64'));
    frames.push([metadata.timestamp, name]);
  });
  await c.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: 844, maxHeight: 390 });
  film.push(async () => {
    await c.send('Page.stopScreencast');
    writeFileSync(video + '/' + id + '.json', JSON.stringify(frames));
  });
}
const ready = async () => {
  await click(a, 'Готов');
  await click(b, 'Готов');
  await both((p) => wait(p, 'countdown'));
  await a.keyboard.down('KeyD');
  await a.keyboard.up('KeyD');
  await both((p) => wait(p, 'fight'));
};
// Choosing a leading hand or entering as the guest must never swap the controls.
// Check the actual stick and button positions, not just the saved preference.
async function checkLayout(mirrorGuest = false) {
  const layouts = await both((p) =>
    p.evaluate(() => {
      const centre = (selector) => {
        const rect = document.querySelector(selector).getBoundingClientRect();
        if (!rect.width || !rect.height) throw Error('Hidden control ' + selector);
        return Math.round(rect.left + rect.width / 2);
      };
      return {
        mirrored: window.__app.input.rec.leftHanded,
        move: centre('#stick .base'),
        aim: centre('#aimstick .base'),
        parry: centre('#hud .parry'),
        surrender: centre('#hud .pause'),
      };
    }),
  );
  for (const [i, layout] of layouts.entries()) {
    const mirrored = i === 1 && mirrorGuest;
    assert.equal(layout.mirrored, mirrored);
    assert.equal(layout.move > 422, mirrored);
    for (const x of [layout.aim, layout.parry, layout.surrender]) assert.equal(x < 422, mirrored);
  }
  if (!mirrorGuest) assert.deepEqual(...layouts);
  console.log(mirrorGuest ? 'explicit mirror' : 'default HUD', layouts);
}
async function enterByCode() {
  await a.goto(base);
  await click(a, 'Дуэль с другом');
  await click(a, 'Создать комнату');
  await wait(a, 'lobby');
  const code = await a.locator('.room-code').textContent();
  // Exercise an explicit mirror preference only in the separate code-entry test.
  await b.evaluate(() => {
    const key = 'inertsiya-klinka.save.v1';
    const data = JSON.parse(localStorage.getItem(key));
    data.settings.mirrorHud = true;
    localStorage.setItem(key, JSON.stringify(data));
  });
  await b.goto(base);
  await click(b, 'Дуэль с другом');
  await click(b, 'Ввести код');
  await b.getByLabel('Код комнаты').fill(code);
  await click(b, 'Войти');
  await wait(b, 'lobby');
  return app.rooms.get(code);
}
async function matchBots() {
  await both((p, id) =>
    p.evaluate((id) => {
      // Use the ordinary key listeners. Movement is in screen coordinates for either spawn.
      const match = window.st.match;
      const keys = new Set();
      function press(code, on) {
        if (on === keys.has(code)) return;
        window.dispatchEvent(new KeyboardEvent(on ? 'keydown' : 'keyup', { code, bubbles: true }));
        if (on) keys.add(code);
        else keys.delete(code);
      }
      const play = () => {
        const s = window.st,
          b = window.__app.battle;
        if (!b || s.match !== match || s.phase === 'final') {
          clearInterval(window.play);
          return;
        }
        if (s.phase !== 'fight') {
          for (const k of keys) press(k, false);
          return;
        }
        const me = b.hero,
          enemy = b.enc.enemies[0],
          p = me.pelvisPos(),
          q = enemy.pelvisPos();
        const t = b.sim.tickCount;
        const item = b.sim.items.find((it) => !it.held);
        const target = !me.caps.weaponHand && item ? item.cache.pos : q;
        const dx = target.x - p.x,
          dz = target.z - p.z,
          dist = Math.hypot(dx, dz);
        const walk = dist > (target === q ? 1.36 : 0.62);
        press('KeyA', walk && dx < -0.28);
        press('KeyD', walk && dx > 0.28);
        press('KeyS', walk && dz > 0.45);
        press('KeyW', walk && dz < -0.45);
        const swing = Math.floor(t / (match === 2 ? (id ? 8 : 13) : id ? 11 : 9)) % 2 === 0;
        press('KeyL', swing);
        press('KeyJ', !swing);
        press('KeyK', q.y < 0.6);
        press('KeyI', q.y > 0.65 && t % 36 < 12);
        press('KeyE', !!item && !me.caps.weaponHand && t % 12 < 6);
        press('KeyF', !me.caps.weaponHand && t % 21 < 11);
        press('Space', id === 1 && t % 94 > 80);
      };
      window.play = setInterval(play, 24);
    }, id),
  );
}
async function concede(p) {
  await click(p, 'Сдаться');
  await click(p, 'Подтвердить сдачу');
}
const summary = (p) =>
  p.evaluate(() => ({
    status: window.__app.battle.sim.fighters.map((f) => f.status),
    holders: window.__app.battle.sim.items.map((it) => it.holder?.fighterId ?? 0),
    round: st.round,
    scores: st.scores,
    win: st.winner,
    reason: st.reason,
  }));
async function verifyResult(room, label) {
  await both((p) => wait(p, 'final'));
  await delay(1200);
  const result = await both(summary);
  console.log('final', result);
  assert.deepEqual(...result);
  const server = room.world.sim;
  assert.deepEqual(
    result[0].status,
    server.fighters.map((f) => f.status),
  );
  assert.deepEqual(
    result[0].holders,
    server.items.map((it) => it.holder?.fighterId ?? 0),
  );
  assert.deepEqual(result[0].scores, room.state.scores);
  assert(result[0].scores.includes(2));
  await shot(a, label);
  const receipts = await both((p) => p.evaluate(() => window.receipts));
  assert.deepEqual(...receipts);
  assert.equal(new Set(receipts[0].map(([r, n]) => r + '/' + n)).size, receipts[0].length);
  console.log(
    'events',
    receipts[0].length,
    receipts[0].reduce((o, [, , k]) => {
      o[k] = (o[k] || 0) + 1;
      return o;
    }, {}),
  );
}
try {
  await a.goto(base);
  await a.getByText('Дуэль с другом', { exact: true }).waitFor();
  await shot(a, 'menu');
  await click(a, 'Дуэль с другом');
  await click(a, 'Создать комнату');
  await wait(a, 'lobby');
  const url = a.url();
  const code = await a.locator('.room-code').textContent();
  assert.equal(new URL(url).search, '?duel=' + code);
  await b.goto(url);
  await click(b, 'Войти');
  await wait(b, 'lobby');
  const third = await client(2);
  await third.goto(url);
  await click(third, 'Войти');
  await third.getByText('Комната занята').waitFor();
  await third.close();
  await b.getByLabel('Ведущая рука').selectOption('left');
  await shot(b, 'lobby');
  const room = app.rooms.get(code);
  console.log('link, two seats, third refused');
  await ready();
  assert.equal(room.world.sim.fighters[1].dominant, 'L');
  assert.equal(room.world.sim.fighters[0].intent.active, false);
  assert.deepEqual(
    await both((p) =>
      p.evaluate(() => [
        __app.battle.hero.id,
        __app.renderer.heroId,
        __app.input.leftHanded ?? __app.input.rec.leftHanded,
      ]),
    ),
    [
      [1, 1, false],
      [2, 2, false],
    ],
  );
  await checkLayout();
  if (video) await both(record);
  const dev = await a.context().newCDPSession(a);
  const touch = async (type, pts) =>
    dev.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y, id]) => ({ x, y, id })) });
  await touch('touchStart', [
    [100, 290, 1],
    [710, 284, 2],
  ]);
  await touch('touchMove', [
    [135, 280, 1],
    [756, 242, 2],
  ]);
  for (let n = 0; n < 100; n++) {
    const it = room.world.sim.fighters[0].intent;
    if (it.aimActive && it.active) break;
    await delay(15);
  }
  assert.ok(room.world.sim.fighters[0].intent.aimActive && room.world.sim.fighters[0].intent.active);
  await touch('touchEnd', []);
  await delay(400);
  assert.equal(room.world.sim.fighters[0].intent.aimActive, false);
  await both((p, i) => shot(p, 'fight' + i));
  await matchBots();
  const begin = performance.now();
  let round = 0;
  while (room.state.phase !== 'final' && performance.now() - begin < Number(process.env.BOUT_MS || 260000)) {
    if (round !== room.state.round) {
      round = room.state.round;
      console.log('play', round, room.state.scores, room.state.reverse);
      if (round === 2) assert.equal(room.state.reverse, true);
    }
    if (film.length && performance.now() - begin > 18000) for (const finish of film.splice(0)) await finish();
    await delay(125);
  }
  for (const finish of film.splice(0)) await finish();
  if (room.state.phase !== 'final') {
    assert(process.env.BOUT_MS, 'No match result within 260s');
    console.log('short smoke test, ending via explicit concession');
    await both((p) => wait(p, 'fight'));
    await concede(a);
  }
  await verifyResult(room, 'final');
  await click(a, 'Реванш');
  await delay(200);
  assert.equal(room.state.match, 1);
  await click(b, 'Реванш');
  await both((p) => wait(p, 'fight'));
  assert.equal(room.state.match, 2);
  assert.deepEqual(room.state.scores, [0, 0]);
  await a.reload();
  await wait(b, 'lost');
  const frozen = room.world.sim.tickCount;
  await delay(350);
  assert.equal(room.world.sim.tickCount, frozen);
  await both((p) => wait(p, 'fight'));
  assert.equal(room.state.match, 2);
  if (process.env.PLAY_AGAIN) {
    await both((p) =>
      p.evaluate(() => {
        window.receipts = [];
      }),
    );
    await matchBots();
    const start = performance.now();
    while (room.state.phase !== 'final' && performance.now() - start < 260000) await delay(150);
    await verifyResult(room, 'rematch');
    console.log('full rematch after reload OK');
  } else {
    await concede(b);
    await both((p) => wait(p, 'final'));
    assert.deepEqual(room.state.scores, [2, 0]);
    console.log('rematch + reload + surrender OK');
  }
  await click(a, 'Выйти');
  await wait(b, 'closed');
  await click(b, 'Выйти');
  const room2 = await enterByCode();
  await ready();
  await checkLayout(true);
  if (!process.env.WEBGL) {
    await b.setViewportSize({ width: 390, height: 844 });
    await wait(a, 'lost');
    const tick = room2.world.sim.tickCount;
    await delay(800);
    assert.equal(room2.world.sim.tickCount, tick);
    await b.setViewportSize({ width: 844, height: 390 });
    await both((p) => wait(p, 'fight'));
    assert.equal(room2.state.round, 1);
    console.log('portrait / landscape OK');
  }
  const ctx = await b.context().newCDPSession(b);
  await ctx.send('Network.enable');
  await ctx.send('Network.emulateNetworkConditions', {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  });
  await wait(a, 'lost');
  await delay(800);
  await ctx.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  await both((p) => wait(p, 'fight'));
  assert.equal(room2.state.round, 1);
  await concede(a);
  await both((p) => wait(p, 'final'));
  assert.deepEqual(room2.state.scores, [0, 2]);
  await click(b, 'Выйти');
  await wait(a, 'closed');
  await click(a, 'Выйти');
  await delay(400);
  assert.equal(app.rooms.size, 0);
  assert.equal(app.wss.clients.size, 0);
  console.log('code, disconnection, cleanup OK', app.stats);
  assert.deepEqual(errors, []);
} catch (e) {
  console.log(
    await both((p) =>
      p.evaluate(() => [
        document.body.innerText.slice(0, 300),
        window.st?.phase,
        window.last?.tick,
        document.visibilityState,
        window.__app?.duel?.connection?.blocked,
      ]),
    ),
  );
  throw e;
} finally {
  await browser.close();
  await app.stop();
}
