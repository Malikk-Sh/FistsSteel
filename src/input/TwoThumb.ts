import type { AttackDir } from '../sim/fighter/Intent';

/**
 * Распознавание управления двумя большими пальцами без привязки к DOM (проверяется в Node).
 *
 * - Левая зона: плавающий джойстик. Палец, начавший движение, управляет только ходьбой
 *   до конца своего касания, даже если пересёк границу зон.
 * - Меч: ход вниз — рубящий, вбок — боковой, вверх — поднять кисть.
 * - Молот и свободная кисть — плавающая площадка оружия: относительное позиционное управление.
 *   Новые смещения пальца копятся между физическими тиками вместе со временем движения и потребляются
 *   один раз; касание без смещения удерживает позу, остановка пальца останавливает цель.
 * - Правая зона у безоружного: тап — центральный удар, свайп за порогом — высокий / низкий / боковой.
 *   Первый уверенный вектор фиксируется; отпускание после подтверждения не дублирует удар.
 * - Отбив, подбор и сброс приходят от кнопок через push().
 * Команды копятся в очереди и потребляются по одной за тик (быстрый тап между тиками сохраняется).
 * Режим для левшей меняет зоны местами; направления свайпов остаются экранными.
 */

export type InputCommand =
  | { kind: 'attack'; dir: AttackDir; t: number; touch?: true }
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
type RightMode = 'stick' | 'gesture' | 'sword' | 'analog';

/** Ход пальца по площадке оружия между потреблениями. */
export interface AimTrack {
  /** Новый ход пальца с прошлого потребления, CSS px (x вправо, y вниз). */
  dx: number;
  dy: number;
  /** Время движения, за которое набран этот ход, с: сумма интервалов событий, каждый не длиннее 33 мс. */
  span: number;
  /** Время последнего события с ходом пальца, мс. */
  lastT: number;
  /** Сглаженная скорость пальца, CSS px/с. */
  vx: number;
  vy: number;
  /** Номер касания площадки: растёт с каждым новым касанием. */
  seq: number;
}

/** Событие касания или команда кнопки, ждущие своего тика (время — в часах событий касания, мс). */
type Posted = { kind: 'down' | 'move' | 'up' | 'cancel'; p: PtrSample } | { kind: 'cmd'; cmd: InputCommand };

/** Снимок хода пальца для одного физического тика. */
export interface AimSample {
  active: boolean;
  dx: number;
  dy: number;
  span: number;
  /** Сглаженная скорость пальца на момент потребления, CSS px/с (стоящий палец — 0). */
  speed: number;
  seq: number;
}

/** Сглаживание скорости пальца, мс; затухание скорости после последнего хода, мс. */
const AIM_SMOOTH_MS = 35;
const AIM_DECAY_MS = 30;
/** Один интервал между событиями в сумме времени движения не длиннее этого, мс (палец мог стоять). */
const AIM_GAP_MS = 33;
/**
 * Палец считается стоящим, когда хода нет дольше полутора кадров (не меньше 12 и не больше 50 мс): при 30 кадрах/с
 * события идут раз в 33 мс, и ровный ход не должен гаснуть между ними — скорость руки не зависит от частоты кадров.
 */
const AIM_STILL_K = 1.5;
const AIM_STILL_MIN_MS = 12;
const AIM_STILL_MAX_MS = 50;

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
   * Площадка оружия: cx, cy — нарисованное основание (плывёт за далёким пальцем), x, y — палец,
   * dx, dy, mag — направление и доля скорости текущего хода (для HUD). В режиме 'stick' правая зона —
   * относительное ведение кисти (без ударов по тапу), в режиме 'gesture' — тап и свайп (безоружный).
   */
  readonly aim: StickState = { active: false, cx: 0, cy: 0, x: 0, y: 0, dx: 0, dy: 0, mag: 0 };
  /** Накопленный ход пальца по площадке оружия. */
  readonly track: AimTrack = { dx: 0, dy: 0, span: 0, lastT: 0, vx: 0, vy: 0, seq: 0 };
  /** События касания и команды кнопок до их тика: кадр с несколькими тиками отдаёт их по времени (advance). */
  private readonly posted: Posted[] = [];
  /** Последнее отданное распознавателю положение каждого указателя и время (для деления склеенного хода). */
  private readonly given = new Map<number, { x: number; y: number; t: number }>();
  /** Время последнего поставленного в очередь события каждого указателя, мс. */
  private readonly postedT = new Map<number, number>();
  /** Сглаженный промежуток между событиями непрерывного хода, мс (частота событий экрана; 0 — ещё не известен). */
  private evMs = 0;
  private mode: RightMode = 'stick';
  /** В этом ракурсе боковая ось бойца направлена влево по экрану. */
  flipSwordSides = false;
  private strokeX = 0;
  private strokeY = 0;

  get hasAimPad(): boolean { return this.mode === 'analog' || this.mode === 'stick'; }
  get rightMode() { return this.mode; }
  set rightMode(value: RightMode) {
    if (value === this.mode) return;
    if (this.attackTouch) this.cancel(this.attackTouch.id);
    else this.releaseAim();
    const pending = this.queue.findIndex(c => c.kind === 'attack' && c.touch);
    if (pending >= 0) this.queue.splice(pending, 1);
    this.lastAttack = null;
    this.mode = value;
  }

  aimRadius = 60;
  /** Размах текущего хода: выход за круг не создаёт мёртвого обратного пути. */
  private aimExtent = 60;
  private extentX = 0;
  private extentY = 0;

  get fixedAimX(): number {
    const inset = Math.min(196, this.width * 0.26);
    return this.leftHanded ? inset : this.width - inset;
  }

  get fixedAimY(): number {
    return Math.max(this.height * 0.5, this.height - 150);
  }
  /** Сглаженный интервал кадров игры, мс (события касания приходят с частотой кадров). */
  frameMs = 1000 / 60;
  moveId: number | null = null;
  attackTouch: AttackTouch | null = null;
  private readonly queue: InputCommand[] = [];
  /** Счётчики для проверок и отладки. */
  readonly stats = { attacks: 0, parries: 0, cancels: 0 };
  /** Последняя подтверждённая атака (для подсветки направления в HUD). */
  lastAttack: { dir: AttackDir; t: number } | null = null;

  setViewport(w: number, h: number): void {
    const width = Math.max(1, w), height = Math.max(1, h);
    if (this.mode === 'analog' && (width !== this.width || height !== this.height) && this.attackTouch) {
      this.cancel(this.attackTouch.id);
    }
    this.width = width;
    this.height = height;
  }

  /** Зона по экранной точке. Граница — середина экрана. */
  zoneAt(x: number): Zone {
    const left = x < this.width * 0.5;
    return left !== this.leftHanded ? 'move' : 'attack';
  }

  /** Палец лежит в зоне атаки и удар ещё не подтверждён: можно начинать подготовку кисти. */
  get armed(): boolean {
    if (this.mode === 'sword') return this.attackTouch?.dir === 'high';
    return !!this.attackTouch && !this.attackTouch.confirmed;
  }

  /** Касание поверхности. Возвращает зону, которая захватила указатель, или null. */
  down(p: PtrSample, zone: Zone = this.zoneAt(p.x)): Zone | null {
    if (!this.enabled) return null;
    if (zone === 'move') {
      if (this.moveId !== null) return null; // второй палец в зоне движения не перехватывает джойстик
      this.moveId = p.id;
      const s = this.stick;
      // центр команды — под пальцем (нарисованный круг HUD может быть сдвинут внутрь экрана)
      s.cx = p.x;
      s.cy = p.y;
      s.x = p.x;
      s.y = p.y;
      s.active = true;
      s.mag = 0;
      this.recompute();
      return 'move';
    }
    if (this.attackTouch) return null;
    if (this.mode === 'analog' && Math.hypot(p.x - this.fixedAimX, p.y - this.fixedAimY) > Math.max(56, this.aimRadius) + 18) return null;
    this.attackTouch = { id: p.id, sx: p.x, sy: p.y, x: p.x, y: p.y, t0: p.t, confirmed: false, dir: null };
    if (this.mode === 'sword') {
      this.strokeX = p.x;
      this.strokeY = p.y;
    }
    if (this.hasAimPad) {
      // новое касание само по себе удар не запускает: запоминается положение пальца, ход начинается с нуля
      const a = this.aim;
      a.cx = this.mode === 'analog' ? this.fixedAimX : p.x;
      a.cy = this.mode === 'analog' ? this.fixedAimY : p.y;
      a.x = p.x;
      a.y = p.y;
      a.active = true;
      a.mag = 0;
      a.dx = 0;
      a.dy = 0;
      if (this.mode === 'analog') { this.aimExtent = this.aimRadius; this.recomputeAim(); }
      const tr = this.track;
      tr.dx = 0;
      tr.dy = 0;
      tr.span = 0;
      tr.vx = 0;
      tr.vy = 0;
      tr.lastT = p.t;
      tr.seq++;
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
    if (this.hasAimPad) {
      this.trackAim(p);
      return;
    }
    if (this.mode === 'sword') {
      this.swordStroke(a, p);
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

  /** Направление фиксируется один раз. Новый замах отсчитывается от конца предыдущего хода. */
  private swordStroke(a: AttackTouch, p: PtrSample): void {
    const dx = p.x - this.strokeX, dy = p.y - this.strokeY;
    const ax = Math.abs(dx), ay = Math.abs(dy);
    if (Math.max(ax, ay) < 1.25 * Math.min(ax, ay)) return;
    const dir = ax > ay ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'high' : 'low');
    const continuing = dir === a.dir;
    if (!continuing && Math.max(ax, ay) < this.swipeThreshold) return;
    this.strokeX = p.x;
    this.strokeY = p.y;
    if (continuing) return;
    a.dir = dir;
    a.confirmed = true;
    if (dir === 'low') this.emitAttack('center', p.t);
    if (dir === 'left' || dir === 'right') {
      const side = this.flipSwordSides ? (dir === 'left' ? 'right' : 'left') : dir;
      this.emitAttack(side, p.t);
    }
  }

  up(p: PtrSample): void {
    if (p.id === this.moveId) {
      this.releaseMove();
      return;
    }
    const a = this.attackTouch;
    if (!a || a.id !== p.id) return;
    this.attackTouch = null;
    if (this.mode === 'sword') {
      this.swordStroke(a, p);
      return;
    }
    if (this.hasAimPad || this.aim.active) {
      // отпускание: удара нет, уже проведённый ход кисть доводит и останавливается
      if (this.aim.active) this.trackAim(p);
      this.releaseAim(false);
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
    this.posted.length = 0;
    this.given.clear();
    this.postedT.clear();
  }

  /**
   * Отпускание или отмена площадки. Отменённый (pointercancel, пауза) ход сбрасывается: он не должен
   * двигать кисть. Ход, набранный до обычного отпускания, остаётся — палец его уже провёл.
   */
  private releaseAim(drop = true): void {
    const a = this.aim;
    a.active = false;
    a.mag = 0;
    a.dx = 0;
    a.dy = 0;
    const tr = this.track;
    tr.vx = 0;
    tr.vy = 0;
    if (drop) {
      // отмена, пауза, поворот: проведённый ход сброшен, клинок встаёт там, где он есть (новый номер касания)
      tr.dx = 0;
      tr.dy = 0;
      tr.span = 0;
      tr.seq++;
    }
  }

  /** Новое смещение пальца по площадке: копится с временем движения, скорость сглаживается по времени событий. */
  private trackAim(p: PtrSample): void {
    const a = this.aim;
    const ddx = p.x - a.x;
    const ddy = p.y - a.y;
    a.x = p.x;
    a.y = p.y;
    if (this.mode === 'analog') {
      this.recomputeAim();
    } else {
      // В относительном режиме кольцо следует за пальцем, ввод считается по его смещению.
      const ox = a.x - a.cx, oy = a.y - a.cy;
      const length = Math.hypot(ox, oy);
      if (length > this.aimRadius) {
        const shift = (length - this.aimRadius) / length;
        a.cx += ox * shift;
        a.cy += oy * shift;
      }
    }
    if (ddx === 0 && ddy === 0) return;
    const tr = this.track;
    const gap = p.t - tr.lastT;
    // палец стоял (пауза дольше обычного интервала событий): прежняя скорость затухла
    const still = this.stillMs();
    const decay = Math.exp(-Math.max(0, gap - still) / AIM_DECAY_MS);
    tr.vx *= decay;
    tr.vy *= decay;
    // события с одной меткой времени (склеенные) не дают бесконечной скорости
    const dtE = Math.min(Math.max(gap, 4), Math.max(AIM_GAP_MS, still));
    tr.dx += ddx;
    tr.dy += ddy;
    tr.span += dtE / 1000;
    const k = 1 - Math.exp(-dtE / AIM_SMOOTH_MS);
    tr.vx += ((ddx * 1000) / dtE - tr.vx) * k;
    tr.vy += ((ddy * 1000) / dtE - tr.vy) * k;
    tr.lastT = p.t;
    if (this.mode === 'analog') return;
    const sp = Math.hypot(tr.vx, tr.vy);
    a.mag = Math.min(1, sp / 700);
    if (sp > 1e-3) {
      a.dx = tr.vx / sp;
      a.dy = tr.vy / sp;
    }
  }

  private recomputeAim(): void {
    const a = this.aim;
    a.cx = this.fixedAimX;
    a.cy = this.fixedAimY;
    const x = a.x - a.cx, y = a.y - a.cy;
    const length = Math.hypot(x, y);
    const dead = 4;
    // Крайний ход растягивает шкалу этого отклонения, но не сдвигает нейтраль.
    // Возврат от любой крайней точки сразу уменьшает команду; центр всегда даёт ноль.
    a.dx = length > dead ? x / length : 0;
    a.dy = length > dead ? y / length : 0;
    // Выход за край растягивает шкалу только в том направлении. Иначе,
    // пройдя на несколько пикселей выше центра, палец терял половину обратного хода.
    let same = a.dx * this.extentX + a.dy * this.extentY;
    if (same <= 0) this.aimExtent = this.aimRadius;
    if (length > this.aimRadius && length >= this.aimExtent) {
      this.aimExtent = length;
      this.extentX = a.dx;
      this.extentY = a.dy;
      same = 1;
    }
    const scale = this.aimRadius + Math.max(0, this.aimExtent - this.aimRadius) * same * same;
    a.mag = Math.max(0, Math.min(1, (length - dead) / Math.max(1, scale - dead)));
  }

  /** Сглаженная скорость пальца к моменту now (мс): стоящий палец быстро даёт ноль. */
  aimSpeedAt(now: number): number {
    const tr = this.track;
    const decay = Math.exp(-Math.max(0, now - tr.lastT - this.stillMs()) / AIM_DECAY_MS);
    return Math.hypot(tr.vx, tr.vy) * decay;
  }

  /** Сколько миллисекунд без хода палец ещё считается движущимся (полтора кадра, 12–50 мс). */
  stillMs(): number {
    return Math.min(AIM_STILL_MAX_MS, Math.max(AIM_STILL_MIN_MS, this.frameMs * AIM_STILL_K));
  }

  /** Отметить длительность кадра игры, мс (сглаживается; долгие провалы ограничены). */
  noteFrame(ms: number): void {
    if (!(ms > 0)) return;
    this.frameMs += (Math.min(ms, 50) - this.frameMs) * 0.2;
  }

  /**
   * Забрать ход пальца по площадке оружия за прошедший тик (вызывается один раз за физический тик).
   * Удержание без движения даёт нулевой ход; повторный вызов в том же кадре — тоже ноль.
   * now — часы этого тика, мс (по ним гаснет скорость стоящего пальца).
   */
  consumeAim(now: number, out: AimSample = { active: false, dx: 0, dy: 0, span: 0, speed: 0, seq: 0 }): AimSample {
    const tr = this.track;
    out.active = this.aim.active;
    out.dx = tr.dx;
    out.dy = tr.dy;
    out.span = tr.span;
    out.speed = this.aim.active ? this.aimSpeedAt(now) : 0;
    out.seq = tr.seq;
    tr.dx = 0;
    tr.dy = 0;
    tr.span = 0;
    // HUD: стрелка хода гаснет у стоящего пальца
    if (this.mode === 'stick' && this.aim.active) this.aim.mag = Math.min(1, out.speed / 700);
    return out;
  }

  /**
   * Поставить событие касания в очередь до тика (advance). Порядок событий сохраняется; прямые вызовы down/move/up
   * обрабатывают событие сразу.
   */
  post(kind: 'down' | 'move' | 'up' | 'cancel', p: PtrSample): void {
    if (kind === 'move') {
      // частота событий экрана: промежутки непрерывного хода одного пальца
      const prev = this.postedT.get(p.id);
      const gap = prev === undefined ? -1 : p.t - prev;
      if (gap >= 2 && gap <= this.stillMs()) this.evMs = this.evMs > 0 ? this.evMs + (gap - this.evMs) * 0.25 : gap;
    }
    if (kind === 'up' || kind === 'cancel') this.postedT.delete(p.id);
    else this.postedT.set(p.id, p.t);
    this.posted.push({ kind, p });
  }

  /** Команда кнопки HUD в очередь событий касания (t — в тех же часах, что и касания). */
  postCommand(cmd: InputCommand): void {
    this.posted.push({ kind: 'cmd', cmd });
  }

  /**
   * Отдать распознавателю события очереди до отсечки этого тика. now — часы, мс; ticksAfter — сколько тиков кадра ещё
   * впереди; tickMs — длина тика, мс. События кадра кончаются не раньше последнего из них и не раньше чем за кадр до
   * часов (в покадровой съёмке касания идут до шага часов); отсечка тика — на ticksAfter тиков раньше. Склеенный ход
   * длиннее тика (одно событие на кадр) делится на отсечке по времени. Тики кадра при 30 кадрах/с получают те же
   * события, что и при 60, на тик позже (события второй половины кадра раньше кадра не видны); последний тик — все.
   */
  advance(now: number, ticksAfter = 0, tickMs = 1000 / 60): void {
    const q = this.posted;
    if (!q.length) return;
    let cut = Infinity;
    if (ticksAfter > 0) {
      const last = q[q.length - 1];
      cut = Math.max(last.kind === 'cmd' ? last.cmd.t : last.p.t, now - this.frameMs) - ticksAfter * tickMs;
    }
    let n = 0;
    for (; n < q.length; n++) {
      const e = q[n];
      if ((e.kind === 'cmd' ? e.cmd.t : e.p.t) <= cut) {
        this.give(e);
        continue;
      }
      if (e.kind === 'move') {
        const g = this.given.get(e.p.id);
        if (g) {
          // интервал хода события: у непрерывного хода — от прошлого события, после стоянки — обычный промежуток
          // событий экрана (палец тронулся незадолго до события)
          const gap = e.p.t - g.t;
          const span = gap <= this.stillMs() ? gap : Math.min(gap, this.evMs > 0 ? this.evMs : this.frameMs);
          const s = e.p.t - span;
          if (span > tickMs && s < cut) {
            const f = (cut - s) / span;
            this.give({ kind: 'move', p: { id: e.p.id, x: g.x + (e.p.x - g.x) * f, y: g.y + (e.p.y - g.y) * f, t: cut } });
          }
        }
      }
      break;
    }
    if (n) q.splice(0, n);
  }

  private give(e: Posted): void {
    if (e.kind === 'cmd') {
      this.push(e.cmd);
      return;
    }
    const p = e.p;
    if (e.kind === 'down') {
      this.down(p);
      this.given.set(p.id, { x: p.x, y: p.y, t: p.t });
    } else if (e.kind === 'move') {
      this.move(p);
      const g = this.given.get(p.id);
      if (g) {
        g.x = p.x;
        g.y = p.y;
        g.t = p.t;
      }
    } else {
      if (e.kind === 'up') this.up(p);
      else this.cancel(p.id);
      this.given.delete(p.id);
    }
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
    this.push({ kind: 'attack', dir, t, touch: true });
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
    if (len > R) {
      const k = (len - R) / len;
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
