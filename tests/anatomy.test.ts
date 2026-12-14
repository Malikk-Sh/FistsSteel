import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Vector3 } from 'three';
import { SEG_IDS, isCore } from '../src/sim/body/skeleton';
import { BloodFloor, BLOOD } from '../src/render/BloodFloor';
import { addDummy, attack, heroSpec, newSim, ready, run, setMove, spec } from './helpers';

beforeAll(ready);

describe('Ближайший активный противник', () => {
  it('шаг назад не разворачивает героя, выбывший и союзник не мешают сменить цель', () => {
    const sim = newSim();
    const h = sim.addFighter(heroSpec(), new Vector3(), 0, 0, true);
    h.intent.swordStick = true;
    sim.addFighter(spec('dummy', 1), new Vector3(1.7, 0, 0), 0, 0);
    const near = addDummy(sim, new Vector3(0, 0, 2.5));
    const far = addDummy(sim, new Vector3(-4.2, 0, 0));
    run(sim, 0.6);
    h.intent.aimActive = true;
    h.intent.aimSeq++;
    h.intent.aimX = -0.9;
    setMove(h, 0, -1, 0.45);
    run(sim, 0.75);
    expect(h.pelvisPos().z).toBeLessThan(-0.3);
    expect(h.focus?.id).toBe(near.id);
    expect(Math.cos(h.motor.heading)).toBeGreaterThan(0.98);
    near.leaveFight('out', 'Тест смены цели', sim.time);
    run(sim, 0.58);
    expect(h.focus?.id).toBe(far.id);
    const d = far.pelvisPos().clone().sub(h.pelvisPos());
    expect(Math.cos(h.motor.heading - Math.atan2(d.x, d.z))).toBeGreaterThan(0.98);
    expect(h.arms.arcsStarted).toBe(0);
    expect(h.motor.mode).toBe('stand');
    sim.dispose();
  });
});

describe('Команды стенда', () => {
  it('между кадрами отделение и выбивание переживают очистку событий ровно один раз', () => {
    const sim = newSim();
    const f = sim.addFighter(heroSpec(), new Vector3(), 0, 0, true);
    run(sim, 0.65);
    sim.queueBench(f, { kind: 'sever', seg: 'upperArmL' });
    sim.queueBench(f, { kind: 'disarm', hand: 'R' });
    expect(f.rag.seg.upperArmL.attached).toBe(true);
    sim.tick();
    for (const k of ['sever', 'disarm']) expect(sim.events.filter(e => e.type === k)).toHaveLength(1);
    sim.tick();
    expect(sim.events.some(e => e.type === 'sever' || e.type === 'disarm')).toBe(false);
    const d = addDummy(sim, new Vector3(0, 0, 3));
    sim.queueBench(d, { kind: 'deep', seg: 'head' });
    sim.removeFighter(d);
    sim.tick();
    expect(sim.events.some(e => e.type === 'hit' && e.fighter === d.id)).toBe(false);
    sim.dispose();
  });

  it.each(SEG_IDS)('порез, глубокий контакт и отдельная команда отделения — %s', seg => {
    const sim = newSim();
    const h = sim.addFighter(heroSpec(), new Vector3(), 0, 0, true);
    const f = sim.addFighter(spec('swordsman', 2, { right: 'long_sword' }), new Vector3(0, 0, 4), Math.PI, 1);
    run(sim, 0.6);
    for (const kind of ['mark', 'deep'] as const) {
      sim.queueBench(f, { kind, seg, anatomy: true });
      sim.tick();
      expect(sim.events.some(e => e.type === 'hit' && e.by === h.id && e.seg === seg && e.cut === kind)).toBe(true);
      expect(f.status).toBe('active');
      expect(f.motor.mode).toBe(isCore(seg) && kind === 'deep' ? 'fallen' : 'stand');
      expect(f.rag.seg[seg].attached).toBe(true);
    }
    sim.queueBench(f, { kind: 'sever', seg, anatomy: true });
    sim.tick();
    expect(sim.events.some(e => e.type === 'sever' && e.by === h.id)).toBe(true);
    if (isCore(seg)) expect(f.status).toBe('out');
    else expect(f.rag.seg[seg].attached).toBe(false);
    sim.dispose();
  });

  it('глубокий контакт с целой пластиной не сбивает с ног', () => {
    const sim = newSim();
    const f = addDummy(sim, new Vector3(), 0, { armor: [{ segment: 'chest', item: 'chest_plate' }] });
    run(sim, 0.7);
    sim.queueBench(f, { kind: 'deep', seg: 'chest' });
    sim.tick();
    expect(sim.events.some(e => e.type === 'hit' && e.armored)).toBe(true);
    expect(f.motor.mode).toBe('stand');
    sim.dispose();
  });

  it('фактическая дуга в голову прерывает стойку в тик контакта без мгновенного выбытия', () => {
    const sim = newSim(3);
    const hero = sim.addFighter(heroSpec(), new Vector3(), 0, 0, true);
    run(sim, 0.6);
    const foe = sim.addFighter(spec('swordsman', 2, { right: 'long_sword' }), new Vector3(0, 0, 1.7), Math.PI / 2, 1);
    foe.immobile = true;
    foe.refreshCaps(sim.time);
    run(sim, 0.4);
    attack(hero, 'right');
    let confirmed = false;
    run(sim, 0.6, events => {
      if (!events.some(e => e.type === 'hit' && e.by === hero.id && e.seg === 'head' && e.cut === 'deep')) return;
      expect(foe.motor.mode).toBe('fallen');
      expect(foe.status).toBe('active');
      confirmed = true;
    });
    expect(confirmed).toBe(true);
    sim.dispose();
  });
});

it('одна текстура, только грязные кадры до 10 Гц, стойкость, смена качества и очистка', () => {
  vi.stubGlobal('document', { createElement: () => {
    const canvas = { getContext: () => new Proxy({ canvas }, {
      get: (c, k) => k === 'canvas' ? c.canvas : k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {},
    }) };
    return canvas;
  } });
  try {
    const floor = new BloodFloor(), p = new Vector3();
    const map = floor.plane.material.map!;
    const start = map.version;
    expect((map.image as HTMLCanvasElement).width).toBe(BLOOD.high);
    floor.flush(1);
    expect(map.version).toBe(start);
    floor.splatter(p, new Vector3(1, 0, 0), 1);
    floor.flush(0);
    for (let n = 1; n <= 120; n++) {
      floor.grow(0, 0, BLOOD.poolRadius * n / 120, 1);
      floor.flush(1 / 120);
    }
    expect(map.version).toBe(start + 11);
    floor.flush(32);
    expect(map.version).toBe(start + 12); // один проход высыхания старых следов
    for (let i=0; i<10; i++) floor.flush(3);
    const dry = map.version;
    floor.flush(32);
    expect(map.version).toBe(dry);
    floor.quality('low');
    expect((floor.plane.material.map!.image as HTMLCanvasElement).width).toBe(BLOOD.low);
    expect(floor.plane.visible && floor.wet(p)).toBe(true);
    floor.clear();
    expect(floor.plane.visible || floor.wet(p)).toBe(false);
    floor.dispose();
  } finally { vi.unstubAllGlobals(); }
});
