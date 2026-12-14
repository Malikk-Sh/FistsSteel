import { beforeAll, expect, it, vi } from 'vitest';
import { Group, Mesh, Texture, Vector3 as V } from 'three';
import { classifyEdgeContact, type EdgeContact } from '../src/sim/combat/Combat';
import { FighterView } from '../src/render/FighterView';
import { Viscera, VISCERA } from '../src/render/Viscera';
import type { BloodFloor } from '../src/render/BloodFloor';
import { attack, heroSpec, newSim, ready, run, setMove, spec } from './helpers';

beforeAll(ready);

it('Разделение допускает только сильную горизонтальную дугу по открытой пояснице', () => {
  const e: EdgeContact = {
    seg: 'lumbar', activeSword: true, I: 1.15, limb: false, idx: -1, childAttached: false,
    armored: false, invulnerable: false, bladeAxis: new V(0, 0, 1), pass: new V(1, 0, 0),
    normalIn: new V(1, 0, 0), limbAxis: new V(1, 0, 0), sParam: 0.5, bladeLen: 0.67, limbR: 0.1, tParam: 0.5,
  };
  const contact = (extra: Partial<EdgeContact>) => classifyEdgeContact({ ...e, ...extra }).cut;
  expect(contact({})).toBe('sever');
  expect(contact({ I: 0.27 })).toBe('mark');
  for (const variant of [
    { seg: 'head' }, { seg: 'chest' }, { seg: 'pelvis' }, { activeSword: false }, { armored: true },
    { invulnerable: true }, { I: 1.149 }, { pass: new V(0, -1, 0) }, { bladeAxis: new V(0, 1, 0) },
    { sParam: 0.96 }, { normalIn: new V(-1, 0, 0) },
  ] satisfies Partial<EdgeContact>[]) expect(contact(variant)).toBe('deep');
});

it.each(['открыт', 'нагрудник', 'манекен', 'неуязвимость'])('Взмах стиком в симуляции · %s', mode => {
  const sim = newSim(3);
  const h = sim.addFighter(heroSpec(), new V(), 0, 0, true);
  const a = h.intent;
  a.swordStick = true;
  run(sim, 0.8);
  a.aimActive = true;
  a.aimSeq++;
  a.aimX = 0.94;
  a.aimY = -0.3;
  run(sim, 0.5);
  const f = sim.addFighter(spec(mode === 'манекен' ? 'dummy' : 'swordsman', 2, {}, {
    armor: mode === 'нагрудник' ? [{ segment: 'chest', item: 'chest_plate' }] : [],
  }), new V(0, 0, 1.32), Math.PI, 1);
  f.invulnerable = mode === 'неуязвимость';
  let separated = 0, exited = 0, contacted = false;
  for (let i = 0; i < 34; i++) {
    a.aimX = 0.94 * (1 - 2 * Math.min(1, i / 9));
    sim.tick();
    for (const e of sim.events) {
      if (e.type === 'hit' && e.fighter === f.id && e.seg === 'lumbar') contacted = true;
      if (e.type === 'status' && e.fighter === f.id && e.status === 'out') exited++;
      if (e.type === 'sever' && e.seg === 'lumbar') {
        expect(f.status).toBe('out');
        expect(e.by).toBe(h.id);
        separated++;
      }
    }
  }
  expect(contacted).toBe(true);
  const cut = mode === 'открыт';
  expect(separated).toBe(Number(cut));
  expect(exited).toBe(Number(cut));
  if (!cut) sim.combat.forceSever(f, 'lumbar');
  expect(f.rag.seg.lumbar.attached).toBe(!cut);
  if (cut) {
    const arcs = f.arms.arcsStarted;
    setMove(f, 0, 1);
    attack(f);
    run(sim, 2, events => {
      expect(f.caps.move).toBe('none');
      expect(f.caps.hasAttack).toBe(false);
      expect(f.arms.isAttacking()).toBe(false);
      expect(events.some(e => e.type === 'hit' && e.by === f.id)).toBe(false);
    });
    expect(f.arms.arcsStarted).toBe(arcs);
  }
  sim.dispose();
});

it('Стенд сразу освобождает обе кисти героя, сброс ввода не возвращает его в бой', () => {
  const sim = newSim();
  const f = sim.addFighter(heroSpec(), new V(), 0, 0, true);
  run(sim, 0.55);
  sim.queueBench(f, { kind: 'sever', seg: 'lumbar', anatomy: true });
  sim.tick();
  expect(f.status).toBe('out');
  expect(f.hands.R || f.hands.L).toBeFalsy();
  expect(f.rag.seg.pelvis.attached).toBe(true);
  expect(f.rag.seg.chest.attached).toBe(false);
  expect(sim.events.filter(e => e.type === 'status' && e.fighter === f.id)).toHaveLength(1);
  f.intent.swordStick = f.intent.aimActive = true;
  f.intent.aimX = 1;
  run(sim, 1);
  expect(f.caps.move).toBe('none');
  expect(f.caps.hasAttack).toBe(false);
  sim.dispose();
});

it('Слои грудной клетки создаются по запросу, кешируются и скрываются настройкой', () => {
  const sim = newSim();
  const f = sim.addFighter(heroSpec(), new V(), 0, 0, true);
  const view = new FighterView(f, new Texture());
  const chest = view.segs.get('chest')!;
  const count = chest.group.children.length;
  view.inspectBones(true);
  view.inspectBones(true, true);
  expect(chest.group.children.length).toBe(count + 2);
  const [bone, tissue] = chest.group.children.slice(-2) as Mesh[];
  expect(tissue.visible).toBe(true);
  expect(bone.visible).toBe(false);
  view.inspectBones(true);
  expect(bone.visible).toBe(true);
  expect(chest.group.children.length).toBe(count + 2);
  view.inspectBones(false);
  view.addMark('chest', { lp: new V(), ln: new V(0, 0, 1), lt: new V(1, 0, 0), len: 0.17 }, 'deep', false);
  const open = chest.mesh.children.find(c => c.visible) as Mesh;
  expect(open.geometry.attributes.position.array.every(Number.isFinite)).toBe(true);
  view.setHitMarks(false);
  view.inspectBones(true, true);
  expect(chest.mesh.visible).toBe(true);
  expect(tissue.visible || bone.visible).toBe(false);
  expect(open.parent).toBeNull();
  view.dispose();
  sim.dispose();
});

it('Подвижные петли следуют за звеном, касаются пола и очищаются при удалении бойца', () => {
  const g = new Viscera(), joint = new Group();
  const drop = vi.fn();
  const floor = { drop } as unknown as BloodFloor;
  joint.position.y = 0.35;
  for (let i = 0; i < 5; i++) g.attach(1, joint, new V(), new V(0, 0, 1));
  expect(g.root.children.length).toBe(2);
  g.attach(2, joint, new V(), new V(0, 0, 1));
  expect(g.root.children.length).toBe(3);
  for (let t = 0; t < 120; t++) {
    joint.position.x += 0.008;
    g.update(t < 60 ? 1 / 30 : 1 / 60, floor);
  }
  const geo = (g.root.children[0] as Mesh).geometry;
  const pos = geo.attributes.position;
  expect(VISCERA.points).toBe(18);
  expect(VISCERA.samples).toBeGreaterThan(VISCERA.points);
  expect(pos.count).toBe(VISCERA.samples * VISCERA.sides);
  expect(pos.array.every(Number.isFinite)).toBe(true);
  expect(geo.attributes.normal.array.every(Number.isFinite)).toBe(true);
  expect(Math.abs(pos.getX(0) - joint.position.x)).toBeLessThan(0.025);
  expect(drop).toHaveBeenCalled();
  g.forget(1);
  expect(g.root.children.length).toBe(1);
  g.clear();
  expect(g.root.children.length).toBe(0);
});
