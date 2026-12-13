import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { fighterBit, G_WALL, heldBit } from '../src/sim/constants';
import { CameraRig } from '../src/render/CameraRig';
import { TwoThumb } from '../src/input/TwoThumb';
import { deviation, passages, replayStroke } from '../scripts/sweep-metrics';
import { addDummy, heroSpec, newSim, ready, run, setMove } from './helpers';

beforeAll(ready);

describe('Боковая проводка через центр', () => {
  it.each([30, 60] as const)('положение стика с видео, %i отсчётов в секунду', hz => {
    const rows = replayStroke(hz);
    for (const [i, [start, end]] of passages.entries()) {
      const m = deviation(rows, start, end);
      expect(m.dx * (i === 1 ? 1 : -1)).toBeGreaterThan(200);
      expect(m.deviationPct).toBeLessThan(9);
      expect(m.active).toBeGreaterThan(5);
      expect(m.maxY).toBeLessThan(1.9);
      expect(m.minY).toBeGreaterThan(0.9);
    }
  });

  it.each(['left', 'right'] as const)('восемь курсов, туда и обратно одной рукой на стике, ведущая рука %s', hand => {
    for (let turn = 0; turn < 8; turn++) {
      const sim = newSim(7), yaw = turn * Math.PI / 4;
      const h = sim.addFighter(heroSpec('long_sword', hand), new Vector3(), yaw, 0, true);
      const blade = h.hands[h.caps.weaponHand!]!;
      const rig = new CameraRig(848 / 392);
      // Измеряем форму с одного ракурса за плечом при любом курсе героя.
      rig.update(0, new Vector3(), [new Vector3(0, 0, -1.8)], true);
      const project = () => rig.project(blade.tip.clone().applyAxisAngle(new Vector3(0, 1, 0), Math.PI - yaw));
      const a = h.intent;
      a.swordStick = true;
      run(sim, 1.05);
      a.aimActive = true;
      a.aimSeq++;
      a.aimX = -0.92;
      run(sim, 0.48);
      expect(h.arms.arcsStarted).toBe(0);
      for (const dir of [1, -1]) {
        const before = h.arms.arcsStarted;
        const trace = [project()];
        for (let n = 1; n <= 35; n++) {
          a.aimX = dir * 0.92 * (2 * Math.min(n / 16, 1) - 1);
          sim.tick();
          trace.push(project());
          expect(h.arms.isAttacking()).toBe(blade.activeArc);
        }
        expect(h.arms.swingsStarted).toBe(before + 1);
        const label = 'поворот ' + turn + ', ход ' + dir;
        const last = trace[trace.length - 1], first = trace[0];
        const width = (last.x - first.x) * dir * 848;
        expect(width, label).toBeGreaterThan(210);
        const err = trace.map(p => Math.abs(p.y - first.y - (p.x - first.x) * (last.y - first.y) / (last.x - first.x)));
        expect(Math.max(...err) * 392 / width, label).toBeLessThan(0.15);
        expect(h.arms.arcsStarted, label).toBe(before + 1);
      }
      sim.dispose();
    }
  });

  it('резкий реверс не уводит остриё далеко в прежнюю сторону', () => {
    const drifts: number[] = [];
    for (let turn = 0; turn < 8; turn++) for (const sign of [-1, 1]) {
      const sim = newSim(7);
      const h = sim.addFighter(heroSpec(), new Vector3(), turn * Math.PI / 4, 0, true);
      const a = h.intent, item = h.hands.R!;
      const yaw = turn * Math.PI / 4;
      const right = new Vector3(-Math.cos(yaw), 0, Math.sin(yaw));
      const x = () => item.tip.clone().sub(h.pelvisPos()).dot(right) * sign;
      a.swordStick = true;
      run(sim, 0.8);
      a.aimActive = true;
      a.aimSeq++;
      a.aimX = sign * 0.9;
      run(sim, 0.5);
      for (let i = 1; i <= 16; i++) {
        a.aimX = sign * 0.9 * (1 - 2 * i / 16);
        sim.tick();
      }
      const start = x();
      let drift = 0;
      for (let i = 1; i <= 34; i++) {
        a.aimX = sign * 0.9 * (2 * Math.min(i / 16, 1) - 1);
        sim.tick();
        drift = Math.max(drift, start - x());
      }
      drifts.push(drift);
      expect(x()).toBeGreaterThan(start + 0.08);
      expect(h.arms.arcsStarted).toBe(2);
      sim.dispose();
    }
    drifts.sort((a, b) => a - b);
    expect((drifts[7] + drifts[8]) / 2).toBeLessThan(0.18);
  });

  it('пауза в центре сохраняет высоту, явный подъём возвращает верхнюю стойку', () => {
    const sim = newSim(7);
    const hero = sim.addFighter(heroSpec(), new Vector3(), Math.PI, 0, true);
    const a = hero.intent, blade = hero.hands.R!;
    a.swordStick = true;
    run(sim, 1);
    a.aimActive = true;
    a.aimSeq++;
    a.aimX = -0.75;
    run(sim, 0.5);
    for (let n = 1; n <= 8; n++) { a.aimX = -0.75 * (1 - n / 8); sim.tick(); }
    run(sim, 0.5);
    const count = hero.arms.arcsStarted;
    run(sim, 0.5);
    expect(blade.tip.y).toBeLessThan(1.6);
    expect(blade.tip.y).toBeGreaterThan(1.0);
    expect(hero.arms.arcsStarted).toBe(count);
    for (let n = 1; n <= 12; n++) { a.aimY = n / 12; sim.tick(); }
    run(sim, 0.4);
    expect(blade.tip.y).toBeGreaterThan(2.4);
    sim.dispose();
  });

  it.each([1.45, 3.1])('касание с обеих сторон при настоящей дистанции %s м', d => {
    for (const dir of [1, -1]) {
      const sim = newSim(7);
      const hero = sim.addFighter(heroSpec(), new Vector3(), Math.PI, 0, true);
      const a = hero.intent;
      a.swordStick = true;
      run(sim, 1);
      a.aimActive = true;
      a.aimSeq++;
      a.aimX = -0.87 * dir;
      run(sim, 0.5);
      addDummy(sim, new Vector3(0, 0, -d), 0);
      let hit = false;
      for (let n = 1; n <= 30; n++) {
        a.aimX = 0.87 * dir * (2 * Math.min(n / 13, 1) - 1);
        sim.tick();
        if (sim.events.some(e => e.type === 'hit' && e.by === hero.id && e.attackKey)) hit = true;
      }
      expect(hit).toBe(d < 2);
      sim.dispose();
    }
  });

  it('после выхода за круг второй ход восстанавливает размах даже в 10 px от центра', () => {
    const p = new TwoThumb();
    p.rightMode = 'analog';
    p.down({ id: 2, t: 0, x: p.fixedAimX, y: p.fixedAimY });
    let t = 0;
    for (const x of [140, 90, 50, 20, -8, -30, -60]) {
      p.move({ id: 2, x: p.fixedAimX + x, y: p.fixedAimY + 10, t: t += 16 });
    }
    expect(p.aim.dx * p.aim.mag).toBeLessThan(-0.96);
  });
});

describe('Проводка относительно плеч', () => {
  it.each([-1, 1])('на ходу пересекает цель, даже если отпустить стик в конце хода %i', sign => {
    const sim = newSim(7);
    const hero = sim.addFighter(heroSpec(), new Vector3(), 0, 0, true);
    const a = hero.intent, blade = hero.hands.R!;
    const edge = blade.colliders[blade.profile.parts.findIndex(p => p.role === 'active')];
    const base = edge.collisionGroups();
    a.swordStick = true;
    run(sim, 1);
    a.aimActive = true;
    a.aimSeq++;
    a.aimX = -0.94 * sign;
    run(sim, 0.5);
    const foe = addDummy(sim, new Vector3(0, 0, 1.46));
    setMove(hero, 0, 1, 0.42);
    let hit = false, passed = false, continued = false;
    for (let n = 1; n <= 34; n++) {
      if (n <= 14) a.aimX = sign * 0.94 * (n / 7 - 1);
      else a.aimActive = false;
      // После прохода через цель меняем курс левым, пока ещё работает доведение.
      if (n === 20) setMove(hero, -1, 0, 0.42);
      a.aimRX = Math.cos(n * 0.31);
      a.aimRZ = Math.sin(n * 0.31);
      sim.tick();
      if (n <= 15) expect(hero.focus).toBe(foe);
      hit ||= sim.events.some(e => e.type === 'hit' && e.fighter === foe.id && !!e.attackKey);
      const mask = edge.collisionGroups();
      expect(mask & (heldBit(foe.slot) | G_WALL)).toBe(heldBit(foe.slot) | G_WALL);
      if (!(mask & fighterBit(foe.slot))) {
        expect(hit).toBe(true);
        continued = true;
      }
      const axis = blade.tip.clone().sub(blade.cache.pos);
      if (hit && n < 24) passed ||= -sign * axis.x > Math.abs(axis.z);
    }
    expect(continued && passed).toBe(true);
    expect(hero.arms.arcsStarted).toBe(1);
    expect(edge.collisionGroups()).toBe(base);
    expect(hero.intent.dir.x).toBe(-1);
    expect(hero.motor.heading).toBeGreaterThan(-0.7);
    sim.dispose();
  });

  it('герой следует за целью при неподвижных стиках, камера не меняет плечо и не запускает дугу', () => {
    const sim = newSim(7);
    const h = sim.addFighter(heroSpec(), new Vector3(), 0, 0, true);
    const a = h.intent;
    a.swordStick = true;
    run(sim, 0.8);
    a.aimActive = true;
    a.aimX = 0.9;
    a.aimSeq++;
    run(sim, 0.5);
    for (const side of [-1, 1, -1]) {
      const foe = addDummy(sim, new Vector3(side * 1.7, 0, -1.3));
      a.aimCam = true;
      a.aimCX = side * 5;
      a.aimRX = side;
      setMove(h, 0, 0, 0);
      run(sim, 0.36);
      const dir = foe.pelvisPos().clone().sub(h.pelvisPos()), yaw = h.motor.heading;
      const tip = h.hands.R!.tip.clone().sub(h.pelvisPos());
      expect(Math.cos(yaw - Math.atan2(dir.x, dir.z))).toBeGreaterThan(0.99);
      expect(tip.z * Math.sin(yaw) - tip.x * Math.cos(yaw)).toBeGreaterThan(0.75);
      expect(h.arms.arcsStarted).toBe(0);
      sim.removeFighter(foe);
    }
    sim.dispose();
  });

  it('броня сохраняет контакт, при смене дуги и потере предмета маска восстанавливается', () => {
    const sim = newSim();
    const hero = sim.addFighter(heroSpec(), new Vector3(), 0, 0, true);
    const foe = addDummy(sim, new Vector3(0, 0, 2), Math.PI, { armor: [{ segment: 'chest', item: 'chest_plate' }] });
    const blade = hero.hands.R!;
    const edge = blade.colliders[blade.profile.parts.findIndex(p => p.role === 'active')];
    const base = edge.collisionGroups();
    blade.activeArc = true;
    blade.arcId = 1;
    blade.followThrough(foe.slot, 0);
    const filter = edge.collisionGroups() & 0xffff;
    expect(filter & (foe.rag.seg.chest.collider.collisionGroups() >>> 16)).not.toBe(0);
    expect(filter & (foe.rag.seg.lumbar.collider.collisionGroups() >>> 16)).toBe(0);
    blade.arcId++;
    blade.checkFollowThrough(0.01);
    expect(edge.collisionGroups()).toBe(base);
    blade.followThrough(foe.slot, 0.02);
    hero.releaseItem('R', 0.03);
    expect(edge.collisionGroups() & fighterBit(foe.slot)).toBeTruthy();
    sim.dispose();
  });
});
