import * as T from 'three';

// Все размеры штампов в метрах. Метки рисуются в один холст и не создают объектов сцены.
export const BLOOD = {
  high: 1024, low: 512, interval: 0.1, drops: 144, sources: 24, clouds: 6, pools: 40,
  pulseSeconds: 5.2, poolSeconds: 6, poolRadius: 0.52, prints: 6, dripSeconds: 4.2,
} as const;

export class BloodFloor {
  readonly plane: T.Mesh<T.PlaneGeometry, T.MeshBasicMaterial>;
  private ctx: CanvasRenderingContext2D;
  private drying = 0;
  private sinceDry = 0;
  private dirty = false;
  private elapsed = BLOOD.interval as number;
  private readonly pools: { x: number; z: number; r: number }[] = [];
  constructor(readonly span = 14) {
    this.ctx = this.makeSurface(BLOOD.high);
    this.plane = new T.Mesh(new T.PlaneGeometry(span, span), new T.MeshBasicMaterial({
      map: this.texture(), transparent: true, depthWrite: false, toneMapped: false, fog: false,
    }));
    this.plane.name = 'blood-floor';
    this.plane.rotation.x = -Math.PI / 2;
    this.plane.position.y = 0.009;
    this.plane.visible = false;
  }

  private makeSurface(size: number) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const c = canvas.getContext('2d')!;
    c.translate(size / 2, size / 2);
    c.scale(size / this.span, size / this.span);
    c.beginPath();
    c.arc(0, 0, this.span / 2, 0, Math.PI * 2);
    c.clip();
    return c;
  }

  private texture() {
    const tex = new T.CanvasTexture(this.ctx.canvas);
    tex.colorSpace = T.SRGBColorSpace;
    tex.generateMipmaps = false;
    tex.minFilter = T.LinearFilter;
    return tex;
  }

  quality(q: 'high' | 'low') {
    const old = this.ctx.canvas;
    if (old.width === BLOOD[q]) return;
    this.ctx = this.makeSurface(BLOOD[q]);
    this.ctx.drawImage(old, -this.span / 2, -this.span / 2, this.span, this.span);
    this.plane.material.map!.dispose();
    this.plane.material.map = this.texture();
    if (this.dirty) this.plane.visible = true;
    this.dirty = false;
    this.elapsed = 0;
  }

  flush(dt: number) {
    this.elapsed += dt;
    this.sinceDry += dt;
    if (this.drying > 0 && this.sinceDry >= 3) {
      this.ctx.save();
      this.ctx.globalCompositeOperation = 'source-atop';
      this.ctx.fillStyle = '#3516082b';
      this.ctx.fillRect(-this.span, -this.span, this.span * 2, this.span * 2);
      this.ctx.restore();
      this.dirty = true;
      this.sinceDry = 0;
      this.drying--;
    }
    if (!this.dirty || this.elapsed + 1e-8 < BLOOD.interval) return;
    this.plane.material.map!.needsUpdate = true;
    this.plane.visible = true;
    this.dirty = false;
    this.elapsed = 0;
  }

  private oval(x: number, z: number, a: number, b: number, angle: number, color: string) {
    const c = this.ctx;
    c.fillStyle = color;
    c.beginPath();
    c.ellipse(x, z, a, b, angle, 0, 2 * Math.PI);
    c.fill();
    this.dirty = true;
    this.drying = 9;
  }

  splatter(p: T.Vector3, dir: T.Vector3, power: number) {
    const r = 0.055 + power * 0.12, angle = Math.atan2(dir.z, dir.x);
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(p.x, p.z);
    ctx.rotate(angle);
    this.oval(0, 0, r * 1.3, r * 0.72, 0, '#73101cf0');
    // Общая ось шлейфа и мелких спутников совпадает с проекцией хода.
    for (let i = 0; i < 6 + 22 * power; i++) {
      const t = Math.random(), wide = (Math.random() - 0.5) * (1.1 + t * 5);
      const size = r * (0.25 + 0.38 * Math.random()) * (1 - 0.86 * t);
      this.oval((t * t * 8 - 0.45) * r, wide * r, size * (1.2 + t), size * 0.63, wide * 0.18,
        i % 3 ? '#861324eb' : '#520815de');
    }
    ctx.restore();
  }

  drop(p: T.Vector3, v: T.Vector3, r: number) {
    this.oval(p.x, p.z, r * (1.8 + Math.min(1.7, Math.hypot(v.x, v.z))), r * 1.4, Math.atan2(v.z, v.x), '#800e1cdc');
  }

  grow(x: number, z: number, r: number, seed: number) {
    let patch = this.pools.find(p => Math.hypot(p.x - x, p.z - z) < 0.07);
    if (!patch) {
      if (this.pools.length >= BLOOD.pools) this.pools.shift();
      this.pools.push(patch = { x, z, r });
    }
    patch.r = Math.max(patch.r, r);
    // Соединяем перекрывающиеся пятна широкой мокрой перемычкой.
    for (const other of this.pools) {
      if (other === patch) continue;
      const d = Math.hypot(x - other.x, z - other.z);
      if (d < (other.r + r) * 1.07) this.oval((x + other.x)/2, (z + other.z)/2,
        d * 0.58, Math.min(r, other.r) * 0.46, Math.atan2(other.z-z,other.x-x), '#640d18');
    }
    const c = this.ctx;
    c.save();
    c.translate(x, z);
    c.rotate(seed);
    c.scale(1, 0.8);
    for (let i = 0; i < 7; i++) {
      const t = i * 0.898 + seed;
      const size = r * (0.17 + 0.085 * Math.sin(i * 35 + seed));
      const x = r * 0.87 * Math.cos(t), y = r * 0.87 * Math.sin(t);
      this.oval(x, y, size, size * 0.44, t, '#780e1b');
      this.oval(x*1.14, y*1.14, size*0.71, size*0.18, t+0.52, '#720c1b');
      this.oval(x*1.47, y*1.47, r*0.034, r*0.026, t, '#8a1121');
    }
    c.beginPath();
    for (let i = 0; i <= 56; i++) {
      const a = i * Math.PI / 28;
      const d = r * (0.89 + 0.064 * Math.sin(5 * a + seed) + 0.047 * Math.cos(9 * a));
      c.lineTo(d * Math.cos(a), d * Math.sin(a));
    }
    const g = c.createRadialGradient(0, 0, 0, 0, 0, r);
    g.addColorStop(0, '#4d0712'); g.addColorStop(0.7, '#710e19'); g.addColorStop(1, '#991526');
    c.fillStyle = g;
    c.fill();
    this.oval(-r * 0.27, -r * 0.39, r * 0.22, r * 0.024, -0.5, '#d75d585c');
    this.oval(-r * 0.52, -r * 0.19, r * 0.06, r * 0.021, -0.8, '#d75d5878');
    c.restore();
  }

  wet(p: T.Vector3) {
    return this.pools.some(b => Math.hypot(p.x - b.x, p.z - b.z) < b.r * 0.9 + 0.045);
  }

  print(p: T.Vector3, yaw: number, n: number) {
    const c = this.ctx;
    c.save();
    c.translate(p.x, p.z);
    c.rotate(-yaw);
    c.globalAlpha = 0.18 + 0.68 * n / BLOOD.prints;
    this.oval(0, -0.074, 0.046, 0.046, 0, '#650914');
    this.oval(0, 0.044, 0.061, 0.078, 0, '#7b0b17');
    for (let i = -2; i < 3; i++) this.oval(i * 0.021, 0.127 - Math.abs(i) * 0.009, 0.01, 0.018, 0, '#78111d');
    c.restore();
  }

  contact(p: T.Vector3, yaw: number, palm: boolean) {
    this.ctx.save();
    this.ctx.translate(p.x, p.z);
    this.ctx.rotate(-yaw);
    this.oval(0, 0, palm ? 0.043 : 0.06, 0.054, 0, '#71111bb8');
    if (palm) for (let i = -2; i <= 2; i++) {
      this.oval(i*0.019, 0.06 - i*i*0.005, 0.008, 0.04 - i*i*0.005, -i*0.13, '#720e19ac');
    }
    this.ctx.restore();
  }

  trace(a: T.Vector3, b: T.Vector3, alpha = 1, scale = 1) {
    const c = this.ctx;
    c.save();
    c.translate(a.x, a.z);
    c.rotate(Math.atan2(b.z - a.z, b.x - a.x));
    const d = Math.hypot(b.x - a.x, b.z - a.z);
    c.globalAlpha = alpha;
    c.scale(1, scale);
    this.oval(d / 2, 0, d * 0.55 + 0.065, 0.11, 0, '#6c0b1975');
    for (const z of [-0.13, -0.05, 0.08, 0.12]) this.oval(d / 2, z, d * 0.6 + 0.04, 0.008 + Math.random() * 0.018, 0, '#6d0f1bb3');
    c.restore();
  }

  clear() {
    this.ctx.clearRect(-this.span, -this.span, this.span * 2, this.span * 2);
    this.plane.visible = this.dirty = false;
    this.pools.length = this.drying = this.sinceDry = 0;
  }

  dispose() {
    this.plane.material.map!.dispose();
    this.plane.material.dispose();
    this.plane.geometry.dispose();
    this.plane.removeFromParent();
  }
}
