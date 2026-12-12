import { beforeAll, describe, expect, it } from 'vitest';
import { Box3, Vector3 } from 'three';
import { TwoThumb } from '../src/input/TwoThumb';
import { addDummy, heroSpec, newSim, ready, run } from './helpers';
import { layDown } from '../src/sim/bench/layDown';
import { ARM_CHAIN } from '../src/sim/body/skeleton';
import { BLADE_GROUND_DEPTH, DT, H } from '../src/sim/constants';
import { ITEM_PROFILES } from '../src/sim/items/profiles';
import { buildItemMesh } from '../src/render/itemModels';

beforeAll(ready);

function pad(sensitivity = 1, mirrored = false) {
  const r = new TwoThumb();
  r.rightMode = 'analog';
  r.leftHanded = mirrored;
  r.setViewport(844, 390);
  r.aimRadius = 60 / sensitivity;
  r.down({ id: 2, x: r.fixedAimX, y: r.fixedAimY, t: 0 });
  return r;
}

describe('Меч: обратный ход и малые движения', () => {
  it.each([false, true])('выход за край не съедает возврат, центр остаётся нейтралью, зеркало=%s', mirror => {
    for (const sensitivity of [0.5, 1, 1.8]) for (const axis of ['x', 'y'] as const) {
      const r = pad(sensitivity, mirror), R = r.aimRadius;
      let t = 0;
      const move = (offset: number) => {
        r.move({ id: 2, x: r.fixedAimX + (axis === 'x' ? offset : 0), y: r.fixedAimY + (axis === 'y' ? offset : 0), t: t += 20 });
        return r.aim.mag;
      };
      move(R * 2.5);
      let previous = 1;
      for (const fraction of [2.4, 2, 1.5, 1, 0.5, 0]) {
        const value = move(R * fraction);
        expect(value).toBeLessThan(previous);
        previous = value;
      }
      expect(previous).toBe(0);
      // Новый ход от центра снова использует штатный радиус, без накопленного смещения.
      expect(move(-R)).toBeCloseTo(1);
      expect(axis === 'x' ? r.aim.dx : r.aim.dy).toBe(-1);
      expect([r.aim.cx, r.aim.cy]).toEqual([r.fixedAimX, r.fixedAimY]);
    }
  });

  it.each([-8, 8])('намеренный боковой ход %s px двигает цель, малый шум не становится атакой', px => {
    const sim = newSim(7), h = sim.addFighter(heroSpec(), new Vector3(), 0, 0, true), r = pad();
    h.intent.swordStick = h.intent.aimActive = true;
    h.intent.aimSeq = r.track.seq;
    run(sim, 0.7);
    const yaw = h.arms.to.yaw, before = h.arms.arcsStarted;
    r.move({ id: 2, x: r.fixedAimX + px, y: r.fixedAimY, t: 700 });
    h.intent.aimX = r.aim.dx * r.aim.mag;
    sim.tick();
    expect((h.arms.to.yaw - yaw) * Math.sign(px)).toBeGreaterThan(0.04);
    run(sim, 0.3);
    expect(h.arms.arcsStarted).toBe(before);
    sim.dispose();
  });
});

/** Вся цепочка штатного ввода: CSS px → TwoThumb → Intent → Rapier, без запуска атак напрямую. */
function lowCut(mode: 'hold' | 'up' | 'cancel' | 'retouch', target = true) {
  const sim = newSim(7), h = sim.addFighter(heroSpec(), new Vector3(), 0, 0, true), r = new TwoThumb();
  r.rightMode = 'analog';
  h.intent.swordStick = true;
  run(sim, 1.08);
  if (target) {
    const pos = new Vector3(0, 0, 1.3), d = addDummy(sim, pos);
    layDown(d, 'side', pos, Math.PI / 2, sim.arena.radius);
    d.motor.noGetup = true;
  }
  let tick = 0, x = 0, y = 0;
  const step = () => {
    const a = r.consumeAim(tick * DT * 1000), i = h.intent;
    i.aimActive = a.active; i.aimSeq = a.seq; i.aimSpeed = a.speed / 390;
    i.aimX = a.active ? r.aim.dx * r.aim.mag : 0; i.aimY = a.active ? -r.aim.dy * r.aim.mag : 0;
    i.aimDX = a.dx / 390; i.aimDY = -a.dy / 390; i.aimSpan = a.span;
    sim.tick(); tick++;
  };
  const point = () => ({ id: 2, x: r.fixedAimX + x, y: r.fixedAimY + y, t: tick * DT * 1000 });
  const move = (dy: number) => { y = dy; r.move(point()); step(); };
  r.down(point());
  for (let i = 0; i < 32; i++) step();
  for (let i = 1; i <= 9; i++) move(-54.4 * i / 9);
  for (let i = 0; i < 28; i++) step();
  const before = h.arms.arcsStarted;
  const hits: { tick: number; cut: string | null }[] = [], active: number[] = [];
  let minTip = Infinity, postRetouchCut = false;
  for (let n = 1; n <= 45; n++) {
    if (n <= 6) { y = -54.4 + 108.8 * n / 6; r.move(point()); }
    if (n === 7 && mode !== 'hold') {
      if (mode === 'cancel') r.cancel(2);
      else r.up(point());
    }
    if (n === 8 && mode === 'retouch') { x = 30; y = 0; r.down(point()); }
    step();
    if (h.arms.manualCut) active.push(n);
    if (n >= 8 && mode === 'retouch') postRetouchCut ||= h.arms.manualCut;
    minTip = Math.min(minTip, h.hands[h.caps.weaponHand!]!.tip.y);
    for (const e of sim.events) if (e.type === 'hit' && e.by === h.id && e.source === 'weapon') hits.push({ tick: n, cut: e.cut ?? null });
  }
  const result = { hits, active, arcs: h.arms.arcsStarted - before, minTip, postRetouchCut };
  sim.dispose();
  return result;
}

describe('Доведение после отпускания и контакт с землёй', () => {
  it('короткий рубящий попадает после отпускания и не начинает вторую дугу', () => {
    for (const mode of ['hold', 'up'] as const) {
      const result = lowCut(mode);
      expect(result.hits.some(h => h.tick >= 7 && h.cut === 'deep')).toBe(true);
      expect(result.arcs).toBe(1);
      expect(Math.max(...result.active)).toBeLessThanOrEqual(22);
    }
  });
  it('cancel гасит удар сразу; повторное касание перехватывает доведение без новой атаки', () => {
    const canceled = lowCut('cancel'), retouched = lowCut('retouch');
    expect(canceled.active.every(n => n < 7)).toBe(true);
    expect(canceled.hits.filter(h => h.tick >= 7)).toEqual([]);
    expect(retouched.postRetouchCut).toBe(false);
    expect(retouched.arcs).toBe(1);
  });
  it('клинок в руке проходит ниже видимого пола, но ограничен глубиной 12 см', () => {
    const result = lowCut('hold', false);
    expect(result.minTip).toBeLessThan(-0.02);
    expect(result.minTip).toBeGreaterThan(-BLADE_GROUND_DEPTH - 0.03);
  });
  it('после выпадения меч снова опирается на обычный пол', () => {
    const sim = newSim(7), h = sim.addFighter(heroSpec(), new Vector3(), 0, 0, true);
    h.intent.swordStick = h.intent.aimActive = true; h.intent.aimSeq++;
    run(sim, 0.7); h.intent.aimY = -1; run(sim, 0.7);
    const sword = h.hands[h.caps.weaponHand!]!;
    sim.combat.forceDisarm(h, h.caps.weaponHand!);
    run(sim, 2);
    expect(sword.held).toBe(false);
    expect(sword.tip.y).toBeGreaterThanOrEqual(-0.02);
    expect(sword.colliders.some(c => sim.pw.touchesGround(c))).toBe(true);
    expect(h.pelvisPos().y).toBeGreaterThan(0);
    sim.dispose();
  });
});

describe('Длина и положение кисти', () => {
  it('видимое острие, рабочая поверхность и коллайдер укорочены вместе', () => {
    const p = ITEM_PROFILES.long_sword, reach = 1.05 * H * 0.85;
    expect(p.reach).toBeCloseTo(reach);
    expect(p.activeB.y).toBeCloseTo(reach);
    const blade = p.parts.find(p => p.role === 'active')!;
    expect(blade.b!.y).toBeCloseTo((1.05 * H - 0.03) * 0.85);
    const mesh = buildItemMesh(p, 'low');
    expect(new Box3().setFromObject(mesh.group).max.y).toBeCloseTo(reach, 5);
    mesh.group.traverse(obj => { if ('geometry' in obj) (obj.geometry as { dispose(): void }).dispose(); });
    for (const mat of mesh.bladeMats) mat.dispose();
  });
  it.each(['left', 'right'] as const)('при подъёме кисть продолжает предплечье, рука=%s', side => {
    const sim = newSim(7), h = sim.addFighter(heroSpec('long_sword', side), new Vector3(), 0, 0, true);
    const ids = ARM_CHAIN[h.caps.weaponHand!];
    h.intent.swordStick = true; run(sim, 0.8);
    h.intent.aimActive = true; h.intent.aimSeq++; run(sim, 0.5);
    for (const y of [0.25, 0.5, 0.75, 1]) {
      h.intent.aimY = y; run(sim, 0.5);
      const forearm = new Vector3(0, 1, 0).applyQuaternion(h.rag.seg[ids[1]].cache.rot);
      const hand = new Vector3(0, 1, 0).applyQuaternion(h.rag.seg[ids[2]].cache.rot);
      expect(forearm.angleTo(hand) * 180 / Math.PI).toBeLessThan(25);
    }
    expect(h.motor.fallCount).toBe(0);
    sim.dispose();
  });
});
