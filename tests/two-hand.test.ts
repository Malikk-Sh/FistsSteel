import { beforeAll, describe, expect, it } from 'vitest';
import { Texture, Vector3 } from 'three';
import { FighterView } from '../src/render/FighterView';
import { ARM_CHAIN, otherSide } from '../src/sim/body/skeleton';
import { DT } from '../src/sim/constants';
import { addDummy, attack, heroSpec, newSim, ready, run, spec } from './helpers';
import { layDown } from '../src/sim/bench/layDown';

beforeAll(ready);

describe('Двуручный хват', () => {
  it.each(['left', 'right'] as const)('при подъёме локти ниже ладоней, кисти на одной рукояти, ведущая рука %s', side => {
    const sim = newSim(7);
    const hero = sim.addFighter(heroSpec('long_sword', side), new Vector3(), 0, 0, true);
    const view = new FighterView(hero, new Texture());
    const main = hero.caps.weaponHand!, rear = otherSide(main);
    const sword = hero.hands[main]!;
    hero.intent.swordStick = true;
    run(sim, 0.8);
    hero.intent.aimActive = true;
    hero.intent.aimSeq++;
    run(sim, 0.5);
    expect(hero.arms.supportHand()).toBe(rear);
    expect(hero.hands[rear]).toBeNull();
    expect(hero.caps.freeHand).toBeNull();
    expect(sim.items.length).toBe(1);
    view.sync(1, 0.2);
    let gap = 0;
    const frame = () => {
      view.sync(0.5, DT);
      const c = sword.cache;
      const socket = new Vector3(0, sword.profile.supportGripY!, 0)
        .applyQuaternion(c.prevRot.clone().slerp(c.rot, 0.5)).add(c.prevPos.clone().lerp(c.pos, 0.5));
      const hand = view.segs.get(ARM_CHAIN[rear][2])!.group.position;
      gap = Math.max(gap, hand.distanceTo(socket));
    };
    for (let n = 1; n <= 10; n++) {
      hero.intent.aimY = n / 10;
      sim.tick();
      frame();
    }
    run(sim, 0.6, frame);
    for (const h of [main, rear]) {
      const [, lower, palm] = ARM_CHAIN[h];
      const elbow = hero.rag.jointWorld(lower, new Vector3());
      expect(elbow.y).toBeLessThan(hero.rag.seg[palm].cache.pos.y);
    }
    for (const x of [1, -1, 1]) {
      hero.intent.aimY = 0;
      hero.intent.aimX = x;
      run(sim, 0.45, frame);
    }
    expect(gap).toBeLessThan(0.045);
    expect(hero.motor.fallCount).toBe(0);
    view.dispose();
    sim.dispose();
  });

  it.each(['long_sword', 'short_sword'] as const)('противник ведёт %s двумя руками, после потери второй продолжает одной', kind => {
    const sim = newSim(3);
    const foe = sim.addFighter(spec('swordsman', 1, { right: kind }), new Vector3(), 0, 1);
    run(sim, 1);
    const sword = foe.hands.R!;
    expect(foe.arms.supportHand()).toBe('L');
    const socket = sword.cache.localToWorld(new Vector3(0, sword.profile.supportGripY!, 0));
    expect(foe.rag.seg.handL.cache.pos.distanceTo(socket)).toBeLessThan(0.08);
    sim.combat.forceSever(foe, 'foreArmL');
    expect(foe.arms.supportHand()).toBeNull();
    expect(foe.hands.R).toBe(sword);
    const arcs = foe.arms.arcsStarted;
    attack(foe);
    run(sim, 1);
    expect(foe.arms.arcsStarted).toBeGreaterThan(arcs);
    sim.dispose();
  });

  it('щит занимает вторую кисть, при потере щита она обхватывает меч, выбивание освобождает обе', () => {
    const sim = newSim();
    const f = sim.addFighter(spec('shieldbearer', 1, { right: 'long_sword', left: 'round_shield' }), new Vector3(), 0, 1);
    run(sim, 1);
    expect(f.arms.supportHand()).toBeNull();
    sim.combat.forceDisarm(f, 'L');
    run(sim, 0.4);
    expect(f.arms.supportHand()).toBe('L');
    const sword = f.hands.R!;
    sim.combat.forceDisarm(f, 'R');
    expect(sword.held).toBe(false);
    expect(f.arms.supportHand()).toBeNull();
    expect(f.caps.fistHands).toHaveLength(2);
    sim.completePickup(f, sword, 'L');
    expect(f.arms.supportHand()).toBeNull();
    run(sim, 0.8);
    expect(f.arms.supportHand()).toBe('R');
    expect(sword.activeArc).toBe(false);
    sim.dispose();
  });

  it('при падении и ползании освобождается опорная ладонь, молот остаётся отдельным профилем', () => {
    const sim = newSim();
    const f = sim.addFighter(heroSpec(), new Vector3(), 0, 0, true);
    run(sim, 0.8);
    layDown(f, 'back', new Vector3(), 0, sim.arena.radius);
    expect(f.arms.supportHand()).toBeNull();
    sim.combat.forceSever(f, 'thighR');
    sim.combat.forceSever(f, 'thighL');
    run(sim, 1.2);
    expect(f.caps.move).toBe('crawl');
    expect(f.crawlArmSide()).toBe('L');
    expect(f.arms.supportHand()).toBeNull();
    const heavy = sim.addFighter(heroSpec('hammer'), new Vector3(3, 0, 0), 0, 1);
    expect(heavy.arms.supportHand()).toBeNull();
    sim.dispose();
  });
});

describe('Сторона взмаха относительно плеч', () => {
  it('при восьми разворотах в обе стороны идёт физическое острие', () => {
    for (let turn = 0; turn < 8; turn++) {
      const sim = newSim(7);
      const hero = sim.addFighter(heroSpec(), new Vector3(), turn * Math.PI / 4, 0, true);
      const input = hero.intent;
      input.swordStick = true;
      run(sim, 0.8);
      input.aimActive = true;
      input.aimSeq++;
      run(sim, 0.45);
      const yaw = turn * Math.PI / 4;
      const right = new Vector3(-Math.cos(yaw), 0, Math.sin(yaw));
      const tip = () => hero.hands.R!.tip.clone().sub(hero.pelvisPos()).dot(right);
      for (const x of [1, -1, 0, -1, 1]) {
        const start = tip(), old = input.aimX;
        for (let n = 1; n <= 7; n++) {
          input.aimX = old + (x - old) * n / 7;
          sim.tick();
        }
        run(sim, 0.3);
        if (x) expect((tip() - start) * x, 'поворот ' + turn + ', ход ' + x).toBeGreaterThan(0.08);
      }
      sim.dispose();
    }
  });

  it('после разворота без отрыва пальца новый боковой ход остаётся у того же плеча', () => {
    const sim = newSim();
    const hero = sim.addFighter(heroSpec(), new Vector3(), 0, 0, true);
    const input = hero.intent;
    input.swordStick = input.aimActive = true;
    input.aimSeq++;
    run(sim, 0.8);
    input.aimX = 0.4;
    run(sim, 0.45);
    input.aimRX = -1;
    run(sim, 0.5);
    const x = () => hero.hands.R!.tip.x - hero.pelvisPos().x;
    const first = x();
    expect(first).toBeLessThan(-0.1);
    input.aimX = 0.85;
    run(sim, 0.5);
    expect(x()).toBeLessThan(first - 0.15);
    sim.dispose();
  });
});

it('акцент по корпусу срабатывает на физическом контакте один раз за дугу', () => {
  const sim = newSim(7);
  const hero = sim.addFighter(heroSpec(), new Vector3(), 0, 0, true);
  const input = hero.intent;
  input.swordStick = true;
  run(sim, 1.08);
  const pos = new Vector3(0, 0, 1.3);
  const target = addDummy(sim, pos);
  layDown(target, 'side', pos, Math.PI / 2, sim.arena.radius);
  target.motor.noGetup = true;
  input.aimActive = true;
  input.aimSeq++;
  run(sim, 0.53);
  for (let n = 1; n <= 9; n++) {
    input.aimY = n * 0.9 / 9;
    sim.tick();
  }
  run(sim, 0.47);
  let count = 0;
  for (let n = 1; n <= 40; n++) {
    if (n <= 6) input.aimY = 0.9 - 1.8 * n / 6;
    sim.combat.hitstopRequest = 0;
    sim.tick();
    for (const event of sim.events) {
      if (event.type !== 'hit' || !event.torsoImpact) continue;
      expect(event.fighter).toBe(target.id);
      expect(event.cut).toBe('deep');
      expect(['chest', 'lumbar', 'pelvis']).toContain(event.seg);
      expect(sim.combat.hitstopRequest).toBeGreaterThan(0.035);
      expect(sim.combat.hitstopRequest).toBeLessThanOrEqual(0.055);
      count++;
    }
  }
  expect(count).toBe(1);
  sim.dispose();
});
