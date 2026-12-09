import { describe, expect, it } from 'vitest';
import { defaultSave, validateSave } from '../src/save/Save';
import { MISSIONS } from '../src/sim/encounter/missions';

describe('Сохранение и разблокировки (раздел 11, 13)', () => {
  it('повреждённые данные восстанавливают заводские значения', () => {
    expect(validateSave(null)).toEqual(defaultSave());
    expect(validateSave({ version: 2 })).toEqual(defaultSave());
    const d = validateSave({ version: 1, unlocked: 99, weapon: 'laser', weapons: ['hammer', 'x'], settings: { sensitivity: 9, shake: -1, quality: 'ultra' } });
    expect(d.unlocked).toBe(12);
    expect(d.weapon).toBe('long_sword');
    expect(d.weapons).toEqual(['long_sword', 'hammer']);
    expect(d.settings.sensitivity).toBe(1.4);
    expect(d.settings.shake).toBe(0);
    expect(d.settings.quality).toBe('high');
  });

  it('сохранение прежней версии читается: новые настройки получают значения по умолчанию', () => {
    const old = {
      version: 1, unlocked: 5, completed: [1, 2, 3, 4], weapon: 'short_sword', weapons: ['long_sword', 'short_sword'], lastMission: 5, tutorialSeen: true,
      settings: { sound: false, vibration: true, hitMarks: false, shake: 0.5, mirrorHud: true, sensitivity: 1.2, quality: 'low', fullscreen: true },
    };
    const d = validateSave(old);
    expect(d.unlocked).toBe(5);
    expect(d.completed).toEqual([1, 2, 3, 4]);
    expect(d.weapon).toBe('short_sword');
    expect(d.settings.mirrorHud).toBe(true);
    expect(d.settings.fullscreen).toBe(true);
    expect(d.settings.swipe).toBe(24);
    expect(d.settings.swordControl).toBe('analog');
    expect(validateSave({ ...old, settings: { freeSwordHand: false } }).settings.swordControl).toBe('analog');
    expect(validateSave({ ...old, settings: { swordControl: 'relative' } }).settings.swordControl).toBe('relative');
    expect(validateSave({ ...old, settings: { ...old.settings, swipe: 40 } }).settings.swipe).toBe(28);
  });

  it('оружие открывается по таблице: короткий меч после боя 04, молот после боя 07', () => {
    expect(MISSIONS.find((m) => m.id === 4)?.unlock).toBe('short_sword');
    expect(MISSIONS.find((m) => m.id === 7)?.unlock).toBe('hammer');
    expect(MISSIONS.filter((m) => m.unlock).length).toBe(2);
  });

  it('кампания: 12 боёв, три серии по четыре на трёх аренах; первые три — одна атака одновременно', () => {
    expect(MISSIONS.length).toBe(12);
    expect(MISSIONS.slice(0, 4).every((m) => m.arena === 'yard')).toBe(true);
    expect(MISSIONS.slice(4, 8).every((m) => m.arena === 'foundry')).toBe(true);
    expect(MISSIONS.slice(8).every((m) => m.arena === 'terrace')).toBe(true);
    expect(MISSIONS.slice(0, 3).every((m) => m.maxAttackers === 1)).toBe(true);
    expect(MISSIONS.every((m) => m.maxAttackers <= 2)).toBe(true);
    // капитан — левша II с мечом, щитом и раздельной бронёй
    const cap = MISSIONS[11].waves[1].enemies[0];
    expect(cap.dominantHand).toBe('left');
    expect(cap.resilience).toBe(2);
    expect(cap.equipment.left).toBe('long_sword');
    expect(cap.equipment.right).toBe('round_shield');
    expect((cap.armor ?? []).length).toBe(2);
  });
});
