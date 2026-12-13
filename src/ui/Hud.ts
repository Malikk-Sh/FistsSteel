import { button, h } from './dom';
import type { StickState, TwoThumb } from '../input/TwoThumb';
import type { Fighter } from '../sim/fighter/Fighter';
import type { AttackDir } from '../sim/fighter/Intent';
import { SEG_IDS, SegId } from '../sim/body/skeleton';

/** Положения сегментов на маленьком силуэте (координаты SVG 56×92). */
const SIL: Record<SegId, { x: number; y: number; w: number; h: number; r?: number }> = {
  head: { x: 21, y: 2, w: 14, h: 14, r: 7 },
  chest: { x: 17, y: 18, w: 22, h: 18, r: 4 },
  lumbar: { x: 19, y: 36, w: 18, h: 7, r: 3 },
  pelvis: { x: 18, y: 43, w: 20, h: 9, r: 3 },
  upperArmL: { x: 40, y: 19, w: 6, h: 15, r: 3 },
  foreArmL: { x: 42, y: 35, w: 6, h: 13, r: 3 },
  handL: { x: 42, y: 49, w: 7, h: 6, r: 3 },
  upperArmR: { x: 10, y: 19, w: 6, h: 15, r: 3 },
  foreArmR: { x: 8, y: 35, w: 6, h: 13, r: 3 },
  handR: { x: 7, y: 49, w: 7, h: 6, r: 3 },
  thighL: { x: 29, y: 53, w: 8, h: 17, r: 3 },
  shinL: { x: 29, y: 71, w: 7, h: 15, r: 3 },
  footL: { x: 29, y: 86, w: 10, h: 5, r: 2 },
  thighR: { x: 19, y: 53, w: 8, h: 17, r: 3 },
  shinR: { x: 20, y: 71, w: 7, h: 15, r: 3 },
  footR: { x: 17, y: 86, w: 10, h: 5, r: 2 },
};

export interface HudCallbacks {
  onPause(): void;
  /** Отбив: время события касания (мс). */
  onParry(t: number): void;
  onPickup(t: number): void;
  onDrop(t: number): void;
  /** Тренировка: повторить один обмен. */
  onReset: (() => void) | null;
}

const ARROW: Record<AttackDir, string> = { center: '•', high: '↑', low: '↓', left: '←', right: '→' };

/** Нарисованный круг стика не выходит за край экрана (центр команды при этом остаётся под пальцем). */
function clampDraw(v: number, r: number, max: number): number {
  return Math.min(Math.max(v, r), max - r);
}

/**
 * HUD альбомного боя: слева — плавающий джойстик, справа — стик клинка (без оружия — зона жестов),
 * кнопка отбива у правого большого пальца и контекстное действие «Взять / Бросить».
 * Режим для левшей зеркально меняет размещение.
 */
export class Hud {
  readonly root: HTMLElement;
  private level: HTMLElement;
  private waves: HTMLElement;
  private pickupBtn: HTMLButtonElement;
  private pickupFill: HTMLElement;
  private pickupLabel: HTMLElement;
  private parryBtn: HTMLButtonElement;
  private parryLabel: HTMLElement;
  private resetBtn: HTMLButtonElement | null = null;
  private hintEl: HTMLElement;
  private injury: SVGSVGElement;
  private injuryRects = new Map<SegId, SVGRectElement>();
  private injuryUntil = 0;
  private stick: HTMLElement;
  private stickBase: HTMLElement;
  private stickKnob: HTMLElement;
  /** Правый стик оружия (у вооружённого бойца вместо зоны жестов). */
  private aim: HTMLElement;
  private aimBase: HTMLElement;
  private aimKnob: HTMLElement;
  private aimDir: HTMLElement;
  private aimCaption: HTMLElement;
  private range: 'far' | 'near' | 'turn' | null = null;
  private atk: HTMLElement;
  private atkRing: HTMLElement;
  private atkCaption: HTMLElement;
  private atkArrows: Record<AttackDir, HTMLElement>;
  private edges: HTMLElement[] = [];
  private pickupMode: 'take' | 'drop' | null = null;
  private holdStart = -1;
  private hintText = '';
  /** Учебная цель боя (видна с начала). */
  private goal: HTMLElement;
  private parryKind = '';
  private parryFlashUntil = 0;
  private mirror = false;

  constructor(parent: HTMLElement, private cb: HudCallbacks) {
    this.level = h('div', { class: 'level' }, 'Бой 01');
    this.waves = h('div', { class: 'waves hidden' }, '');
    this.goal = h('div', { class: 'goal hidden' }, '');
    const top = h('div', { class: 'top' }, this.level, this.waves, this.goal);
    const pause = button('', 'pause', () => cb.onPause());
    pause.setAttribute('aria-label', 'Пауза');
    pause.append(h('i'), h('i'));
    // контекстное действие
    this.pickupLabel = h('span', {}, 'Взять');
    this.pickupFill = h('div', { class: 'fill' });
    this.pickupBtn = h('button', { class: 'pickup hidden', type: 'button' }, this.pickupLabel, this.pickupFill);
    this.pickupBtn.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (this.pickupMode === 'take') cb.onPickup(performance.now());
      else if (this.pickupMode === 'drop') this.holdStart = performance.now();
    });
    const endHold = () => {
      this.holdStart = -1;
      this.pickupFill.style.width = '0%';
    };
    this.pickupBtn.addEventListener('pointerup', endHold);
    this.pickupBtn.addEventListener('pointerleave', endHold);
    this.pickupBtn.addEventListener('pointercancel', endHold);
    // отбив: срабатывает на касание (точность окна важнее отпускания)
    this.parryLabel = h('span', {}, 'Отбив');
    this.parryBtn = h('button', { class: 'parry', type: 'button', 'aria-label': 'Отбив' }, h('i', { class: 'shield-ico' }), this.parryLabel);
    this.parryBtn.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      this.parryFlashUntil = performance.now() + 160;
      cb.onParry(performance.now());
    });
    this.parryBtn.addEventListener('contextmenu', (e) => e.preventDefault());
    this.hintEl = h('div', { class: 'hint hidden' });
    this.injury = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.injury.setAttribute('viewBox', '0 0 56 92');
    this.injury.setAttribute('class', 'injury');
    this.injury.style.opacity = '0';
    for (const id of SEG_IDS) {
      const s = SIL[id];
      const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      r.setAttribute('x', String(s.x)); r.setAttribute('y', String(s.y));
      r.setAttribute('width', String(s.w)); r.setAttribute('height', String(s.h));
      r.setAttribute('rx', String(s.r ?? 2));
      r.setAttribute('fill', '#f4ecdc');
      r.setAttribute('stroke', '#1f2a33');
      r.setAttribute('stroke-width', '1');
      this.injury.append(r);
      this.injuryRects.set(id, r);
    }
    this.root = h('div', { class: 'layer', id: 'hud' }, top, pause, this.parryBtn, this.pickupBtn, this.hintEl);
    if (cb.onReset) {
      this.resetBtn = button('↺ Обмен', 'reset', () => cb.onReset?.());
      this.resetBtn.setAttribute('aria-label', 'Повторить обмен');
      this.root.append(this.resetBtn);
    }
    this.root.append(this.injury);
    for (let i = 0; i < 4; i++) {
      const e = h('div', { class: 'edge hidden' });
      this.edges.push(e);
      this.root.append(e);
    }
    this.stickBase = h('div', { class: 'base' });
    this.stickKnob = h('div', { class: 'knob' });
    this.stick = h('div', { id: 'stick', class: 'idle' }, this.stickBase, this.stickKnob);
    // зона удара: подсказка направлений и отклик пальца
    this.atkArrows = {
      center: h('b', { class: 'a-center' }, ARROW.center),
      high: h('b', { class: 'a-high' }, ARROW.high),
      low: h('b', { class: 'a-low' }, ARROW.low),
      left: h('b', { class: 'a-left' }, ARROW.left),
      right: h('b', { class: 'a-right' }, ARROW.right),
    };
    this.atkRing = h('div', { class: 'ring' }, ...Object.values(this.atkArrows));
    this.atkCaption = h('div', { class: 'cap' });
    this.atk = h('div', { id: 'atkzone', class: 'idle' }, this.atkRing, this.atkCaption);
    // площадка оружия: встаёт под палец, ход пальца ведёт кисть; стрелка у пальца — скорость хода
    this.aimDir = h('div', { class: 'dir' });
    this.aimBase = h('div', { class: 'base' });
    this.aimKnob = h('div', { class: 'knob' }, this.aimDir);
    this.aimCaption = h('div', { class: 'cap' });
    this.aim = h('div', { id: 'aimstick', class: 'idle hidden' }, this.aimBase, this.aimKnob, this.aimCaption);
    parent.append(this.root, this.stick, this.atk, this.aim);
  }

  setVisible(v: boolean): void {
    this.root.classList.toggle('hidden', !v);
    this.stick.classList.toggle('hidden', !v);
    this.atk.classList.toggle('hidden', !v);
    this.aim.classList.toggle('off', !v);
  }

  setMirror(m: boolean): void {
    this.mirror = m;
    this.root.classList.toggle('mirror', m);
    this.atk.classList.toggle('mirror', m);
    this.aim.classList.toggle('mirror', m);
  }

  /** Учебная цель боя: видна с начала, отмечается при выполнении. */
  setGoal(text: string, done = false): void {
    if (this.goal.textContent !== text) this.goal.textContent = text;
    this.goal.classList.toggle('hidden', !text);
    this.goal.classList.toggle('done', done);
  }

  setLevel(text: string): void {
    this.level.textContent = text;
  }

  setWaves(total: number, index: number): void {
    if (total <= 1) {
      this.waves.classList.add('hidden');
      return;
    }
    this.waves.classList.remove('hidden');
    this.waves.textContent = `Волна ${index + 1}/${total}`;
  }

  /** Подпись кнопки защиты по снаряжению: отбив клинком, блок молотом/кулаками, щит. */
  setParryKind(kind: 'parry' | 'block' | 'shield'): void {
    if (this.parryKind === kind) return;
    this.parryKind = kind;
    this.parryLabel.textContent = kind === 'parry' ? 'Отбив' : kind === 'shield' ? 'Щит' : 'Блок';
  }

  highlightParry(on: boolean): void {
    this.parryBtn.classList.toggle('pulse', on);
  }

  showHint(text: string): void {
    if (this.hintText === text) return;
    this.hintText = text;
    if (!text) {
      this.hintEl.classList.add('hidden');
      return;
    }
    this.hintEl.textContent = text;
    this.hintEl.classList.remove('hidden');
  }

  /** Контекстное действие: 'take' — тап, 'drop' — удержание 400 мс. */
  setPickup(mode: 'take' | 'drop' | null): void {
    if (this.pickupMode === mode) return;
    this.pickupMode = mode;
    this.holdStart = -1;
    this.pickupFill.style.width = '0%';
    if (!mode) {
      this.pickupBtn.classList.add('hidden');
      return;
    }
    this.pickupBtn.classList.remove('hidden');
    this.pickupBtn.classList.toggle('drop', mode === 'drop');
    this.pickupLabel.textContent = mode === 'take' ? 'Взять' : 'Бросить';
  }

  injure(seg: SegId, now: number): void {
    this.injuryUntil = now + 1.2;
    const r = this.injuryRects.get(seg);
    if (r) {
      r.setAttribute('stroke', '#c0392b');
      r.setAttribute('stroke-width', '2.4');
    }
  }

  update(now: number, stick: StickState, rec: TwoThumb, hero: Fighter | null, enemy: Fighter | null, edgePoints: { x: number; y: number; ang: number }[]): void {
    const W = window.innerWidth, Hh = window.innerHeight;
    // джойстик
    if (stick.active && rec.moveId !== null) {
      this.stick.classList.remove('idle');
      // центр команды под пальцем; нарисованный круг сдвигается внутрь экрана
      const bx = clampDraw(stick.cx, 60, W), by = clampDraw(stick.cy, 60, Hh);
      this.stickBase.style.left = `${bx}px`;
      this.stickBase.style.top = `${by}px`;
      const R = 42;
      const dx = stick.dx * stick.mag * R, dy = stick.dy * stick.mag * R;
      this.stickKnob.style.left = `${bx + dx}px`;
      this.stickKnob.style.top = `${by + dy}px`;
    } else {
      this.stick.classList.add('idle');
      const x = this.mirror ? W - 104 : 104;
      const y = Hh - 96;
      this.stickBase.style.left = `${x}px`;
      this.stickBase.style.top = `${y}px`;
      this.stickKnob.style.left = `${x}px`;
      this.stickKnob.style.top = `${y}px`;
    }
    // правая зона: стик оружия у вооружённого бойца, жесты — у безоружного
    const stickMode = rec.hasAimPad;
    const analog = rec.rightMode === 'analog';
    // Подсказка дистанции не влияет на физику. С небольшим запасом на
    // шаг и дыхание, чтобы кольцо не мигало у границы досягаемости.
    const weapon = hero?.weaponProfile();
    if (analog && hero && enemy && weapon && hero.motor.mode === 'stand') {
      const a = hero.pelvisPos(), b = enemy.pelvisPos(), yaw = hero.motor.heading;
      const d = hero.distTo(enemy);
      const forward = ((b.x - a.x) * Math.sin(yaw) + (b.z - a.z) * Math.cos(yaw)) / Math.max(0.01, d);
      const far = d > weapon.reach + (this.range === 'near' ? 0.48 : 0.36);
      this.range = far ? 'far' : forward < (this.range === 'turn' ? 0.38 : 0.24) ? 'turn' : 'near';
    } else this.range = null;
    this.aim.classList.toggle('near', this.range === 'near');
    this.aim.classList.toggle('level', analog && rec.aim.active && (hero?.arms.levelSweep ?? 0) > 0.8 && Math.abs(rec.aim.dy * rec.aim.mag) < 0.32);
    const hint = !analog ? 'веди кисть · быстрый ход — удар'
      : this.range === 'far' ? 'подойди ближе' : this.range === 'turn'
        ? (rec.aim.active ? 'отпусти стик меча' : 'шагни к врагу')
      : '↔ сбоку    ↓ сверху';
    if (this.aimCaption.textContent !== hint) this.aimCaption.textContent = hint;
    this.aim.classList.toggle('hidden', !stickMode);
    this.atk.classList.toggle('gone', stickMode);
    if (stickMode) {
      const radius = analog ? rec.aimRadius : 58;
      this.aimBase.style.width = this.aimBase.style.height = `${radius * 2}px`;
      this.aimBase.style.margin = `${-radius}px 0 0 ${-radius}px`;
      const knobTravel = Math.max(12, radius - 16);
      const s = rec.aim;
      if (s.active) {
        this.aim.classList.remove('idle');
        const bx = analog ? rec.fixedAimX : clampDraw(s.cx, 62, W);
        const by = analog ? rec.fixedAimY : clampDraw(s.cy, 62, Hh);
        this.aimBase.style.left = `${bx}px`;
        this.aimBase.style.top = `${by}px`;
        // точка — там, где палец: стрелка показывает направление движения кисти
        this.aimKnob.style.left = `${analog ? bx + s.dx * s.mag * knobTravel : clampDraw(s.x, 26, W)}px`;
        this.aimKnob.style.top = `${analog ? by + s.dy * s.mag * knobTravel : clampDraw(s.y, 26, Hh)}px`;
        // Ручка показывает положение, штрих — ход пальца. При реверсе
        // направление меняется ещё до перехода на другую половину круга.
        const speed = analog ? Math.min(1, rec.aimSpeedAt(performance.now()) / 520) : s.mag;
        const angle = analog ? Math.atan2(rec.track.vy, rec.track.vx) : Math.atan2(s.dy, s.dx);
        this.aimDir.style.opacity = speed > 0.05 ? `${0.35 + 0.65 * speed}` : '0';
        this.aimDir.style.transform = `rotate(${angle}rad) scaleX(${0.4 + 0.9 * speed})`;
      } else {
        this.aim.classList.add('idle');
        const x = analog ? rec.fixedAimX : this.mirror ? 150 : W - 196;
        const y = analog ? rec.fixedAimY : Hh - 150;
        this.aimBase.style.left = `${x}px`;
        this.aimBase.style.top = `${y}px`;
        this.aimKnob.style.left = `${x}px`;
        this.aimKnob.style.top = `${y}px`;
        this.aimDir.style.opacity = '0';
      }
    }
    // зона удара: кольцо у пальца, вспышка подтверждённого направления
    const a = rec.attackTouch;
    const sword = rec.rightMode === 'sword';
    this.atk.classList.toggle('sword', sword);
    const arms = hero?.arms;
    let caption = 'тап — удар · свайп — направление';
    if (sword) {
      if (arms?.buffered === 'left' || arms?.buffered === 'right') caption = 'Следом боковой удар';
      else if (arms?.buffered === 'center') caption = 'Следом рубящий удар';
      else if (arms && now - arms.lastRejectedAt < 0.22) caption = 'Рано для удара';
      else if (arms && (arms.wState === 'strike' || arms.wState === 'prep' || arms.wState === 'side')) {
        caption = arms.attackDir === 'center' ? 'Рубящий удар' : arms.attackDir === 'left' || arms.attackDir === 'right' ? 'Боковой удар' : 'Удар';
      } else if (arms?.wState === 'recover' || arms?.wState === 'parried') caption = 'Возврат в стойку';
      else if (rec.armed) caption = 'Замах · проведи вниз';
      else caption = '↑ замах · ↓ рубящий · ↔ боковой';
    }
    if (this.atkCaption.textContent !== caption) this.atkCaption.textContent = caption;
    const flash = !sword && rec.lastAttack && performance.now() - rec.lastAttack.t < 260 ? rec.lastAttack.dir : null;
    if (a) {
      this.atk.classList.remove('idle');
      this.atkRing.style.left = `${sword ? clampDraw(a.x, 54, W) : a.sx}px`;
      this.atkRing.style.top = `${sword ? clampDraw(a.y, 54, Hh) : a.sy}px`;
    } else if (!flash) {
      this.atk.classList.add('idle');
      this.atkRing.style.left = `${this.mirror ? 150 : W - 196}px`;
      this.atkRing.style.top = `${Hh - 150}px`;
    }
    for (const d of Object.keys(this.atkArrows) as AttackDir[]) this.atkArrows[d].classList.toggle('on', flash === d || (a?.confirmed === true && a.dir === d));
    this.parryBtn.classList.toggle('pressed', performance.now() < this.parryFlashUntil);
    // удержание «Бросить»
    if (this.pickupMode === 'drop' && this.holdStart > 0) {
      const k = Math.min(1, (performance.now() - this.holdStart) / 400);
      this.pickupFill.style.width = `${k * 100}%`;
      if (k >= 1) {
        this.holdStart = -1;
        this.pickupFill.style.width = '0%';
        this.cb.onDrop(performance.now());
      }
    }
    // силуэт травмы
    if (hero) {
      const show = now < this.injuryUntil;
      this.injury.style.opacity = show ? '1' : '0';
      if (show) {
        for (const id of SEG_IDS) {
          const r = this.injuryRects.get(id)!;
          const s = hero.rag.seg[id];
          const fill = !s.attached ? 'rgba(192,57,43,0.15)' : s.actuator === 'off' ? '#5b6670' : s.actuator === 'weak' ? '#f2b33d' : s.deepCuts > 0 ? '#f1c9a8' : '#f4ecdc';
          r.setAttribute('fill', fill);
          if (now >= this.injuryUntil - 0.05) {
            r.setAttribute('stroke', '#1f2a33');
            r.setAttribute('stroke-width', '1');
          }
        }
      }
    }
    void enemy;
    // краевые индикаторы внекадровой угрозы
    for (let i = 0; i < this.edges.length; i++) {
      const e = this.edges[i];
      const p = edgePoints[i];
      if (!p) {
        e.classList.add('hidden');
        continue;
      }
      e.classList.remove('hidden');
      e.style.left = `${p.x - 12}px`;
      e.style.top = `${p.y - 11}px`;
      e.style.transform = `rotate(${p.ang}rad)`;
    }
  }

  dispose(): void {
    this.root.remove();
    this.stick.remove();
    this.aim.remove();
    this.atk.remove();
  }
}
