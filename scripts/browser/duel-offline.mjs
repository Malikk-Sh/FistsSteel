// Plain static build with no configured endpoint. No WS attempts even after visiting the lobby.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args: ['--disable-webgl'] });
try {
  for (const url of [process.env.BASE || 'http://localhost:4173', process.env.STANDALONE].filter(Boolean)) {
    const p = await browser.newPage({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });
    const errors = [];
    p.on('websocket', () => errors.push('Unexpected WebSocket'));
    p.on('pageerror', (e) => errors.push(e.message));
    if (url === process.env.STANDALONE) await p.setContent(readFileSync(url, 'utf8'));
    else await p.goto(url);
    const tap = (name) => p.getByRole('button', { name, exact: true }).tap();
    await tap('Дуэль с другом');
    await p.getByText('К этой сборке не подключён сервер', { exact: false }).waitFor();
    await tap('Назад');
    await tap('Начать');
    await p.waitForFunction(() => window.__app?.battle?.sim.tickCount > 15);
    assert.deepEqual(errors, []);
    console.log(url.split('/').pop(), 'offline campaign, no WebSocket OK');
    await p.close();
  }
} finally {
  await browser.close();
}
