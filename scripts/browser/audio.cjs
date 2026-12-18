// Run with BASE pointing at vite preview. CHROMIUM overrides the executable path.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { execFileSync } = require('node:child_process');
const catalog = JSON.parse(
  execFileSync(process.execPath, [
    '--import',
    'tsx',
    '--input-type=module',
    '-e',
    "import {clips} from './src/audio/AudioManifest.ts'; console.log(JSON.stringify(Object.fromEntries(Object.entries(clips).map(([k,c])=>[k,c.files]))))",
  ]),
);
const base = process.env.BASE || 'http://localhost:4173';
const files = fs.readdirSync('public/audio', { recursive: true }).filter((x) => x.endsWith('.mp3'));
for (const f of files)
  assert(fs.readFileSync('public/audio/' + f).equals(fs.readFileSync('dist/audio/' + f)));
assert(files.length > 0);
assert.deepEqual(Object.values(catalog).flat().sort(), files.sort());
assert.deepEqual(
  fs
    .readdirSync('dist/audio', { recursive: true })
    .filter((x) => x.endsWith('.mp3'))
    .sort(),
  files,
);
for (const [file, hash] of Object.entries(require('./protected-audio.json').sha256))
  assert.equal(
    require('node:crypto')
      .createHash('sha256')
      .update(fs.readFileSync('public/audio/' + file))
      .digest('hex'),
    hash,
    file,
  );

async function test(canvas) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
    args: canvas ? ['--disable-webgl'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const p = await browser.newPage({
      viewport: { width: 844, height: 390 },
      isMobile: true,
      hasTouch: true,
    });
    const errors = [],
      served = new Set();
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('response', (r) => {
      if (r.status() >= 400) errors.push(r.status() + ' ' + r.url());
      if (r.url().includes('/audio/')) served.add(r.url().split('/audio/')[1]);
    });
    const tap = (name) => p.getByRole('button', { name, exact: true }).tap({ timeout: 15000 });
    const wait = () => p.waitForFunction(() => window.__app && !document.getElementById('loading'));
    const loaded = () =>
      p.waitForFunction(() => __app.audio.stats.pending === 0 && __app.audio.stats.state === 'running');
    const stats = () => p.evaluate(() => __app.audio.stats);
    await p.addInitScript(() => {
      const decode = AudioContext.prototype.decodeAudioData,
        start = AudioBufferSourceNode.prototype.start;
      const decoded = new WeakSet();
      window.starts = [];
      AudioContext.prototype.decodeAudioData = async function (data) {
        const buf = await decode.call(this, data);
        decoded.add(buf);
        return buf;
      };
      AudioBufferSourceNode.prototype.start = function (...args) {
        const a = window.__app.audio,
          b = this.buffer;
        if (decoded.has(b)) {
          const sample = [...a.bank.buffers.values()].find((x) => x.buffer === b);
          if (!sample) throw Error('Decoded buffer is not cached');
          starts.push({ file: sample.file, time: this.context.currentTime, rate: this.playbackRate.value });
        }
        return start.apply(this, args);
      };
    });
    await p.goto(base + '/?capture=1');
    await wait();
    assert.equal((await stats()).state, 'locked');
    await tap('Настройки');
    await p.getByLabel('Режим звука').selectOption('headphones');
    await p.getByLabel('Голоса', { exact: true }).evaluate((el) => {
      el.value = '0.45';
      el.dispatchEvent(new Event('input'));
      el.dispatchEvent(new Event('change'));
    });
    await tap('Готово');
    await p.reload();
    await wait();
    await tap('Тренировка');
    await tap('Звук');
    await loaded();
    const full = await stats();
    assert.equal(full.loaded, files.length);
    assert.equal(full.missing, 0);
    for (const f of files) assert(served.has(f), f);
    assert.deepEqual(
      await p.evaluate(() => [__app.audio.mixer.preset, __app.save.data.settings.mix.voices]),
      ['headphones', 0.45],
    );
    const validation = await p.evaluate(() => {
      const a = __app.audio;
      let max = 0,
        silent = 0;
      for (const { buffer } of a.bank.buffers.values()) {
        let peak = 0;
        for (let c = 0; c < buffer.numberOfChannels; c++)
          for (const v of buffer.getChannelData(c)) peak = Math.max(peak, Math.abs(v));
        max = Math.max(max, peak);
        if (peak < 0.0005) silent++;
      }
      return { max, silent };
    });
    assert(validation.max < 1 && validation.silent === 0);
    // Check the post-compressor signal and a live bus mute, independently of node counts.
    const levels = await p.evaluate(async () => {
      const a = __app.audio,
        m = a.mixer,
        settings = __app.save.data.settings;
      const analyser = m.ctx.createAnalyser();
      analyser.fftSize = 4096;
      m.output.connect(analyser);
      const signal = new Float32Array(analyser.fftSize);
      const peak = async () => {
        await new Promise((r) => setTimeout(r, 320));
        analyser.getFloatTimeDomainData(signal);
        return Math.max(...signal.map(Math.abs));
      };
      a.play('foundry', { group: 'room' });
      const on = await peak();
      const gain = settings.mix.ambient;
      settings.mix.ambient = 0;
      a.configure(settings);
      const muted = await peak();
      settings.mix.ambient = gain;
      a.configure(settings);
      const restored = await peak();
      a.stopEffects();
      m.output.disconnect(analyser);
      return { on, muted, restored };
    });
    assert(levels.on > 0.0001 && levels.muted < 0.00001 && levels.restored > 0.0001, JSON.stringify(levels));
    await tap('Песок');
    const samples = (await stats()).samples;
    await tap('Синтез');
    assert.equal((await stats()).samples, samples);
    await tap('Записи');
    assert.equal((await stats()).samples, samples + 1);
    // Exercise every decoded buffer through the production playback path, one at a time.
    const all = await p.evaluate((catalog) => {
      const a = __app.audio,
        captured = new Set();
      for (const [id, clip] of Object.entries(catalog)) {
        for (let i = 0; i < clip.length; i++) {
          a.stopEffects();
          a.play(id, { range: [i, i + 1] });
          captured.add(starts.at(-1)?.file);
        }
      }
      a.stopEffects();
      return captured.size;
    }, catalog);
    assert.equal(all, files.length);
    await tap('Голос 1');
    await tap('Стоп');
    await tap('Назад');
    await tap('Начать');
    await loaded();
    const rig = await p.evaluate(() => {
      const a = (window.app = __app),
        snd = (window.snd = a.audio),
        rr = a.renderer.renderer;
      const original = rr.render.bind(rr);
      window.advance = (n, draw = false) => {
        rr.render = (_s, c) => c.updateMatrixWorld();
        for (let i = 0; i < n; i++) {
          if (draw && i === n - 1) rr.render = original;
          a.stepFrame(1 / 60);
        }
        rr.render = original;
      };
      const play = snd.play.bind(snd);
      window.history9 = [];
      snd.play = (k, x = {}) => {
        const ok = play(k, x);
        if (ok) history9.push([k, x.actor, snd.stats.lastFile]);
        return ok;
      };
      advance(2, true);
      return !rr.getContext;
    });
    assert.equal(rig, canvas);
    const yard = await stats();
    const pair = await p.evaluate(() => {
      const b = app.battle;
      snd.stopEffects();
      starts.length = 0;
      const es = b.sim.fighters.map((f) => ({
        type: 'step',
        pos: f.pelvisPos().clone(),
        fighter: f.id,
        side: 'L',
        surface: 'sand',
        yaw: 0,
        speed: 0.7,
        intensity: 0.35,
      }));
      b.handleEvents(es);
      b.handleEvents(es);
      return starts.filter((x) => x.file.includes('footsteps/'));
    });
    assert.equal(pair.length, 2);
    assert(Math.abs(pair[0].time - pair[1].time) < 0.04);
    await p.keyboard.down('w');
    await p.evaluate(() => {
      snd.stopEffects();
      history9.length = 0;
      advance(110, true);
    });
    await p.keyboard.up('w');
    const steps = await p.evaluate(() => history9.filter(([k]) => k === 'sand'));
    assert(steps.some((e) => e[1] === 2) && steps.some((e) => e[1] === 1), JSON.stringify(steps));
    await p.evaluate(() => app.battle.setPaused(true));
    assert.equal((await stats()).sources, 0);
    await p.evaluate(() => {
      app.battle.setPaused(false);
      app.battle.restart();
      advance(3);
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await p.waitForFunction(() => snd.ctx.state === 'suspended');
    assert.equal((await stats()).sources, 0);
    assert(await p.evaluate(() => app.battle.paused));
    await p.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await tap('Продолжить');
    await loaded();
    const checked = await p.evaluate(() => {
      const b = app.battle;
      app.save.data.settings.momentReplay = true;
      app.applySettings();
      advance(20);
      history9.length = 0;
      starts.length = 0;
      b.sim.queueBench(b.enc.enemies[0], { kind: 'sever', seg: 'head', anatomy: true });
      advance(1, true);
      const log = history9.slice(),
        rates = starts.slice(),
        slow = b.clock.slow;
      const time = b.sim.time;
      b.moment.play(document.createElement('canvas'));
      const playing = b.moment.playing;
      advance(4);
      const result = { log, rates, slow, playing, stopped: time === b.sim.time, active: snd.stats.sources };
      b.moment.stop();
      b.restart();
      return result;
    });
    assert.equal(checked.log.filter((x) => x[0] === 'thud').length, 1, JSON.stringify(checked));
    assert(checked.slow && checked.playing && checked.stopped && !checked.active, JSON.stringify(checked));
    assert(checked.rates.some((e) => e.file.includes('impacts/thud') && e.rate > 0.65 && e.rate < 0.9));
    const vocals = await p.evaluate(() => {
      const voice = snd.actors.get(app.battle.hero.id);
      const count = () => [...snd.mixer.active.values()].filter((v) => v.group === voice.group).length;
      voice.react(snd, 'pain');
      voice.react(snd, 'effort');
      const playing = count();
      voice.react(snd, 'last');
      const terminal = count();
      snd.stopEffects();
      voice.breathe(snd, { exertion: 1, breathState: 'Heavy' });
      voice.react(snd, 'pain');
      return [playing, terminal, count()];
    });
    assert.deepEqual(vocals, [1, 1, 0]);
    const memory = [yard.bytes];
    for (const [mission, dir] of [
      [6, 'metal'],
      [9, 'stone'],
      [4, 'sand'],
    ]) {
      await p.evaluate((n) => app.startMission(n), mission);
      await loaded();
      memory.push((await stats()).bytes);
      await p.evaluate(() => {
        history9.length = 0;
        advance(96, true);
      });
      assert(
        await p.evaluate((d) => history9.some((e) => e[1] > 1 && e[2].includes('footsteps/' + d + '/')), dir),
        dir,
      );
    }
    const wave = await p.evaluate(() => {
      const b = app.battle;
      b.sim.queueBench(b.enc.enemies[0], { kind: 'sever', seg: 'head', anatomy: true });
      advance(200);
      return [b.enc.waveIndex, b.enc.enemies.map((f) => f.id), [...snd.actors.keys()]];
    });
    assert.equal(wave[0], 1, JSON.stringify(wave));
    assert(wave[1].every((id) => wave[2].includes(id)));
    const same = await p.evaluate(() => {
      const run = (sound) => {
        app.save.data.settings.sound = sound;
        app.applySettings();
        app.battle.restart();
        advance(180);
        return JSON.stringify(
          app.battle.sim.fighters.map((f) => [
            f.status,
            Object.values(f.rag.seg).map((s) => [...s.cache.pos.toArray(), ...s.cache.rot.toArray()]),
          ]),
        );
      };
      const on = run(true),
        off = run(false);
      return [on === off, snd.stats.sources];
    });
    assert.deepEqual(same, [true, 0]);
    const load = await p.evaluate(() => {
      const s = app.save.data.settings;
      s.sound = true;
      s.preset = 'eco';
      app.applySettings();
      for (let i = 0; i < 36; i++) snd.play('flow', { actor: i });
      snd.play('clash');
      const stats = snd.stats;
      snd.stopEffects();
      snd.play('ui');
      return stats;
    });
    assert.equal(load.sources, 16);
    assert(load.stolen && load.dropped);
    await p.waitForTimeout(900);
    assert.equal((await stats()).sources, 0);
    await p.evaluate(() => app.showMenu());
    await loaded();
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        canvas,
        full,
        validation,
        levels,
        steps: steps.length,
        memory,
        wave,
        load,
        menu: await stats(),
      }),
    );
    if (canvas) await failures(browser);
  } finally {
    await browser.close();
  }
}

async function failures(browser) {
  const p = await browser.newPage({ viewport: { width: 844, height: 390 } });
  let release;
  const gate = new Promise((r) => (release = r));
  await p.route('**/audio/**/*.mp3', async (r) => {
    const f = r.request().url();
    if (f.includes('/audio/footsteps/sand/')) await gate;
    if (f.includes('/audio/impacts/thud/')) return r.fulfill({ status: 404 });
    if (f.includes('/audio/liquid/drop/1.mp3')) return r.fulfill({ status: 404 });
    if (f.includes('/audio/liquid/drop/2.mp3')) return r.fulfill({ body: 'broken' });
    return r.continue();
  });
  await p.goto(base + '/?capture=1&training=none');
  await p.waitForFunction(() => window.__app?.battle);
  await p.mouse.click(100, 115);
  await p.waitForFunction(() => __app.audio.stats.state === 'running');
  const start = await p.evaluate(() => {
    const a = __app.audio;
    a.stopEffects();
    const n = a.stats.fallbacks;
    a.play('sand', { actor: 1 });
    a.play('sand', { actor: 2 });
    return [a.stats.fallbacks - n, a.stats.sources, a.stats.samples];
  });
  assert.deepEqual(start.slice(0, 2), [2, 2]);
  release();
  await p.waitForFunction(() => __app.audio.stats.pending === 0);
  const end = await p.evaluate(() => __app.audio.stats);
  assert.equal(end.samples, start[2]);
  assert.equal(end.missing, 2 + catalog.thud.length);
  const rescue = await p.evaluate(() => {
    const a = __app.audio;
    a.stopEffects();
    const n = a.stats.fallbacks;
    const accepted = a.play('thud', { actor: 1, heavy: true });
    const nodes = [...a.mixer.active.keys()].map(
      (x) => x.type || (x.buffer === a.synth.noise ? 'noise' : 'other'),
    );
    a.stopEffects();
    return [accepted, a.stats.fallbacks - n, nodes, a.stats.sources];
  });
  assert.deepEqual(rescue, [true, 1, ['noise', 'triangle'], 0]);
  console.log('failure injection', end);
}
(async () => {
  for (const canvas of [true, false]) await test(canvas);
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
