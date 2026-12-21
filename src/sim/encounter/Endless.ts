import { Rng } from '../math';
import type { FighterSpec } from '../fighter/profiles';
import type { ArenaId } from '../../render/arenas';
import { missionById } from './missions';
import type { EncounterSetup } from './Encounter';

export const RULES = 1;
export const ROUND_SIZE = 5;
export const BREAK_SECONDS = 2.6;
export type Kit = 'sword' | 'shield';
const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function seriesCode(seed: number) {
  let digits = '',
    check = RULES;
  for (let i = 6; i >= 0; i--) {
    const n = (seed >>> (5 * i)) & 31;
    check = (check * 5 + n) % 32;
    digits += alphabet[n];
  }
  return 'FS' + RULES + '-' + digits.slice(0, 4) + '-' + digits.slice(4) + alphabet[check];
}

export function parseCode(raw: string): { seed: number } | { error: string } {
  const match = /^FS(\d{1,3})-?([0-9A-Z]{4})-?([0-9A-Z]{4})$/.exec(raw.trim().toUpperCase());
  if (match && match[1] !== String(RULES)) return { error: 'Другая версия правил. Попросите новый код.' };
  if (match) {
    const digits = match[2] + match[3];
    let seed = 0;
    for (const c of digits.slice(0, 7)) seed = seed * 32 + alphabet.indexOf(c);
    if (seriesCode(seed) === 'FS' + RULES + '-' + match[2] + '-' + match[3]) return { seed };
  }
  return { error: 'Неверный код. Проверьте буквы и цифры.' };
}

const arenas: ArenaId[] = ['yard', 'foundry', 'terrace'];
// Copies isolate the campaign definitions, including equipment and armour.
function enemy(mission: number, wave = 0, index = 0): FighterSpec {
  const f = missionById(mission).waves[wave].enemies[index];
  return { ...f, equipment: { ...f.equipment }, armor: f.armor?.map((a) => ({ ...a })) };
}
function bearer() {
  const f = enemy(5);
  f.equipment.right = 'short_sword';
  return f;
}
function lineup(round: number, rng: Rng): FighterSpec[][] {
  if (round === 1)
    return [[{ ...enemy(4), prep: 1.75 }], [enemy(2), enemy(4, 1)], [bearer()], [enemy(6), enemy(6, 0, 1)], [enemy(9)]];
  // From round four the pools stop growing. A single light duel splits the two groups.
  const light = () => (rng.chance(0.5) ? enemy(2) : enemy(4, 1));
  const blade = () => (rng.chance(0.45) ? bearer() : enemy(6));
  const mirror = (f: FighterSpec) => {
    if (rng.chance(0.5)) {
      f.dominantHand = 'left';
      f.equipment = { left: f.equipment.right, right: f.equipment.left };
    }
    return f;
  };
  const leader = () => mirror(round >= 4 && rng.chance(0.5) ? enemy(8) : blade());
  const pair = [leader(), round >= 3 && rng.chance(0.4) ? mirror(enemy(4)) : light()];
  const group = [leader(), light(), round >= 4 && rng.chance(0.5) ? mirror(enemy(4)) : light()];
  if (rng.chance(0.5)) pair.reverse();
  if (rng.chance(0.5)) group.reverse();
  const champion = [enemy(9), enemy(10), enemy(12, 1)][(round - 1) % 3];
  return [[leader()], pair, [rng.chance(0.5) ? light() : mirror(enemy(4))], group, [champion]];
}

/** Random access to one round. The plan never reads the simulation's RNG or clock. */
export function planRound(seed: number, round: number, kit: Kit = 'sword') {
  const rng = new Rng((seed ^ Math.imul(round, 0x9e3779b1) ^ Math.imul(RULES, 0x85ebca6b)) >>> 0);
  const hero: FighterSpec = {
    id: 'hero',
    behavior: 'hero',
    name: 'Герой',
    resilience: 2,
    dominantHand: 'right',
    equipment: round > 1 && kit === 'shield' ? { right: 'short_sword', left: 'round_shield' } : { right: 'long_sword' },
  };
  const waves = lineup(round, rng).map((enemies) => ({ enemies }));
  const setup: EncounterSetup = {
    hero,
    waves,
    maxAttackers: round >= 3 ? 2 : 1,
    seed: Math.floor(rng.next() * 0x100000000),
    arcadeFinish: true,
    endless: true,
  };
  return { arena: arenas[(round - 1) % arenas.length], setup, round, offset: (round - 1) * ROUND_SIZE };
}
