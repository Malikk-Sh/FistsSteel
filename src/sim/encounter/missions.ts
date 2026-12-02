import type { ArenaId } from '../../render/arenas';
import type { FighterSpec } from '../fighter/profiles';
import type { ItemKind } from '../items/profiles';

export interface WaveDef {
  enemies: FighterSpec[];
}

export interface MissionDef {
  id: number;
  arena: ArenaId;
  title: string;
  lesson: string;
  waves: WaveDef[];
  /** Оружие, которое открывается после победы. */
  unlock?: ItemKind;
  /** Максимум одновременно подготовленных атак. */
  maxAttackers: number;
  /** Учебная цель боя: «обезоружить» — победа, когда соперник выронил оружие от действия героя. */
  objective?: 'disarm';
}

const E = (s: Partial<FighterSpec> & Pick<FighterSpec, 'behavior' | 'resilience'>): FighterSpec => ({
  id: s.behavior,
  dominantHand: 'right',
  equipment: {},
  armor: [],
  ...s,
});

export const MISSIONS: MissionDef[] = [
  {
    id: 1, arena: 'yard', title: 'Первая дуэль', maxAttackers: 1, objective: 'disarm',
    lesson: 'Обезоружить мечника: медленный ход пальца прицеливает, быстрый бьёт — по руке и мечу соперника.',
    waves: [{ enemies: [E({ behavior: 'swordsman', resilience: 0, equipment: { right: 'long_sword' }, prep: 2.2, speed: 0.75, power: 0.5, grip: 50, name: 'Медленный мечник' })] }],
  },
  {
    id: 2, arena: 'yard', title: 'Быстрые кулаки', maxAttackers: 1,
    lesson: 'Оценить досягаемость клинка и изменить дугу до сближения.',
    waves: [{ enemies: [E({ behavior: 'brawler', resilience: 0, speed: 1.0, power: 0.7, name: 'Кулачник' })] }],
  },
  {
    id: 3, arena: 'yard', title: 'Учебный отбив', maxAttackers: 1,
    lesson: 'Парирование. Первая удача отмечается звоном.',
    waves: [{ enemies: [E({ behavior: 'swordsman', resilience: 1, equipment: { right: 'long_sword' }, prep: 1.5, power: 0.65, name: 'Учебный мечник' })] }],
  },
  {
    id: 4, arena: 'yard', title: 'Волна', maxAttackers: 1, unlock: 'short_sword',
    lesson: 'Сравнить вооружённую и свободную руку.',
    waves: [
      { enemies: [E({ behavior: 'swordsman', resilience: 0, equipment: { right: 'long_sword' }, prep: 1.2, power: 0.75 })] },
      { enemies: [E({ behavior: 'pawn', resilience: 0, power: 0.8 }), E({ behavior: 'pawn', resilience: 0, power: 0.8 })] },
    ],
  },
  {
    id: 5, arena: 'foundry', title: 'Щитовик', maxAttackers: 1,
    lesson: 'Высота и открытая сторона.',
    waves: [{ enemies: [E({ behavior: 'shieldbearer', resilience: 1, dominantHand: 'right', equipment: { left: 'round_shield' }, power: 0.85 })] }],
  },
  {
    id: 6, arena: 'foundry', title: 'Двое', maxAttackers: 1,
    lesson: 'Прыжки на одной ноге. Перестраивать дистанцию.',
    waves: [{ enemies: [E({ behavior: 'swordsman', resilience: 1, equipment: { right: 'short_sword' }, prep: 1.1, power: 0.8, name: 'Лёгкий мечник' }), E({ behavior: 'brawler', resilience: 0, power: 0.8 })] }],
  },
  {
    id: 7, arena: 'foundry', title: 'Латник', maxAttackers: 1, unlock: 'hammer',
    lesson: 'Разница между закрытой и открытой зоной.',
    waves: [{ enemies: [E({ behavior: 'knight', resilience: 1, equipment: { right: 'long_sword' }, armor: [{ segment: 'chest', item: 'chest_plate' }, { segment: 'upperArm.right', item: 'pauldron' }] })] }],
  },
  {
    id: 8, arena: 'foundry', title: 'Сталь и щит', maxAttackers: 1,
    lesson: 'Испытать молот, сравнить толчок и раскол покрытия.',
    waves: [{ enemies: [
      E({ behavior: 'knight', resilience: 1, equipment: { right: 'long_sword' }, armor: [{ segment: 'chest', item: 'chest_plate' }], power: 0.85 }),
      E({ behavior: 'shieldbearer', resilience: 0, equipment: { left: 'round_shield' }, name: 'Лёгкий щитовик', power: 0.8 }),
    ] }],
  },
  {
    id: 9, arena: 'terrace', title: 'Ветеран', maxAttackers: 1,
    lesson: 'Перехват, прыжки, ползание и атака с земли.',
    waves: [{ enemies: [E({ behavior: 'veteran', resilience: 2, equipment: { right: 'long_sword' } })] }],
  },
  {
    id: 10, arena: 'terrace', title: 'Тяжёлый ритм', maxAttackers: 2,
    lesson: 'Разные ритмы в соседних волнах.',
    waves: [
      { enemies: [E({ behavior: 'heavy', resilience: 1, equipment: { right: 'hammer' }, armor: [{ segment: 'chest', item: 'chest_plate' }], power: 0.85 })] },
      { enemies: [E({ behavior: 'pawn', resilience: 0, speed: 1.1, power: 0.8 }), E({ behavior: 'pawn', resilience: 0, speed: 1.1, power: 0.8 })] },
    ],
  },
  {
    id: 11, arena: 'terrace', title: 'Щит или меч', maxAttackers: 2,
    lesson: 'Противник выбирает между щитом и перехватом меча.',
    waves: [{ enemies: [
      E({ behavior: 'veteran', resilience: 2, equipment: { right: 'long_sword', left: 'round_shield' }, power: 0.9 }),
      E({ behavior: 'brawler', resilience: 0, power: 0.8 }),
    ] }],
  },
  {
    id: 12, arena: 'terrace', title: 'Капитан', maxAttackers: 2,
    lesson: 'Считать ведущую руку и стойкость.',
    waves: [
      { enemies: [E({ behavior: 'shieldbearer', resilience: 1, equipment: { left: 'round_shield' }, power: 0.85 }), E({ behavior: 'pawn', resilience: 0, power: 0.8 })] },
      { enemies: [E({
        behavior: 'captain', resilience: 2, dominantHand: 'left', name: 'Капитан', power: 0.95,
        equipment: { left: 'long_sword', right: 'round_shield' },
        armor: [{ segment: 'chest', item: 'chest_plate' }, { segment: 'upperArm.right', item: 'pauldron' }],
      })] },
    ],
  },
];

export function missionById(id: number): MissionDef {
  return MISSIONS.find((m) => m.id === id) ?? MISSIONS[0];
}
