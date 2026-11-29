import { Vector3 } from 'three';
import { TURN_GESTURE_ANGLE, TURN_GESTURE_WINDOW } from '../constants';

/** Намерение бойца на текущий тик: одинаково для игрока и ИИ («виртуальный палец»). */
export interface Intent {
  /** Палец касается рабочей поверхности. */
  active: boolean;
  /** Направление движения по земле (единичный вектор в XZ), значимо при mag > 0. */
  dir: Vector3;
  /** 0..1, 0 — внутри мёртвой зоны. */
  mag: number;
  /** 0 — низ, 1 — центр, 2 — верх. */
  height: 0 | 1 | 2;
  /** Импульсный запрос подбора (тап «Взять»). */
  pickup: boolean;
  /** Удержание «Бросить» завершено (400 мс). */
  drop: boolean;
  /** Ввод отменён системой (фон, поворот, потеря захвата): отпускание без окна отбива. */
  cancelled: boolean;
  /** Спокойное перемещение без нового удара (используется ИИ при сближении). */
  calm?: boolean;
}

export function makeIntent(): Intent {
  return { active: false, dir: new Vector3(0, 0, 1), mag: 0, height: 1, pickup: false, drop: false, cancelled: false };
}

export function copyIntent(dst: Intent, src: Intent): Intent {
  dst.active = src.active;
  dst.dir.copy(src.dir);
  dst.mag = src.mag;
  dst.height = src.height;
  dst.pickup = src.pickup;
  dst.drop = src.drop;
  dst.cancelled = src.cancelled;
  dst.calm = src.calm;
  return dst;
}

export interface GestureEvents {
  /** Началось новое направленное движение. */
  moveStart: boolean;
  /** Отпускание после движения. */
  release: boolean;
  /** Длительность завершившегося движения (для release). */
  releasedMoveTime: number;
  /** Знак резкого поворота ввода: +1 — к левому боку (рост угла рыскания), -1 — к правому, 0 — нет. */
  turn: number;
  /** Идёт движение. */
  moving: boolean;
  /** Время непрерывного движения. */
  moveTime: number;
}

interface Sample {
  t: number;
  x: number;
  z: number;
}

/** Распознавание жестов: начало движения, отпускание, резкий поворот (>= 35° за 180 мс). */
export class GestureTracker {
  private hist: Sample[] = [];
  private wasMoving = false;
  private moveStartT = 0;
  private lastTurnT = -10;
  readonly ev: GestureEvents = { moveStart: false, release: false, releasedMoveTime: 0, turn: 0, moving: false, moveTime: 0 };

  reset(): void {
    this.hist.length = 0;
    this.wasMoving = false;
    this.lastTurnT = -10;
  }

  update(t: number, intent: Intent): GestureEvents {
    const ev = this.ev;
    ev.moveStart = false;
    ev.release = false;
    ev.turn = 0;
    const moving = intent.active && intent.mag > 0;
    if (moving && !this.wasMoving) {
      ev.moveStart = true;
      this.moveStartT = t;
      this.hist.length = 0;
    }
    if (!moving && this.wasMoving) {
      ev.release = true;
      // отмена системой не даёт окна отбива
      ev.releasedMoveTime = intent.cancelled ? 0 : t - this.moveStartT;
      this.hist.length = 0;
    }
    if (moving) {
      this.hist.push({ t, x: intent.dir.x, z: intent.dir.z });
      while (this.hist.length > 0 && this.hist[0].t < t - TURN_GESTURE_WINDOW - 1e-6) this.hist.shift();
      // сравниваем текущее направление с самым старым в окне 180 мс
      if (this.hist.length >= 2 && t - this.lastTurnT > TURN_GESTURE_WINDOW) {
        const a = this.hist[0];
        const cross = a.z * intent.dir.x - a.x * intent.dir.z; // >0: поворот к +X от +Z
        const dot = a.x * intent.dir.x + a.z * intent.dir.z;
        const ang = Math.atan2(Math.abs(cross), dot);
        if (ang >= TURN_GESTURE_ANGLE) {
          // +1 — угол рыскания растёт (поворот к левому боку бойца, локальная +X), -1 — к правому.
          ev.turn = cross > 0 ? 1 : -1;
          this.lastTurnT = t;
          this.hist.length = 0;
          this.hist.push({ t, x: intent.dir.x, z: intent.dir.z });
        }
      }
    }
    ev.moving = moving;
    ev.moveTime = moving ? t - this.moveStartT : 0;
    this.wasMoving = moving;
    return ev;
  }
}
