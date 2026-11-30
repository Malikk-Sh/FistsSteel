import type { LimbSide } from '../body/skeleton';
import type { ItemKind } from '../items/profiles';
import type { Resilience } from './profiles';

export type FighterStatus = 'active' | 'surrendered' | 'out';
export type MoveMode = 'walk' | 'hop' | 'crawl' | 'none';

export interface CapInput {
  resilience: Resilience;
  specialist: boolean;
  dominant: LimbSide;
  armOk: Record<LimbSide, boolean>;
  legOk: Record<LimbSide, boolean>;
  held: Record<LimbSide, ItemKind | null>;
  stability: number;
  /** Необратимая потеря ведущей (оружейной) руки — фиксируется навсегда. */
  mainArmLost: boolean;
}

export interface CapResult {
  status: FighterStatus;
  reason: string;
  move: MoveMode;
  weaponHand: LimbSide | null;
  shieldHand: LimbSide | null;
  fistHands: LimbSide[];
  kick: 'none' | 'standing' | 'low';
  /** Есть свободная рабочая кисть для подбора. */
  freeHand: LimbSide | null;
  /** Ветеран может сбросить щит ради свободной кисти. */
  canDropShield: boolean;
  /** Есть хоть какая-то атака сейчас. */
  hasAttack: boolean;
}

const SIDES: LimbSide[] = ['L', 'R'];

export function isWeapon(k: ItemKind | null): boolean {
  return k === 'long_sword' || k === 'short_sword' || k === 'hammer';
}

/**
 * Правила стойкости (раздел 06). Сначала применяются все повреждения, затем —
 * движение, экипировка, доступные атаки и итоговый исход.
 */
export function evaluateCapabilities(c: CapInput): CapResult {
  const R = c.resilience;
  const armsN = SIDES.filter((s) => c.armOk[s]).length;
  const legsN = SIDES.filter((s) => c.legOk[s]).length;

  let weaponHand: LimbSide | null = null;
  let shieldHand: LimbSide | null = null;
  const fistHands: LimbSide[] = [];
  let freeHand: LimbSide | null = null;
  // Сначала ведущая рука.
  const order: LimbSide[] = c.dominant === 'R' ? ['R', 'L'] : ['L', 'R'];
  for (const s of order) {
    if (!c.armOk[s]) continue;
    const h = c.held[s];
    if (isWeapon(h) && !weaponHand) weaponHand = s;
    else if (h === 'round_shield') shieldHand = s;
    else if (!h) {
      fistHands.push(s);
      if (!freeHand) freeHand = s;
    }
  }
  const kick: CapResult['kick'] = R >= 2 && armsN === 0 && legsN >= 1 ? (legsN === 2 ? 'standing' : 'low') : 'none';
  const canDropShield = R >= 2 && shieldHand !== null;

  let move: MoveMode;
  if (legsN === 2) move = 'walk';
  else if (legsN === 1) move = R >= 1 ? 'hop' : 'none';
  else move = R >= 2 && armsN >= 1 ? 'crawl' : 'none';

  const hasAttack = weaponHand !== null || fistHands.length > 0 || kick !== 'none';
  const base = { move, weaponHand, shieldHand, fistHands, kick, freeHand, canDropShield, hasAttack };

  if (c.stability <= 0) return { status: 'out', reason: 'исчерпал устойчивость корпуса', ...base, move: 'none' };
  if (armsN === 0 && legsN === 0) return { status: 'out', reason: 'лишился рук и ног', ...base, move: 'none' };
  if (c.specialist && R === 0 && c.mainArmLost) {
    return { status: 'surrendered', reason: 'потерял оружейную руку и сдался', ...base };
  }
  if (R === 0 && legsN < 2) return { status: 'out', reason: 'потерял опору', ...base, move: 'none' };
  if (R === 1 && legsN === 0) return { status: 'out', reason: 'потерял обе ноги', ...base, move: 'none' };
  if (armsN === 0 && R <= 1) return { status: 'surrendered', reason: 'лишился рук и сдался', ...base };
  if (!hasAttack) {
    // Способ восстановить атаку: ветеран сбрасывает щит.
    if (canDropShield) return { status: 'active', reason: '', ...base };
    return { status: 'surrendered', reason: 'лишился всех атак и сдался', ...base };
  }
  return { status: 'active', reason: '', ...base };
}
