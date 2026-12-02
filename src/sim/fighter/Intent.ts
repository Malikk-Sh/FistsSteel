import { Vector3 } from 'three';

/**
 * Направление атаки: тап — центральный удар, свайп вверх / вниз — высокий / низкий,
 * влево / вправо — боковой удар с соответствующей стороны бойца.
 */
export type AttackDir = 'center' | 'high' | 'low' | 'left' | 'right';
export const ATTACK_DIRS: AttackDir[] = ['center', 'high', 'low', 'left', 'right'];

/**
 * Намерение бойца на текущий тик: одинаково для игрока и ИИ.
 * Движение — непрерывное состояние джойстика. Атака, отбив, подбор и сброс — одноразовые
 * команды: симуляция потребляет их в одном тике и сбрасывает (раздел «явные команды по тикам»).
 */
export interface Intent {
  /** Палец джойстика ведёт движение. */
  active: boolean;
  /** Направление движения по земле (единичный вектор в XZ), значимо при mag > 0. */
  dir: Vector3;
  /** 0..1, 0 — внутри мёртвой зоны. */
  mag: number;
  /** Подтверждённая атака в этом тике (одноразово). */
  attack: AttackDir | null;
  /** Нажата кнопка отбива в этом тике (одноразово). */
  parry: boolean;
  /** Палец лежит в зоне атаки, удар ещё не подтверждён: кисть может начать подготовку. */
  armed: boolean;
  /**
   * Правый стик управления оружием (экран): x — вправо, y — вверх, длина 0..1.
   * Наклон задаёт скорость и направление движения оружия от текущей позы; в центре — поза держится.
   */
  aimX: number;
  aimY: number;
  /** Палец лежит на правом стике (ручное управление включено). */
  aimActive: boolean;
  /** Правая ось экрана (камеры) на полу, мир: экранное «вправо» ведёт кончик сюда. */
  aimRX: number;
  aimRZ: number;
  /** Импульсный запрос подбора (тап «Взять»). */
  pickup: boolean;
  /** Удержание «Бросить» завершено (400 мс). */
  drop: boolean;
}

export function makeIntent(): Intent {
  return { active: false, dir: new Vector3(0, 0, 1), mag: 0, attack: null, parry: false, armed: false, aimX: 0, aimY: 0, aimActive: false, aimRX: 1, aimRZ: 0, pickup: false, drop: false };
}

export function copyIntent(dst: Intent, src: Intent): Intent {
  dst.active = src.active;
  dst.dir.copy(src.dir);
  dst.mag = src.mag;
  dst.attack = src.attack;
  dst.parry = src.parry;
  dst.armed = src.armed;
  dst.aimX = src.aimX;
  dst.aimY = src.aimY;
  dst.aimActive = src.aimActive;
  dst.aimRX = src.aimRX;
  dst.aimRZ = src.aimRZ;
  dst.pickup = src.pickup;
  dst.drop = src.drop;
  return dst;
}

/** Сбросить одноразовые команды после тика. */
export function clearOneShots(i: Intent): void {
  i.attack = null;
  i.parry = false;
  i.pickup = false;
  i.drop = false;
}

/** Компактный кадр записи ввода (один тик). */
export interface IntentFrame {
  /** Движение: x, z направления и величина (0 — нет). */
  x: number;
  z: number;
  m: number;
  /** Атака (код направления) или пусто. */
  k?: AttackDir;
  p?: 1;
  r?: 1;
  /** Правый стик (если палец на стике) и правая ось экрана на полу (если не +X). */
  ax?: number;
  ay?: number;
  rx?: number;
  rz?: number;
  u?: 1;
  d?: 1;
}

export function intentToFrame(i: Intent): IntentFrame {
  const fr: IntentFrame = {
    x: Math.round(i.dir.x * 1000) / 1000,
    z: Math.round(i.dir.z * 1000) / 1000,
    m: i.active ? Math.round(i.mag * 1000) / 1000 : 0,
  };
  if (i.attack) fr.k = i.attack;
  if (i.parry) fr.p = 1;
  if (i.armed) fr.r = 1;
  if (i.aimActive) {
    fr.ax = Math.round(i.aimX * 1000) / 1000;
    fr.ay = Math.round(i.aimY * 1000) / 1000;
    if (Math.abs(i.aimRX - 1) > 1e-3 || Math.abs(i.aimRZ) > 1e-3) {
      fr.rx = Math.round(i.aimRX * 1000) / 1000;
      fr.rz = Math.round(i.aimRZ * 1000) / 1000;
    }
  }
  if (i.pickup) fr.u = 1;
  if (i.drop) fr.d = 1;
  return fr;
}

export function frameToIntent(fr: IntentFrame | undefined, i: Intent): Intent {
  if (!fr) {
    i.active = false;
    i.mag = 0;
    i.armed = false;
    i.aimActive = false;
    i.aimX = 0;
    i.aimY = 0;
    clearOneShots(i);
    return i;
  }
  i.active = fr.m > 0;
  i.mag = fr.m;
  if (fr.m > 0) i.dir.set(fr.x, 0, fr.z).normalize();
  i.attack = fr.k ?? null;
  i.parry = fr.p === 1;
  i.armed = fr.r === 1;
  i.aimActive = fr.ax !== undefined;
  i.aimX = fr.ax ?? 0;
  i.aimY = fr.ay ?? 0;
  i.aimRX = fr.rx ?? 1;
  i.aimRZ = fr.rz ?? 0;
  i.pickup = fr.u === 1;
  i.drop = fr.d === 1;
  return i;
}
