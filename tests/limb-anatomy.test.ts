import { beforeAll, expect, it } from 'vitest';
import { Matrix4, Mesh, Raycaster, Texture, Vector3 as V } from 'three';
import { FighterView } from '../src/render/FighterView';
import { Fragments } from '../src/render/Fragments';
import { fracture, shafts, STUMP } from '../src/render/limbs';
import { heroSpec, newSim, ready } from './helpers';

beforeAll(ready);

it('Глубокий контакт раскрывает оболочку, повторный меняет только внутренний слой', () => {
  const sim = newSim();
  const f = sim.addFighter(heroSpec(), new V(), 0, 0, true);
  const view = new FighterView(f, new Texture());
  const mesh = view.segs.get('foreArmL')!.mesh;
  const ray = new Raycaster(new V(0, 0, 0.26), new V(0, 0, -1));
  const front = () => ray.intersectObject(new Mesh(mesh.geometry))[0]?.point.z ?? -1;
  expect(front()).toBeGreaterThan(0);
  const hit = () => view.addMark('foreArmL', {
    lp: new V(), ln: new V(0, 0, 1), lt: new V(1, 0, 0), len: 0.11, depth: 0.8,
  }, 'deep', false);
  expect(hit()).toBeDefined();
  expect(front()).toBeLessThanOrEqual(0);
  expect(view.exposed('foreArmL')).toBe(false);
  hit();
  expect(view.exposed('foreArmL')).toBe(true);
  expect(f.rag.seg.foreArmL.attached).toBe(true);
  expect(sim.events).toHaveLength(0);
  const visible = () => mesh.children.filter(c => c.visible);
  const lining = visible()[0];
  expect(lining).toBeDefined();
  view.setHitMarks(false);
  expect(visible()).toHaveLength(1);
  expect(visible()[0]).not.toBe(lining);
  view.dispose();
  sim.dispose();
});

it('Сколы парных костей отличаются от одиночных, а наклон следует плоскости контакта', () => {
  expect(shafts('foreArmR')).toHaveLength(2);
  expect(shafts('shinL')).toHaveLength(2);
  expect(shafts('thighR')).toHaveLength(1);
  const ends = [fracture('foreArmR', 0.057, false, 0.7), fracture('foreArmR', 0.057, true, 0.7),
    fracture('foreArmR', 0.057, false, -0.7)];
  for (const g of ends) {
    expect(g.attributes.position.array.every(Number.isFinite)).toBe(true);
    g.computeBoundingBox();
  }
  expect(ends[0].boundingBox!.max.y).toBeGreaterThan(0.03);
  expect(ends[0].boundingBox!.max.y).toBeLessThanOrEqual(0.06);
  expect(ends[1].boundingBox!.max.y).toBeLessThan(ends[0].boundingBox!.max.y);
  expect(ends[0].attributes.position.array).not.toEqual(ends[2].attributes.position.array);
  ends.forEach(g => g.dispose());
});

it('Фрагменты лежат на полу до сброса и не превышают общий лимит', () => {
  const fx = new Fragments();
  for (let i = 0; i < 20; i++) fx.burst(new V(0, 1, 0), new V(1, 0, 0), 1.5, true);
  for (let i = 0; i < 160; i++) fx.update(1 / 60);
  expect(fx.mesh.count).toBe(STUMP.fragments);
  const matrix = new Matrix4();
  for (let i = 0; i < fx.mesh.count; i++) {
    fx.mesh.getMatrixAt(i, matrix);
    expect(matrix.elements[13]).toBeGreaterThan(0);
    expect(matrix.elements[13]).toBeLessThan(0.02);
  }
  fx.clear();
  expect(fx.mesh.count).toBe(0);
  fx.dispose();
});
