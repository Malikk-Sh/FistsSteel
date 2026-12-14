import { IMPACT } from '../app/Impact';

interface Drop {
  x: number; y: number; r: number; angle: number; length: number;
}

/** Один прозрачный слой поверх WebGL или Canvas. Случайные точки создаются лишь при контакте. */
export class Lens {
  private canvas = document.createElement('canvas');
  private ctx = this.canvas.getContext('2d');
  private sprays: { at: number; drops: Drop[] }[] = [];
  private fingers = new Map<number, { x: number; y: number }>();
  private abort = new AbortController();
  private controls: Element[];

  constructor(parent: HTMLElement) {
    this.canvas.className = 'lens';
    this.canvas.hidden = true;
    this.canvas.setAttribute('aria-hidden', 'true');
    parent.prepend(this.canvas);
    this.controls = Array.from(parent.querySelectorAll('#hud button, .top, .injury, .hint, .base, .knob, #atkzone .ring, .cap'));
    const opts = { capture: true, passive: true, signal: this.abort.signal };
    const track = (e: PointerEvent) => {
      if (e.type === 'pointerdown' || this.fingers.has(e.pointerId)) {
        this.fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }
    };
    const release = (e: PointerEvent) => this.fingers.delete(e.pointerId);
    window.addEventListener('pointerdown', track, opts);
    window.addEventListener('pointermove', track, opts);
    window.addEventListener('pointerup', release, opts);
    window.addEventListener('pointercancel', release, opts);
    window.addEventListener('blur', () => this.fingers.clear(), opts);
  }

  splash(at: number, power: number, level = 2) {
    const drops: Drop[] = [];
    const rand = Math.random;
    for (let i = 0; i < (level===1 ? 1 : level===3 ? 5 : 4); i++) {
      const along = i < 2 ? 0.26 + rand() * 0.46 : 0.14 + rand() * 0.72;
      for (let j = 0; j < 5 + power * 6; j++) {
        const d = j ? rand() ** 2 * 0.083 : 0.008;
        const t = along + (rand() - 0.5) * (j ? 0.23 : 0.01);
        const x = i === 0 ? d * 0.65 : i === 1 ? 1 - d * 0.65 : t;
        const y = i === 2 ? d : i === 3 ? 1 - d : t;
        const r = (j ? 0.002 + rand() ** 3 * 0.014 : 0.027) * (0.45 + power * 0.65);
        drops.push({ x, y, r, angle: Math.atan2(y - 0.5, (x - 0.5) * 2) + rand() * 0.72 - 0.36, length: 1 + rand() * 1.65 });
      }
    }
    if (this.sprays.length >= 3) this.sprays.shift();
    this.sprays.push({ at, drops });
  }

  draw(now: number) {
    if (!this.sprays.length || !this.ctx) return;
    while (this.sprays.length && now - this.sprays[0].at >= IMPACT.lens - 1e-8) this.sprays.shift();
    if (!this.sprays.length) return this.clear();
    const c = this.ctx, canvas = this.canvas;
    canvas.hidden = false;
    const rect = canvas.getBoundingClientRect();
    const w = Math.round(rect.width), h = Math.round(rect.height);
    if (!w || !h) return;
    // Координаты в CSS-пикселях, в том числе при смене ориентации и на экранах с вырезом.
    if (w !== canvas.width || h !== canvas.height) {
      canvas.width = w;
      canvas.height = h;
    }
    c.clearRect(0, 0, w, h);
    const scale = Math.min(w, h, 560);
    for (const { at, drops } of this.sprays) {
      const age = Math.max(0, (now - at) / IMPACT.lens);
      c.globalAlpha = 0.82 * (1 - age * age * (3 - 2 * age));
      for (const d of drops) {
        const r = d.r * scale;
        const x = d.x * w, y = d.y * h + r * age * 0.85;
        c.fillStyle = '#77132a';
        c.beginPath();
        c.ellipse(x, y, r * d.length, r, d.angle, 0, 2 * Math.PI);
        c.fill();
        if (r > 3) {
          c.fillStyle = '#d1323899';
          c.beginPath();
          c.ellipse(x, y - 0.28 * r, r * d.length * 0.8, r * 0.52, d.angle, 0, 2 * Math.PI);
          c.fill();
        }
      }
    }
    c.globalAlpha = 1;
    c.clearRect(w * 0.09, h * 0.14, w * 0.82, h * 0.72);
    const bench = this.canvas.parentElement?.querySelector('.bench');
    const controls = bench ? [...this.controls, bench] : this.controls;
    for (const el of controls) {
      const b = el.getBoundingClientRect();
      if (b.width && b.height) c.clearRect(b.left - rect.left - 7, b.top - rect.top - 7, b.width + 14, b.height + 14);
    }
    for (const f of this.fingers.values()) c.clearRect(f.x - rect.left - 50, f.y - rect.top - 50, 100, 100);
  }

  clear() {
    this.sprays.length = 0;
    this.canvas.hidden = true;
    this.ctx?.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  dispose() {
    this.abort.abort();
    this.canvas.remove();
  }
}
