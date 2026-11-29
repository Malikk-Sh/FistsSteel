import { describe, expect, it } from 'vitest';
import { evaluateCapabilities, CapInput } from '../src/sim/fighter/capabilities';
import type { Resilience } from '../src/sim/fighter/profiles';

/** Матрица раздела 06: каждое событие для стойкости 0 / I / II. */
function base(R: Resilience, over: Partial<CapInput> = {}): CapInput {
  return {
    resilience: R,
    specialist: true,
    dominant: 'R',
    armOk: { L: true, R: true },
    legOk: { L: true, R: true },
    held: { L: null, R: 'long_sword' },
    stability: 100,
    mainArmLost: false,
    ...over,
  };
}
const RS: Resilience[] = [0, 1, 2];

describe('Матрица стойкости (раздел 06)', () => {
  it('Выбит меч, обе руки целы — у всех уровней доступны кулаки', () => {
    for (const R of RS) {
      const c = evaluateCapabilities(base(R, { held: { L: null, R: null } }));
      expect(c.status).toBe('active');
      expect(c.fistHands.length).toBe(2);
      expect(c.weaponHand).toBeNull();
    }
  });

  it('Потеряна свободная рука — продолжает бить мечом', () => {
    for (const R of RS) {
      const c = evaluateCapabilities(base(R, { armOk: { L: false, R: true } }));
      expect(c.status).toBe('active');
      expect(c.weaponHand).toBe('R');
    }
  });

  it('Потеряна основная рука мечника: 0 сдаётся, I — кулак, II — свободная кисть для подбора', () => {
    const r0 = evaluateCapabilities(base(0, { armOk: { L: true, R: false }, held: { L: null, R: null }, mainArmLost: true }));
    expect(r0.status).toBe('surrendered');
    const r1 = evaluateCapabilities(base(1, { armOk: { L: true, R: false }, held: { L: null, R: null }, mainArmLost: true }));
    expect(r1.status).toBe('active');
    expect(r1.fistHands).toEqual(['L']);
    const r2 = evaluateCapabilities(base(2, { armOk: { L: true, R: false }, held: { L: null, R: null }, mainArmLost: true }));
    expect(r2.status).toBe('active');
    expect(r2.freeHand).toBe('L');
  });

  it('Правило специализации действует, даже если меч выбили мгновением раньше', () => {
    const c = evaluateCapabilities(base(0, { armOk: { L: true, R: false }, held: { L: null, R: null }, mainArmLost: true }));
    expect(c.status).toBe('surrendered');
  });

  it('Прирождённый кулачник: одна рука — продолжает; обе — 0/I сдаются, II на ногах', () => {
    for (const R of RS) {
      const one = evaluateCapabilities(base(R, { specialist: false, held: { L: null, R: null }, armOk: { L: true, R: false } }));
      expect(one.status).toBe('active');
      expect(one.fistHands).toEqual(['L']);
      const none = evaluateCapabilities(base(R, { specialist: false, held: { L: null, R: null }, armOk: { L: false, R: false } }));
      if (R < 2) expect(none.status).toBe('surrendered');
      else {
        expect(none.status).toBe('active');
        expect(none.kick).toBe('standing');
      }
    }
  });

  it('Потеряна одна нога: 0 выбывает, I и II прыгают', () => {
    expect(evaluateCapabilities(base(0, { legOk: { L: false, R: true } })).status).toBe('out');
    for (const R of [1, 2] as Resilience[]) {
      const c = evaluateCapabilities(base(R, { legOk: { L: false, R: true } }));
      expect(c.status).toBe('active');
      expect(c.move).toBe('hop');
      expect(c.weaponHand).toBe('R');
    }
  });

  it('Потеряны обе ноги: I выбывает, II ползёт', () => {
    expect(evaluateCapabilities(base(1, { legOk: { L: false, R: false } })).status).toBe('out');
    const c = evaluateCapabilities(base(2, { legOk: { L: false, R: false } }));
    expect(c.status).toBe('active');
    expect(c.move).toBe('crawl');
  });

  it('Нет рук, остались ноги: 0 и I сдаются; II — удар ногой (две) или низкий толчок (одна)', () => {
    for (const R of [0, 1] as Resilience[]) {
      const c = evaluateCapabilities(base(R, { specialist: false, armOk: { L: false, R: false }, held: { L: null, R: null } }));
      expect(c.status).toBe('surrendered');
    }
    const two = evaluateCapabilities(base(2, { armOk: { L: false, R: false }, held: { L: null, R: null } }));
    expect(two.status).toBe('active');
    expect(two.kick).toBe('standing');
    const one = evaluateCapabilities(base(2, { armOk: { L: false, R: false }, held: { L: null, R: null }, legOk: { L: true, R: false } }));
    expect(one.status).toBe('active');
    expect(one.kick).toBe('low');
  });

  it('Нет действующих рук и ног — выбывает при любой стойкости', () => {
    for (const R of RS) {
      const c = evaluateCapabilities(base(R, { armOk: { L: false, R: false }, legOk: { L: false, R: false }, held: { L: null, R: null } }));
      expect(c.status).toBe('out');
    }
  });

  it('Исчерпанная устойчивость корпуса выводит из боя', () => {
    expect(evaluateCapabilities(base(2, { stability: 0 })).status).toBe('out');
  });

  it('Ветеран может сбросить щит ради свободной кисти, упорный — нет', () => {
    const v = evaluateCapabilities(base(2, { specialist: false, armOk: { L: true, R: false }, held: { L: 'round_shield', R: null } }));
    expect(v.status).toBe('active');
    expect(v.canDropShield).toBe(true);
    const i = evaluateCapabilities(base(1, { specialist: false, armOk: { L: true, R: false }, held: { L: 'round_shield', R: null } }));
    expect(i.status).toBe('surrendered');
  });
});
