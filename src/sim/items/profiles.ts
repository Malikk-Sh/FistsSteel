import { Vector3 } from 'three';
import { H } from '../constants';

export type ItemKind = 'long_sword' | 'short_sword' | 'hammer' | 'round_shield';
export type DamageType = 'cut' | 'blunt';
export type PartRole = 'active' | 'haft' | 'guard' | 'shield';

export interface PartDef {
  role: PartRole;
  kind: 'capsule' | 'box' | 'cylinder';
  /** Для капсулы — концы отрезка; для box — центр в a и полуразмеры в half; для цилиндра — центр a, ось Y. */
  a: Vector3;
  b?: Vector3;
  r?: number;
  half?: Vector3;
  /** Для цилиндра: ось 'z' — диск лицом вдоль +Z предмета. */
  axis?: 'y' | 'z';
}

/**
 * Профиль предмета (раздел 07). Локальная система: начало — точка хвата,
 * +Y — ось клинка от хвата к концу, +Z — рабочая кромка, +X — нормаль плоскости.
 */
export interface ItemProfile {
  kind: ItemKind;
  name: string;
  category: 'weapon' | 'shield';
  reach: number;
  /** Масштаб длины относительно исходного визуала (без изменения ширины). */
  lengthScale?: number;
  /** Смещение второй ладони от ведущей по локальной оси Y, в метрах. */
  supportGripY?: number;
  mass: number;
  com: Vector3;
  /** Главные моменты инерции относительно центра масс (X, Y, Z). */
  inertia: Vector3;
  parts: PartDef[];
  /** Рабочая поверхность для расчёта попаданий: капсула в локальных координатах. */
  activeA: Vector3;
  activeB: Vector3;
  activeR: number;
  damage: DamageType;
  weight: number;
  recovery: number;
  /** Окно активного отбива после нажатия кнопки, секунды; null — нет бонуса парирования (только блок). */
  parry: [number, number] | null;
  /** Длительность движения отбива (поза защиты удерживается до конца). */
  parryTime: number;
  /** Подготовка (замах) перед активной дугой. */
  prepTime: number;
  /** Продление активной фазы на запаздывание клинка за целью. */
  activeTail: number;
  /** Эталонная относительная скорость рабочей поверхности для интенсивности 1. */
  refSpeed: number;
  torsoDose: number;
  /** Нагрузка дробящего удара по шкале 80 × интенсивность. */
  bluntLoad: number;
  /** Множители силы приводов руки, управляющих предметом (кривая момента). */
  armStrength: number;
  wristStrength: number;
  /** Сервопривод предмета: предельный момент (Н·м), сила (Н), предельная угловая скорость (рад/с). */
  servoTorque: number;
  servoForce: number;
  maxAngVel: number;
  /**
   * Ручное ведение правым стиком: доля предельного замедления, с которой привод гасит скорость у цели
   * (поворот / положение хвата), и потолок скорости хвата, м/с (по умолчанию 0.55 / 0.8 / 9). Меньшая доля —
   * раньше и мягче тормозит: тяжёлое оружие доходит до цели дольше и проходит дальше остановки пальца.
   */
  servoBrake?: number;
  servoBrakeLin?: number;
  servoMaxLin?: number;
  /** Длительности целевых траекторий. */
  strikeTime: number;
  sideTime: number;
  raiseTime: number;
  /** Импульс отдачи на поражённое тело. */
  knockback: number;
  /** Расход хвата у соперника при столкновении предметов (эталон). */
  clashGrip: number;
  /** Форма для визуала. */
  look: 'long' | 'short' | 'hammer' | 'shield';
  /** Для щита: центр диска (локально), радиус, нормаль +Y. */
  shieldRadius?: number;
  shieldCenter?: Vector3;
}

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);

export const ITEM_PROFILES: Record<ItemKind, ItemProfile> = {
  long_sword: {
    kind: 'long_sword',
    name: 'Длинный меч',
    supportGripY: -0.15,
    category: 'weapon',
    reach: 1.05 * H,
    mass: 1.6,
    com: v(0, 0.5, 0),
    inertia: v(0.42, 0.003, 0.42),
    parts: [
      { role: 'haft', kind: 'capsule', a: v(0, -0.23, 0), b: v(0, 0.0, 0), r: 0.024 },
      { role: 'guard', kind: 'box', a: v(0, 0.045, 0), half: v(0.02, 0.022, 0.12) },
      { role: 'active', kind: 'capsule', a: v(0, 0.12, 0), b: v(0, 1.05 * H - 0.03, 0), r: 0.026 },
    ],
    activeA: v(0, 0.1, 0),
    activeB: v(0, 1.05 * H, 0),
    activeR: 0.03,
    damage: 'cut',
    weight: 1.0,
    recovery: 0.27,
    parry: [0.035, 0.165],
    parryTime: 0.34,
    prepTime: 0.13,
    activeTail: 0.12,
    refSpeed: 12.0,
    torsoDose: 55,
    bluntLoad: 0,
    armStrength: 1.0,
    wristStrength: 1.0,
    servoTorque: 60,
    servoForce: 520,
    maxAngVel: 11,
    strikeTime: 0.3,
    sideTime: 0.28,
    raiseTime: 0.24,
    knockback: 1.0,
    clashGrip: 22,
    look: 'long',
  },
  short_sword: {
    kind: 'short_sword',
    name: 'Короткий меч',
    supportGripY: -0.115,
    category: 'weapon',
    reach: 0.62 * H,
    mass: 1.05,
    com: v(0, 0.3, 0),
    inertia: v(0.1, 0.0015, 0.1),
    parts: [
      { role: 'haft', kind: 'capsule', a: v(0, -0.177, 0), b: v(0, 0.0, 0), r: 0.022 },
      { role: 'guard', kind: 'box', a: v(0, 0.035, 0), half: v(0.018, 0.018, 0.085) },
      { role: 'active', kind: 'capsule', a: v(0, 0.09, 0), b: v(0, 0.62 * H - 0.025, 0), r: 0.026 },
    ],
    activeA: v(0, 0.08, 0),
    activeB: v(0, 0.62 * H, 0),
    activeR: 0.03,
    damage: 'cut',
    weight: 0.65,
    recovery: 0.18,
    parry: [0.025, 0.145],
    parryTime: 0.28,
    prepTime: 0.09,
    activeTail: 0.08,
    refSpeed: 9.0,
    torsoDose: 45,
    bluntLoad: 0,
    armStrength: 0.9,
    wristStrength: 0.85,
    servoTorque: 30,
    servoForce: 480,
    maxAngVel: 14,
    // лёгкий короткий клинок останавливается почти на месте
    servoBrake: 0.62,
    servoBrakeLin: 0.85,
    servoMaxLin: 9.5,
    strikeTime: 0.22,
    sideTime: 0.2,
    raiseTime: 0.18,
    knockback: 0.7,
    clashGrip: 16,
    look: 'short',
  },
  hammer: {
    kind: 'hammer',
    name: 'Молот',
    category: 'weapon',
    reach: 0.82 * H,
    mass: 2.75,
    com: v(0, 1.12, 0),
    inertia: v(0.36, 0.02, 0.36),
    parts: [
      { role: 'haft', kind: 'capsule', a: v(0, -0.12, 0), b: v(0, 1.3, 0), r: 0.026 },
      { role: 'active', kind: 'box', a: v(0, 0.82 * H - 0.1, 0), half: v(0.085, 0.1, 0.16) },
    ],
    activeA: v(0, 0.82 * H - 0.1, -0.1),
    activeB: v(0, 0.82 * H - 0.1, 0.1),
    activeR: 0.12,
    damage: 'blunt',
    weight: 1.7,
    recovery: 0.46,
    parry: null,
    parryTime: 0.4,
    prepTime: 0.18,
    activeTail: 0.24,
    refSpeed: 6.0,
    torsoDose: 70,
    bluntLoad: 80,
    armStrength: 1.15,
    wristStrength: 1.15,
    servoTorque: 110,
    servoForce: 600,
    maxAngVel: 3.7,
    // тяжёлая головка: кисть разгоняет её медленнее и не может остановить сразу
    servoBrake: 0.4,
    servoBrakeLin: 0.7,
    servoMaxLin: 7,
    strikeTime: 0.42,
    sideTime: 0.4,
    raiseTime: 0.42,
    knockback: 3.6,
    clashGrip: 65,
    look: 'hammer',
  },
  round_shield: {
    kind: 'round_shield',
    name: 'Круглый щит',
    category: 'shield',
    reach: 0.34,
    mass: 3.2,
    com: v(0, 0, 0.06),
    inertia: v(0.1, 0.1, 0.18),
    parts: [{ role: 'shield', kind: 'cylinder', a: v(0, 0, 0.06), r: 0.34, half: v(0, 0.022, 0), axis: 'z' }],
    activeA: v(0, 0, 0.06),
    activeB: v(0, 0, 0.06),
    activeR: 0.34,
    damage: 'blunt',
    weight: 1.0,
    recovery: 0.3,
    parry: null,
    parryTime: 0.4,
    prepTime: 0.2,
    activeTail: 0.1,
    refSpeed: 6,
    torsoDose: 0,
    bluntLoad: 0,
    armStrength: 1,
    wristStrength: 1,
    servoTorque: 70,
    servoForce: 600,
    maxAngVel: 10,
    strikeTime: 0.3,
    sideTime: 0.3,
    raiseTime: 0.3,
    knockback: 0.8,
    clashGrip: 10,
    look: 'shield',
    shieldRadius: 0.34,
    shieldCenter: v(0, 0, 0.06),
  },
};


const sword = ITEM_PROFILES.long_sword;
// Укорачиваем рабочую часть, сохраняя массу и баланс двуручного меча.
// За длиной следуют отрисовка и оба вида контакта, за балансом — центр масс и инерция.
const balanceScale = 0.85;
sword.lengthScale = 0.78;
sword.reach *= sword.lengthScale;
sword.com.y *= balanceScale;
sword.inertia.x *= balanceScale ** 2;
sword.inertia.z *= balanceScale ** 2;
sword.activeA.y *= sword.lengthScale;
sword.activeB.y *= sword.lengthScale;
for (const part of sword.parts) {
  if (part.role !== 'haft') part.a.y *= sword.lengthScale;
  if (part.b) part.b.y *= sword.lengthScale;
  if (part.half) part.half.y *= sword.lengthScale;
}

export type ArmorKind = 'chest_plate' | 'pauldron';
export interface ArmorProfile {
  kind: ArmorKind;
  name: string;
  durability: number;
  cutFactor: number;
  bluntFactor: number;
}
export const ARMOR_PROFILES: Record<ArmorKind, ArmorProfile> = {
  chest_plate: { kind: 'chest_plate', name: 'Нагрудник', durability: 100, cutFactor: 0.15, bluntFactor: 0.65 },
  pauldron: { kind: 'pauldron', name: 'Наплечник', durability: 100, cutFactor: 0.15, bluntFactor: 0.65 },
};
