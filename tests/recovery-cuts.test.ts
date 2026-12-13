import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Object3D, PlaneGeometry, Float32BufferAttribute, Texture, Vector3 } from 'three';
import { ready, newSim, heroSpec, spec, run, setMove, addDummy } from './helpers';
import { layDown } from '../src/sim/bench/layDown';
import { FighterView } from '../src/render/FighterView';
import { carveSurface } from '../src/render/wounds';
import { WoundFX } from '../src/render/Effects';

beforeAll(ready);
describe('Подъём после падения и потери опоры', () => {
  it.each([
    ['pawn', 'back', 'footR', 0, 0],
    ['pawn', 'side', 'shinL', 0, 0],
    ['hero', 'belly', 'thighR', 4.8, -1.57],
    ['hero', 'back', 'footR', 0, 0],
    ['hero', 'side', null, 5.4, Math.PI / 2],
    ['pawn', 'back', null, 0, 0],
  ] as const)('%s, %s, %s, x=%s', (who, pose, lost, x, yaw) => {
    const sim = newSim(2);
    const hero = who === 'hero';
    const f = sim.addFighter(hero ? heroSpec() : spec('pawn', 1), new Vector3(), 0, 0, hero);
    f.intent.swordStick = hero;
    run(sim, 0.6);
    if (lost) sim.combat.forceSever(f, lost);
    layDown(f, pose, new Vector3(x, 0, x ? 0.1 : 0), yaw, sim.arena.radius);
    if (hero) {
      f.intent.aimActive = true;
      f.intent.aimY = -1;
      setMove(f, x ? -0.7 : 1, x ? -0.25 : 0.5);
    }
    let peak = 0, spin = 0, rise = 0;
    run(sim, 5.5, () => {
      if (f.motor.mode === 'getup') {
        peak = Math.max(peak, f.pelvisPos().y);
        spin = Math.max(spin, f.rag.seg.chest.cache.ang.length());
        rise++;
      }
    });
    expect(rise).toBeGreaterThan(0);
    expect(peak).toBeLessThan(f.sk.standPelvisY + 0.05);
    expect(spin).toBeLessThan(13);
    expect(f.motor.mode).toBe('stand');
    expect(f.motor.fallCount).toBe(1);
    sim.dispose();
  });
});

describe('Рубящий ход из центра', () => {
  it.each([0, 1, 2, 3])('поворот %i четвертей, дуга с опусканием кистей и без бокового увода', turn => {
    const sim = newSim(7), yaw = turn * Math.PI / 2;
    const f = sim.addFighter(heroSpec(), new Vector3(), yaw, 0, true);
    const s = f.hands.R!, input = f.intent;
    input.swordStick = true;
    run(sim, 1.08);
    input.aimActive = true;
    input.aimSeq++;
    run(sim, 0.42);
    const pitch = () => Math.asin(new Vector3(0, 1, 0).applyQuaternion(s.cache.rot).y);
    const start = pitch(), height = s.cache.pos.y;
    const side = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
    let span = 0, drop = 0, drift = 0;
    for (let i = 1; i <= 22; i++) {
      input.aimY = -0.95 * Math.min(i / 6, 1);
      sim.tick();
      if (s.activeArc) {
        span = Math.max(span, start - pitch());
        drop = Math.max(drop, height - s.cache.pos.y);
        if (s.tip.y < 1.8 && s.tip.y > 0.5) {
          drift = Math.max(drift, Math.abs(s.tip.clone().sub(f.pelvisPos()).dot(side)));
        }
      }
    }
    expect(span).toBeGreaterThan(Math.PI / 2);
    expect(drop).toBeGreaterThan(0.12);
    expect(drift).toBeLessThan(0.18);
    expect(f.arms.arcsStarted).toBe(1);
    sim.dispose();
  });

  it.each([-1, 1])('в профиль (%i) встречает цель из центра одной дугой', sign => {
    const sim = newSim(7), yaw = sign * Math.PI / 2;
    const f = sim.addFighter(heroSpec(), new Vector3(), yaw, 0, true);
    const input = f.intent;
    input.swordStick = true;
    run(sim, 1.08);
    addDummy(sim, new Vector3(1.6 * sign, 0, 0), yaw + Math.PI);
    input.aimActive = true;
    input.aimSeq++;
    run(sim, 0.42);
    let depth = 0;
    for (let i = 1; i <= 22; i++) {
      input.aimY = -0.95 * Math.min(i / 6, 1);
      sim.tick();
      for (const e of sim.events) if (e.type === 'hit' && e.by === f.id && e.mark) depth = Math.max(depth, e.mark.depth);
    }
    expect(depth).toBeGreaterThan(0.35);
    expect(f.arms.arcsStarted).toBe(1);
    sim.dispose();
  });
});

describe('След на поверхности модели', () => {
  it('проруб меняет глубину, сохраняет покрытие и при этом не меняет исходную сетку', () => {
    const src = new PlaneGeometry(0.4, 0.4).toNonIndexed();
    src.setAttribute('color', new Float32BufferAttribute(new Float32Array(18).fill(1), 3));
    const shape = { center: new Vector3(), normal: new Vector3(0, 0, 1), tangent: new Vector3(1, 0.3, 0).normalize(), length: 0.18 };
    let prev = 0;
    for (const depth of [0.12, 0.48, 1]) {
      const g = carveSurface(src, [{ ...shape, depth }], true);
      const p = g.attributes.position;
      let area = 0, max = 0;
      for (let i = 0; i < p.count; i += 3) {
        const [a, b, c] = [i, i + 1, i + 2].map(k => new Vector3().fromBufferAttribute(p, k));
        area += b.clone().sub(a).cross(c.clone().sub(a)).z / 2;
        max = Math.max(max, -a.z, -b.z, -c.z);
      }
      expect(area).toBeCloseTo(0.16, 5);
      expect(max).toBeGreaterThan(prev);
      prev = max;
      g.dispose();
    }
    expect(src.attributes.position.count).toBe(6);
    src.dispose();
  });

  it('при разделении след остаётся на нужной половине, нейтральный режим убирает окраску', () => {
    const sim = newSim(), f = sim.addFighter(heroSpec(), new Vector3(), 0, 0, true);
    const view = new FighterView(f, new Texture());
    const id = 'upperArmL', seg = view.segs.get(id)!;
    const mark = { lp: new Vector3(0, -0.08, 0), ln: new Vector3(0, 0, 1), lt: new Vector3(1, 0, 0), depth: 0.84, len: 0.11 };
    view.addMark(id, mark, 'deep', false);
    expect(view.marks[0].surface).toBe(seg.mesh);
    f.rag.severMid(id, 0.5);
    view.sync(1, 0.016);
    const mesh = view.marks[0].surface!;
    expect(mesh).not.toBe(seg.mesh);
    const red = mesh.geometry.attributes.color.array.slice();
    const positions = mesh.geometry.attributes.position.array.slice();
    view.setHitMarks(false);
    expect(mesh.geometry.attributes.position.array).toEqual(positions);
    expect(mesh.geometry.attributes.color.array).not.toEqual(red);
    view.dispose();
    sim.dispose();
  });

  it('брызги следуют за движением, ограничены буфером и сбрасываются при отключении', () => {
    const fx = new WoundFX(), obj = new Object3D();
    new Object3D().add(obj);
    obj.position.y = 1;
    fx.spray(obj, new Vector3(), new Vector3(0, 1, 0), new Vector3(1, 0, 0), 1);
    fx.update(0.01);
    const n = fx.mesh.count;
    obj.position.x = 2;
    fx.update(0.08);
    const mat = new Matrix4();
    fx.mesh.getMatrixAt(n, mat);
    expect(mat.elements[12]).toBeGreaterThan(1.7);
    for (let i = 0; i < 30; i++) fx.spray(obj, new Vector3(), new Vector3(0, 1, 0), new Vector3(), 1);
    fx.update(0.01);
    expect(fx.mesh.count).toBeLessThanOrEqual(144);
    fx.clear();
    fx.update(0.01);
    expect(fx.mesh.count).toBe(0);
    fx.mesh.geometry.dispose();
    fx.mesh.material.dispose();
    fx.mesh.dispose();
  });
});
