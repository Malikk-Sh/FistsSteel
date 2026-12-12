import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { CameraRig } from '../src/render/CameraRig';
import { TwoThumb } from '../src/input/TwoThumb';
import { deviation, passages, replayStroke } from '../scripts/sweep-metrics';
import { addDummy, heroSpec, newSim, ready, run } from './helpers';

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

  it.each(['left', 'right'] as const)('восемь ракурсов, туда и обратно одной рукой на стике, ведущая рука %s', hand => {
    for (let turn = 0; turn < 8; turn++) {
      const sim = newSim(7), yaw = turn * Math.PI / 4;
      const h = sim.addFighter(heroSpec('long_sword', hand), new Vector3(), yaw, 0, true);
      const blade = h.hands[h.caps.weaponHand!]!;
      const rig = new CameraRig(848 / 392);
      rig.update(0, new Vector3(), [new Vector3(Math.sin(yaw), 0, Math.cos(yaw)).multiplyScalar(1.8)], true);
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
        const trace = [rig.project(blade.tip)];
        for (let n = 1; n <= 35; n++) {
          a.aimX = dir * 0.92 * (2 * Math.min(n / 16, 1) - 1);
          sim.tick();
          trace.push(rig.project(blade.tip));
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
      const x = () => (item.tip.x - h.pelvisPos().x) * sign;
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
