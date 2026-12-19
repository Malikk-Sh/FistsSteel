import { beforeAll, expect, it } from 'vitest';
import { Texture, Vector3 } from 'three';
import { FighterView } from '../src/render/FighterView';
import { JOINTS, JointAngles } from '../src/sim/body/JointLimits';
import { DT } from '../src/sim/constants';
import { heroSpec, newSim, ready, spec } from './helpers';

beforeAll(ready);

it.each(['right', 'left'] as const)('free wrist stays within its local cone during a fall (%s)', (side) => {
  const sim = newSim();
  const hero = sim.addFighter(heroSpec('long_sword', side), new Vector3(), Math.PI / 2, 0, true);
  const view = new FighterView(hero, new Texture());
  try {
    const wrist = side === 'right' ? 'handL' : 'handR';
    const fore = side === 'right' ? 'foreArmL' : 'foreArmR';
    const main = side === 'right' ? 'handR' : 'handL';
    const arm = view.segs.get(fore)!.group;
    const hand = view.segs.get(wrist)!.group;
    const measure = new JointAngles();
    hero.motor.noGetup = true;
    hero.motor.setMode('fallen');
    hero.rag.seg.chest.cache.body.applyImpulse({ x: 42, y: 0, z: 0 }, true);
    let reach = 0;
    for (let i = 0; i < 80; i++) {
      sim.tick();
      const p = hero.rag.seg[wrist].cache.pos.clone();
      view.sync(1, DT);
      expect(hero.rag.seg[wrist].cache.pos.equals(p)).toBe(true);
      expect(view.segs.get(main)!.group.position.distanceTo(hero.rag.seg[main].cache.pos)).toBeLessThan(1e-6);
      if (hand.position.distanceTo(p) > 1e-5) {
        expect(measure.measure(JOINTS[wrist], arm.quaternion, hand.quaternion).excess).toBeLessThan(1e-5);
        const w = hero.rag.seg[wrist];
        const pin = w.anchorParent.clone().applyQuaternion(arm.quaternion).add(arm.position);
        expect(
          w.anchorSelf.clone().applyQuaternion(hand.quaternion).add(hand.position).distanceTo(pin),
        ).toBeLessThan(1e-6);
      }
      reach = Math.max(reach, p.y - hand.position.y);
    }
    expect(reach).toBeGreaterThan(0.01);
  } finally {
    view.dispose();
    sim.dispose();
  }
});

it('guards a wound with a free palm and releases a disabled chain', () => {
  const sim = newSim();
  const f = sim.addFighter(heroSpec(null), new Vector3(), 0, 0, true);
  const view = new FighterView(f, new Texture());
  try {
    const h = view.segs.get('handL')!.group;
    view.flash('chest');
    for (let n = 0; n < 8; n++) {
      sim.tick();
      view.sync(1, DT);
    }
    expect(h.position.distanceTo(f.rag.seg.handL.cache.pos)).toBeGreaterThan(0.005);
    sim.combat.forceSever(f, 'foreArmL');
    sim.tick();
    view.sync(1, DT);
    expect(h.position.distanceTo(f.rag.seg.handL.cache.pos)).toBeLessThan(1e-6);
  } finally {
    view.dispose();
    sim.dispose();
  }
});

it('does not pull a shield or sword into the guard pose', () => {
  const sim = newSim();
  const f = sim.addFighter(
    spec('shieldbearer', 1, { right: 'long_sword', left: 'round_shield' }),
    new Vector3(),
    0,
    1,
  );
  const view = new FighterView(f, new Texture());
  try {
    view.flash('chest');
    for (let n = 0; n < 12; n++) {
      sim.tick();
      view.sync(1, DT);
    }
    for (const id of ['handL', 'handR'] as const)
      expect(view.segs.get(id)!.group.position.distanceTo(f.rag.seg[id].cache.pos)).toBeLessThan(1e-6);
  } finally {
    view.dispose();
    sim.dispose();
  }
});

it('drops the grip target immediately when disarmed, including during a quick reversal', () => {
  const sim = newSim(7);
  const f = sim.addFighter(heroSpec('long_sword', 'right'), new Vector3(), 0, 0, true);
  const view = new FighterView(f, new Texture());
  try {
    f.intent.swordStick = f.intent.aimActive = true;
    f.intent.aimSeq++;
    for (let n = 0; n < 72; n++) {
      f.intent.aimX = n < 69 ? 0.9 : -0.9;
      sim.tick();
      view.sync(1, DT);
    }
    expect(f.arms.supportHand()).toBe('L');
    sim.combat.forceDisarm(f, 'R');
    expect(f.arms.supportHand()).toBeNull();
    for (let n = 0; n < 12; n++) {
      sim.tick();
      view.sync(1, DT);
      for (const id of ['handL', 'handR'] as const) {
        const palm = view.segs.get(id)!.group;
        expect(palm.position.distanceTo(f.rag.seg[id].cache.pos)).toBeLessThan(1e-6);
        if (n === 11) expect(palm.quaternion.angleTo(f.rag.seg[id].cache.rot)).toBeLessThan(0.002);
      }
    }
  } finally {
    view.dispose();
    sim.dispose();
  }
});

it('does not use a partially detached forearm to cover a wound', () => {
  const sim = newSim();
  const f = sim.addFighter(heroSpec(null), new Vector3(), 0, 0, true);
  const view = new FighterView(f, new Texture());
  try {
    sim.partialCuts = true;
    sim.queueBench(f, { kind: 'partial', seg: 'foreArmL', anatomy: true });
    view.flash('chest');
    for (let n = 0; n < 8; n++) {
      sim.tick();
      view.sync(1, DT);
      expect(f.partial?.seg).toBe('foreArmL');
      const palm = view.segs.get('handL')!.group;
      expect(palm.position.distanceTo(f.rag.seg.handL.cache.pos)).toBeLessThan(1e-6);
    }
  } finally {
    view.dispose();
    sim.dispose();
  }
});
