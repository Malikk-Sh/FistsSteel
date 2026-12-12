import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { ready, newSim, heroSpec, runEnc } from './helpers';
import { Encounter } from '../src/sim/encounter/Encounter';
import { missionById } from '../src/sim/encounter/missions';
import { DT } from '../src/sim/constants';

beforeAll(async () => {
  await ready();
});

/** Первая дуэль из описания боя: пассивный соперник, чтобы проверять только правило цели. */
function mission(id: number) {
  const sim = newSim(4);
  const m = missionById(id);
  const enc = new Encounter(sim, { hero: heroSpec('long_sword'), waves: m.waves, maxAttackers: m.maxAttackers, seed: 3, objective: m.objective, passiveEnemies: true });
  enc.start();
  return { sim, enc, foe: enc.enemies[0] };
}

/** Тик боя с подмешанным событием выпадения оружия (как его выпускает разбор контактов). */
function tickWithDisarm(enc: Encounter, fighter: number, by: number): void {
  enc.preTick(DT);
  enc.sim.tick();
  enc.sim.events.push({ type: 'disarm', fighter, item: -1, pos: new Vector3(), dir: new Vector3(0, 1, 0), by });
  enc.postTick(DT);
}

describe('Первая дуэль: учебная цель «обезоружить мечника»', () => {
  it('цель задана с начала боя, учебный мечник держит меч слабее', () => {
    const { sim, enc, foe } = mission(1);
    expect(enc.setup.objective).toBe('disarm');
    expect(foe.gripMax).toBeLessThan(100);
    expect(enc.hero.gripMax).toBe(100);
    sim.dispose();
  });

  it('ученик может прицелиться ещё раз, герой восстанавливает хват в обычном темпе', () => {
    const { sim, enc, foe } = mission(1);
    type Drain = (f: unknown, hand: string, amount: number, pos: Vector3, t: number) => void;
    const combat = sim.combat as unknown as { drainGrip: Drain };
    runEnc(enc, 0.8);
    for (const f of [foe, enc.hero]) combat.drainGrip(f, 'R', 25, new Vector3(), sim.time);
    runEnc(enc, 2.7);
    expect(foe.grip.R).toBe(foe.gripMax - 25);
    expect(enc.hero.grip.R).toBe(enc.hero.gripMax);
    expect(enc.outcome).toBeNull();
    runEnc(enc, 0.7);
    expect(foe.grip.R).toBeGreaterThan(foe.gripMax - 25);
    sim.dispose();
  });

  it('мечник выронил меч от действия героя — победа по цели', () => {
    const { sim, enc, foe } = mission(1);
    runEnc(enc, 0.8);
    tickWithDisarm(enc, foe.id, enc.hero.id);
    expect(enc.outcome).toBe('victory');
    expect(enc.objectiveDone).toBe(true);
    expect(enc.decisive).toContain('обезоружен');
    sim.dispose();
  });

  it('стендовое выбивание и выпадение не от героя победы не дают; обычный исход боя остаётся', () => {
    const { sim, enc, foe } = mission(1);
    runEnc(enc, 0.8);
    tickWithDisarm(enc, foe.id, -1);
    expect(enc.outcome).toBeNull();
    sim.combat.forceDisarm(foe, 'R');
    runEnc(enc, 0.5);
    expect(enc.outcome).toBeNull();
    expect(enc.objectiveDone).toBe(false);
    // вывод из боя по-прежнему завершает дуэль победой
    for (const seg of ['upperArmL', 'upperArmR', 'thighL', 'thighR'] as const) sim.combat.forceSever(foe, seg);
    runEnc(enc, 2);
    expect(enc.outcome).toBe('victory');
    expect(enc.objectiveDone).toBe(false);
    sim.dispose();
  });

  it('герой без ввода: атаки мечника не засчитываются герою — победы нет', () => {
    for (const w of ['hammer', 'long_sword'] as const) {
      const sim = newSim(4);
      const m = missionById(1);
      const enc = new Encounter(sim, { hero: heroSpec(w), waves: m.waves, maxAttackers: m.maxAttackers, seed: 3, objective: m.objective });
      enc.start();
      let contacts = 0, credited = 0;
      runEnc(enc, 8, (evs) => {
        for (const e of evs) {
          if ((e.type === 'clash' && e.kind === 'clash') || (e.type === 'hit' && e.by !== enc.hero.id)) contacts++;
          if (e.type === 'disarm' && e.by === enc.hero.id) credited++;
        }
      });
      // С коротким клинком соперник может достать тело вместо оружия стойки.
      expect(contacts).toBeGreaterThan(0);
      expect(credited).toBe(0);
      expect(enc.objectiveDone).toBe(false);
      expect(enc.outcome).not.toBe('victory');
      sim.dispose();
    }
  });

  it('меч выпал вскоре после того, как герой активным ударом ослабил хват, — засчитывается; спустя 2 с — нет', () => {
    type Drain = (f: unknown, hand: string, amount: number, pos: Vector3, t: number, dir?: Vector3, by?: number) => void;
    for (const [wait, credit] of [[0.7, true], [2.2, false]] as const) {
      const { sim, enc, foe } = mission(1);
      runEnc(enc, 0.8);
      const hand = foe.caps.weaponHand!;
      const drain = ((sim.combat as unknown as { drainGrip: Drain }).drainGrip).bind(sim.combat);
      // активный удар героя почти выбил меч
      drain(foe, hand, foe.grip[hand] - 2, new Vector3(), sim.time, undefined, enc.hero.id);
      runEnc(enc, wait);
      // соперник сам ударил в неподвижный клинок: у этой встречи автора нет
      drain(foe, hand, foe.grip[hand] + 1, new Vector3(), sim.time, undefined, -1);
      let by = -2;
      runEnc(enc, 0.1, (evs) => {
        for (const e of evs) if (e.type === 'disarm' && e.fighter === foe.id) by = e.by;
      });
      expect(by).toBe(credit ? enc.hero.id : -1);
      expect(enc.objectiveDone).toBe(credit);
      sim.dispose();
    }
  });

  it('в других боях обезоруженный соперник продолжает бой: ни здоровья, ни скрытого счёта', () => {
    const { sim, enc, foe } = mission(3);
    expect(enc.setup.objective).toBeUndefined();
    runEnc(enc, 0.8);
    tickWithDisarm(enc, foe.id, enc.hero.id);
    sim.combat.forceDisarm(foe, 'R');
    runEnc(enc, 2);
    expect(enc.outcome).toBeNull();
    expect(foe.status).toBe('active');
    sim.dispose();
  });
});
