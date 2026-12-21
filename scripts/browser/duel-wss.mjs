// Local TLS termination only. Generates a one-day, self-signed loopback certificate in memory.
// No change to system trust, no production addresses, no private keys on disk.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { connect } from 'node:net';
import { createServer } from 'node:tls';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';
import { serve } from '../../server/server.ts';
const host = '127.0.0.1';
const pem = execFileSync(
  'openssl',
  [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=localhost',
    '-addext',
    'subjectAltName=IP:127.0.0.1',
    '-keyout',
    '-',
    '-out',
    '-',
  ],
  { stdio: ['ignore', 'pipe', 'ignore'] },
);
let app = await serve({ host, port: 0 });
const proxy = createServer({ key: pem, cert: pem }, (socket) => {
  const addr = app.http.address();
  if (!addr) return socket.destroy();
  const upstream = connect({ host, port: addr.port });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
  upstream.pipe(socket).pipe(upstream);
});
await new Promise((r) => proxy.listen(0, host, r));
const base = 'https://' + host + ':' + proxy.address().port;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args: ['--disable-webgl'] });
const errors = [],
  sockets = [];
const page = async () => {
  const p = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 844, height: 390 } });
  p.on('websocket', (ws) => sockets.push(ws.url()));
  p.on('pageerror', (e) => errors.push(e.message));
  return p;
};
const click = (p, name) => p.getByRole('button', { name, exact: true }).click();
const wait = (p, phase) => p.waitForFunction((ph) => window.__app?.duel?.state?.phase === ph, phase);
const a = await page(),
  b = await page();
const both = (fn) => Promise.all([a, b].map(fn));
try {
  await a.goto(base);
  await click(a, 'Дуэль с другом');
  await click(a, 'Создать комнату');
  await wait(a, 'lobby');
  const invite = a.url();
  await a.reload();
  await wait(a, 'lobby');
  assert.equal(a.url(), invite);
  await b.goto(invite);
  await click(b, 'Войти');
  await wait(b, 'lobby');
  await both((p) => click(p, 'Готов'));
  await both((p) => wait(p, 'fight'));
  assert.ok(sockets.length >= 3 && sockets.every((s) => s === base.replace('https', 'wss') + '/duel'));
  const r = [...app.rooms.values()][0];
  const owners = () => r.world.sim.items.map((it) => it.holder?.fighterId ?? 0);
  assert.deepEqual(owners(), [1, 2]);
  await both((p) => p.keyboard.down('KeyE'));
  await sleep(700);
  await both((p) => p.keyboard.up('KeyE'));
  await both((p) => p.waitForFunction(() => window.__app.battle.sim.items.every((it) => !it.held)));
  assert.deepEqual(owners(), [0, 0]);
  await both((p) => p.keyboard.press('KeyF'));
  await sleep(1000);
  for (let n = 0; n < 10 && owners().includes(0); n++) {
    await both((p, i) => (!owners()[i] ? p.keyboard.press('KeyE') : null));
    await sleep(280);
  }
  console.log('after drop, punch and pickup', owners());
  assert.deepEqual(owners().sort(), [1, 2]);
  await both((p) =>
    p.waitForFunction(() => window.__app.battle.sim.items.every((it) => it.held && it.gripBlend === 1)),
  );
  if (app.http.listening) await app.stop();
  await both((p) => wait(p, 'closed'));
  app = await serve({ host, port: 0 });
  await b.reload();
  await click(b, 'Войти');
  await b.getByText('Комната не найдена или срок истёк').waitFor();
  assert.equal(app.rooms.size, 0);
  assert.deepEqual(errors, []);
  console.log('HTTPS + WSS, lobby reload, both grips, restart, expired code OK');
} finally {
  await browser.close();
  proxy.close();
  if (app.http.listening) await app.stop();
}
