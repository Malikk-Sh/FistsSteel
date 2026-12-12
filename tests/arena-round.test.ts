import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { ArenaRound } from '../src/sim/encounter/ArenaRound';
import { Encounter } from '../src/sim/encounter/Encounter';
import { missionById } from '../src/sim/encounter/missions';
import { DT } from '../src/sim/constants';
import type { SimEvent } from '../src/sim/Simulation';
import { heroSpec, newSim, ready } from './helpers';
import { validateSave } from '../src/save/Save';

const vec = new Vector3();
function hit(by: number, fighter: number, attackKey: string): Extract<SimEvent, { type: 'hit' }> {
  return { type: 'hit', by, fighter, attackKey, seg: 'chest', dmg: 'cut', cut: 'deep', source: 'weapon',
    pos: vec, dir: vec, normal: vec, pass: vec, at: 0, intensity: 1, armored: false, material: 'cloth', heavy: true };
}
const opponents = [{ id: 2 }, { id: 3 }];

beforeAll(ready);
describe('Судейство в кампании', () => {
  it('один балл за взмах, даже если он коснулся нескольких частей тела или двух врагов', () => {
    const round = new ArenaRound(2);
    round.tick(DT, [hit(1, 2, 'a'), hit(1, 3, 'a'), hit(2, 3, 'b')], 1, opponents);
    round.tick(DT, [{ ...hit(1, 2, 'a'), seg: 'upperArmR' }], 1, opponents);
    expect([round.hero, round.opponents]).toEqual([1, 0]);
    expect(round.tick(2, [], 1, opponents)).toBe('win');
  });
  it('слабый след, броня, обычный блок и пассивный контакт не дают баллов, точный отбив даёт', () => {
    const round = new ArenaRound(2);
    const block: SimEvent = { type: 'clash', intensity: 1, attacker: 1, defender: 2, pos: vec, dir: vec,
      parry: false, material: 'shield', kind: 'block', heavy: false };
    round.tick(DT, [{ ...hit(1, 3, 'a'), cut: 'mark' }, { ...hit(1, 2, 'b'), armored: true },
      { ...hit(1, 2, 'c'), attackKey: undefined }, block], 1, opponents);
    expect([round.hero, round.opponents]).toEqual([0, 0]);
    expect(round.tick(2, [{ ...block, parry: true, kind: 'parry' }], 1, opponents)).toBe('loss');
  });
  it('обмен на последнем тике разрешается целиком, при равенстве есть ещё три секунды', () => {
    const round = new ArenaRound(18);
    expect(round.tick(18, [hit(1, 2, 'a'), hit(3, 1, 'b')], 1, opponents)).toBeNull();
    expect(round.remaining).toBe(3);
    expect(round.overtime).toBe(true);
    expect(round.tick(1, [hit(2, 1, 'c')], 1, opponents)).toBe('loss');
    const quiet = new ArenaRound(24);
    expect(quiet.tick(26.9, [], 1, opponents)).toBeNull();
    expect(quiet.tick(0.1, [], 1, opponents)).toBe('draw');
  });
  it('победа в волне сохраняет бойца и его состояние, обнуляет счёт, даёт новых противников', () => {
    const sim = newSim();
    const enc = Encounter.fromMission(sim, missionById(4), heroSpec());
    enc.start();
    const h = enc.hero, e = enc.enemies[0];
    h.grip.R = 19;
    sim.events.push(hit(h.id, e.id, 'a'));
    enc.postTick(18);
    expect(enc.hero).toBe(h);
    expect(h.grip.R).toBe(19);
    expect(enc.waveIndex).toBe(1);
    expect(enc.enemies).toHaveLength(2);
    expect(sim.fighterById(e.id)).toBeUndefined();
    expect(enc.round?.hero).toBe(0);
    sim.events.length = 0;
    sim.events.push(hit(enc.enemies[1].id, h.id, 'b'));
    enc.postTick(18);
    expect(enc.outcome).toBe('defeat');
    expect(h.status).toBe('active');
    sim.dispose();
  });
  it('обезоруживание в первом бою, тренировка и режим до выбывания обходятся без таймера', () => {
    const sim = newSim();
    expect(validateSave({ version: 1, settings: { timedRounds: false } }).settings.timedRounds).toBe(false);
    expect(validateSave({ version: 1 }).settings.timedRounds).toBe(true);
    for (const id of [1, 2, 4]) {
      const enc = Encounter.fromMission(sim, missionById(id), heroSpec(), 1, id !== 2);
      if (id === 4) enc.setup.practice = true;
      enc.start();
      enc.postTick(300);
      expect(enc.round).toBeNull();
      expect(enc.outcome).toBeNull();
      for (const f of [...sim.fighters]) sim.removeFighter(f);
    }
    sim.dispose();
  });
});
