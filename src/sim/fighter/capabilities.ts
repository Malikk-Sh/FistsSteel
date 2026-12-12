import type { LimbSide } from '../body/skeleton';
import { ITEM_PROFILES, type ItemKind } from '../items/profiles';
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
  /** Конечности, которые остались прикреплены (отделение необратимо, дробящее отключение — временно). */
  armAttached?: Record<LimbSide, boolean>;
  legAttached?: Record<LimbSide, boolean>;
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
 * Возможности бойца без очков здоровья. Сначала применяются все повреждения, затем — движение,
 * экипировка и доступные атаки. Выбытие — только когда отсечения лишили бойца всех способов
 * атаковать и вернуть атаку (кулак, оружие, удар ногой, сброс щита, подбор). Падение, шаткость,
 * потеря меча и временное дробящее отключение конечности бой не завершают.
 * Стойкость влияет на качество функций (скорость подъёма, подбор, действия с земли), а не на выбытие.
 */
export function evaluateCapabilities(c: CapInput): CapResult {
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
  // без рук — удар ногой: стоя на двух, низкий толчок с одной
  const kick: CapResult['kick'] = armsN === 0 && legsN >= 1 ? (legsN === 2 ? 'standing' : 'low') : 'none';
  const canDropShield = shieldHand !== null;

  let move: MoveMode;
  if (legsN === 2) move = 'walk';
  else if (legsN === 1) move = 'hop';
  else move = armsN >= 1 ? 'crawl' : 'none';

  // Обе ладони заняты одним клинком. В ползании свободная рука служит опорой.
  const weapon = weaponHand && c.held[weaponHand];
  if (weapon && move !== 'crawl' && ITEM_PROFILES[weapon].supportGripY !== undefined) {
    fistHands.length = 0;
    freeHand = null;
  }
  const hasAttack = weaponHand !== null || fistHands.length > 0 || kick !== 'none';
  const base = { move, weaponHand, shieldHand, fistHands, kick, freeHand, canDropShield, hasAttack };
  void c.resilience;
  void c.specialist;
  // Необратимо — только отделение. Пока есть прикреплённая рука или нога, атака возможна или вернётся
  // (кулак, удар ногой, сброс щита, восстановление после дробящего удара).
  const armAtt = c.armAttached ?? c.armOk;
  const legAtt = c.legAttached ?? c.legOk;
  const anyLimb = SIDES.some((s) => armAtt[s]) || SIDES.some((s) => legAtt[s]);
  if (!anyLimb) return { status: 'out', reason: 'лишился всех способов атаковать', ...base, move: 'none' };
  return { status: 'active', reason: '', ...base };
}
