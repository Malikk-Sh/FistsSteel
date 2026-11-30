import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { ready, newSim, heroSpec, spec, run, runEnc } from './helpers';
import { layDown, LayPose } from '../src/sim/bench/layDown';
import { Encounter } from '../src/sim/encounter/Encounter';
import type { Fighter } from '../src/sim/fighter/Fighter';
import type { Simulation } from '../src/sim/Simulation';

beforeAll(async () => {
  await ready();
});

/** Подъём из фиксированной позы: время стойки, контакт стоп при входе в стойку, повторные падения. */
function riseFrom(pose: LayPose, at: Vector3, yaw: number, weapon: 'long_sword' | 'hammer' | null, oneLeg = false) {
  const sim = newSim(1);
  const f = sim.addFighter(heroSpec(weapon), new Vector3(), 0, 0, true);
  run(sim, 0.5);
  if (oneLeg) {
    sim.combat.forceSever(f, 'thighL');
    run(sim, 0.5);
  }
  layDown(f, pose, at, yaw, sim.arena.radius);
  let mode = f.motor.mode;
  let standAt = -1;
  let feetAtStand = 0;
  let refall = false;
  const t0 = sim.time;
  run(sim, 11, () => {
    const m = f.motor.mode;
    if (m !== mode) {
      if (m === 'stand') {
        standAt = sim.time - t0;
        feetAtStand = (['footL', 'footR'] as const).filter((id) => f.rag.seg[id].attached && sim.pw.touchesGround(f.rag.seg[id].collider)).length;
      }
      if (m === 'fallen' && mode === 'stand') refall = true;
      mode = m;
    }
  });
  const end = f.motor.mode;
  sim.dispose();
  return { standAt, feetAtStand, refall, end };
}

describe('Подъём: опора по контакту стоп, без повторных падений', () => {
  for (const pose of ['back', 'belly', 'side'] as LayPose[]) {
    it(`${pose}: стойка наступает с подтверждённой опорой и держится`, () => {
      const r = riseFrom(pose, new Vector3(), 0, 'long_sword');
      expect(r.standAt).toBeGreaterThan(0);
      expect(r.feetAtStand).toBeGreaterThanOrEqual(1);
      expect(r.refall).toBe(false);
      expect(r.end).toBe('stand');
    });
  }

  it('у бортика на животе с мечом: поза вне стены, подъём без застревания', () => {
    const r = riseFrom('belly', new Vector3(5.4, 0, 0.3), Math.PI / 2, 'long_sword');
    expect(r.standAt).toBeGreaterThan(0);
    expect(r.refall).toBe(false);
    expect(r.end).toBe('stand');
  });

  it('на одной ноге: баланс над единственной стопой', () => {
    const r = riseFrom('back', new Vector3(), 0, 'long_sword', true);
    expect(r.standAt).toBeGreaterThan(0);
    expect(r.feetAtStand).toBe(1);
    expect(r.refall).toBe(false);
    expect(r.end).toBe('stand');
  });
});

describe('После исхода: никто не встаёт под экраном результата и не атакует', () => {
  it('упавший победитель остаётся лежать, проигравший не тянется в стойку, боевых дуг нет', () => {
    const sim: Simulation = newSim(3);
    const enc = new Encounter(sim, { hero: heroSpec('long_sword'), waves: [{ enemies: [spec('swordsman', 0, { right: 'long_sword' })] }], maxAttackers: 1, seed: 3, passiveEnemies: true });
    enc.start();
    runEnc(enc, 0.8);
    const hero = enc.hero;
    const foe: Fighter = enc.enemies[0];
    // раненый победитель на полу к моменту исхода
    layDown(hero, 'back', hero.pelvisPos().clone().setY(0), 0, sim.arena.radius);
    runEnc(enc, 0.3);
    for (const seg of ['upperArmL', 'upperArmR', 'thighL', 'thighR'] as const) sim.combat.forceSever(foe, seg);
    runEnc(enc, 0.2);
    expect(enc.outcome).toBe('victory');
    const arcs = [hero.arms.arcsStarted, foe.arms.arcsStarted];
    const modes = new Set<string>();
    let hits = 0;
    runEnc(enc, 4, (evs) => {
      modes.add(hero.motor.mode);
      for (const e of evs) if (e.type === 'hit') hits++;
    });
    expect(modes.has('getup')).toBe(false);
    expect(modes.has('stand')).toBe(false);
    expect([hero.arms.arcsStarted, foe.arms.arcsStarted]).toEqual(arcs);
    expect(hits).toBe(0);
    sim.dispose();
  });
});
