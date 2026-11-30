import { button, h } from './dom';
import type { StickState } from '../input/PointerInput';
import type { Fighter } from '../sim/fighter/Fighter';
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
  onHeight(h: 0 | 1 | 2): void;
  onPickup(): void;
  onDrop(): void;
}

export class Hud {
  readonly root: HTMLElement;
  private level: HTMLElement;
  private waves: HTMLElement;
  private heightBtns: HTMLButtonElement[] = [];
  private pickupBtn: HTMLButtonElement;
  private pickupFill: HTMLElement;
  private hintEl: HTMLElement;
  private injury: SVGSVGElement;
  private injuryRects = new Map<SegId, SVGRectElement>();
  private injuryUntil = 0;
  private stick: HTMLElement;
  private stickBase: HTMLElement;
  private stickKnob: HTMLElement;
  private stabHero: HTMLElement;
  private stabEnemy: HTMLElement;
  private stabWrap: HTMLElement;
  private edges: HTMLElement[] = [];
  private pickupMode: 'take' | 'drop' | null = null;
  private holdStart = -1;
  private holdTimer = 0;
  height: 0 | 1 | 2 = 1;
  private hintText = '';

  constructor(parent: HTMLElement, private cb: HudCallbacks) {
    this.level = h('div', { class: 'level' }, 'Бой 01');
    this.waves = h('div', { class: 'waves hidden' }, '');
    const top = h('div', { class: 'top' }, this.level, this.waves);
    const pause = button('', 'pause', () => cb.onPause());
    pause.setAttribute('aria-label', 'Пауза');
    pause.append(h('i'), h('i'));
    const heights = h('div', { class: 'heights' });
    const labels: [string, string][] = [['В', 'верх'], ['Ц', 'центр'], ['Н', 'низ']];
    labels.forEach(([l, s], i) => {
      const hv = (2 - i) as 0 | 1 | 2;
      const b = button('', '', () => this.setHeight(hv, true));
      b.append(document.createTextNode(l), h('small', {}, s));
      b.setAttribute('aria-label', `Высота: ${s}`);
      b.dataset.h = String(hv);
      heights.append(b);
      this.heightBtns.push(b);
    });
    this.pickupBtn = h('button', { class: 'pickup hidden', type: 'button' }, 'Взять');
    this.pickupFill = h('div', { class: 'fill' });
    this.pickupBtn.append(this.pickupFill);
    this.pickupBtn.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (this.pickupMode === 'take') cb.onPickup();
      else if (this.pickupMode === 'drop') this.holdStart = performance.now();
    });
    const endHold = () => {
      this.holdStart = -1;
      this.pickupFill.style.width = '0%';
    };
    this.pickupBtn.addEventListener('pointerup', endHold);
    this.pickupBtn.addEventListener('pointerleave', endHold);
    this.pickupBtn.addEventListener('pointercancel', endHold);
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
    this.stabHero = h('i', { style: 'width:100%' });
    this.stabEnemy = h('i', { style: 'width:100%' });
    this.stabWrap = h('div', { class: 'stab' }, h('div', { class: 'bar' }, this.stabHero), h('div', { class: 'bar enemy' }, this.stabEnemy));
    this.root = h('div', { class: 'layer', id: 'hud' }, top, pause, heights, this.pickupBtn, this.hintEl, this.stabWrap);
    this.root.append(this.injury);
    for (let i = 0; i < 4; i++) {
      const e = h('div', { class: 'edge hidden' });
      this.edges.push(e);
      this.root.append(e);
    }
    this.stickBase = h('div', { class: 'base' });
    this.stickKnob = h('div', { class: 'knob' });
    this.stick = h('div', { id: 'stick', class: 'idle' }, this.stickBase, this.stickKnob);
    parent.append(this.root, this.stick);
    this.setHeight(1, false);
  }

  setVisible(v: boolean): void {
    this.root.classList.toggle('hidden', !v);
    this.stick.classList.toggle('hidden', !v);
  }

  setMirror(m: boolean): void {
    this.root.classList.toggle('mirror', m);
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

  setHeight(hv: 0 | 1 | 2, user: boolean): void {
    this.height = hv;
    for (const b of this.heightBtns) b.classList.toggle('on', Number(b.dataset.h) === hv);
    if (user) {
      this.cb.onHeight(hv);
      for (const b of this.heightBtns) b.classList.remove('pulse');
    }
  }

  highlightHeight(hv: 0 | 1 | 2): void {
    for (const b of this.heightBtns) b.classList.toggle('pulse', Number(b.dataset.h) === hv);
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

  /** Кнопка подбора: 'take' — тап, 'drop' — удержание 400 мс. */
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
    this.pickupBtn.firstChild!.textContent = mode === 'take' ? 'Взять' : 'Бросить';
  }

  injure(seg: SegId, now: number): void {
    this.injuryUntil = now + 1.2;
    const r = this.injuryRects.get(seg);
    if (r) {
      r.setAttribute('stroke', '#c0392b');
      r.setAttribute('stroke-width', '2.4');
    }
  }

  update(now: number, stick: StickState, hero: Fighter | null, enemy: Fighter | null, edgePoints: { x: number; y: number; ang: number }[]): void {
    // джойстик
    if (stick.active) {
      this.stick.classList.remove('idle');
      this.stickBase.style.left = `${stick.cx}px`;
      this.stickBase.style.top = `${stick.cy}px`;
      const R = 40;
      const dx = stick.dx * stick.mag * R, dy = stick.dy * stick.mag * R;
      this.stickKnob.style.left = `${stick.cx + dx}px`;
      this.stickKnob.style.top = `${stick.cy + dy}px`;
    } else {
      this.stick.classList.add('idle');
      const mirror = this.root.classList.contains('mirror');
      const x = mirror ? window.innerWidth - 84 : 84;
      const y = window.innerHeight - 110;
      this.stickBase.style.left = `${x}px`;
      this.stickBase.style.top = `${y}px`;
      this.stickKnob.style.left = `${x}px`;
      this.stickKnob.style.top = `${y}px`;
    }
    // удержание «Бросить»
    if (this.pickupMode === 'drop' && this.holdStart > 0) {
      const k = Math.min(1, (performance.now() - this.holdStart) / 400);
      this.pickupFill.style.width = `${k * 100}%`;
      if (k >= 1) {
        this.holdStart = -1;
        this.pickupFill.style.width = '0%';
        this.cb.onDrop();
      }
    }
    void this.holdTimer;
    // силуэт травмы
    if (hero) {
      const show = now < this.injuryUntil;
      this.injury.style.opacity = show ? '1' : '0';
      if (show) {
        for (const id of SEG_IDS) {
          const r = this.injuryRects.get(id)!;
          const s = hero.rag.seg[id];
          const fill = !s.attached ? 'rgba(192,57,43,0.15)' : s.actuator === 'off' ? '#5b6670' : s.actuator === 'weak' ? '#f2b33d' : s.integrity < 100 ? '#f1c9a8' : '#f4ecdc';
          r.setAttribute('fill', fill);
          if (now >= this.injuryUntil - 0.05) {
            r.setAttribute('stroke', '#1f2a33');
            r.setAttribute('stroke-width', '1');
          }
        }
      }
      this.stabHero.style.width = `${Math.max(0, hero.stability)}%`;
    }
    if (enemy) {
      this.stabEnemy.parentElement!.classList.remove('hidden');
      this.stabEnemy.style.width = `${Math.max(0, enemy.stability)}%`;
    } else this.stabEnemy.parentElement!.classList.add('hidden');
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
  }
}
