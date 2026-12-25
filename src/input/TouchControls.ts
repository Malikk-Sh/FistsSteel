import { AimSample, InputCommand, StickState, TwoThumb } from './TwoThumb';
import type { AttackDir } from '../sim/fighter/Intent';

/**
 * Привязка распознавателя двух пальцев к DOM: независимые pointerId с захватом,
 * сброс при pointercancel / потере захвата, очистка при уходе вкладки и повороте.
 * Клавиатура и мышь на десктопе используют ту же очередь команд.
 */
export class TouchControls {
  readonly rec = new TwoThumb();
  // Flush touch edges in a network match even when no render frame falls between them.
  onDuelEdge?:(move?:boolean)=>void;
  private readonly el: HTMLElement;
  private readonly handlers: [EventTarget, string, EventListener, AddEventListenerOptions | undefined][] = [];
  private readonly keys = new Set<string>();
  private readonly keyStick: StickState = { active: false, cx: 0, cy: 0, x: 0, y: 0, dx: 0, dy: 1, mag: 0 };
  private readonly keyAim: StickState = { active: false, cx: 0, cy: 0, x: 0, y: 0, dx: 0, dy: 0, mag: 0 };
  private eDownAt = -1;
  private eDropSent = false;
  /** Вызывается при Esc / P. */
  onPauseKey: (() => void) | null = null;
  /**
   * Часы касаний, мс. По умолчанию — время события (точнее времени обработки, когда события
   * приходят пачкой перед кадром); покадровая съёмка подставляет игровые часы с ровным шагом.
   */
  clock: (() => number) | null = null;
  private readonly aimOut: AimSample & { keyX: number; keyY: number } = { active: false, dx: 0, dy: 0, span: 0, speed: 0, seq: 0, keyX: 0, keyY: 0 };

  constructor(el: HTMLElement) {
    this.el = el;
    const on = (t: EventTarget, type: string, fn: EventListener, opts?: AddEventListenerOptions) => {
      t.addEventListener(type, fn, opts);
      this.handlers.push([t, type, fn, opts]);
    };
    on(el, 'pointerdown', (e) => this.down(e as PointerEvent));
    on(window, 'pointermove', (e) => this.move(e as PointerEvent), { passive: true });
    on(window, 'pointerup', (e) => this.up(e as PointerEvent));
    on(window, 'pointercancel', (e) => {this.rec.post('cancel', this.sample(e as PointerEvent)); this.onDuelEdge?.()});
    on(el, 'lostpointercapture', (e) => this.lost(e as PointerEvent));
    on(window, 'blur', () => this.cancelAll());
    on(document, 'visibilitychange', () => {
      if (document.hidden) this.cancelAll();
    });
    on(window, 'orientationchange', () => this.cancelAll());
    on(el, 'contextmenu', (e) => e.preventDefault());
    on(window, 'keydown', (e) => {this.keyDown(e as KeyboardEvent); this.onDuelEdge?.()});
    on(window, 'keyup', (e) => {this.keyUp(e as KeyboardEvent); this.onDuelEdge?.()});
    this.resize();
    on(window, 'resize', () => this.resize());
  }

  get enabled(): boolean {
    return this.rec.enabled;
  }
  set enabled(v: boolean) {
    if (!v) this.cancelAll();
    this.rec.enabled = v;
  }

  set sensitivity(v: number) {
    this.rec.sensitivity = v;
  }
  set swipeThreshold(v: number) {
    this.rec.swipeThreshold = v;
  }
  set leftHanded(v: boolean) {
    if (this.rec.leftHanded !== v) this.cancelAll();
    this.rec.leftHanded = v;
  }

  resize(): void {
    this.rec.setViewport(window.innerWidth, window.innerHeight);
  }

  /** Текущее состояние джойстика (касание имеет приоритет над клавиатурой). */
  get state(): StickState {
    if (this.rec.stick.active) return this.rec.stick;
    this.updateKeyStick();
    return this.keyStick;
  }

  get armed(): boolean {
    return this.rec.armed;
  }

  /** Время события ввода, мс (в той же шкале, что performance.now()). */
  private now(e?: Event): number {
    if (this.clock) return this.clock();
    const pn = performance.now();
    const ts = e?.timeStamp ?? 0;
    return ts > 0 && Math.abs(ts - pn) < 1000 ? ts : pn;
  }

  /** Единица хода площадки оружия: доля меньшей стороны игровой области (чувствительность не зависит от экрана). */
  aimUnit(): number {
    return 1 / Math.max(1, Math.min(this.rec.width, this.rec.height));
  }

  /** Часы касаний сейчас, мс. */
  private clockNow(): number {
    return this.clock ? this.clock() : performance.now();
  }

  /**
   * Начало физического тика: распознаватель получает события касания и команды кнопок до отсечки тика.
   * ticksAfter — сколько тиков кадра ещё впереди, tickMs — длина тика, мс (кадр с несколькими тиками делит события
   * между ними по времени).
   */
  beginTick(ticksAfter = 0, tickMs = 1000 / 60): void {
    this.rec.advance(this.clockNow(), ticksAfter, tickMs);
  }

  /** Конец кадра: оставшиеся события (кадр без тиков — остановка времени, пауза) идут в распознаватель для HUD. */
  flushAll(): void {
    this.rec.advance(this.clockNow(), 0);
  }

  /**
   * Ход по площадке оружия за физический тик (касание) и наклон клавиш I/J/K/L (скоростной канал:
   * удержание клавиши ведёт кончик с постоянной скоростью). Вызывается один раз за тик; ticksAfter и tickMs — как у
   * beginTick (часы тика — на ticksAfter тиков раньше часов кадра: по ним гаснет скорость стоящего пальца).
   */
  consumeAim(ticksAfter = 0, tickMs = 1000 / 60): AimSample & { keyX: number; keyY: number } {
    const o = this.aimOut;
    this.rec.consumeAim(this.clockNow() - ticksAfter * tickMs, o);
    o.keyX = 0;
    o.keyY = 0;
    if (!o.active && this.rec.enabled) {
      const k = this.keys;
      let x = 0, y = 0;
      if (k.has('KeyJ')) x -= 1;
      if (k.has('KeyL')) x += 1;
      if (k.has('KeyI')) y -= 1;
      if (k.has('KeyK')) y += 1;
      const len = Math.hypot(x, y);
      if (len > 1e-6) {
        const m = k.has('ShiftLeft') || k.has('ShiftRight') ? 0.45 : 1;
        o.keyX = (x / len) * m;
        o.keyY = (y / len) * m;
      }
    }
    return o;
  }

  /** Клавиши I/J/K/L удерживаются (ручное ведение без касания). */
  get aimKeysHeld(): boolean {
    const k = this.keys;
    return k.has('KeyJ') || k.has('KeyL') || k.has('KeyI') || k.has('KeyK');
  }

  /** Правый стик оружия: касание имеет приоритет над клавишами I/J/K/L. */
  get aimState(): StickState {
    if (this.rec.aim.active) return this.rec.aim;
    const k = this.keys;
    let x = 0, y = 0;
    if (k.has('KeyJ')) x -= 1;
    if (k.has('KeyL')) x += 1;
    if (k.has('KeyI')) y -= 1;
    if (k.has('KeyK')) y += 1;
    const s = this.keyAim;
    const len = Math.hypot(x, y);
    if (!this.rec.enabled || len < 1e-6) {
      s.active = k.has('KeyJ') || k.has('KeyL') || k.has('KeyI') || k.has('KeyK');
      s.mag = 0;
      s.dx = 0;
      s.dy = 0;
      return s;
    }
    s.active = true;
    s.dx = x / len;
    s.dy = y / len;
    s.mag = k.has('ShiftLeft') || k.has('ShiftRight') ? 0.45 : 1;
    return s;
  }

  push(cmd: InputCommand): void {
    this.rec.push(cmd);
  }

  /** Команда кнопки HUD: идёт в очередь касаний со временем в часах касаний (тик получает её по времени нажатия). */
  pushTouch(cmd: InputCommand): void {
    this.rec.postCommand({ ...cmd, t: this.now() });
    this.onDuelEdge?.();
  }

  drain(out?: InputCommand[]): InputCommand[] {
    // удержание E на клавиатуре — сброс предмета
    if (this.eDownAt >= 0 && !this.eDropSent && performance.now() - this.eDownAt >= 400) {
      this.eDropSent = true;
      this.rec.push({ kind: 'drop', t: performance.now() });
    }
    return this.rec.drain(out);
  }

  /** Пауза, фон, поворот, конец боя: оба указателя и ожидающие команды очищаются. */
  cancelAll(): void {
    for (const id of [this.rec.moveId, this.rec.attackTouch?.id]) {
      if (id === null || id === undefined) continue;
      try {
        if (this.el.hasPointerCapture(id)) this.el.releasePointerCapture(id);
      } catch {
        /* ignore */
      }
    }
    this.rec.cancelAll();
    this.keys.clear();
    this.eDownAt = -1;
  }

  /** Совместимость со старым интерфейсом. */
  cancel(): void {
    this.cancelAll();
  }

  private down(e: PointerEvent): void {
    if (!this.rec.enabled) return;
    if (e.pointerType === 'mouse' && e.button === 2) {
      // правая кнопка мыши — отбив
      this.rec.push({ kind: 'parry', t: performance.now() });
      this.onDuelEdge?.();
      e.preventDefault();
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // касание идёт в очередь до тика (зону и занятость решает распознаватель); захват указателя — сразу
    this.onDuelEdge?.();
    this.rec.post('down', this.sample(e));
    this.onDuelEdge?.();
    try {
      this.el.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    e.preventDefault();
  }

  private sample(e: PointerEvent): { id: number; x: number; y: number; t: number } {
    return { id: e.pointerId, x: e.clientX, y: e.clientY, t: this.now(e) };
  }

  private move(e: PointerEvent): void {
    this.rec.post('move', this.sample(e));
    if(this.rec.moveId===e.pointerId||this.rec.attackTouch?.id===e.pointerId)this.onDuelEdge?.(true);
  }

  private up(e: PointerEvent): void {
    this.onDuelEdge?.();
    this.rec.post('up', this.sample(e));
    this.onDuelEdge?.();
  }

  private lost(e: PointerEvent): void {
    // захват теряется и при обычном отпускании (после pointerup) — тогда указатель уже свободен
    this.rec.post('cancel', this.sample(e));
    this.onDuelEdge?.();
  }

  /** Удары клавишами (для безоружного бойца и быстрых шаблонных дуг): F — центр, R/V — верх/низ, Q/T — бока. */
  private static readonly ATTACK_KEYS: Record<string, AttackDir> = {
    KeyF: 'center', KeyR: 'high', KeyV: 'low', KeyQ: 'left', KeyT: 'right',
  };

  private keyDown(e: KeyboardEvent): void {
    const tgt = e.target as HTMLElement | null;
    if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'SELECT')) return;
    if (e.code === 'Escape' || e.code === 'KeyP') {
      if (!e.repeat) this.onPauseKey?.();
      return;
    }
    if (!this.rec.enabled) return;
    const dir = TouchControls.ATTACK_KEYS[e.code];
    if (dir) {
      if (!e.repeat) this.rec.push({ kind: 'attack', dir, t: performance.now() });
      e.preventDefault();
      return;
    }
    if (e.code === 'Space') {
      if (!e.repeat) this.rec.push({ kind: 'parry', t: performance.now() });
      e.preventDefault();
      return;
    }
    if (e.code === 'KeyE') {
      if (!e.repeat) {
        this.rec.push({ kind: 'pickup', t: performance.now() });
        this.eDownAt = performance.now();
        this.eDropSent = false;
      }
      return;
    }
    this.keys.add(e.code);
    if (e.code.startsWith('Arrow')) e.preventDefault();
  }

  private keyUp(e: KeyboardEvent): void {
    this.keys.delete(e.code);
    if (e.code === 'KeyE') this.eDownAt = -1;
  }

  private updateKeyStick(): void {
    const k = this.keys;
    let x = 0, y = 0;
    if (k.has('KeyA') || k.has('ArrowLeft')) x -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) x += 1;
    if (k.has('KeyW') || k.has('ArrowUp')) y -= 1;
    if (k.has('KeyS') || k.has('ArrowDown')) y += 1;
    const s = this.keyStick;
    const len = Math.hypot(x, y);
    if (!this.rec.enabled || len < 1e-6) {
      s.active = false;
      s.mag = 0;
      return;
    }
    s.active = true;
    s.dx = x / len;
    s.dy = y / len;
    s.mag = k.has('ShiftLeft') || k.has('ShiftRight') ? 0.4 : 1;
  }

  dispose(): void {
    for (const [t, type, fn, opts] of this.handlers) t.removeEventListener(type, fn, opts);
    this.handlers.length = 0;
  }
}
