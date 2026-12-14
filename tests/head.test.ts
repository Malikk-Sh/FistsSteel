import { beforeAll, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, Plane, Vector3 as V } from 'three';
import { SEG_IDS } from '../src/sim/body/skeleton';
import { classifyEdgeContact, type EdgeContact } from '../src/sim/combat/Combat';
import { splitByPlane } from '../src/render/geo';
import { Crown } from '../src/render/head';
import { encounterVsDummy, attack, heroSpec, newSim, ready, run, setMove, spec } from './helpers';

beforeAll(ready);

it('Косая плоскость делит индексированную сетку, включая UV и нормали', () => {
  const box = new BoxGeometry();
  const plane = new Plane(new V(1, 2, 1), -0.07);
  const cut = splitByPlane(box, plane);
  expect(cut.radius).toBeGreaterThan(0.5);
  for (const [k, mesh] of [[1, cut.above], [-1, cut.below]] as const) {
    const {position, normal, uv} = mesh.attributes;
    expect(position.count).toBeGreaterThan(6);
    expect(normal.count).toBe(position.count);
    expect(uv.count).toBe(position.count);
    let touches = false;
    for (let i = 0; i < position.count; i++) {
      const d = plane.distanceToPoint(new V().fromBufferAttribute(position, i));
      expect(k * d).toBeGreaterThan(-1e-6);
      if (Math.abs(d) < 1e-6) touches = true;
    }
    expect(touches).toBe(true);
    mesh.dispose();
  }
  box.dispose();
});

it('Слабый след не смертелен, область лица и защищённая голова не отделяются', () => {
  const e: EdgeContact = {
    seg: 'head', activeSword: true, limb: false, I: 1.0, idx: -1, childAttached: false, armored: false,
    invulnerable: false, bladeAxis: new V(0, 0, 1), pass: new V(1, 0, 0), normalIn: new V(1, 0, 0),
    limbAxis: new V(0, 1, 0), sParam: 0.55, bladeLen: 0.7, limbR: 0.115, tParam: 0.9,
  };
  const contact = (headY: number, patch: Partial<EdgeContact>) => classifyEdgeContact({ ...e, headY, ...patch });
  for (const y of [-0.11, 0, 0.1]) {
    expect(contact(y, { I: 0.34 })).toMatchObject({ cut: 'mark', sever: null });
    for (const patch of [{ invulnerable: true }, { armored: true }, { activeSword: false }]) {
      expect(contact(y, patch).sever).toBeNull();
    }
  }
  expect(contact(0, { I: 1.5 }).cut).toBe('deep');
  expect(contact(-0.09, { I: 0.949 }).cut).toBe('deep');
  expect(contact(-0.09, { I: 0.95 }).cut).toBe('sever');
  expect(contact(0.09, { I: 0.999 }).cut).toBe('deep');
  expect(contact(0.09, { I: 1 }).cut).toBe('sever');
});

it.each(['crown', 'neck'] as const)('Подтверждённая дуга стика, исход %s, без команд стенда', kind => {
  const sim = newSim(3);
  const h = sim.addFighter(heroSpec(), new V(), 0, 0, true), a = h.intent;
  a.swordStick = true;
  run(sim, 0.8);
  const sign = kind === 'crown' ? 1 : -1;
  a.aimActive = true; a.aimSeq++; a.aimX = -0.94 * sign; a.aimY = sign > 0 ? 0.38 : 0.27;
  run(sim, 0.5);
  const f = sim.addFighter(spec('swordsman', 2), new V(0, 0, 1.32), Math.PI, 1);
  let count = 0;
  for (let n = 0; n < 34; n++) {
    a.aimX = 0.94 * sign * (2 * Math.min(1, n / 9) - 1);
    sim.tick();
    for (const e of sim.events) {
      if (e.type !== 'sever' || e.seg !== 'head') continue;
      expect(!!e.crown).toBe(kind === 'crown');
      expect(e.by).toBe(h.id);
      expect(f.status).toBe('out');
      expect(f.headOutcome).toBe(kind);
      expect(f.rag.seg.head.attached).toBe(kind === 'crown');
      expect(sim.events.filter(v => v.type === 'status' && v.fighter === f.id)).toHaveLength(1);
      count++;
    }
  }
  expect(count).toBe(1);
  sim.dispose();
});

it.each(['crown', 'sever'] as const)('Герой выпускает оружие и больше не поднимается · %s', kind => {
  const sim = newSim();
  const f = sim.addFighter(heroSpec(), new V(), 0, 0, true);
  run(sim, 0.6);
  sim.queueBench(f, { kind: 'mark', seg: 'head' });
  sim.tick();
  expect(f.status).toBe('active');
  sim.queueBench(f, { kind, seg: 'head', anatomy: true });
  sim.tick();
  expect(f.hands.R || f.hands.L).toBeFalsy();
  expect(sim.events.filter(e => e.type === 'disarm')).toHaveLength(1);
  const arcs = f.arms.arcsStarted;
  attack(f); setMove(f, 1, 0);
  run(sim, 2);
  expect(f.status).toBe('out');
  expect(f.caps.move).toBe('none');
  expect(f.caps.hasAttack).toBe(false);
  expect(f.arms.arcsStarted).toBe(arcs);
  expect(f.pelvisPos().y).toBeLessThan(0.4);
  expect(SEG_IDS.every(id => f.rag.seg[id].muscleScale === 0)).toBe(true);
  sim.dispose();
});

it('Стенд не разделяет манекен, неуязвимую цель и целую пластину', () => {
  const sim = newSim();
  const targets = [
    sim.addFighter(spec('dummy', 2), new V(-2, 0, 0), 0, 1),
    sim.addFighter(spec('swordsman', 1), new V(), 0, 1),
    sim.addFighter(spec('swordsman', 1, {}, { armor: [{ segment: 'head', item: 'pauldron' }] }), new V(2, 0, 0), 0, 1),
  ];
  targets[1].invulnerable = true;
  for (const f of targets) for (const kind of ['crown', 'sever'] as const) sim.queueBench(f, { kind, seg: 'head' });
  sim.tick();
  expect(sim.events.some(e => e.type === 'sever' || e.type === 'status')).toBe(false);
  for (const f of targets) expect(f.headOutcome).toBeNull();
  sim.dispose();
});

it('Одновременные исходы дают ничью. Повторные команды не меняют исход и не дублируют события', () => {
  const { sim, enc, foe } = encounterVsDummy(spec('swordsman', 2, { right: 'long_sword' }), 3, heroSpec());
  enc.preTick(1 / 60);
  for (let i = 0; i < 2; i++) {
    sim.queueBench(foe, { kind: 'crown', seg: 'head' });
    sim.queueBench(enc.hero, { kind: 'sever', seg: 'head' });
  }
  sim.tick();
  enc.postTick(1 / 60);
  expect(enc.outcome).toBe('draw');
  for (const type of ['status', 'sever', 'disarm']) expect(sim.events.filter(e => e.type === type)).toHaveLength(2);
  sim.dispose();
});

it('Выпуск меча при потере головы не маскирует исход учебным обезоруживанием', () => {
  const { sim, enc, foe } = encounterVsDummy(spec('swordsman', 1, { right: 'long_sword' }), 3, heroSpec());
  enc.setup.objective = 'disarm';
  sim.queueBench(foe, { kind: 'crown', seg: 'head', anatomy: true });
  sim.tick();
  enc.postTick(1 / 60);
  expect(enc.outcome).toBe('victory');
  expect(enc.objectiveDone).toBe(false);
  sim.dispose();
});

it('Наклонная крышка отскакивает от бортика и останавливается в пределах арены', () => {
  const cut = { normal: new V(0.35, 1, -0.15).normalize(), height: 0.06 };
  const plane = new Plane().setFromNormalAndCoplanarPoint(cut.normal, new V(0, cut.height, 0));
  const anchor = new Group();
  anchor.position.set(6.32, 1.7, 0);
  const c = new Crown(cut, plane, true, anchor, new Mesh(new BoxGeometry(), new MeshStandardMaterial()), new V(1, 0, 0), true);
  for (let i = 0; i < 180; i++) {
    c.update(1 / 60, 6.5);
    expect(c.lid.position.x).toBeLessThanOrEqual(6.37);
    expect(c.lid.position.y).toBeGreaterThanOrEqual(0);
  }
  const last = c.lid.position.clone();
  expect(last.x).toBeLessThan(6.3);
  c.update(1 / 30, 6.5);
  expect(c.lid.position).toEqual(last);
});
