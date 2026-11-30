import { describe, expect, it } from 'vitest';
import { evaluateCapabilities, CapInput } from '../src/sim/fighter/capabilities';
import type { Resilience } from '../src/sim/fighter/profiles';

/** Возможности без очков здоровья: выбытие — только при потере всех способов атаковать. */
function base(R: Resilience, over: Partial<CapInput> = {}): CapInput {
  return {
    resilience: R,
    specialist: true,
    dominant: 'R',
    armOk: { L: true, R: true },
    legOk: { L: true, R: true },
    held: { L: null, R: 'long_sword' },
    ...over,
  };
}
const RS: Resilience[] = [0, 1, 2];

describe('Возможности бойца без здоровья', () => {
  it('выбит меч, обе руки целы — у всех уровней кулаки', () => {
    for (const R of RS) {
      const c = evaluateCapabilities(base(R, { held: { L: null, R: null } }));
      expect(c.status).toBe('active');
      expect(c.fistHands.length).toBe(2);
      expect(c.weaponHand).toBeNull();
    }
  });

  it('потеряна свободная рука — продолжает бить мечом', () => {
    for (const R of RS) {
      const c = evaluateCapabilities(base(R, { armOk: { L: false, R: true } }));
      expect(c.status).toBe('active');
      expect(c.weaponHand).toBe('R');
    }
  });

  it('потеряна рука с мечом — меч падает, боец остаётся с кулаком (без автоматической сдачи)', () => {
    for (const R of RS) {
      const c = evaluateCapabilities(base(R, { armOk: { L: true, R: false }, held: { L: null, R: null } }));
      expect(c.status).toBe('active');
      expect(c.fistHands).toEqual(['L']);
      expect(c.freeHand).toBe('L');
    }
  });

  it('одна нога — прыжки при любой стойкости, оружие сохраняется', () => {
    for (const R of RS) {
      const c = evaluateCapabilities(base(R, { legOk: { L: false, R: true } }));
      expect(c.status).toBe('active');
      expect(c.move).toBe('hop');
      expect(c.weaponHand).toBe('R');
    }
  });

  it('обе ноги — ползание при сохранённой руке', () => {
    for (const R of RS) {
      const c = evaluateCapabilities(base(R, { legOk: { L: false, R: false } }));
      expect(c.status).toBe('active');
      expect(c.move).toBe('crawl');
      expect(c.hasAttack).toBe(true);
    }
  });

  it('нет рук, есть ноги — удар ногой (две) или низкий толчок (одна)', () => {
    for (const R of RS) {
      const two = evaluateCapabilities(base(R, { specialist: false, armOk: { L: false, R: false }, held: { L: null, R: null } }));
      expect(two.status).toBe('active');
      expect(two.kick).toBe('standing');
      const one = evaluateCapabilities(base(R, { armOk: { L: false, R: false }, held: { L: null, R: null }, legOk: { L: true, R: false } }));
      expect(one.status).toBe('active');
      expect(one.kick).toBe('low');
    }
  });

  it('все конечности отделены — выбывает (нет способа атаковать и вернуть атаку)', () => {
    for (const R of RS) {
      const c = evaluateCapabilities(base(R, {
        armOk: { L: false, R: false }, legOk: { L: false, R: false }, held: { L: null, R: null },
        armAttached: { L: false, R: false }, legAttached: { L: false, R: false },
      }));
      expect(c.status).toBe('out');
    }
  });

  it('временное дробящее отключение всех конечностей бой не завершает', () => {
    const c = evaluateCapabilities(base(0, {
      armOk: { L: false, R: false }, legOk: { L: false, R: false }, held: { L: null, R: null },
      armAttached: { L: true, R: true }, legAttached: { L: true, R: true },
    }));
    expect(c.status).toBe('active');
    expect(c.hasAttack).toBe(false);
  });

  it('единственная рука держит щит — щит можно сбросить ради кулака', () => {
    for (const R of RS) {
      const c = evaluateCapabilities(base(R, { specialist: false, armOk: { L: true, R: false }, held: { L: 'round_shield', R: null } }));
      expect(c.status).toBe('active');
      expect(c.canDropShield).toBe(true);
    }
  });
});
