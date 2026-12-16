const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args: ['--disable-webgl'] });
  try {
    const before = process.env.BEFORE || 'http://localhost:4174',
      after = process.env.BASE || 'http://localhost:4173';
    for (const base of [before, after, after, before]) {
      const p = await b.newPage({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });
      p.on('pageerror', console.log);
      await p.goto(base + '/?capture=1&mission=6');
      await p.waitForFunction(() => window.__app?.battle && !document.querySelector('#loading'));
      await p.touchscreen.tap(420, 60);
      await p.waitForFunction(
        () => window.__app.audio.ctx?.state === 'running' && !window.__app.audio.stats?.pending,
      );
      const r = await p.evaluate(async () => {
        const a = window.__app,
          rr = a.renderer.renderer;
        const results = [];
        rr.render = (_s, c) => c.updateMatrixWorld();
        for (let i = 0; i < 4; i++) {
          a.battle.restart();
          const arr = [];
          for (let n = 0; n < 240; n++) {
            const t = performance.now();
            a.stepFrame(1 / 60);
            arr.push(performance.now() - t);
            if (n % 12 === 0) await new Promise((r) => setTimeout(r, 3));
          }
          arr.sort((a, b) => a - b);
          results.push([arr[120], arr[228], arr.reduce((s, n) => s + n, 0), a.battle.sim.tickCount]);
        }
        return { results, stats: a.audio.stats };
      });
      console.log(JSON.stringify({ base, ...r }));
      await p.close();
    }
  } finally {
    await b.close();
  }
})();
