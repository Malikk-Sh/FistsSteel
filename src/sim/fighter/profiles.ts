import { ArmorKind, ItemKind } from '../items/profiles';
import { BuildParams, LimbSide, SegId, parseSegId } from '../body/skeleton';

export type Behavior =
  | 'hero'
  | 'pawn'
  | 'brawler'
  | 'swordsman'
  | 'shieldbearer'
  | 'knight'
  | 'heavy'
  | 'veteran'
  | 'captain'
  | 'dummy';

export type Resilience = 0 | 1 | 2;

/** Описание бойца (загружается из JSON, раздел 12). */
export interface FighterSpec {
  id: string;
  behavior: Behavior;
  resilience: Resilience;
  dominantHand: 'left' | 'right';
  equipment: { left?: ItemKind | null; right?: ItemKind | null };
  armor?: { segment: string; item: ArmorKind }[];
  /** Множитель подготовки атаки у ИИ (медленный учебный мечник > 1). */
  prep?: number;
  /** Множитель скорости движения. */
  speed?: number;
  /** Множитель последствий ударов этого бойца (учебные бои мягче). */
  power?: number;
  /** Отображаемое имя. */
  name?: string;
  /** Запас хвата оружия (по умолчанию 100): учебный соперник держит меч слабее. */
  grip?: number;
  /** Сколько секунд после контакта хват не восстанавливается. */
  gripRecoveryDelay?: number;
}

export interface Palette {
  jacket: number;
  jacketDark: number;
  belt: number;
  pants: number;
  wraps: number;
  boots: number;
  skin: number;
  hair: number;
  accent: number;
}

export const PALETTES: Record<string, Palette> = {
  hero: {
    jacket: 0xd8b98a, jacketDark: 0xb89766, belt: 0x2f5fa8, pants: 0x3b3a40, wraps: 0x2b2a2e,
    boots: 0x4a3a2c, skin: 0xd9a77f, hair: 0x3a2a20, accent: 0x2f5fa8,
  },
  ochre: {
    jacket: 0xc98f2e, jacketDark: 0xa8731e, belt: 0x6b3b1e, pants: 0x5a4632, wraps: 0x3d2f24,
    boots: 0x3a2b20, skin: 0xc99474, hair: 0x2a1d16, accent: 0x7a3e1d,
  },
  terracotta: {
    jacket: 0xb5563a, jacketDark: 0x93412b, belt: 0x5e2c1c, pants: 0x4a3a33, wraps: 0x352823,
    boots: 0x34271f, skin: 0xcf9d7c, hair: 0x241812, accent: 0x6e2e1c,
  },
  rust: {
    jacket: 0x9d4a2c, jacketDark: 0x7b3820, belt: 0x3b2116, pants: 0x3a302c, wraps: 0x2a201c,
    boots: 0x2c211b, skin: 0xbf8c6c, hair: 0x1d1410, accent: 0xc98f2e,
  },
  dummy: {
    jacket: 0xcdbb9b, jacketDark: 0xb3a07f, belt: 0x8a7458, pants: 0xb3a07f, wraps: 0x8a7458,
    boots: 0x8a7458, skin: 0xcdbb9b, hair: 0x8a7458, accent: 0x8a7458,
  },
};

export interface BehaviorInfo {
  name: string;
  build: BuildParams;
  palette: keyof typeof PALETTES;
  /** Специализация на оружии: у стойкости 0 потеря оружейной руки ведёт к сдаче. */
  weaponSpecialist: boolean;
  /** Прирождённый кулачник. */
  naturalBrawler: boolean;
  aiStyle: 'none' | 'fists' | 'sword' | 'shield' | 'heavy' | 'veteran';
}

export const BEHAVIORS: Record<Behavior, BehaviorInfo> = {
  hero: { name: 'Герой', build: { height: 1, width: 1, bulk: 1, strength: 1 }, palette: 'hero', weaponSpecialist: false, naturalBrawler: false, aiStyle: 'none' },
  pawn: { name: 'Пешка', build: { height: 0.9, width: 0.92, bulk: 0.92, strength: 0.9 }, palette: 'ochre', weaponSpecialist: false, naturalBrawler: true, aiStyle: 'fists' },
  brawler: { name: 'Кулачник', build: { height: 0.96, width: 1.04, bulk: 1.02, strength: 1 }, palette: 'ochre', weaponSpecialist: false, naturalBrawler: true, aiStyle: 'fists' },
  swordsman: { name: 'Мечник', build: { height: 1, width: 1, bulk: 1, strength: 1 }, palette: 'terracotta', weaponSpecialist: true, naturalBrawler: false, aiStyle: 'sword' },
  shieldbearer: { name: 'Щитовик', build: { height: 1, width: 1.06, bulk: 1.05, strength: 1.05 }, palette: 'ochre', weaponSpecialist: false, naturalBrawler: false, aiStyle: 'shield' },
  knight: { name: 'Латник', build: { height: 1.02, width: 1.05, bulk: 1.05, strength: 1.05 }, palette: 'terracotta', weaponSpecialist: true, naturalBrawler: false, aiStyle: 'sword' },
  heavy: { name: 'Тяжеловес', build: { height: 1.06, width: 1.22, bulk: 1.16, strength: 1.25 }, palette: 'rust', weaponSpecialist: true, naturalBrawler: false, aiStyle: 'heavy' },
  veteran: { name: 'Ветеран', build: { height: 1.0, width: 1.05, bulk: 1.0, strength: 1.05 }, palette: 'rust', weaponSpecialist: false, naturalBrawler: false, aiStyle: 'veteran' },
  captain: { name: 'Капитан', build: { height: 1.03, width: 1.08, bulk: 1.05, strength: 1.1 }, palette: 'rust', weaponSpecialist: false, naturalBrawler: false, aiStyle: 'veteran' },
  dummy: { name: 'Манекен', build: { height: 1, width: 1, bulk: 1, strength: 1 }, palette: 'dummy', weaponSpecialist: false, naturalBrawler: false, aiStyle: 'none' },
};

export function dominantSide(spec: FighterSpec): LimbSide {
  return spec.dominantHand === 'left' ? 'L' : 'R';
}

export function armorList(spec: FighterSpec): { seg: SegId; item: ArmorKind }[] {
  const out: { seg: SegId; item: ArmorKind }[] = [];
  for (const a of spec.armor ?? []) {
    const seg = parseSegId(a.segment);
    if (seg) out.push({ seg, item: a.item });
  }
  return out;
}

/** Проверка и нормализация спецификации из JSON. */
export function validateSpec(raw: unknown): FighterSpec | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const behavior = r.behavior as Behavior;
  if (!(behavior in BEHAVIORS)) return null;
  const res = Number(r.resilience);
  if (res !== 0 && res !== 1 && res !== 2) return null;
  const dom = r.dominantHand === 'left' ? 'left' : 'right';
  const eq = (r.equipment ?? {}) as Record<string, unknown>;
  const okItem = (x: unknown) =>
    x === 'long_sword' || x === 'short_sword' || x === 'hammer' || x === 'round_shield' ? (x as ItemKind) : null;
  return {
    id: String(r.id ?? behavior),
    behavior,
    resilience: res as Resilience,
    dominantHand: dom,
    equipment: { left: okItem(eq.left), right: okItem(eq.right) },
    armor: Array.isArray(r.armor) ? (r.armor as { segment: string; item: ArmorKind }[]) : [],
    prep: typeof r.prep === 'number' ? r.prep : undefined,
    speed: typeof r.speed === 'number' ? r.speed : undefined,
    power: typeof r.power === 'number' ? r.power : undefined,
  };
}
