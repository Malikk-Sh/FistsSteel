// Fixed in-battle probes. OUT must be outside dist. PCM is a mono fold of the stereo compressor tap.
const { chromium } = require('playwright');
const fs = require('node:fs');
const out = process.env.OUT || '/tmp/fists-ab';
fs.mkdirSync(out, { recursive: true });
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
    args: ['--disable-webgl', '--disable-background-timer-throttling'],
  });
  try {
    const p = await browser.newPage({
      viewport: { width: 844, height: 390 },
      isMobile: true,
      hasTouch: true,
    });
    p.on('pageerror', console.error);
    await p.goto((process.env.BASE || 'http://localhost:4173') + '/?capture=1&mission=6');
    await p.waitForFunction(() => window.__app?.battle && !document.querySelector('#loading'));
    await p.touchscreen.tap(420, 60);
    await p.evaluate(() => {
      const a = __app;
      Object.assign(a.save.data.settings, { volume: 0.8, preset: 'real' });
      a.applySettings();
      a.stepFrame(1 / 60);
      a.audio.stopEffects();
      a.audio.bank.prepare('lab');
    });
    await p.waitForFunction(() => __app.audio.ready && __app.audio.stats.pending === 0);
    await p.evaluate(async () => {
      const app = __app,
        a = app.audio,
        c = a.ctx;
      const source = `class Tap extends AudioWorkletProcessor {
 process([chs]){if(chs.length){const l=chs[0],r=chs[1]||l;let peak=0;for(let i=0;i<l.length;i++){peak=Math.max(peak,Math.abs(l[i]),Math.abs(r[i]));l[i]=(l[i]+r[i])/2}this.port.postMessage([l,peak])}return true}
 }registerProcessor('tap',Tap)`;
      await c.audioWorklet.addModule(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
      const tap = new AudioWorkletNode(c, 'tap', { numberOfOutputs: 0 });
      window.framesPCM = [];
      window.peak = 0;
      window.trace = [];
      tap.port.onmessage = ({ data: [x, m] }) => {
        framesPCM.push(x);
        window.peak = Math.max(window.peak, m);
      };
      a.mixer.output.connect(tap);
      // Pin variation per cue and actor. New layers must not perturb unchanged sounds.
      const play = a.play.bind(a),
        calls = {};
      a.rng.next = () => 0.68;
      a.play = (id, opts = {}) => {
        const k = id + '/' + opts.actor,
          idx = (calls[k] = (calls[k] || 0) + 1);
        const next = a.rng.next;
        a.rng.next = () => ((idx * 37 + 9) % 100) / 100;
        try {
          return play(id, opts);
        } finally {
          a.rng.next = next;
        }
      };
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...args) {
        const file = [...a.bank.buffers.values()].find((x) => x.buffer === this.buffer)?.file;
        if (file) trace.push([c.currentTime, file, this.playbackRate.value]);
        return start.apply(this, args);
      };
      window.take = async (name, duration) => {
        a.stopEffects();
        framesPCM.length = trace.length = 0;
        window.peak = 0;
        const t = c.currentTime,
          wait = async (s) => {
            while (c.currentTime - t < s) await new Promise((r) => setTimeout(r, 6));
          };
        const b = app.battle,
          f = b.hero,
          foe = b.enc.enemies[0],
          pos = f.pelvisPos().clone().set(0, 1, 0);
        const actor = f.id,
          other = foe.id;
        const hit = {
          type: 'hit',
          pos,
          by: actor,
          fighter: other,
          seg: 'chest',
          intensity: 0.92,
          heavy: true,
          source: 'weapon',
          dmg: 'cut',
          cut: 'deep',
          armored: false,
        };
        const main = (e) => ({ contact: e, fatal: false });
        const events = (ev, primary = null, wet = false) => a.events(ev, primary, () => wet, false);
        const step = (surface, side = 'L') => ({
          type: 'step',
          surface,
          pos,
          intensity: 0.45,
          speed: 1.55,
          yaw: 0,
          fighter: actor,
          side,
        });
        const parry = {
          type: 'clash',
          pos,
          intensity: 0.92,
          attacker: actor,
          defender: other,
          material: 'metal',
          kind: 'parry',
          heavy: true,
        };
        await wait(0.22);
        if (name === 'material') {
          for (const [i, e] of [
            hit,
            { ...parry, material: 'shield', kind: 'block' },
            { ...hit, armored: true, cut: undefined },
            parry,
          ].entries()) {
            await wait(0.3 + 1.55 * i);
            events([{ type: 'swing', speed: 14, heavy: false, fighter: actor, pos }]);
            await wait(0.51 + 1.55 * i);
            events([e], i === 0 ? main(e) : null);
          }
        } else if (name === 'wound') {
          for (const [i, e] of [
            { ...hit, cut: 'mark', heavy: false, intensity: 0.43 },
            hit,
            { ...hit, type: 'sever', seg: 'foreArmL', segs: ['foreArmL'] },
          ].entries()) {
            await wait(0.3 + 1.65 * i);
            events([e], i ? main(e) : null);
          }
        } else if (name === 'wet') {
          for (const [i, s] of ['L', 'R', 'L'].entries()) {
            await wait([0.3, 1.3, 3.2][i]);
            events([step('sand', s)], null, i > 0);
          }
          await wait(4.5);
          events([{ type: 'fall', fighter: actor, pos }]);
          a.play('splash', { pos });
        } else if (name === 'steps') {
          let i = 0;
          for (const surface of ['sand', 'stone', 'metal'])
            for (const side of ['L', 'R', 'L', 'R']) {
              await wait(0.25 + i++ * 0.53);
              events([step(surface, side)]);
            }
        } else if (name === 'breath') {
          let i = 0;
          for (const d of [1.8, 1.8, 1, 1, 1, 1, 1.35, 1.35, 1.6, 1.6, 1.8, 1.8]) {
            const inhale = !(i % 2);
            a.breathe(f, {
              inhale,
              exhale: !inhale,
              halfCycle: d,
              breathState: i < 2 || i > 9 ? 'Calm' : i < 6 ? 'Heavy' : 'Recovering',
              exertion: i < 2 ? 0 : i < 6 ? 1 : 0.35,
            });
            const until = c.currentTime - t + d;
            if (i === 8) {
              await wait(until - d + 0.25);
              a.actors.get(actor).react(a, 'heavy');
            }
            await wait(until);
            i++;
          }
        } else if (name === 'control') {
          a.play('swing', { pos, actor });
          await wait(1);
          a.play('clash', { pos, actor });
          await wait(2);
          a.play('parry', { pos, actor });
          await wait(3);
          a.play('voice1', { pos, actor, range: [8, 11] });
        } else if (name === 'crowd') {
          app.renderer.renderer.render = (_, camera) => camera.updateMatrixWorld();
          for (let i = 0; i < duration * 60 - 30; i++) {
            await wait(0.25 + i / 60);
            app.stepFrame(1 / 60);
          }
        } else {
          for (let i = 0; i < 320; i++) {
            await wait(0.22 + i * 0.1);
            a.environment(name, 0.1);
          }
        }
        await wait(duration);
        const x = new Float32Array(framesPCM.length * 128);
        framesPCM.forEach((v, i) => x.set(v, i * 128));
        const bytes = new Uint8Array(x.buffer);
        let str = '';
        for (let i = 0; i < bytes.length; i += 8192)
          str += String.fromCharCode(...bytes.subarray(i, i + 8192));
        return {
          data: btoa(str),
          rate: c.sampleRate,
          peak: 20 * Math.log10(window.peak),
          trace: [...trace],
          stats: a.stats,
        };
      };
    });
    for (const [name, seconds] of Object.entries({
      material: 6.7,
      wound: 5.25,
      wet: 6,
      steps: 6.8,
      control: 5,
      breath: 18,
      yard: 32.3,
      terrace: 32.3,
      foundry: 32.3,
      crowd: 9,
    })) {
      const { data, ...info } = await p.evaluate(([n, s]) => take(n, s), [name, seconds]);
      fs.writeFileSync(out + '/' + name + '.f32', Buffer.from(data, 'base64'));
      fs.writeFileSync(out + '/' + name + '.json', JSON.stringify(info));
      console.log(name, info.rate, info.peak, info.trace.length, info.stats.missing);
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
