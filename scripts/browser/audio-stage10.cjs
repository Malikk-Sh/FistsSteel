const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const base = process.env.BASE || 'http://localhost:4173',
  before = process.env.BEFORE || 'http://localhost:4174';
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
    args: ['--disable-webgl'],
  });
  try {
    const errors = [];
    const page = await browser.newPage({
      viewport: { width: 844, height: 390 },
      hasTouch: true,
      isMobile: true,
    });
    page.on('pageerror', (e) => errors.push(e.message));
    const tap = (name) => page.getByRole('button', { name, exact: true }).tap({ timeout: 5000 });
    const logs = [];
    for (const url of [before, base]) {
      await page.goto(url + '/?training=swordsman&passive=0&capture=1');
      await page.waitForFunction(() => window.__app?.battle && !document.querySelector('#loading'));
      await page.touchscreen.tap(420, 60);
      await page.waitForFunction(() => __app.audio.ready && !__app.audio.stats.pending);
      const result = await page.evaluate(() => {
        const app = (window.app = __app),
          a = (window.snd = app.audio),
          m = a.mixer,
          b = app.battle;
        app.renderer.renderer.render = (_, c) => c.updateMatrixWorld();
        for (let i = 0; i < 200 && b.sim.phase !== 'Combat'; i++) app.stepFrame(1 / 60);
        a.stopEffects();
        const voices = (window.launched = []),
          original = AudioBufferSourceNode.prototype.start,
          play = a.play.bind(a);
        let actor;
        a.play = (k, x = {}) => {
          actor = x.actor;
          return play(k, x);
        };
        AudioBufferSourceNode.prototype.start = function (...args) {
          const file = [...a.bank.buffers.values()].find((x) => x.buffer === this.buffer)?.file;
          if (file) voices.push([actor, file]);
          return original.apply(this, args);
        };
        b.sim.queueBench(b.enc.enemies[0], { kind: 'deep', seg: 'chest', anatomy: true });
        b.sim.queueBench(b.hero, { kind: 'mark', seg: 'chest', anatomy: true });
        app.stepFrame(1 / 60);
        const pair = voices.slice(),
          hits = b.sim.events.filter((e) => e.type === 'hit').map((e) => [e.fighter, e.cut]);
        a.stopEffects();
        a.bank.prepare('lab');
        return { pair, hits, phase: b.sim.phase };
      });
      console.log(url, result);
      assert.equal(result.phase, 'Combat');
      assert.equal(result.hits.length, 2);
      if (url === base) {
        assert.deepEqual(
          result.pair
            .filter(([, k]) => k.startsWith('impacts/thud/'))
            .map(([id]) => id)
            .sort(),
          [1, 2],
        );
        assert(!result.pair.some(([, k]) => /bone|contact/.test(k)));
      }
      await page.waitForFunction(() => !snd.stats.pending);
      const r = await page.evaluate(() => {
        const a = snd,
          m = a.mixer,
          b = app.battle;
        const logs = [],
          levels = {},
          route = m.route.bind(m);
        let current;
        m.route = (node, r, ...rest) => {
          current.push([r.channel, r.gain]);
          return route(node, r, ...rest);
        };
        a.rng.next = () => 0.5;
        const pos = b.hero.pelvisPos(),
          wav = a.bank.buffers,
          vol = app.save.data.settings.mix;
        const rms = (prefix) => {
          const all = [];
          for (const [name, { buffer }] of wav) {
            if (!name.startsWith('footsteps/' + prefix + '/')) continue;
            const x = buffer.getChannelData(0),
              N = Math.round(buffer.sampleRate * 0.25);
            let sum = 0;
            for (let j = 0; j < N && j < x.length; j++) sum += x[j] ** 2;
            all.push(10 * Math.log10(sum / N));
          }
          all.sort((a, b) => a - b);
          return (all[Math.floor(all.length / 2)] + all[Math.ceil(all.length / 2) - 1]) / 2;
        };
        for (const synth of [false, true])
          for (const surface of ['sand', 'metal', 'stone']) {
            a.recordings = !synth;
            for (const actor of a.actors.values()) {
              a.stopEffects();
              current = [];
              const f = actor.f;
              actor.gearAt = -1;
              actor.step(
                a,
                { side: 'R', fighter: f.id, pos, speed: 3.2, intensity: 0.66, surface, yaw: f.motor.heading },
                true,
              );
              if (!synth) {
                const steps = current.filter((c) => c[0] === 'steps')[0][1] * vol.steps,
                  wet = current.find((c) => c[0] === 'injury')[1] * vol.injury;
                levels[surface] = rms('wet') - rms(surface) + 20 * Math.log10(wet / steps);
              }
              logs.push(current.filter((c) => c[0] === 'steps').map((c) => c[1]));
            }
          }
        a.stopEffects();
        a.recordings = true;
        m.route = route;
        return { logs, levels };
      });
      logs.push(r);
    }
    for (let i = 0; i < 12; i++) {
      assert(logs[1].logs[i].length >= 2);
      logs[1].logs[i].forEach((gain, j) => assert(Math.abs(gain / logs[0].logs[i][j] - 0.85) < 1e-6));
    }
    console.log(
      '250ms wet dB',
      logs.map((x) => x.levels),
    );
    for (const db of Object.values(logs[1].levels)) assert(db >= -8 && db <= -5);
    const voice = await page.evaluate(async () => {
      const a = snd,
        m = a.mixer,
        b = app.battle,
        f = b.hero,
        actor = a.actors.get(f.id),
        wait = (ms) => new Promise((r) => setTimeout(r, ms));
      await wait(1100);
      a.stopEffects();
      actor.voiced = -10;
      const inhale = () =>
        a.breathe(f, { inhale: true, exhale: false, halfCycle: 1.75, breathState: 'Calm', exertion: 0 });
      inhale();
      const [src, v] = [...m.active].find(([, v]) => v.group === actor.breathGroup);
      const start = v.gain.gain.value;
      const settings = app.save.data.settings;
      const prev = settings.mix.voices;
      settings.mix.voices = 0;
      actor.react(a, 'heavy');
      const rejected = m.has(actor.breathGroup);
      settings.mix.voices = prev;
      actor.react(a, 'heavy');
      const instant = m.has(actor.group) && !m.has(actor.breathGroup) && !v.follow;
      const camera = app.renderer.rig.camera.clone();
      for (let i = 0; i < 4; i++) {
        camera.position.x += 0.6;
        camera.rotateY(0.17);
        a.listen(camera, 0.05);
        await wait(10);
      }
      const mid = v.gain.gain.value;
      await wait(110);
      const ended = !m.active.has(src);
      a.stopEffects();
      actor.voiced = -10;
      inhale();
      a.roster([]);
      const roster = a.stats.sources;
      a.roster(b.sim.fighters);
      a.stopEffects();
      const loops = [];
      for (const id of ['yard', 'terrace', 'foundry']) {
        a.environment(id, 0.1, true);
        const first = [...m.active.keys()][0];
        const fromSynth = first.buffer === a.synth.noise;
        a.environment(id, 0.1, false);
        await wait(550);
        const current = [...m.active.keys()][0];
        loops.push([
          id,
          fromSynth,
          a.stats.sources,
          current.buffer === a.bank.buffers.get('ambient/' + id + '/1.mp3').buffer,
        ]);
        a.stopEffects();
      }
      // Exercise the movement layer separately from the shield block.
      const gear = [];
      for (const protectedByArmor of [false, true]) {
        const shieldCarrier = new actor.constructor({
          id: 30,
          motor: { mode: 'stand', gait: 'run', heading: 0 },
          caps: { shieldHand: 'L' },
          rag: f.rag,
          armor: new Map([['chest', { broken: !protectedByArmor }]]),
        });
        launched.length = 0;
        shieldCarrier.step(a, {
          side: 'R',
          fighter: 30,
          pos: f.pelvisPos(),
          surface: 'sand',
          speed: 3,
          intensity: 0.67,
          yaw: 0,
        });
        gear.push(launched.map(([, file]) => file.split('/').slice(0, 2).join('/')));
        a.stopEffects();
      }
      const caps = [];
      for (const preset of ['real', 'cinema', 'night', 'headphones', 'eco']) {
        settings.preset = preset;
        app.applySettings();
        a.stopEffects();
        for (let i = 0; i < 40; i++) a.play('flow', { actor: i, delay: 0.035 });
        if (!a.play('parry') || !a.play('voice1')) throw Error('Priority audio dropped in ' + preset);
        caps.push([preset, m.active.size, a.stats.limit]);
        a.stopEffects();
      }
      settings.preset = 'real';
      settings.quality = 'low';
      app.applySettings();
      for (let i = 0; i < 32; i++) a.play('flow', { actor: i, delay: 0.035 });
      caps.push(['low', m.active.size, m.limit]);
      a.stopEffects();
      const e = {
        type: 'step',
        side: 'L',
        surface: 'sand',
        pos: f.pelvisPos(),
        speed: 1,
        intensity: 0.4,
        fighter: f.id,
        yaw: 0,
      };
      for (let i = 0; i < 16; i++) a.play('clash', { actor: i });
      const n = a.stats.samples;
      a.actors.get(f.id).step(a, e, true);
      const isolatedWet = a.stats.samples - n;
      a.stopEffects();
      app.showMenu();
      return { start, mid, rejected, instant, ended, roster, loops, caps, gear, isolatedWet };
    });
    console.log(voice);
    assert(
      voice.start > voice.mid &&
        voice.ended &&
        voice.instant &&
        voice.rejected &&
        !voice.roster &&
        !voice.isolatedWet,
    );
    for (const [id, ...state] of voice.loops) assert.deepEqual(state, [true, 1, true], id);
    assert.deepEqual(voice.gear, [
      ['footsteps/sand', 'movement/leather'],
      ['footsteps/sand', 'movement/armor'],
    ]);
    for (const [mode, count, cap] of voice.caps) {
      assert.equal(cap, ['eco', 'low'].includes(mode) ? 16 : 24);
      assert.equal(count, cap);
    }
    await tap('Тренировка');
    await tap('Звук');
    await page.waitForFunction(() => !snd.stats.pending);
    for (const [width, height] of [
      [568, 320],
      [667, 375],
      [844, 390],
      [1024, 768],
      [1366, 768],
    ]) {
      await page.setViewportSize({ width, height });
      await tap('Материал');
      await page.waitForTimeout(330);
      assert.equal(await page.locator('[aria-pressed=true]').textContent(), 'Материал');
      assert(await page.evaluate(() => document.querySelector('.screen').scrollWidth <= innerWidth + 1));
      if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/audio' + width + '.png' });
      await tap('Полная демонстрация');
      await tap('Стоп');
    }
    // Check decoded samples started by complete lab sequences, not just the requested cues.
    for (const [label, duration, expected] of [
      [
        'Материал',
        5500,
        [
          'impacts/thud',
          'injury/meat',
          'impacts/wood',
          'movement/leather',
          'impacts/metal',
          'combat/block',
          'combat/parry',
        ],
      ],
      ['Ранение', 4200, ['injury/cut', 'injury/meat', 'injury/bone']],
      ['Лужа', 5000, ['footsteps/sand', 'footsteps/wet', 'liquid/splash']],
      ['Дыхание', 21250, ['breathing/in', 'breathing/out', 'voices/']],
    ]) {
      await page.evaluate(() => (launched.length = 0));
      await tap(label);
      const endTime = (await page.evaluate(() => snd.now)) + duration / 1000;
      await page.waitForFunction((t) => snd.now >= t, endTime, { timeout: 60000 });
      const files = await page.evaluate(() => launched.map(([, file]) => file));
      for (const path of expected)
        assert(
          files.some((f) => f.startsWith(path)),
          label + ' ' + path,
        );
      assert(!files.some((f) => f.startsWith('ui/')));
      if (label === 'Дыхание') {
        const i = files.findIndex((f) => f.startsWith('voices/'));
        assert(i > 0 && files[i - 1].startsWith('breathing/in') && files[i + 1]?.startsWith('breathing/'));
      }
      await tap('Стоп');
    }
    await tap('Синтез');
    const n = await page.evaluate(() => snd.stats.samples);
    await tap('Ранение');
    await page.waitForTimeout(2000);
    assert.equal(await page.evaluate(() => snd.stats.samples), n);
    await tap('Записи');
    await page.waitForTimeout(200);
    assert(await page.evaluate(() => snd.stats.samples > 0 && app.save.data.settings.recordings));
    await tap('Дыхание');
    await page.waitForTimeout(170);
    await tap('Стоп');
    await page.waitForTimeout(1850);
    assert.equal(await page.evaluate(() => snd.stats.sources), 0);
    await tap('Лужа');
    await tap('Назад');
    await page.waitForTimeout(1350);
    assert.equal(await page.evaluate(() => snd.stats.sources), 0);
    // Drive the real anatomy demos. The fracture demo produces two marks in one tick.
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto(base + '/?training=anatomy&capture=1');
    await page.waitForFunction(() => window.__app?.battle && !document.getElementById('loading'));
    await page.touchscreen.tap(420, 60);
    await page.evaluate(() => {
      const app = __app,
        audio = app.audio;
      Object.assign(app.save.data.settings, {
        gore: 3,
        hitMarks: true,
        organs: true,
        detailed: true,
        sound: true,
      });
      app.applySettings();
      app.renderer.renderer.render = (_, c) => c.updateMatrixWorld();
      window.effects = [];
      const play = audio.play.bind(audio);
      audio.play = (k, x = {}) => {
        const accepted = play(k, x);
        if (accepted && ['thud', 'meat', 'flow', 'bone'].includes(k))
          effects.push([app.battle.sim.tickCount, k, x.side, x.priority, audio.stats.lastFile]);
        return accepted;
      };
    });
    for (const demo of ['bone', 'sever', 'loop']) {
      await page.getByLabel('Демонстрация').selectOption(demo);
      await tap('Показать');
      await page.waitForFunction(() => __app.audio.ready && !__app.audio.stats.pending);
      const events = await page.evaluate(async () => {
        effects.length = 0;
        const t = __app.audio.now;
        for (let i = 0; i < 110; i++) {
          while (__app.audio.now < t + i / 60) await new Promise((resolve) => setTimeout(resolve, 5));
          __app.stepFrame(1 / 60);
        }
        return effects;
      });
      console.log(demo, events);
      if (demo === 'bone')
        assert.deepEqual(
          events.map(([, id]) => id),
          ['thud', 'meat', 'bone'],
        );
      if (demo === 'sever') {
        assert.equal(
          events.filter(([tick, id, side]) => id === 'thud' && side === 'part' && tick > 1).length,
          1,
        );
        assert(events.some(([, id]) => id === 'flow'));
      }
      if (demo === 'loop')
        assert.equal(
          events.filter(([tick, id, , priority]) => id === 'meat' && priority === 1 && tick > 1).length,
          1,
        );
    }
    assert.deepEqual(errors, []);
    console.log('OK');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
