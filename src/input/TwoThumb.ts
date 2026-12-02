import type { AttackDir } from '../sim/fighter/Intent';

/**
 * Распознавание управления двумя большими пальцами без привязки к DOM (проверяется в Node).
 *
 * - Левая зона: плавающий джойстик. Палец, начавший движение, управляет только ходьбой
 *   до конца своего касания, даже если пересёк границу зон.
 * - Правая зона: тап — центральный удар, свайп за порогом — высокий / низкий / боковой.
 *   Первый уверенный вектор фиксируется; отпускание после подтверждения не дублирует удар.
 * - Отбив, подбор и сброс приходят от кнопок через push().
 * Команды копятся в очереди и потребляются по одной за тик (быстрый тап между тиками сохраняется).
 * Режим для левшей меняет зоны местами; направления свайпов остаются экранными.
 */

export type InputCommand =
  | { kind: 'attack'; dir: AttackDir; t: number }
  | { kind: 'parry'; t: number }
  | { kind: 'pickup'; t: number }
  | { kind: 'drop'; t: number };

export interface PtrSample {
  id: number;
  x: number;
  y: number;
  /** Время события, мс. */
  t: number;
}

export interface StickState {
  active: boolean;
  /** Центр и текущая точка в CSS px. */
  cx: number;
  cy: number;
  x: number;
  y: number;
  /** Нормированное направление на экране. */
  dx: number;
  dy: number;
  mag: number;
}

export interface AttackTouch {
  id: number;
  sx: number;
  sy: number;
  x: number;
  y: number;
  t0: number;
  /** Удар уже подтверждён (свайпом за порогом). */
  confirmed: boolean;
  dir: AttackDir | null;
}

export type Zone = 'move' | 'attack';

export class TwoThumb {
  /** Размер области ввода, CSS px. */
  width = 844;
  height = 390;
  leftHanded = false;
  /** Порог свайпа, CSS px (20–28). */
  swipeThreshold = 24;
  /** Дольше этого удержание без свайпа не считается тапом (отмена). */
  tapMaxMs = 500;
  radius = 56;
  deadzone = 8;
  sensitivity = 1;
  enabled = true;

  readonly stick: StickState = { active: false, cx: 0, cy: 0, x: 0, y: 0, dx: 0, dy: 1, mag: 0 };
  /**
   * Правый стик управления оружием: вектор от центра касания. В режиме 'stick' правая зона —
   * аналоговый стик (без ударов по тапу), в режиме 'gesture' — тап и свайп (безоружный боец).
   */
  readonly aim: StickState = { active: false, cx: 0, cy: 0, x: 0, y: 0, dx: 0, dy: 0, mag: 0 };
  rightMode: 'stick' | 'gesture' = 'stick';
  aimRadius = 60;
  moveId: number | null = null;
  attackTouch: AttackTouch | null = null;
  private readonly queue: InputCommand[] = [];
  /** Счётчики для проверок и отладки. */
  readonly stats = { attacks: 0, parries: 0, cancels: 0 };
  /** Последняя подтверждённая атака (для подсветки направления в HUD). */
  lastAttack: { dir: AttackDir; t: number } | null = null;

  setViewport(w: number, h: number): void {
    this.width = Math.max(1, w);
    this.height = Math.max(1, h);
  }

  /** Зона по экранной точке. Граница — середина экрана. */
  zoneAt(x: number): Zone {
    const left = x < this.width * 0.5;
    return left !== this.leftHanded ? 'move' : 'attack';
  }

  /** Палец лежит в зоне атаки и удар ещё не подтверждён: можно начинать подготовку кисти. */
  get armed(): boolean {
    return !!this.attackTouch && !this.attackTouch.confirmed;
  }

  /** Касание поверхности. Возвращает зону, которая захватила указатель, или null. */
  down(p: PtrSample, zone: Zone = this.zoneAt(p.x)): Zone | null {
    if (!this.enabled) return null;
    if (zone === 'move') {
      if (this.moveId !== null) return null; // второй палец в зоне движения не перехватывает джойстик
      this.moveId = p.id;
      const s = this.stick;
      const R = this.stickRadius();
      // база не уходит за край экрана
      s.cx = Math.min(Math.max(p.x, R * 0.8), this.width - R * 0.8);
      s.cy = Math.min(Math.max(p.y, R * 0.8), this.height - R * 0.8);
      s.x = p.x;
      s.y = p.y;
      s.active = true;
      s.mag = 0;
      this.recompute();
      return 'move';
    }
    if (this.attackTouch) return null;
    this.attackTouch = { id: p.id, sx: p.x, sy: p.y, x: p.x, y: p.y, t0: p.t, confirmed: false, dir: null };
    if (this.rightMode === 'stick') {
      // новое касание само по себе удар не запускает: только ставит центр стика
      const a = this.aim;
      const R = this.aimRadius;
      a.cx = Math.min(Math.max(p.x, R * 0.8), this.width - R * 0.8);
      a.cy = Math.min(Math.max(p.y, R * 0.8), this.height - R * 0.8);
      a.x = p.x;
      a.y = p.y;
      a.active = true;
      a.mag = 0;
      this.recomputeAim();
    }
    return 'attack';
  }

  move(p: PtrSample): void {
    if (p.id === this.moveId) {
      this.stick.x = p.x;
      this.stick.y = p.y;
      this.recompute();
      return;
    }
    const a = this.attackTouch;
    if (!a || a.id !== p.id) return;
    a.x = p.x;
    a.y = p.y;
    if (this.rightMode === 'stick') {
      this.aim.x = p.x;
      this.aim.y = p.y;
      this.recomputeAim();
      return;
    }
    if (a.confirmed) return;
    const dx = p.x - a.sx;
    const dy = p.y - a.sy;
    const len = Math.hypot(dx, dy);
    if (len < this.swipeThreshold) return;
    const ax = Math.abs(dx), ay = Math.abs(dy);
    // уверенный вектор: доминирующая ось заметно больше второй; спорную диагональ решает дальнейший путь
    if (Math.max(ax, ay) < Math.min(ax, ay) * 1.15 && len < this.swipeThreshold * 1.6) return;
    const dir: AttackDir = ay >= ax ? (dy < 0 ? 'high' : 'low') : dx < 0 ? 'left' : 'right';
    a.confirmed = true;
    a.dir = dir;
    this.emitAttack(dir, p.t);
  }

  up(p: PtrSample): void {
    if (p.id === this.moveId) {
      this.releaseMove();
      return;
    }
    const a = this.attackTouch;
    if (!a || a.id !== p.id) return;
    this.attackTouch = null;
    if (this.rightMode === 'stick' || this.aim.active) {
      // отпускание стика обнуляет команду движения оружия; удара нет
      this.releaseAim();
      return;
    }
    if (a.confirmed) return; // свайп уже подтвердил удар
    if (p.t - a.t0 <= this.tapMaxMs) this.emitAttack('center', p.t);
    else this.stats.cancels++;
  }

  /** pointercancel / потеря захвата: сброс соответствующего ввода без команды. */
  cancel(id: number): void {
    if (id === this.moveId) this.releaseMove();
    if (this.attackTouch && this.attackTouch.id === id) {
      this.attackTouch = null;
      this.releaseAim();
      this.stats.cancels++;
    }
  }

  /** Пауза, фон, поворот: оба указателя и ожидающие команды очищаются без синтетической атаки. */
  cancelAll(): void {
    this.releaseMove();
    if (this.attackTouch) this.stats.cancels++;
    this.attackTouch = null;
    this.releaseAim();
    this.queue.length = 0;
  }

  private releaseAim(): void {
    const a = this.aim;
    a.active = false;
    a.mag = 0;
    a.dx = 0;
    a.dy = 0;
  }

  /** Вектор правого стика: величина 0..1 с мёртвой зоной, центр подтягивается за далёким пальцем. */
  private recomputeAim(): void {
    const a = this.aim;
    let vx = a.x - a.cx;
    let vy = a.y - a.cy;
    const R = this.aimRadius;
    const len = Math.hypot(vx, vy);
    const follow = R * 1.4;
    if (len > follow) {
      const k = (len - follow) / len;
      a.cx += vx * k;
      a.cy += vy * k;
      vx = a.x - a.cx;
      vy = a.y - a.cy;
    }
    const l2 = Math.hypot(vx, vy);
    if (l2 <= this.deadzone * 0.75) {
      a.mag = 0;
      a.dx = 0;
      a.dy = 0;
      return;
    }
    a.dx = vx / l2;
    a.dy = vy / l2;
    a.mag = Math.min(1, (l2 - this.deadzone * 0.75) / Math.max(R - this.deadzone * 0.75, 1));
  }

  /** Команда от кнопки (отбив, подбор, сброс). */
  push(cmd: InputCommand): void {
    if (!this.enabled) return;
    if (cmd.kind === 'parry') this.stats.parries++;
    // одна ожидающая команда каждого вида: новая заменяет старую
    const i = this.queue.findIndex((c) => c.kind === cmd.kind);
    if (i >= 0) this.queue.splice(i, 1);
    this.queue.push(cmd);
  }

  /** Забрать все ожидающие команды (вызывается один раз за тик симуляции). */
  drain(out: InputCommand[] = []): InputCommand[] {
    out.length = 0;
    for (const c of this.queue) out.push(c);
    this.queue.length = 0;
    return out;
  }

  pending(): readonly InputCommand[] {
    return this.queue;
  }

  stickRadius(): number {
    return this.radius / this.sensitivity;
  }

  private emitAttack(dir: AttackDir, t: number): void {
    this.stats.attacks++;
    this.lastAttack = { dir, t };
    this.push({ kind: 'attack', dir, t });
  }

  private releaseMove(): void {
    this.moveId = null;
    const s = this.stick;
    s.active = false;
    s.mag = 0;
  }

  private recompute(): void {
    const s = this.stick;
    let vx = s.x - s.cx;
    let vy = s.y - s.cy;
    const len = Math.hypot(vx, vy);
    const R = this.stickRadius();
    // центр подтягивается, если палец ушёл далеко за радиус
    const follow = R * 1.6;
    if (len > follow) {
      const k = (len - follow) / len;
      s.cx += vx * k;
      s.cy += vy * k;
      vx = s.x - s.cx;
      vy = s.y - s.cy;
    }
    const l2 = Math.hypot(vx, vy);
    if (l2 <= this.deadzone) {
      s.mag = 0;
      return;
    }
    s.dx = vx / l2;
    s.dy = vy / l2;
    s.mag = Math.min(1, (l2 - this.deadzone) / Math.max(R - this.deadzone, 1));
  }
}
