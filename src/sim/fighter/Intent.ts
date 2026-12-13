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
  /** Жесты задают траекторию кисти с мечом. */
  guidedSword: boolean;
  /** Непрерывное положение правого стика в aimX/Y, от центра площадки. */
  swordStick: boolean;
  /** Прежняя схема свободного стика для воспроизведения записанных боёв. */
  legacyStickMode: 'walk' | 'planted' | 'screenArc' | 'bodyArc' | null;
  /**
   * Скоростной канал ручного ведения (экран): x — вправо, y — вверх, длина 0..1. Клавиши I/J/K/L
   * и прежние записи ввода: удержание ведёт кисть с постоянной скоростью.
   */
  aimX: number;
  aimY: number;
  /** Палец лежит на площадке оружия или нажаты клавиши ведения (ручное управление включено). */
  aimActive: boolean;
  /**
   * Новый ход пальца по площадке оружия за этот тик (экран: x — вправо, y — вверх) в долях меньшей
   * стороны игровой области, с учётом чувствительности кисти. Относительное позиционное управление:
   * ход сдвигает цель кисти, остановка пальца — останавливает её.
   */
  aimDX: number;
  aimDY: number;
  /** Время движения пальца, за которое набран этот ход, с (0 — хода нет). */
  aimSpan: number;
  /** Сглаженная скорость пальца, доли стороны области в секунду (стоящий палец — 0). */
  aimSpeed: number;
  /** Номер касания площадки: новое касание привязывает цель к фактической кисти. */
  aimSeq: number;
  /** Ось экрана на полу для «Только кисть» и старых повторов. Свободный стик от камеры не зависит. */
  aimRX: number;
  aimRZ: number;
  /**
   * Положение камеры игры (мир), если известно: экранный ход цели и собственное движение рабочей точки
   * считаются в перспективе (невидимое направление — луч взгляда через точку). Без камеры — ось взгляда.
   */
  aimCam: boolean;
  aimCX: number;
  aimCY: number;
  aimCZ: number;
  /** Импульсный запрос подбора (тап «Взять»). */
  pickup: boolean;
  /** Удержание «Бросить» завершено (400 мс). */
  drop: boolean;
}

export function isFirstStickReplay(i: Intent): boolean {
  return i.legacyStickMode === 'walk' || i.legacyStickMode === 'planted';
}

export function makeIntent(): Intent {
  return {
    active: false, dir: new Vector3(0, 0, 1), mag: 0, attack: null, parry: false, armed: false, guidedSword: false, swordStick: false, legacyStickMode: null, aimX: 0, aimY: 0, aimActive: false,
    aimDX: 0, aimDY: 0, aimSpan: 0, aimSpeed: 0, aimSeq: 0, aimRX: 1, aimRZ: 0, aimCam: false, aimCX: 0, aimCY: 0, aimCZ: 0,
    pickup: false, drop: false,
  };
}

export function copyIntent(dst: Intent, src: Intent): Intent {
  dst.active = src.active;
  dst.dir.copy(src.dir);
  dst.mag = src.mag;
  dst.attack = src.attack;
  dst.parry = src.parry;
  dst.armed = src.armed;
  dst.guidedSword = src.guidedSword;
  dst.swordStick = src.swordStick;
  dst.legacyStickMode = src.legacyStickMode;
  dst.aimX = src.aimX;
  dst.aimY = src.aimY;
  dst.aimActive = src.aimActive;
  dst.aimDX = src.aimDX;
  dst.aimDY = src.aimDY;
  dst.aimSpan = src.aimSpan;
  dst.aimSpeed = src.aimSpeed;
  dst.aimSeq = src.aimSeq;
  dst.aimRX = src.aimRX;
  dst.aimRZ = src.aimRZ;
  dst.aimCam = src.aimCam;
  dst.aimCX = src.aimCX;
  dst.aimCY = src.aimCY;
  dst.aimCZ = src.aimCZ;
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
  // ход пальца по площадке оружия потребляется один раз
  i.aimDX = 0;
  i.aimDY = 0;
  i.aimSpan = 0;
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
  gs?: 1;
  fs?: 1 | 2 | 3 | 4;
  ls?: 1;
  /** Скоростной канал (клавиши; в прежних записях — наклон стика) и правая ось экрана на полу (если не +X). */
  ax?: number;
  ay?: number;
  rx?: number;
  rz?: number;
  /** Положение камеры (мир, мм) — перспектива экранного хода. */
  c?: [number, number, number];
  /** Площадка оружия: ход пальца за тик, время движения, скорость пальца, номер касания. */
  dx?: number;
  dy?: number;
  sn?: number;
  sp?: number;
  q?: number;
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
  if (i.swordStick) {
    switch (i.legacyStickMode) {
      case 'walk':
      case 'planted': fr.fs = 1; break;
      case 'screenArc': fr.fs = 2; break;
      case 'bodyArc': fr.fs = 3; break;
      default: fr.fs = 4;
    }
  }
  if (i.legacyStickMode === 'planted') fr.ls = 1;
  if (i.guidedSword) fr.gs = 1;
  if (i.aimActive) {
    fr.ax = Math.round(i.aimX * 1000) / 1000;
    fr.ay = Math.round(i.aimY * 1000) / 1000;
    if (Math.abs(i.aimRX - 1) > 1e-3 || Math.abs(i.aimRZ) > 1e-3) {
      fr.rx = Math.round(i.aimRX * 1000) / 1000;
      fr.rz = Math.round(i.aimRZ * 1000) / 1000;
    }
    if (i.aimSpeed > 0) fr.sp = Math.round(i.aimSpeed * 1000) / 1000;
    if (i.aimCam) fr.c = [Math.round(i.aimCX * 1000) / 1000, Math.round(i.aimCY * 1000) / 1000, Math.round(i.aimCZ * 1000) / 1000];
  }
  // последний ход может прийти в тике отпускания: палец его уже провёл
  if (i.aimDX !== 0 || i.aimDY !== 0) {
    fr.dx = Math.round(i.aimDX * 1e5) / 1e5;
    fr.dy = Math.round(i.aimDY * 1e5) / 1e5;
    fr.sn = Math.round(i.aimSpan * 1e4) / 1e4;
  }
  if (i.aimSeq) fr.q = i.aimSeq;
  if (i.pickup) fr.u = 1;
  if (i.drop) fr.d = 1;
  return fr;
}

export function frameToIntent(fr: IntentFrame | undefined, i: Intent): Intent {
  if (!fr) {
    i.active = false;
    i.mag = 0;
    i.armed = false;
    i.guidedSword = false;
    i.swordStick = false;
    i.legacyStickMode = null;
    i.aimActive = false;
    i.aimX = 0;
    i.aimY = 0;
    i.aimDX = 0;
    i.aimDY = 0;
    i.aimSpan = 0;
    i.aimSpeed = 0;
    clearOneShots(i);
    return i;
  }
  i.active = fr.m > 0;
  i.mag = fr.m;
  if (fr.m > 0) i.dir.set(fr.x, 0, fr.z).normalize();
  i.attack = fr.k ?? null;
  i.parry = fr.p === 1;
  i.armed = fr.r === 1;
  i.guidedSword = fr.gs === 1;
  i.swordStick = fr.fs === 1 || fr.fs === 2 || fr.fs === 3 || fr.fs === 4;
  i.legacyStickMode = fr.fs === 1 ? (fr.ls === 1 ? 'planted' : 'walk') : fr.fs === 2 ? 'screenArc' : fr.fs === 3 ? 'bodyArc' : null;
  // прежние записи (наклон стика скорости в ax, ay) воспроизводятся через скоростной канал
  i.aimActive = fr.ax !== undefined;
  i.aimX = fr.ax ?? 0;
  i.aimY = fr.ay ?? 0;
  i.aimDX = fr.dx ?? 0;
  i.aimDY = fr.dy ?? 0;
  i.aimSpan = fr.sn ?? 0;
  i.aimSpeed = fr.sp ?? 0;
  if (fr.q !== undefined) i.aimSeq = fr.q;
  i.aimRX = fr.rx ?? 1;
  i.aimRZ = fr.rz ?? 0;
  i.aimCam = !!fr.c;
  if (fr.c) {
    i.aimCX = fr.c[0];
    i.aimCY = fr.c[1];
    i.aimCZ = fr.c[2];
  }
  i.pickup = fr.u === 1;
  i.drop = fr.d === 1;
  return i;
}
