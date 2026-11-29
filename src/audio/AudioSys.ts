/** Синтез звуков через Web Audio API — все звуки собственные, без внешних файлов. */
export class AudioSys {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  enabled = true;
  volume = 0.8;
  private lastPlay = new Map<string, number>();

  /** Вызывать из обработчика пользовательского жеста. */
  unlock(): void {
    try {
      if (!this.ctx) {
        const AC = (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext);
        if (!AC) return;
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.gain.value = this.volume;
        const comp = this.ctx.createDynamicsCompressor();
        comp.threshold.value = -14;
        comp.ratio.value = 4;
        this.master.connect(comp);
        comp.connect(this.ctx.destination);
        const len = this.ctx.sampleRate;
        this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        const d = this.noise.getChannelData(0);
        let s = 12345;
        for (let i = 0; i < len; i++) {
          s = (s * 1103515245 + 12345) & 0x7fffffff;
          d[i] = (s / 0x7fffffff) * 2 - 1;
        }
      }
      if (this.ctx.state === 'suspended') void this.ctx.resume();
    } catch {
      this.ctx = null;
    }
  }

  suspend(): void {
    if (this.ctx && this.ctx.state === 'running') void this.ctx.suspend();
  }
  resume(): void {
    if (this.ctx && this.ctx.state === 'suspended' && this.enabled) void this.ctx.resume();
  }

  setVolume(v: number): void {
    this.volume = v;
    if (this.master) this.master.gain.value = v;
  }

  private ok(key: string, minGap: number): boolean {
    if (!this.enabled || !this.ctx || !this.master || this.ctx.state !== 'running') return false;
    const now = this.ctx.currentTime;
    const last = this.lastPlay.get(key) ?? -1;
    if (now - last < minGap) return false;
    this.lastPlay.set(key, now);
    return true;
  }

  private env(g: GainNode, t: number, peak: number, attack: number, decay: number): void {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }

  private noiseBurst(t: number, dur: number, type: BiquadFilterType, freq: number, q: number, peak: number, sweepTo?: number): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.playbackRate.value = 0.8 + Math.random() * 0.4;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
    f.Q.value = q;
    const g = ctx.createGain();
    this.env(g, t, peak, Math.min(0.01, dur * 0.2), dur);
    src.connect(f).connect(g).connect(this.master!);
    src.start(t, Math.random() * 0.5, dur + 0.05);
  }

  private tone(t: number, freq: number, dur: number, peak: number, type: OscillatorType = 'sine', toFreq?: number, attack = 0.003): void {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (toFreq) o.frequency.exponentialRampToValueAtTime(toFreq, t + dur);
    const g = ctx.createGain();
    this.env(g, t, peak, attack, dur);
    o.connect(g).connect(this.master!);
    o.start(t);
    o.stop(t + dur + attack + 0.05);
  }

  /** Металл по металлу: короткий высокий звук; отбив — чистый звон. */
  clang(intensity: number, parry: boolean): void {
    if (!this.ok(parry ? 'parry' : 'clang', 0.05)) return;
    const t = this.ctx!.currentTime;
    const f0 = (parry ? 820 : 620) * (0.92 + Math.random() * 0.16);
    const k = Math.min(1, 0.35 + intensity * 0.5);
    const dur = parry ? 0.9 : 0.32;
    for (const [m, a] of [[1, 0.5], [2.76, 0.3], [5.4, 0.18], [8.93, 0.1]] as [number, number][]) {
      this.tone(t, f0 * m, dur * (1.2 - m * 0.06), a * k * (parry ? 0.55 : 0.4), 'sine');
    }
    this.noiseBurst(t, 0.03, 'highpass', 3000, 0.7, 0.5 * k);
  }

  /** Металл по щиту: глухой щелчок. */
  shield(intensity: number): void {
    if (!this.ok('shield', 0.05)) return;
    const t = this.ctx!.currentTime;
    const k = Math.min(1, 0.4 + intensity * 0.5);
    this.noiseBurst(t, 0.12, 'lowpass', 900, 1, 0.8 * k);
    this.tone(t, 130, 0.16, 0.6 * k, 'sine', 80);
    this.tone(t, 420, 0.06, 0.25 * k, 'triangle');
  }

  /** Молот: низкий удар. */
  hammer(intensity: number): void {
    if (!this.ok('hammer', 0.06)) return;
    const t = this.ctx!.currentTime;
    const k = Math.min(1, 0.5 + intensity * 0.5);
    this.tone(t, 95, 0.35, 0.9 * k, 'sine', 38);
    this.noiseBurst(t, 0.18, 'lowpass', 500, 0.8, 0.9 * k);
  }

  /** Рубящий контакт по телу. */
  cut(intensity: number): void {
    if (!this.ok('cut', 0.04)) return;
    const t = this.ctx!.currentTime;
    const k = Math.min(1, 0.35 + intensity * 0.55);
    this.noiseBurst(t, 0.09, 'bandpass', 2200, 1.2, 0.7 * k, 900);
    this.tone(t, 110, 0.08, 0.5 * k, 'sine', 70);
  }

  sever(): void {
    if (!this.ok('sever', 0.05)) return;
    const t = this.ctx!.currentTime;
    this.noiseBurst(t, 0.16, 'bandpass', 1500, 1.0, 0.8, 500);
    this.tone(t, 80, 0.2, 0.6, 'sine', 45);
  }

  /** Кулак: короткий приглушённый звук. */
  punch(intensity: number): void {
    if (!this.ok('punch', 0.04)) return;
    const t = this.ctx!.currentTime;
    const k = Math.min(1, 0.45 + intensity * 0.5);
    this.noiseBurst(t, 0.07, 'lowpass', 700, 0.9, 0.8 * k);
    this.tone(t, 150, 0.07, 0.5 * k, 'sine', 90);
  }

  whoosh(heavy: boolean): void {
    if (!this.ok('whoosh', 0.08)) return;
    const t = this.ctx!.currentTime;
    this.noiseBurst(t, heavy ? 0.32 : 0.22, 'bandpass', heavy ? 380 : 650, 1.4, heavy ? 0.28 : 0.22, heavy ? 900 : 1700);
  }

  step(): void {
    if (!this.ok('step', 0.07)) return;
    const t = this.ctx!.currentTime;
    this.noiseBurst(t, 0.05, 'lowpass', 320, 0.7, 0.12);
  }

  fall(): void {
    if (!this.ok('fall', 0.15)) return;
    const t = this.ctx!.currentTime;
    this.noiseBurst(t, 0.2, 'lowpass', 260, 0.7, 0.5);
    this.tone(t, 70, 0.2, 0.35, 'sine', 40);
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
