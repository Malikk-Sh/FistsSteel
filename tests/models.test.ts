import { beforeAll, expect, it } from 'vitest';
import { BufferGeometry, Color, Texture, Vector3 as V } from 'three';
import { SEG_IDS, buildSkeleton } from '../src/sim/body/skeleton';
import { BEHAVIORS, PALETTES, type Behavior } from '../src/sim/fighter/profiles';
import { FighterView } from '../src/render/FighterView';
import { buildSegmentGeometry, buildArmorGeometry, lookFor } from '../src/render/characterModels';
import { fingers } from '../src/render/model/Hands';
import { PartBuilder, splitByPlaneY } from '../src/render/geo';
import { carveSurface } from '../src/render/wounds';
import { openings, excise } from '../src/render/openings';
import { heroSpec, ready, newSim } from './helpers';

beforeAll(ready);
const roles = Object.keys(BEHAVIORS) as Behavior[];
function model(role: Behavior = 'hero', bands = 2) {
  const info = BEHAVIORS[role];
  return { sk: buildSkeleton(info.build), look: lookFor(role, PALETTES[info.palette], bands) };
}
function valid(g: BufferGeometry) {
  const { position, normal, color } = g.attributes;
  expect(g.index).toBeNull();
  expect(position.count % 3).toBe(0);
  expect(position.count).toBeGreaterThan(0);
  for (const a of [position, normal, color]) {
    expect(a.count).toBe(position.count);
    expect(a.array.every(Number.isFinite)).toBe(true);
  }
  if (g.attributes.uv) {
    expect(g.attributes.uv.count).toBe(position.count);
    expect(g.attributes.uv.array.every(Number.isFinite)).toBe(true);
  }
}
it.each(roles)('%s · 16 локальных сеток и съёмная защита', (role) => {
  const { sk, look } = model(role);
  expect(SEG_IDS.length).toBe(16);
  for (const id of SEG_IDS) {
    const g = buildSegmentGeometry(id, sk, look);
    valid(g);
    if (id === 'head' && role !== 'dummy') expect(g.attributes.uv.count).toBe(g.attributes.position.count);
    if (id.startsWith('foot')) {
      g.computeBoundingBox();
      expect(g.boundingBox!.min.y).toBeCloseTo(-0.044, 5);
    }
    g.dispose();
  }
  for (const id of ['chest', 'upperArmL', 'upperArmR'] as const) {
    const g = buildArmorGeometry(id === 'chest' ? 'chest_plate' : 'pauldron', id, sk);
    valid(g);
    g.dispose();
  }
});
it('На обеих сторонах пояса число полос определяется стойкостью', () => {
  const counts = [0, 1, 2].map((n) => {
    const { sk, look } = model('hero', n);
    const g = buildSegmentGeometry('pelvis', sk, look),
      c = g.attributes.color;
    const stripe = new Color(0xf3e7c7);
    let front = 0,
      rear = 0;
    for (let i = 0; i < c.count; i++) {
      if (Math.abs(c.getY(i) - stripe.g) < 1e-6 && Math.abs(c.getZ(i) - stripe.b) < 1e-6) {
        if (g.attributes.position.getZ(i) > 0) front++;
        else rear++;
      }
    }
    expect(front).toBe(rear);
    g.dispose();
    return front;
  });
  expect(counts[0]).toBe(0);
  expect(counts[1]).toBeGreaterThan(0);
  expect(counts[2]).toBe(2 * counts[1]);
});
it('Цвет и UV на обеих сторонах разреза после сборки и двух типов повреждений', () => {
  const { sk, look } = model();
  const head = buildSegmentGeometry('head', sk, look);
  const base = new PartBuilder()
    .add(head, 0xffffff)
    .add(buildSegmentGeometry('lumbar', sk, look), 0xffffff, [0, -0.3, 0])
    .build();
  const w = {
    center: new V(0, -0.038, 0.106),
    normal: new V(0, 0, 1),
    tangent: new V(1, 0, 0),
    length: 0.09,
    depth: 0.91,
  };
  const cut = carveSurface(base, [w], true);
  const parts = excise(cut, openings('head', [{ ...w, deep: true }]));
  const { above, below } = splitByPlaneY(parts.shell, 0.027);
  expect(cut.attributes.position.count).toBeGreaterThan(base.attributes.position.count);
  expect(parts.shell.attributes.position.count).not.toBe(cut.attributes.position.count);
  for (const g of [base, cut, parts.cover, parts.shell, above, below]) {
    valid(g);
    expect(g.attributes.uv.array.some((x) => x > 0)).toBe(true);
    g.dispose();
  }
  parts.lining.dispose();
});
it.each(['free', 'fist', 'grip', 'brace'] as const)('Кисти зеркальны · %s', (pose) => {
  const { look } = model();
  const a = fingers(1, look, pose),
    b = fingers(-1, look, pose);
  valid(a);
  valid(b);
  for (const g of [a, b]) g.computeBoundingBox();
  expect(a.boundingBox!.max.x).toBeCloseTo(-b.boundingBox!.min.x, 4);
  expect(a.boundingBox!.min.x).toBeCloseTo(-b.boundingBox!.max.x, 4);
  if (pose === 'grip') {
    expect(a.boundingBox!.max.z).toBeLessThan(0.025 * 0.78);
    const p = a.attributes.position;
    let min = 1;
    for (let i = 0; i < p.count; i++) min = Math.min(min, Math.hypot(p.getX(i), p.getY(i)));
    expect(min).toBeGreaterThan(0.02);
    expect(min).toBeLessThan(0.023);
  }
  a.dispose();
  b.dispose();
});
it.each(['left', 'right'] as const)('Реальный двуручный хват при смене ведущей руки · %s', (side) => {
  const sim = newSim(),
    hero = sim.addFighter(heroSpec('long_sword', side), new V(), 0, 0, true);
  const tex = new Texture(),
    view = new FighterView(hero, tex);
  try {
    for (let i = 0; i < 60; i++) {
      sim.tick();
      view.sync(1, 1 / 60);
    }
    const item = hero.hands[hero.caps.weaponHand!]!;
    for (const id of ['handL', 'handR'] as const) {
      const { mesh, group } = view.segs.get(id)!;
      expect(mesh.geometry.userData.pose).toBe('grip');
      const axis = new V(0, 0, 1).applyQuaternion(mesh.quaternion).applyQuaternion(group.quaternion);
      expect(axis.dot(new V(0, 1, 0).applyQuaternion(item.cache.rot))).toBeCloseTo(1, 5);
    }
    sim.combat.forceDisarm(hero, hero.caps.weaponHand!);
    sim.tick();
    view.sync(1, 1 / 60);
    for (const id of ['handL', 'handR'] as const)
      expect(view.segs.get(id)!.mesh.geometry.userData.pose).not.toBe('grip');
  } finally {
    view.dispose();
    sim.dispose();
    tex.dispose();
  }
});
it('Изменения геометрии, материала и повторное отображение следов изолированы', () => {
  const sim = newSim(),
    f = sim.addFighter(heroSpec(), new V(), 0, 0, true);
  const tex = new Texture(),
    a = new FighterView(f, tex),
    b = new FighterView(f, tex);
  try {
    const first = a.segs.get('head')!,
      second = b.segs.get('head')!;
    const base = first.mesh.geometry;
    expect(base.attributes.position.array).not.toBe(second.mesh.geometry.attributes.position.array);
    first.mat.color.set(0x000000);
    expect(second.mat.color.getHex()).toBe(0xffffff);
    const original = second.mesh.geometry.attributes.position.array.slice();
    a.addMark(
      'head',
      { lp: new V(0, 0.01, 0.1), ln: new V(0, 0, 1), lt: new V(1, 0, 0), len: 0.08, depth: 0.9 },
      'deep',
      false,
    );
    expect(first.mesh.geometry).not.toBe(base);
    a.separateCrown({ normal: new V(0, 1, 0), height: 0.05 }, new V(1, 0, 0), false);
    a.setHitMarks(false, false, false);
    a.setHitMarks(true, true, true);
    first.mesh.geometry.computeBoundingBox();
    expect(first.mesh.geometry.boundingBox!.max.y).toBeLessThan(0.051);
    expect(second.mesh.geometry.attributes.position.array).toEqual(original);
  } finally {
    a.dispose();
    b.dispose();
    tex.dispose();
    sim.dispose();
  }
});
