// BASE + OUT. Fixed-tick side study, same controls and camera in both revisions.
const { chromium } = require('playwright');
const fs = require('node:fs');
const out = process.env.OUT;
fs.mkdirSync(out, { recursive: true });
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });
    page.on('pageerror', (e) => console.error(e.message));
    for (const [scene, samples] of Object.entries({
      walk: [15, 22, 29, 36, 43, 50],
      run: [20, 24, 28, 32, 36, 40],
      turn: [30, 38, 46, 54, 62, 70],
      stop: [47, 53, 59, 65, 71, 87],
      fall: [5, 16, 24, 31, 40, 52],
      rise: [64, 85, 101, 118, 136, 157, 189],
    })) {
      await page.goto((process.env.BASE || 'http://localhost:4173') + '/?training=none&capture=1');
      await page.waitForFunction(() => window.__app?.battle && !document.getElementById('loading'));
      await page.evaluate((scene) => {
        const a = window.__app,
          b = a.battle,
          h = b.hero,
          rr = b.renderer.renderer,
          draw = rr.render.bind(rr);
        b.updateCamera = () => {
          const c = b.renderer.rig.camera,
            p = h.pelvisPos();
          c.position.set(p.x, 1.22, p.z + 3.75);
          c.lookAt(p.x, 0.95, p.z);
          c.updateMatrixWorld();
        };
        b.replay = Array.from({ length: 400 }, (_, j) => {
          const i = j - 120;
          const m =
            i < 0 || ['fall', 'rise'].includes(scene) || (scene === 'stop' && i >= 48)
              ? 0
              : scene === 'walk'
                ? 0.45
                : scene === 'turn'
                  ? 0.56
                  : 1;
          return { fs: 4, x: scene === 'turn' && i >= 30 ? -1 : 1, z: 0, m };
        });
        let n = -120;
        window.advance = (end) => {
          rr.render = (_s, c) => c.updateMatrixWorld();
          while (n < end) {
            if (n === 0 && ['fall', 'rise'].includes(scene)) {
              h.motor.setMode('fallen');
              h.rag.seg.chest.cache.body.applyImpulse({ x: 42, y: 0, z: 0 }, true);
            }
            if (++n === end) rr.render = draw;
            a.stepFrame(1 / 60);
          }
          return [b.sim.tickCount, h.motor.mode, +h.pelvisPos().x.toFixed(2), +h.motor.heading.toFixed(2)];
        };
      }, scene);
      for (const n of samples) {
        console.log(scene, n, await page.evaluate((n) => advance(n), n));
        await page.screenshot({ path: out + '/' + scene + '-' + n + '.jpg', type: 'jpeg', quality: 92 });
      }
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
