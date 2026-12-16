import type { Impact } from '../app/Impact';
import type { AudioMixer, Route } from './AudioMixer';
import type { AudioRandom, Cue } from './AudioManifest';

/** Stage 8 patches. Noise, oscillators and samples share the very same output and limit. */
export class LegacySynth {
  private ctx: AudioContext;
  private noise: AudioBuffer;
  private route!: Route;
  private last = new Map<string, number>();
  private actor = '';

  constructor(
    private mixer: AudioMixer,
    private rng: AudioRandom,
  ) {
    const ctx = (this.ctx = mixer.ctx);
    this.noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = rng.next() * 2 - 1;
  }
  clear() {
    this.last.clear();
  }

  private ok(id: string, gap: number, contact = false) {
    const key = this.actor + '/' + id,
      t = this.ctx.currentTime;
    if (t - (this.last.get(key) ?? -10) < gap) return false;
    this.last.set(key, t);
    if (contact) this.mixer.duckSwing();
    return true;
  }

  play(
    id: Cue | 'accent' | 'victory' | 'defeat' | 'injury' | 'bass',
    route: Route,
    actor: string,
    power = 0.75,
    heavy = false,
    impact?: Impact,
  ) {
    this.actor = actor;
    this.route = route;
    const t = this.ctx.currentTime;
    switch (id) {
      case 'accent':
        return this.slow();
      case 'bass':
        return this.torsoImpact(power);
      case 'victory':
        return this.victory();
      case 'defeat':
        return this.defeat();
      case 'ui':
        return this.ui();
      case 'swing':
        return this.whoosh(heavy, power * 16);
      case 'clash':
        return this.clang(power, heavy);
      case 'parry':
        return this.parry(power);
      case 'block':
      case 'wood':
        return this.shield(power, heavy);
      case 'metal':
        return this.armorHit(power, heavy);
      case 'grip':
        return heavy ? this.gripLoss() : this.pickup();
      case 'contact':
        return impact?.contact.type === 'sever'
          ? this.sever()
          : !impact && !heavy
            ? this.slice(power)
            : this.chop(power, heavy);
      case 'body':
        return heavy ? this.hammer(power) : this.punch(power);
      case 'item':
        return this.itemFloor(power, heavy);
      case 'ground':
        return this.fall();
      case 'sand':
      case 'stone':
      case 'iron':
        return this.step(power, id === 'iron' ? 'metal' : id);
      case 'drop':
        return this.debris(false);
      case 'broken':
      case 'crack':
      case 'chips':
        return this.debris(true);
      case 'injury':
        if (impact) this.injury(impact, heavy);
        return;
      case 'splash':
      case 'puddle':
        return this.splash();
      case 'wet':
      case 'flow':
        return this.flow(power);
      case 'yard':
      case 'terrace':
      case 'foundry': {
        const src = this.ctx.createBufferSource(),
          filter = this.ctx.createBiquadFilter();
        src.buffer = this.noise;
        src.loop = true;
        filter.frequency.value = id === 'yard' ? 350 : id === 'foundry' ? 130 : 610;
        src.connect(filter);
        if (this.mixer.route(src, route, [filter])) src.start();
        return;
      }
      case 'voice1':
      case 'voice2':
      case 'voice3':
      case 'voice4':
      case 'breath':
        this.noiseBurst(t, 0.36, 'bandpass', 690, 2, 0.19, 340);
        if (id !== 'breath') this.tone(t, 149, 0.19, 0.085, 'triangle', 68);
        return;
      default:
        this.noiseBurst(t, 0.13, 'bandpass', 1700, 1, 0.15, 680);
    }
  }

  private env(g: GainNode, t: number, peak: number, attack: number, decay: number): void {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }

  private noiseBurst(
    t: number,
    dur: number,
    type: BiquadFilterType,
    freq: number,
    q: number,
    peak: number,
    sweepTo?: number,
  ): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.playbackRate.value = 0.8 + this.rng.next() * 0.4;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
    f.Q.value = q;
    const g = ctx.createGain();
    this.env(g, t, peak, Math.min(0.01, dur * 0.2), dur);
    src.connect(f).connect(g);
    if (!this.mixer.route(src, this.route, [f, g])) return;
    src.start(t, this.rng.next() * 0.5, dur + 0.05);
  }

  private tone(
    t: number,
    freq: number,
    dur: number,
    peak: number,
    type: OscillatorType = 'sine',
    toFreq?: number,
    attack = 0.003,
  ): void {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (toFreq) o.frequency.exponentialRampToValueAtTime(toFreq, t + dur);
    const g = ctx.createGain();
    this.env(g, t, peak, attack, dur);
    o.connect(g);
    if (!this.mixer.route(o, this.route, [g])) return;
    o.start(t);
    o.stop(t + dur + attack + 0.05);
  }

  /** Металл по металлу: короткий звон и небольшой отскок; с молотом — ниже и глуше. */
  clang(intensity: number, heavy = false): void {
    if (!this.ok('clang', 0.05, true)) return;
    const t = this.ctx!.currentTime;
    const f0 = (heavy ? 470 : 620) * (0.92 + this.rng.next() * 0.16);
    const k = Math.min(1, 0.3 + intensity * 0.5);
    const dur = heavy ? 0.42 : 0.3;
    for (const [m, a] of [
      [1, 0.5],
      [2.76, 0.3],
      [5.4, 0.18],
      [8.93, 0.1],
    ] as [number, number][]) {
      this.tone(t, f0 * m, dur * (1.2 - m * 0.06), a * k * 0.4, 'sine');
    }
    this.noiseBurst(t, 0.03, 'highpass', 3000, 0.7, 0.5 * k);
    if (heavy) this.tone(t, 110, 0.18, 0.4 * k, 'sine', 70);
  }

  /** Точный отбив: чистый звон с коротким взлётом — отличается от обычного столкновения. */
  parry(intensity: number): void {
    if (!this.ok('parry', 0.06, true)) return;
    const t = this.ctx!.currentTime;
    const f0 = 860 * (0.96 + this.rng.next() * 0.08);
    const k = Math.min(1, 0.5 + intensity * 0.4);
    for (const [m, a] of [
      [1, 0.55],
      [2.76, 0.32],
      [5.4, 0.2],
      [8.93, 0.12],
    ] as [number, number][]) {
      this.tone(t, f0 * m, 0.95 * (1.2 - m * 0.06), a * k * 0.55, 'sine');
    }
    this.tone(t, 1300, 0.12, 0.18 * k, 'triangle', 2400);
    this.noiseBurst(t, 0.04, 'highpass', 4200, 0.8, 0.6 * k);
  }

  /** Удар по щиту: глухой щелчок дерева с окантовкой; молот — с низким толчком. */
  shield(intensity: number, heavy = false): void {
    if (!this.ok('shield', 0.05, true)) return;
    const t = this.ctx!.currentTime;
    const k = Math.min(1, 0.4 + intensity * 0.5);
    this.noiseBurst(t, 0.12, 'lowpass', 900, 1, 0.8 * k);
    this.tone(t, 130, 0.16, 0.6 * k, 'sine', 80);
    this.tone(t, 420, 0.06, 0.25 * k, 'triangle');
    if (heavy) this.tone(t, 70, 0.3, 0.7 * k, 'sine', 40);
  }

  /** Молот: низкий удар; по броне — с глухим металлическим отзвуком. */
  hammer(intensity: number, armored = false): void {
    if (!this.ok('hammer', 0.06, true)) return;
    const t = this.ctx!.currentTime;
    const k = Math.min(1, 0.5 + intensity * 0.5);
    this.tone(t, 95, 0.38, 0.9 * k, 'sine', 36);
    this.tone(t, 190, 0.25, 0.25 * k, 'triangle', 74);
    this.noiseBurst(t, 0.2, 'lowpass', 480, 0.8, 0.9 * k);
    if (armored) {
      this.tone(t, 240, 0.35, 0.3 * k, 'sine', 200);
      this.tone(t, 610, 0.22, 0.12 * k, 'sine');
    }
  }

  /** Клинок по броне: царапина — короткий скрежет, вмятина — металлический лязг с глухим толчком. */
  armorHit(intensity: number, dent = false): void {
    if (!this.ok('armor', 0.05, true)) return;
    const t = this.ctx!.currentTime;
    const k = Math.min(1, 0.35 + intensity * 0.5);
    const f0 = 380 * (0.94 + this.rng.next() * 0.12);
    for (const [m, a] of [
      [1, 0.5],
      [2.4, 0.3],
      [4.1, 0.16],
    ] as [number, number][])
      this.tone(t, f0 * m, dent ? 0.26 : 0.14, a * k * 0.45, 'sine');
    this.noiseBurst(t, dent ? 0.05 : 0.08, 'bandpass', dent ? 2600 : 4200, 1.2, 0.6 * k, dent ? undefined : 2400);
    if (dent) this.tone(t, 130, 0.12, 0.35 * k, 'sine', 80);
  }

  /** Поверхностный след: короткий светлый шорох кромки, без удара. */
  slice(intensity: number): void {
    if (!this.ok('slice', 0.04)) return;
    const t = this.ctx!.currentTime;
    const k = Math.min(1, 0.25 + intensity * 0.6);
    this.noiseBurst(t, 0.06, 'highpass', 3600, 0.9, 0.42 * k, 6200);
  }

  /** Глубокий проруб: тяжёлый рубящий удар — плотный шум с низким толчком. */
  chop(intensity: number, heavy = false): void {
    if (!this.ok('chop', 0.04, true)) return;
    const t = this.ctx!.currentTime;
    const k = Math.min(1, 0.45 + intensity * 0.45);
    this.noiseBurst(t, 0.12, 'bandpass', 1800, 1.1, 0.8 * k, 600);
    // Середина сохраняет ощущение веса на динамике, который плохо передаёт бас.
    this.tone(t, heavy ? 230 : 285, heavy ? 0.2 : 0.14, (heavy ? 0.26 : 0.18) * k, 'triangle', heavy ? 92 : 145);
    this.tone(t, heavy ? 87 : 105, heavy ? 0.17 : 0.13, (heavy ? 0.75 : 0.65) * k, 'sine', heavy ? 42 : 55);
  }

  /** За щелчком кромки с небольшим запаздыванием слышен отклик корпуса. */
  torsoImpact(power: number): void {
    if (!this.ok('torso', 0.075)) return;
    const t = this.ctx!.currentTime;
    this.noiseBurst(t, 0.065, 'lowpass', 750, 0.8, 0.5 * power);
    this.tone(t + 0.009, 330, 0.185, 0.27 * power, 'triangle', 135);
  }

  /** Совместимость: рубящий контакт без классификации. */
  cut(intensity: number): void {
    this.chop(intensity);
  }

  /** Отделение: резкий сквозной «вжик» с длинным хвостом и глухим толчком падающей части. */
  sever(): void {
    if (!this.ok('sever', 0.05, true)) return;
    const t = this.ctx!.currentTime;
    this.noiseBurst(t, 0.05, 'highpass', 4800, 0.8, 0.55, 2600);
    this.noiseBurst(t + 0.015, 0.22, 'bandpass', 1500, 1.0, 0.85, 420);
    this.tone(t + 0.01, 78, 0.3, 0.75, 'sine', 38);
  }

  /** Один набор слоёв на самый сильный контакт. Варианты меняют и высоту, и ритм. */
  injury({ contact: e, fatal }: Impact, exposed: boolean) {
    if (!this.ok('injury', 0.075, true)) return;
    const t = this.ctx!.currentTime;
    const pitch = 0.86 + this.rng.next() * 0.29;
    const gap = 0.019 + this.rng.next() * 0.018;
    const sever = e.type === 'sever';
    const k = Math.min(1, e.intensity) * (sever || fatal ? 1 : 0.72);
    const fabric = e.seg !== 'head' && !e.seg.startsWith('hand');
    if (fabric) {
      this.noiseBurst(t, 0.077 * pitch, 'highpass', 3800 * pitch, 1.3, 0.19 * k * pitch, 1900);
      this.noiseBurst(t + gap, 0.093 * pitch, 'bandpass', 2240 * pitch, 1.1, 0.26 * k, 660);
    }
    // Влажный удар, короткое всасывание и отдельные капли.
    this.noiseBurst(t, 0.145 * pitch, 'bandpass', 990 * pitch, 1.8, 0.53 * k, 260);
    this.tone(t + gap, 470 * pitch, 0.078, 0.14 * k, 'sine', 105);
    this.noiseBurst(t + gap * 2, 0.098, 'lowpass', 1780 * pitch, 1.4, 0.36 * k, 670);
    if (sever || exposed || e.seg === 'head' || e.seg === 'chest') {
      // Кость даёт один плотный щелчок, рёбра — серию более тонких.
      const ribs = e.seg === 'chest';
      const count = ribs ? 2 + Math.floor(this.rng.next() * 2) : 1;
      for (let i = 0; i < count; i++) {
        const at = t + 0.012 + gap * i;
        this.noiseBurst(at, 0.036 * pitch, 'bandpass', (ribs ? 3450 : 2400) * pitch, 1.55, 0.59 * k, 1050);
        this.tone(at, (ribs ? 710 : 430) * pitch * (1 - 0.1 * i), 0.05, 0.22 * k, 'triangle', 165);
      }
    }
    if (e.seg === 'lumbar' || (sever && e.crown && e.intensity >= 1.12)) {
      const at = t + gap * 5;
      this.tone(at, 178 * pitch, 0.22, 0.31, 'sine', 47);
      this.noiseBurst(at, 0.26, 'bandpass', 360 * pitch, 1.3, 0.58, 1220);
      this.tone(at + 0.12, 270 * pitch, 0.14, 0.16, 'sine', 93);
    }
    if ((fatal || (e.seg === 'chest' && e.intensity >= 0.95)) && this.ok('breath', 1.2)) {
      const at = t + 0.09 + gap;
      this.noiseBurst(at, 0.38, 'bandpass', 685 * pitch, 2.8, 0.32, 335);
      for (let i = 0; i < 3; i++) {
        this.tone(at + i * (0.036 + gap), pitch * (142 - i * 18), 0.135, 0.091 - i * 0.018, 'triangle', 62, 0.018);
      }
    }
  }

  slow() {
    if (!this.ok('slow', 1.2)) return;
    const t = this.ctx!.currentTime,
      k = 0.88 + this.rng.next() * 0.22;
    this.tone(t, 83 * k, 0.68 * k, 0.34 * k, 'sine', 39, 0.042);
    this.noiseBurst(t, 0.58 * k, 'lowpass', 216 * k, 1.3, 0.38 * k, 66);
  }

  debris(solid: boolean) {
    if (!this.ok(solid ? 'chips' : 'drip', solid ? 0.115 : 0.22)) return;
    const t = this.ctx!.currentTime,
      k = 0.76 + this.rng.next() * 0.48;
    if (solid) {
      this.noiseBurst(t, 0.043 * k, 'highpass', 2800 * k, 1.6, 0.12 * k);
      this.tone(t + 0.032 * k, 870 * k, 0.048 * k, 0.05 * k, 'triangle', 370);
    } else this.tone(t, 485 * k, 0.063 * k, 0.045 * k, 'sine', 937 * k);
  }

  flow(power: number) {
    if (!this.ok('flow', 0.26)) return;
    const t = this.ctx!.currentTime,
      pitch = 0.85 + this.rng.next() * 0.38;
    const k = Math.min(1, power);
    this.noiseBurst(t, 0.135, 'bandpass', 590 * pitch, 1.6, 0.25 * k, 1330);
    this.tone(t + 0.019 * pitch, 420 * pitch, 0.077, 0.055 * k, 'sine', 159);
  }

  splash() {
    if (!this.ok('splash', 0.22)) return;
    const t = this.ctx!.currentTime,
      pitch = 0.82 + this.rng.next() * 0.4;
    this.noiseBurst(t, 0.27 * pitch, 'lowpass', 570 * pitch, 1.1, 0.75, 1860);
    this.noiseBurst(t + 0.044, 0.24, 'highpass', 2050 * pitch, 0.8, 0.19, 660);
    for (let i = 0; i < 3; i++)
      this.tone(t + i * 0.054 * pitch, 296 + this.rng.next() * 235, 0.079, 0.08, 'sine', 116);
  }

  /** Кулак: короткий приглушённый звук. */
  punch(intensity: number): void {
    if (!this.ok('punch', 0.04)) return;
    const t = this.ctx!.currentTime;
    const k = Math.min(1, 0.45 + intensity * 0.5);
    this.noiseBurst(t, 0.07, 'lowpass', 700, 0.9, 0.8 * k);
    this.tone(t, 150, 0.07, 0.5 * k, 'sine', 90);
  }

  /** Потеря хвата: один короткий акцент на одно освобождение. */
  gripLoss(): void {
    if (!this.ok('grip', 0.08)) return;
    const t = this.ctx!.currentTime;
    this.tone(t, 1250, 0.07, 0.16, 'triangle', 900);
    this.noiseBurst(t, 0.06, 'highpass', 2200, 0.8, 0.25);
  }

  /** Выпавший предмет ударился о пол: звон металла и дребезг. */
  itemFloor(intensity: number, heavy = false): void {
    if (!this.ok('floor', 0.07)) return;
    const t = this.ctx!.currentTime;
    const k = Math.min(1, 0.3 + intensity * 0.6);
    const f0 = heavy ? 300 : 1050 * (0.9 + this.rng.next() * 0.2);
    this.tone(t, f0, heavy ? 0.25 : 0.16, 0.3 * k, 'sine');
    this.tone(t + 0.045, f0 * 1.07, heavy ? 0.18 : 0.1, 0.18 * k, 'sine');
    this.tone(t, f0 * 2.7, 0.08, 0.1 * k, 'sine');
    this.noiseBurst(t, 0.05, heavy ? 'lowpass' : 'highpass', heavy ? 500 : 2500, 0.8, 0.35 * k);
  }

  /** Свист на максимуме скорости дуги; громче на быстрой дуге. */
  whoosh(heavy: boolean, speed = 15): void {
    if (!this.ok('whoosh', 0.08)) return;
    const t = this.ctx!.currentTime;
    const k = Math.min(1.2, 0.5 + speed / (heavy ? 18 : 40));
    this.noiseBurst(
      t,
      heavy ? 0.3 : 0.2,
      'bandpass',
      heavy ? 380 : 650,
      1.4,
      (heavy ? 0.28 : 0.22) * k,
      heavy ? 900 : 1800,
    );
  }

  step(intensity = 0.5, surface: import('../sim/physics').Surface = 'sand'): void {
    if (!this.ok('step', 0.07)) return;
    const t = this.ctx!.currentTime;
    const freq = surface === 'sand' ? 320 : surface === 'stone' ? 540 : 790;
    this.noiseBurst(t, 0.04 + intensity * 0.035, 'lowpass', freq, 0.7, 0.055 + intensity * 0.135);
  }

  fall(): void {
    if (!this.ok('fall', 0.15)) return;
    const t = this.ctx!.currentTime;
    const k = 0.85 + this.rng.next() * 0.31;
    this.noiseBurst(t, 0.2 * k, 'lowpass', 260 * k, 0.7, 0.5 * k);
    this.tone(t, 70 * k, 0.2 * k, 0.35 * k, 'sine', 40);
  }

  ui(): void {
    if (!this.ok('ui', 0.03)) return;
    const t = this.ctx!.currentTime;
    this.tone(t, 760, 0.05, 0.12, 'triangle', 980);
  }

  victory(): void {
    if (!this.ok('end', 0.5)) return;
    const t = this.ctx!.currentTime;
    [523, 659, 784, 1047].forEach((f, i) => this.tone(t + i * 0.11, f, 0.35, 0.22, 'triangle'));
  }

  defeat(): void {
    if (!this.ok('end', 0.5)) return;
    const t = this.ctx!.currentTime;
    [440, 392, 330, 262].forEach((f, i) => this.tone(t + i * 0.16, f, 0.4, 0.2, 'triangle'));
  }

  pickup(): void {
    if (!this.ok('pickup', 0.1)) return;
    const t = this.ctx!.currentTime;
    this.tone(t, 520, 0.08, 0.15, 'triangle', 700);
    this.noiseBurst(t, 0.04, 'highpass', 2500, 0.7, 0.2);
  }
}
