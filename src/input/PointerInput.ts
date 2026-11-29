/**
 * Плавающий джойстик (раздел 03): касание ставит центр, направление от центра —
 * движение по земле в координатах камеры. Один активный pointerId. Потеря захвата,
 * уход вкладки в фон и поворот экрана безопасно отменяют ввод без окна парирования.
 */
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
  /** Ввод отменён системой (не отпускание) — не открывать окно отбива. */
  cancelled: boolean;
}

export class PointerInput {
  readonly state: StickState = { active: false, cx: 0, cy: 0, x: 0, y: 0, dx: 0, dy: 1, mag: 0, cancelled: false };
  radius = 54;
  deadzone = 7;
  sensitivity = 1;
  enabled = true;
  private pointerId: number | null = null;
  private readonly el: HTMLElement;
  private readonly handlers: [EventTarget, string, EventListener][] = [];
  /** Счётчик отмен — чтобы игра могла отличить отмену от отпускания. */
  cancelSerial = 0;

  constructor(el: HTMLElement) {
    this.el = el;
    const on = (t: EventTarget, type: string, fn: EventListener, opts?: AddEventListenerOptions) => {
      t.addEventListener(type, fn, opts);
      this.handlers.push([t, type, fn]);
    };
    on(el, 'pointerdown', (e) => this.down(e as PointerEvent));
    on(window, 'pointermove', (e) => this.move(e as PointerEvent), { passive: true });
    on(window, 'pointerup', (e) => this.up(e as PointerEvent));
    on(window, 'pointercancel', (e) => this.cancelIf(e as PointerEvent));
    on(el, 'lostpointercapture', (e) => this.cancelIf(e as PointerEvent));
    on(window, 'blur', () => this.cancel());
    on(document, 'visibilitychange', () => {
      if (document.hidden) this.cancel();
    });
    on(window, 'orientationchange', () => this.cancel());
    on(el, 'contextmenu', (e) => e.preventDefault());
  }

  private down(e: PointerEvent): void {
    if (!this.enabled) return;
    if (this.pointerId !== null) return; // второй палец игнорируем
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    this.pointerId = e.pointerId;
    try {
      this.el.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    const s = this.state;
    s.active = true;
    s.cancelled = false;
    s.cx = s.x = e.clientX;
    s.cy = s.y = e.clientY;
    s.mag = 0;
    e.preventDefault();
  }

  private move(e: PointerEvent): void {
    if (e.pointerId !== this.pointerId) return;
    const s = this.state;
    s.x = e.clientX;
    s.y = e.clientY;
    this.recompute();
  }

  private recompute(): void {
    const s = this.state;
    let vx = s.x - s.cx;
    let vy = s.y - s.cy;
    const len = Math.hypot(vx, vy);
    const R = this.radius / this.sensitivity;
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

  private up(e: PointerEvent): void {
    if (e.pointerId !== this.pointerId) return;
    this.release(false);
  }

  private cancelIf(e: PointerEvent): void {
    if (e.pointerId !== this.pointerId) return;
    this.release(true);
  }

  private release(cancelled: boolean): void {
    if (this.pointerId !== null) {
      try {
        this.el.releasePointerCapture(this.pointerId);
      } catch {
        /* ignore */
      }
    }
    this.pointerId = null;
    const s = this.state;
    s.active = false;
    s.mag = 0;
    s.cancelled = cancelled;
    if (cancelled) this.cancelSerial++;
  }

  /** Безопасная отмена (фон, поворот, пауза). */
  cancel(): void {
    if (this.pointerId !== null || this.state.active) this.release(true);
  }

  dispose(): void {
    for (const [t, type, fn] of this.handlers) t.removeEventListener(type, fn);
    this.handlers.length = 0;
  }
}
