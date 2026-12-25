// One rendering browser, a passive independent WebSocket peer and a FIFO delay in both directions.
// Run with node --import tsx scripts/browser/duel-latency.mjs. Set STEPS=1 for walking starts.
import { chromium } from 'playwright';
import { WebSocket, WebSocketServer } from 'ws';
import { strict as assert } from 'node:assert';
import { serve } from '../../server/server.ts';
import { VERSION } from '../../src/duel/Protocol.ts';
import { wireScript } from './wire.mjs';
import { writeFileSync } from 'node:fs';
const app = await serve({ host: '127.0.0.1', port: 0 });
const base = 'http://127.0.0.1:' + app.http.address().port;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args: ['--disable-webgl'] });
const results = [];
// Put the delay on a standalone loopback WebSocket hop. A browser timer delayed by
// rendering would also stall the emulated link and count raster time twice.
const relay = new WebSocketServer({ host: '127.0.0.1', port: 0 });
await new Promise((r) => relay.once('listening', r));
const url = 'ws://127.0.0.1:' + relay.address().port;
let delay;
relay.on('connection', (client) => {
  const link = new WebSocket(base.replace('http:', 'ws:') + '/duel', { origin: base });
  let seed = 5;
  function route(from, to) {
    let last = 0;
    from.on('message', (data, binary) => {
      seed = (1664525 * seed + 1013904223) >>> 0;
      const latency = delay === 'jitter' ? 18 + (44 * seed) / 4294967296 : delay / 2;
      const now = performance.now();
      last = Math.max(last, now + latency);
      setTimeout(
        () => {
          if (to.readyState === 1) to.send(data, { binary });
        },
        Math.ceil(last - now),
      );
    });
    from.on('close', () => to.close());
  }
  route(client, link);
  route(link, client);
});
const stats = (a) => {
  const b = a.filter(Number.isFinite).sort((a, b) => a - b);
  return [b.length, ...[0.5, 0.95].map((k) => +(b[Math.ceil(k * b.length) - 1] ?? 0).toFixed(1))];
};
try {
  for (const rtt of process.env.STEPS ? [20, 80, 150, 'jitter'] : [20, 80, 150, 'jitter', 'control']) {
    delay = rtt === 'control' ? 80 : rtt;
    const p = await browser.newPage({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    await p.addInitScript(wireScript);
    await p.addInitScript((url) => {
      localStorage.setItem(
        'inertsiya-klinka.save.v1',
        JSON.stringify({ version: 1, settings: { sound: false, quality: 'low', fullscreen: false } }),
      );
      const native = window.WebSocket;
      const samples = (window.samples = []),
        ping = (window.ping = []);
      let lastPing = -1;
      window.WebSocket = class extends native {
        constructor() {
          super(url);
          this.decode = window.Wire.snapshotDecoder();
        }
        set onmessage(handler) {
          super.onmessage = (e) => {
            const m = typeof e.data === 'string' ? JSON.parse(e.data) : this.decode(e.data),
              now = performance.now();
            if (m.t === 'pong' && lastPing !== m.timestamp) {
              ping.push(now - m.timestamp);
              lastPing = m.timestamp;
            }
            if (m.t === 'snapshot') {
              for (const ev of m.events) {
                const c = ev.data;
                if ((c.type === 'hit' && c.by === 1) || c.type === 'clash') {
                  const sample = samples.findLast((x) => x.seq && ev.ack[0] >= x.seq && x.tick <= ev.tick);
                  if (sample && sample.contact === undefined && now - sample.at < 800) sample.contact = now - sample.at;
                }
              }
            }
            handler(e);
          };
        }
        send(data) {
          const m = JSON.parse(data),
            s = samples.at(-1);
          if (m.t === 'input' && s && !s.seq && (s.walk ? m.frame.z * m.frame.m : m.frame.ax) * s.sign > 0.5) {
            s.seq = m.seq;
            s.sent = performance.now() - s.at;
          }
          super.send(data);
        }
      };
    }, url);
    await p.goto(base);
    const click = (name) => p.getByRole('button', { name, exact: true }).click();
    await click('Дуэль с другом');
    await click('Создать комнату');
    const code = await p.locator('.room-code').textContent();
    const bot = new WebSocket(base.replace('http:', 'ws:') + '/duel', { origin: base });
    bot.on('open', () => bot.send(JSON.stringify({ t: 'enter', code, version: VERSION })));
    bot.on('message', (raw, binary) => {
      if (binary) return;
      const m = JSON.parse(raw);
      if (m.t === 'seat') bot.send(JSON.stringify({ t: 'ready', round: 0, epoch: 0, hand: 'right' }));
      if (m.t === 'state' && m.state.phase === 'loading')
        bot.send(JSON.stringify({ t: 'loaded', epoch: m.state.epoch, round: m.state.round }));
    });
    await click('Готов');
    await p.waitForFunction(() => window.__app.duel.state.phase === 'fight');
    if (process.env.STEPS) {
      const raw = await p.evaluate(async () => {
        const app = window.__app, b = app.battle;
        const pelvis = app.renderer.fighterView(b.hero.id).segs.get('pelvis').group.position;
        const touch = (type, y) => app.surface.dispatchEvent(new PointerEvent(type, {
          bubbles: true, pointerType: 'touch', pointerId: 7, clientX: 120, clientY: y,
        }));
        const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
        const track = () => {
          const s = samples.at(-1);
          if (s && !s.done) {
            const dt = performance.now() - s.at;
            const dz = (pelvis.z - s.origin) * s.sign;
            if (!s.start && dz >= 0.02) s.start = dt;
            if (!s.travel && dz >= 0.10) s.travel = dt;
            if (!s.ack && s.seq && b.projection.ack >= s.seq) s.ack = dt;
          }
          requestAnimationFrame(track);
        };
        requestAnimationFrame(track);
        await wait(1000);
        for (let i = 0; i < 12; i++) {
          const sign = i % 2 ? -1 : 1;
          touch('pointerdown', 210);
          await wait(50);
          const s = { walk: true, at: performance.now(), origin: pelvis.z, sign };
          samples.push(s);
          touch('pointermove', 210 + sign * 64);
          await wait(400);
          touch('pointerup', 210 + sign * 64);
          await wait(250);
          s.done = true;
          await wait(480);
        }
        return { samples, ping };
      });
      assert.deepEqual(errors, []);
      const report = { rtt, ping: stats(raw.ping),
        ...Object.fromEntries(['sent', 'ack', 'start', 'travel'].map((k) => [k, stats(raw.samples.map((s) => s[k]))])) };
      console.log(report);
      results.push({ report, raw });
      if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(results));
      assert.equal(report.ack[0], 12);
      assert.equal(report.travel[0], 12);
      bot.send(JSON.stringify({ t: 'leave' }));
      await p.close();
      continue;
    }
    const raw = await p.evaluate(async (control) => {
      const app = window.__app,
        battle = app.battle,
        rec = app.input.rec;
      if (control) battle.lead = undefined;
      const knob = document.querySelector('#aimstick .knob');
      const tip = () => {
        const iv = app.renderer.items.get(battle.sim.items[0].id);
        return iv.item.profile.activeB.clone().applyQuaternion(iv.group.quaternion).add(iv.group.position);
      };
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const post = (type, x, y) =>
        app.surface.dispatchEvent(
          new PointerEvent(type, { bubbles: true, pointerType: 'touch', pointerId: 11, clientX: x, clientY: y }),
        );
      const key = (on, code) => window.dispatchEvent(new KeyboardEvent(on ? 'keydown' : 'keyup', { code }));
      const track = () => {
        if (app.battle !== battle) return;
        const s = samples.at(-1);
        if (s) {
          const dt = performance.now() - s.at;
          if (!s.hud && (parseFloat(knob.style.left) - rec.fixedAimX) * s.sign > 10) s.hud = dt;
          if (!s.ack && s.seq && battle.projection.ack >= s.seq) s.ack = dt;
          const moved = tip().distanceTo(s.before) > 0.035;
          if (!s.confirmed && s.ack && moved) s.confirmed = dt;
          if (!s.motion && s.seq && moved && (s.ack || battle.lead?.rot.w < 0.99999)) s.motion = dt;
        }
        requestAnimationFrame(track);
      };
      requestAnimationFrame(track);
      const reverse = async (i, ms) => {
        const sign = i % 2 ? -1 : 1;
        samples.push({ at: performance.now(), tick: battle.sim.tickCount, sign, before: tip() });
        post('pointermove', rec.fixedAimX + sign * 59, rec.fixedAimY - 8);
        await wait(ms);
      };
      await wait(950);
      post('pointerdown', rec.fixedAimX - 59, rec.fixedAimY);
      await wait(700);
      for (let i = 0; i < 18; i++) await reverse(i, 530);
      key(true, 'KeyD');
      await wait(350);
      key(false, 'KeyD');
      for (let i = 0; i < 36; i++) {
        if (app.duel.state.phase !== 'fight' || !battle.hero.caps.weaponHand) break;
        const x = battle.hero.pelvisPos(),
          z = battle.enc.enemies[0].pelvisPos();
        if (battle.hero.distTo(battle.enc.enemies[0]) > 1.55) {
          const code = x.x < z.x ? 'KeyD' : 'KeyA';
          key(true, code);
          await wait(105);
          key(false, code);
        }
        await reverse(i, 310);
      }
      post('pointerup', rec.fixedAimX, rec.fixedAimY);
      await wait(400);
      return { samples, ping, phase: app.duel.state.phase };
    }, rtt === 'control');
    assert.deepEqual(errors, []);
    const test = raw.samples.slice(0, 18);
    const report = {
      rtt,
      ping: stats(raw.ping),
      ...Object.fromEntries(['hud', 'ack', 'motion', 'confirmed'].map((k) => [k, stats(test.map((s) => s[k]))])),
      contact: stats(raw.samples.slice(18).map((s) => s.contact)),
      strikes: raw.samples.length - 18,
      phase: raw.phase,
    };
    console.log(report);
    results.push({ report, raw });
    if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(results));
    assert.equal(report.motion[0], 18);
    assert.equal(report.ack[0], 18);
    // Idle finger velocity must not fill one input slot per millisecond timer tick.
    assert.ok(test.at(-1).seq - test[0].seq < 200, 'stationary stick flooded the queue');
    bot.send(JSON.stringify({ t: 'leave' }));
    await p.close();
  }
} finally {
  await browser.close();
  relay.close();
  await app.stop();
}
