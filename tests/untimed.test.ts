import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { Encounter } from '../src/sim/encounter/Encounter';
import { missionById } from '../src/sim/encounter/missions';
import type { SimEvent } from '../src/sim/Simulation';
import { heroSpec, newSim, ready } from './helpers';
import { validateSave } from '../src/save/Save';

const vec = new Vector3();
function hit(by: number, fighter: number, attackKey: string): Extract<SimEvent, { type: 'hit' }> {
  return { type: 'hit', by, fighter, attackKey, seg: 'chest', dmg: 'cut', cut: 'deep', source: 'weapon',
    pos: vec, dir: vec, normal: vec, pass: vec, at: 0, intensity: 1, armored: false, material: 'cloth', heavy: true };
}

beforeAll(ready);

describe('Кампания без отсчёта', () => {
  it.each([1, 2, 4, 12])('бой %i не решают ни часы, ни попадания по очкам', id => {
    const sim = newSim();
    const enc = Encounter.fromMission(sim, missionById(id), heroSpec());
    enc.start();
    for (let i = 0; i < 15; ++i) {
      sim.time += 24;
      sim.events.length = 0;
      sim.events.push(hit(enc.hero.id, enc.enemies[0].id, 'a' + i));
      enc.postTick(24);
      expect(enc.outcome).toBeNull();
      expect(enc.waveIndex).toBe(0);
    }
    sim.dispose();
  });
  it('новая волна требует выбытия всех врагов и сохраняет состояние героя', () => {
    const sim = newSim();
    const enc = Encounter.fromMission(sim, missionById(4), heroSpec());
    enc.start();
    const h = enc.hero, first = enc.enemies[0];
    h.grip.R = 19;
    enc.postTick(18);
    expect(enc.waveIndex).toBe(0);
    for (const e of enc.enemies) e.status = 'out';
    enc.postTick(0);
    sim.time += 1.3;
    enc.postTick(1.3);
    expect(enc.hero).toBe(h);
    expect(h.grip.R).toBe(19);
    expect(enc.waveIndex).toBe(1);
    expect(enc.enemies).toHaveLength(2);
    expect(sim.fighterById(first.id)).toBeUndefined();
    expect(enc.outcome).toBeNull();
    sim.dispose();
  });
  it.each([2, 9])('бой %i требует отдельной сильной атаки и учитывает стойкость врага', id => {
    const sim = newSim();
    const enc = Encounter.fromMission(sim, missionById(id), heroSpec());
    enc.start();
    const foe = enc.enemies[0], sword = foe.hands.R;
    const blow = { ...hit(enc.hero.id, foe.id, 'one'), torsoImpact: 1 };
    const strike = (patch: Partial<typeof blow>) => {
      sim.events.length = 0;
      sim.events.push({ ...blow, ...patch });
      enc.postTick(1 / 60);
    };
    strike({});
    expect(foe.status).toBe('active');
    foe.rag.sever('handL');
    strike({ cut: 'sever', seg: 'handL' });
    strike({});
    expect(foe.status).toBe('active');
    if (id === 9) {
      strike({ attackKey: 'two' });
      expect(foe.status).toBe('active');
      foe.rag.sever('footL');
      strike({ cut: 'sever', seg: 'footL', attackKey: 'two' });
      strike({ attackKey: 'two' });
      expect(foe.status).toBe('active');
    }
    strike({ attackKey: 'blocked', armored: true });
    strike({ attackKey: 'light', heavy: false });
    strike({ attackKey: 'edge', cut: 'mark' });
    strike({ attackKey: undefined });
    strike({ attackKey: 'arm', torsoImpact: 0 });
    strike({ attackKey: 'other', by: foe.id });
    expect(foe.status).toBe('active');
    expect(enc.outcome).toBeNull();
    strike({ attackKey: 'finish' });
    expect(enc.outcome).toBe('victory');
    expect(foe.status).toBe('out');
    expect(foe.caps.hasAttack).toBe(false);
    if (sword) expect(sword.held).toBe(false);
    sim.dispose();
  });

  it.each([true, false])('старое сохранение с таймером %s сохраняет остальные настройки', timedRounds => {
    const { settings } = validateSave({ version: 1, settings: { timedRounds, sound: false } });
    expect(settings.sound).toBe(false);
    expect(settings).not.toHaveProperty('timedRounds');
  });
});
