// Глобальные игровые константы. Эталонная высота бойца H = 1.8 единицы мира.

export const H = 1.8;
export const DT = 1 / 60;
export const MAX_CATCHUP_STEPS = 4;
export const GRAVITY = 11.0;

// Движение (раздел 03): предельная скорость 1.8 H/с, разгон 0.22 с, торможение 0.16 с.
export const MOVE_SPEED = 1.8 * H;
export const MOVE_ACCEL_TIME = 0.22;
export const MOVE_BRAKE_TIME = 0.16;
export const SIDE_SPEED_FACTOR = 0.85;
export const BACK_SPEED_FACTOR = 0.7;

// Высоты конца атакующей дуги над опорой (доли H): низ / центр / верх.
export const STRIKE_HEIGHTS = [0.32 * H, 0.63 * H, 0.84 * H] as const;

// Мягкое наведение.
export const SOFT_AIM_SECTOR = (75 * Math.PI) / 180;
export const SOFT_AIM_RANGE = 2.3 * H;
export const SOFT_AIM_MAX = (12 * Math.PI) / 180;
export const COMBAT_RANGE = 2.6 * H;

// Жест смены направления: поворот ввода >= 35° за 180 мс.
export const TURN_GESTURE_ANGLE = (35 * Math.PI) / 180;
export const TURN_GESTURE_WINDOW = 0.18;

// Группы столкновений (16 бит членства | 16 бит фильтра).
export const MAX_FIGHTER_SLOTS = 5;
export const G_GROUND = 1 << 0;
export const G_WALL = 1 << 1;
export const G_FIGHTER0 = 1 << 2; // 2..6
export const G_HELD0 = 1 << 7; // 7..11
export const G_FREE = 1 << 12;
export const G_DEBRIS = 1 << 13;
/** Отдельная поверхность на 12 см ниже земли, только для удерживаемого клинка. */
export const G_BLADE_FLOOR = 1 << 14;
export const BLADE_GROUND_DEPTH = 0.12;
// Дополнительный бит брони сохраняет контакт с защищённой частью тела
// даже пока лезвие проходит сквозь другую часть этого же бойца.
const G_ARMOR = 1 << 15;
export const G_ALL = 0xffff;

export function fighterBit(slot: number): number {
  return G_FIGHTER0 << slot;
}
export function heldBit(slot: number): number {
  return G_HELD0 << slot;
}
export function groups(membership: number, filter: number): number {
  return ((membership & 0xffff) << 16) | (filter & 0xffff);
}
/** Тело бойца: сталкивается со всем, кроме самого себя и своих удерживаемых предметов. */
export function fighterGroups(slot: number, armored = false): number {
  return groups(fighterBit(slot) | (armored ? G_ARMOR : 0), G_ALL & ~G_ARMOR & ~fighterBit(slot) & ~heldBit(slot)) >>> 0;
}
/** Удерживаемый предмет: со всем, кроме тела и других предметов владельца. */
export function heldGroups(slot: number): number {
  return groups(heldBit(slot), G_ALL & ~fighterBit(slot) & ~heldBit(slot) & ~G_BLADE_FLOOR);
}
export const FREE_GROUPS = groups(G_FREE, G_ALL);
export const DEBRIS_GROUPS = groups(G_DEBRIS, G_ALL);
export const GROUND_GROUPS = groups(G_GROUND, G_ALL & ~G_GROUND & ~G_WALL);
export const WALL_GROUPS = groups(G_WALL, G_ALL & ~G_GROUND & ~G_WALL);
