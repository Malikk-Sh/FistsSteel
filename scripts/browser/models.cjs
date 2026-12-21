// Run from the repository root. No extra entry point in the game bundle.
const { chromium } = require('playwright'),
  fs = require('node:fs'),
  path = require('node:path');
const { OUT = 'models', DIST = 'dist', CANVAS, LOW, MODE = 'studio', ROLE = 'swordsman', LEFT } = process.env;
const dir = path.resolve(OUT);
fs.mkdirSync(dir, { recursive: true });
const save = (name, data) => fs.writeFileSync(path.join(dir, name), Buffer.from(data.split(',')[1], 'base64'));
function init({ low, canvas }) {
  const app = window.__app,
    b = app.battle,
    gr = b.renderer,
    rr = gr.renderer,
    cam = gr.rig.camera;
  if (!!rr.getContext === canvas) throw Error('renderer mismatch');
  if (low) {
    app.save.data.settings.quality = 'low';
    app.applySettings();
  }
  const draw = (rr.modelCaptureDraw ??= rr.render.bind(rr));
  const get = (i = 0) => gr.fighterView(b.sim.fighters[i].id);
  const bone = (id, i) => get(i).segs.get(id).group;
  const noDraw = () => (rr.render = (_, c) => c.updateMatrixWorld());
  const step = (n = 1) => {
    while (n-- > 0) app.stepFrame(1 / 60);
  };
  const clip = (c = cam, jpg = false) => {
    draw(gr.scene, c);
    return rr.domElement.toDataURL(jpg ? 'image/jpeg' : 'image/png', 0.96);
  };
  const shot = (id, i, angle, span, dy = 0, elev = 0.08, jpg = false) => {
    const v = bone(id, i),
      q = bone('chest', i).quaternion;
    const c = cam.clone(),
      a = (angle * Math.PI) / 180;
    const center = v.position.clone();
    center.y += dy;
    const d = center
      .clone()
      .set(0, 0, 1)
      .applyQuaternion(id === 'head' ? v.quaternion : q);
    const yaw = Math.atan2(d.x, d.z) + a;
    c.near = 0.012;
    c.fov = 27;
    c.aspect = rr.domElement.width / rr.domElement.height;
    c.updateProjectionMatrix();
    c.position
      .set(Math.sin(yaw), elev, Math.cos(yaw))
      .normalize()
      .multiplyScalar(span / 2 / Math.tan((c.fov * Math.PI) / 360))
      .add(center);
    c.lookAt(center);
    return clip(c, jpg);
  };
  const replay = () =>
    (b.replay = Array.from({ length: 240 }, (_, i) => ({
      fs: 4,
      x: 1,
      z: -0.18,
      m: i >= 15 && i < 43 ? 1 : 0,
      ...(i >= 20 ? { q: 1, ax: 0.94 * (1 - 2 * Math.max(0, Math.min(1, (i - 82) / 9))), ay: 0.27 } : {}),
    })));
  const stats = () =>
    b.sim.fighters.map((f, i) => {
      const parts = Object.fromEntries(
        [...get(i).segs].map(([id, s]) => [id, s.mesh.geometry.attributes.position.count / 3]),
      );
      const h = bone('head', i).position.clone(),
        project = (y) =>
          h
            .clone()
            .setY(h.y + y)
            .project(cam).y;
      return {
        role: f.spec.behavior,
        parts,
        tri: Object.values(parts).reduce((a, b) => a + b),
        pixels: Math.round((project(0.12) - project(-0.12)) * 195),
      };
    });
  Object.assign(window, { app, b, gr, rr, cam, draw, get, bone, noDraw, step, clip, shot, replay, stats });
}
async function run() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
    args: CANVAS ? ['--disable-webgl'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 844, height: 390 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });
    let errors = [];
    page.on('pageerror', (e) => {
      errors.push(e.message);
      console.error(e.message.slice(0, 200));
    });
    await page.route('http://localhost:4421/**', (r) =>
      r.fulfill({ path: path.join(path.resolve(DIST), new URL(r.request().url()).pathname.slice(1) || 'index.html') }),
    );
    const open = async (query = 'training=' + ROLE + '&passive=1&hero=' + (LEFT ? 'left' : 'right')) => {
      await page.goto('http://localhost:4421/?capture=1&' + query);
      await page.waitForFunction(() => window.__app?.battle && !document.getElementById('loading'));
      await page.evaluate(init, { canvas: !!CANVAS, low: !!LOW });
    };
    await open();
    if (MODE === 'studio') {
      const result = await page.evaluate(() => {
        noDraw();
        step(60);
        const frame = clip();
        return { frame, data: stats() };
      });
      save('duel.png', result.frame);
      console.log(result.data);
      fs.writeFileSync(dir + '/counts.json', JSON.stringify(result.data));
      if (!process.env.QUICK)
        for (const [name, id, a, s, dy] of [
          ['face', 'head', 12, 0.38, -0.035],
          ['profile', 'head', 90, 0.39, -0.035],
          ['front', 'pelvis', 28, 2.1, -0.06],
          ['back', 'pelvis', 174, 2.07, -0.06],
          ['side', 'pelvis', 90, 2.07, -0.06],
          ['grip', 'handR', 50, 0.5, 0],
        ]) {
          for (let i = 0; i < 2; i++)
            save(name + i + '.png', await page.evaluate((args) => shot(...args), [id, i, a, s, dy]));
        }
    } else if (MODE === 'film') {
      await page.evaluate(() => {
        replay();
        noDraw();
      });
      const track = [];
      for (let frame = 0; frame < 216; frame += 2) {
        const r = await page.evaluate(() => {
          step(2);
          return [clip(cam, true), b.sim.tickCount, cam.position.toArray(), cam.quaternion.toArray(), cam.fov];
        });
        save(String(frame / 2).padStart(3, '0') + '.jpg', r.shift());
        track.push(r);
      }
      fs.writeFileSync(dir + '/track.json', JSON.stringify(track));
    } else if (MODE === 'measure') {
      const log = {};
      for (const weapon of ['long_sword', 'short_sword'])
        for (const hand of ['right', 'left']) {
          await page.evaluate(
            ([weapon, heroDominant]) => {
              app.save.data.weapon = weapon;
              Object.assign(app.trainingCfg, { heroDominant });
              app.startTraining();
            },
            [weapon, hand],
          );
          await page.evaluate(init, { canvas: !!CANVAS, low: !!LOW });
          const key = weapon + '-' + hand;
          log[key] = await page.evaluate(() => {
            noDraw();
            replay();
            const f = b.hero,
              v = get(),
              sync = v.sync,
              rows = [];
            let alpha;
            v.sync = function (a, dt) {
              alpha = a;
              sync.call(v, a, dt);
            };
            const pt = (c) => c.prevPos.clone().lerp(c.pos, alpha);
            const vec = f.rag.seg.pelvis.cache.pos.clone();
            const events = [];
            const tick = b.sim.tick;
            b.sim.tick = function (...args) {
              tick.apply(this, args);
              for (const e of this.events) events.push([this.tickCount, e.type, e.seg, e.fighter, e.cut]);
            };
            for (let i = 0; i < 216; i++) {
              step();
              const main = f.caps.weaponHand,
                support = f.arms.supportHand(),
                item = f.hands[main];
              const row = { frame: i, n: b.sim.tickCount, main, support, result: b.enc.outcome ?? null };
              rows.push(row);
              if (!support || !item || row.n <= 20 || v.gripBlend < 0.999) continue;
              const c = item.cache,
                origin = pt(c),
                rot = c.prevRot.clone().slerp(c.rot, alpha).invert();
              const shaft = item.profile.parts.find((p) => p.role === 'haft').a.y;
              const end = 0.01 * (item.profile.lengthScale ?? 1);
              for (const side of [main, support]) {
                const sv = v.segs.get('hand' + side),
                  mesh = sv.mesh,
                  g = mesh.geometry;
                const p = g.attributes.position;
                mesh.updateWorldMatrix(true, false);
                const y = main === side ? 0 : item.profile.supportGripY;
                let gap = Infinity,
                  depth = 0,
                  guard = -Infinity;
                for (let j = 0; j < p.count; j++) {
                  vec.fromBufferAttribute(p, j).applyMatrix4(mesh.matrixWorld).sub(origin).applyQuaternion(rot);
                  const d = Math.hypot(vec.x, vec.z);
                  if (d < 0.047) guard = Math.max(guard, vec.y - y);
                  if (vec.y < shaft || vec.y > end || Math.abs(vec.y - y) > 0.045) continue;
                  // Distance to the actual tapered octagon, excluding raised cord.
                  const radius = 0.021 + (0.002 * (end - vec.y)) / (end - shaft);
                  const angle = Math.atan2(vec.x, vec.z);
                  const face = ((angle / (Math.PI / 4) - Math.floor(angle / (Math.PI / 4)) - 0.5) * Math.PI) / 4;
                  const diff = d * Math.cos(face) - radius * Math.cos(Math.PI / 8);
                  if (j < (g.userData.padVertices ?? p.count)) gap = Math.min(gap, Math.abs(diff));
                  depth = Math.max(depth, -diff);
                }
                if (!Number.isFinite(gap)) throw Error('Missing palm at ' + i);
                const socket = vec.set(0, y, 0).applyQuaternion(rot.clone().invert()).add(origin);
                row[main === side ? 'mainGrip' : 'secondGrip'] = {
                  pad: 1000 * gap,
                  penetration: 1000 * depth,
                  guard: 1000 * guard,
                  physical: 1000 * pt(f.rag.seg['hand' + side].cache).distanceTo(socket),
                  center: 1000 * sv.group.position.distanceTo(socket),
                };
              }
            }
            return { rows, events };
          });
          console.log(key, log[key].rows.filter((x) => x.support).length);
        }
      fs.writeFileSync(dir + '/grip.json', JSON.stringify(log));
    } else if (MODE === 'line') {
      for (const role of [
        'hero',
        'pawn',
        'brawler',
        'swordsman',
        'shieldbearer',
        'knight',
        'heavy',
        'veteran',
        'captain',
        'dummy',
        'armor',
      ]) {
        await page.evaluate((r) => {
          const armor = r === 'armor';
          app.save.data.weapon = null;
          Object.assign(app.trainingCfg, {
            behavior: armor ? 'knight' : r === 'hero' ? 'pawn' : r,
            armorChest: armor,
            armorPauldronL: armor,
            armorPauldronR: armor,
            left: '',
            right: '',
            resilience: r === 'pawn' ? 0 : r === 'brawler' ? 1 : 2,
          });
          app.startTraining();
        }, role);
        await page.evaluate(init, { canvas: !!CANVAS, low: !!LOW });
        const data = await page.evaluate((r) => {
          const i = r === 'hero' ? 0 : 1;

          noDraw();
          step(120);
          const root = get(i).root;
          for (const obj of gr.scene.children) if (!obj.isLight && obj !== root) obj.visible = false;
          get(i).shadowBlob.visible = false;
          if (get(i).facing) get(i).facing.visible = false;
          const c = cam.clone(),
            h = bone('pelvis', i).position.clone();
          h.y = 0.96;
          c.position.set(0, 0, 1).applyQuaternion(bone('chest', i).quaternion);
          c.position.y = 0;
          c.position.normalize().multiplyScalar(5).add(h);
          c.lookAt(h);
          c.fov = 24;
          c.updateProjectionMatrix();
          const photo = clip(c),
            head = shot('head', i, 19, 0.37, -0.03);
          root.traverse((o) => {
            if (o.isMesh) {
              o.material.color.setScalar(0.001);
              o.material.roughness = 1;
              o.material.metalness = 0;
              o.material.emissive?.setScalar(0);
            }
          });
          return [photo, clip(c), head];
        }, role);
        for (const [i, name] of ['', '-sil', '-face'].entries()) save(role + name + '.png', data[i]);
      }
    } else if (MODE === 'detail') {
      await page.evaluate(() => {
        noDraw();
        replay();
      });
      const states = [];
      for (let i = 0; i < 108; i++) {
        const data = await page.evaluate((i) => {
          step(2);
          get(1).root.visible = false;
          for (const m of gr.items.values()) if (m.item.holder?.fighterId !== b.hero.id) m.group.visible = false;
          const side = b.hero.caps.weaponHand || 'R';
          const focus =
            i < 29
              ? ['head', 0, -64 + i * 4, 0.44, -0.05]
              : i < 68
                ? ['hand' + side, 0, 65, 0.56, -0.02]
                : i < 88
                  ? ['chest', 0, -32, 0.75, 0]
                  : ['shinL', 0, 80, 1.05, 0.17];
          return [
            shot(...focus, 0.12, true),
            { t: b.sim.tickCount, support: b.hero.arms.supportHand(), outcome: !!b.enc.outcome },
          ];
        }, i);
        save(String(i).padStart(3, '0') + '.jpg', data[0]);
        states.push(data[1]);
      }
      fs.writeFileSync(dir + '/states.json', JSON.stringify(states));
    } else if (MODE === 'motion') {
      await open('training=none&capture=1');
      await page.evaluate(() => {
        noDraw();
        step(60);
        b.replay = Array.from({ length: 180 }, (_, i) => ({
          fs: 4,
          x: 1,
          z: 0,
          m: i < 65 ? 0.94 : 0,
          ...(i >= 65 ? { q: 1, ax: 0.9 - 1.8 * Math.min(1, Math.max(0, (i - 105) / 10)), ay: 0.3 } : {}),
        }));
      });
      for (let j = 0; j < 68; j++) {
        const image = await page.evaluate((i) => {
          step(2);
          return i < 34
            ? shot('pelvis', 0, 80, 1.21, -0.51, 0.06, true)
            : shot('chest', 0, -45 + i * 0.25, 0.74, 0.02, 0.1, true);
        }, j);
        save(String(j).padStart(3, '0') + '.jpg', image);
      }
    } else if (MODE === 'samples') {
      const setup = async (config) => {
        await page.evaluate((c) => {
          Object.assign(app.trainingCfg, c);
          app.startTraining();
        }, config);
        await page.evaluate(init, { canvas: !!CANVAS, low: !!LOW });
        await page.evaluate(() => {
          noDraw();
          step(60);
        });
      };
      for (const [w, left] of [
        ['hammer', ''],
        ['short_sword', ''],
        ['long_sword', 'round_shield'],
        ['', ''],
      ]) {
        await setup({ behavior: left ? 'shieldbearer' : w ? 'swordsman' : 'brawler', left, right: w });
        save((left || w || 'fists') + '.png', await page.evaluate(() => shot('chest', 1, 21, 0.79, -0.08)));
      }
      for (const arena of ['yard', 'terrace', 'foundry']) {
        await setup({ behavior: 'swordsman', left: '', right: 'long_sword', arena });
        save(arena + '.png', await page.evaluate(() => clip()));
      }
      for (const [kind, id] of [
        ['mark', 'head'],
        ['deep', 'chest'],
        ['sever', 'foreArmL'],
        ['sever', 'head'],
      ]) {
        await setup({ arena: 'yard', left: '', right: '' });
        save(
          kind + id + '.png',
          await page.evaluate(
            ([kind, id]) => {
              b.sim.queueBench(b.sim.fighters[1], { kind, seg: id, anatomy: true });
              step(kind === 'sever' ? 9 : 4);
              return shot('chest', 1, -5, 0.94, 0.06);
            },
            [kind, id],
          ),
        );
      }
      if (process.env.STATIC_ONLY) {
        if (errors.length) throw Error(errors[0]);
        return;
      }
      await open();
      await page.evaluate(() => noDraw());
      await page.evaluate(() => {
        replay();
      });
      for (let j = 0; j < 216; j += 6) {
        const x = await page.evaluate(() => {
          step(6);
          get(1).root.visible = false;
          for (const m of gr.items.values()) if (m.item.holder?.fighterId !== b.hero.id) m.group.visible = false;
          return [shot('handR', 0, 40, 0.56, -0.01), b.hero.arms.supportHand(), b.sim.tickCount];
        });
        save('swing-' + j + '-' + x[1] + '-' + x[2] + '.png', x[0]);
      }
    } else if (MODE === 'recovery') {
      await open('training=none&passive=1&hero=right');
      const capture = await page.evaluate(() => {
        noDraw();
        step(60);
        const f = b.hero,
          w = f.hands[f.caps.weaponHand],
          frames = {},
          trace = [];
        const save = (name, frame) => {
          frames[name] = frame;
        };
        // Overlay Rapier's actual debug lines on a profile of this same rendered frame.
        const sk = cam.clone(),
          center = bone('pelvis').position.clone();
        sk.position.copy(center).add(center.clone().set(0.5, 0.2, 3.8));
        sk.lookAt(center);
        sk.fov = 30;
        sk.updateProjectionMatrix();
        clip(sk);
        const out = document.createElement('canvas'),
          ctx = out.getContext('2d');
        out.width = rr.domElement.width;
        out.height = rr.domElement.height;
        ctx.drawImage(rr.domElement, 0, 0);
        const wire = b.sim.pw.world.debugRender(),
          v = center.clone();
        ctx.strokeStyle = 'rgba(16,246,214,.63)';
        ctx.lineWidth = 0.65;
        ctx.beginPath();
        for (let i = 0; i < wire.vertices.length; i += 6) {
          v.fromArray(wire.vertices, i);
          if (v.distanceTo(center) > 1.3) continue;
          v.project(sk);
          ctx.moveTo((out.width * (1 + v.x)) / 2, (out.height * (1 - v.y)) / 2);
          v.fromArray(wire.vertices, i + 3).project(sk);
          ctx.lineTo((out.width * (1 + v.x)) / 2, (out.height * (1 - v.y)) / 2);
        }
        ctx.stroke();
        save('debug', out.toDataURL());
        save('ready', shot('handR', 0, 35, 0.61));
        b.sim.combat.forceDisarm(f, f.caps.weaponHand);
        f.motor.setMode('fallen');
        f.rag.seg.chest.cache.body.applyImpulse({ x: 0, y: 0, z: -42 }, true);
        b.replay = [];
        let pick = -1,
          brace = false,
          up = false;
        for (let i = 0; i < 620; i++) {
          const d = w.cache.pos.clone().sub(f.pelvisPos());
          d.y = 0;
          const len = d.length();
          d.normalize();
          if (up && !f.caps.weaponHand)
            b.replay[b.replayIndex] = { fs: 4, x: d.x, z: d.z, m: len > 0.55 ? 0.62 : 0, u: i % 7 ? 0 : 1 };
          step();
          const t = f.motor.mode;
          const arm = ['L', 'R'].find((s) => get().segs.get('hand' + s).mesh.geometry.userData.pose === 'brace');
          if (i === 7) save('disarm', shot('handR', 0, 38, 0.85));
          if (!brace && arm && i > 23) {
            save('brace', shot('hand' + arm, 0, -12, 0.87, 0, 0.62));
            brace = true;
          }
          if (i === 48) save('fall', clip());
          if (t === 'getup' && !frames.up) save('up', clip());
          if (t === 'stand' && i > 15) up = true;
          if (i % 8 === 0) trace.push([i, t, +len.toFixed(2), f.caps.weaponHand, arm, f.arms.supportHand()]);
          if (f.caps.weaponHand && pick < 0) pick = i;
          if (pick > 0 && i >= pick + 35 && f.arms.supportHand()) {
            save('taken', shot('hand' + f.caps.weaponHand, 0, 32, 0.54));
            break;
          }
        }
        return { frames, trace, pick };
      });
      for (const [key, value] of Object.entries(capture.frames)) save(key + '.png', value);
      fs.writeFileSync(dir + '/recovery.json', JSON.stringify(capture.trace));
      console.log(Object.keys(capture.frames), capture.pick, capture.trace.at(-1));
      if (!capture.frames.taken) throw Error('Sword was not retrieved');
    } else if (MODE === 'missions') {
      const trials = [];
      for (let i = 1; i <= 12; i++) {
        await open('mission=' + i);
        const row = await page.evaluate(() => {
          noDraw();
          step(60);
          return { count: b.sim.tickCount, roles: stats(), image: clip() };
        });
        save('mission-' + i + '.png', row.image);
        delete row.image;
        if (row.count !== 60 || row.roles.length < 2) throw Error('Mission ' + i);
        trials.push(row);
      }
      fs.writeFileSync(dir + '/missions.json', JSON.stringify(trials));
    } else if (MODE === 'bench') {
      for (const scene of ['duel', 'wave']) {
        if (scene === 'wave') await open('mission=8');
        const res = await page.evaluate((wave) => {
          const gl = rr.getContext(),
            rgba = new Uint8Array(4),
            rows = [],
            memory = [];
          const flush = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
          let render = 0;
          rr.render = (...args) => {
            const t = performance.now();
            draw(...args);
            flush();
            render = performance.now() - t;
          };
          for (let i = 0; i < 11; i++) {
            const start = performance.now();
            b.restart();
            const spawn = performance.now() - start;
            if (!wave) replay();
            if (wave)
              for (const f of b.sim.fighters) b.sim.queueBench(f, { kind: 'mark', seg: 'thighL', anatomy: true });
            step();
            memory.push({ spawn, ...rr.info.memory, programs: rr.info.programs.length });
            if (i < 7) continue;
            const frames = [];
            for (let j = 0; j < 45; j++) {
              const t = performance.now();
              step();
              const full = performance.now() - t;
              const { triangles, calls } = rr.info.render;
              if (i > 7 && j >= 15) frames.push({ full, render, triangles, calls });
            }
            if (frames.length) rows.push(frames);
          }
          return { memory, rows, stats: stats(), size: [rr.domElement.width, rr.domElement.height] };
        }, scene === 'wave');
        fs.writeFileSync(dir + '/' + scene + '.json', JSON.stringify(res));
        console.log(
          scene,
          res.memory.at(-1),
          res.stats.map((x) => x.role),
        );
      }
    } else throw Error(MODE);
    if (errors.length) throw Error(errors[0]);
  } finally {
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
