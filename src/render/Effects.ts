import * as THREE from 'three';

interface Particle {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  max: number;
  size: number;
  color: THREE.Color;
  gravity: number;
  drag: number;
}

/** Пул частиц: искры, пыль, щепки. Эффекты берутся из пула. */
export class Particles {
  readonly points: THREE.Points;
  private readonly cap: number;
  private parts: Particle[] = [];
  private pos: Float32Array;
  private col: Float32Array;
  private size: Float32Array;
  private geo: THREE.BufferGeometry;

  constructor(cap = 600) {
    this.cap = cap;
    this.geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(cap * 3);
    this.col = new Float32Array(cap * 3);
    this.size = new Float32Array(cap);
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    this.geo.setAttribute('size', new THREE.BufferAttribute(this.size, 1));
    const mat = new THREE.ShaderMaterial({
      uniforms: { scale: { value: 400 } },
      vertexShader: `
        attribute float size; attribute vec3 color; varying vec3 vColor; uniform float scale;
        void main(){ vColor = color; vec4 mv = modelViewMatrix * vec4(position,1.0);
          gl_PointSize = size * scale / -mv.z; gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `
        varying vec3 vColor;
        void main(){ vec2 d = gl_PointCoord - 0.5; float r = dot(d,d); if (r > 0.25) discard;
          gl_FragColor = vec4(vColor, 1.0 - smoothstep(0.12, 0.25, r)); }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(this.geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
  }

  setScale(px: number): void {
    (this.points.material as THREE.ShaderMaterial).uniforms.scale.value = px;
  }

  burst(at: THREE.Vector3, n: number, color: number, speed: number, opts: { size?: number; life?: number; gravity?: number; up?: number; drag?: number; dir?: THREE.Vector3 } = {}): void {
    const c = new THREE.Color(color);
    for (let i = 0; i < n; i++) {
      if (this.parts.length >= this.cap) this.parts.shift();
      const dir = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5 + (opts.up ?? 0.3), Math.random() - 0.5).normalize();
      if (opts.dir) dir.addScaledVector(opts.dir, 1.2).normalize();
      this.parts.push({
        pos: at.clone(),
        vel: dir.multiplyScalar(speed * (0.4 + Math.random() * 0.8)),
        life: 0,
        max: (opts.life ?? 0.35) * (0.6 + Math.random() * 0.6),
        size: (opts.size ?? 0.05) * (0.6 + Math.random() * 0.8),
        color: c.clone().multiplyScalar(0.8 + Math.random() * 0.4),
        gravity: opts.gravity ?? 9,
        drag: opts.drag ?? 1.5,
      });
    }
  }

  update(dt: number): void {
    const alive: Particle[] = [];
    for (const p of this.parts) {
      p.life += dt;
      if (p.life >= p.max) continue;
      p.vel.y -= p.gravity * dt;
      p.vel.multiplyScalar(Math.max(0, 1 - p.drag * dt));
      p.pos.addScaledVector(p.vel, dt);
      if (p.pos.y < 0.01) {
        p.pos.y = 0.01;
        p.vel.y *= -0.3;
      }
      alive.push(p);
    }
    this.parts = alive;
    const n = Math.min(alive.length, this.cap);
    for (let i = 0; i < n; i++) {
      const p = alive[i];
      const k = 1 - p.life / p.max;
      this.pos[i * 3] = p.pos.x;
      this.pos[i * 3 + 1] = p.pos.y;
      this.pos[i * 3 + 2] = p.pos.z;
      this.col[i * 3] = p.color.r * k;
      this.col[i * 3 + 1] = p.color.g * k;
      this.col[i * 3 + 2] = p.color.b * k;
      this.size[i] = p.size * (0.5 + 0.5 * k);
    }
    this.geo.setDrawRange(0, n);
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
    this.geo.attributes.size.needsUpdate = true;
  }

  clear(): void {
    this.parts.length = 0;
    this.geo.setDrawRange(0, 0);
  }
}

/** Тонкий след острия. Время кадров продолжает идти и в момент остановки удара. */
export class Trail {
  readonly mesh: THREE.Mesh;
  private readonly maxSamples = 14;
  private readonly samples = Array.from({ length: this.maxSamples }, () => ({
    a: new THREE.Vector3(), b: new THREE.Vector3(), t: 0,
  }));
  private first = 0;
  private count = 0;
  private arc: number | null = null;
  private geo: THREE.BufferGeometry;
  private posArr: Float32Array;
  private alphaArr: Float32Array;

  constructor(color: number) {
    this.geo = new THREE.BufferGeometry();
    this.posArr = new Float32Array(this.maxSamples * 2 * 3);
    this.alphaArr = new Float32Array(this.maxSamples * 2);
    const idx: number[] = [];
    for (let i = 0; i < this.maxSamples - 1; i++) {
      const a = i * 2, b = i * 2 + 1, c = i * 2 + 2, d = i * 2 + 3;
      idx.push(a, b, c, b, d, c);
    }
    this.geo.setIndex(idx);
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.posArr, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('alpha', new THREE.BufferAttribute(this.alphaArr, 1).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.ShaderMaterial({
      uniforms: { color: { value: new THREE.Color(color) } },
      vertexShader: `
        attribute float alpha; varying float vA;
        void main() {
          vA = alpha;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        uniform vec3 color; varying float vA;
        void main() {
          gl_FragColor = vec4(color, vA * (0.19 + 0.46 * vA * vA));
          #include <colorspace_fragment>
        }`,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      forceSinglePass: true,
    });
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
    this.clear();
  }

  push(a: THREE.Vector3, b: THREE.Vector3, t: number, active: boolean, arcId: number): void {
    const life = 0.072;
    // Не рисуем перемычку между замахом и обратным ходом, даже если они в соседних кадрах.
    if (active && this.arc !== arcId) this.clear();
    this.arc = active ? arcId : null;
    while (this.count && t - this.samples[this.first].t >= life) {
      this.first = (this.first + 1) % this.maxSamples;
      this.count--;
    }
    const next = (this.first + this.count) % this.maxSamples;
    const prev = this.samples[(next + this.maxSamples - 1) % this.maxSamples];
    if (active && (!this.count || prev.b.distanceToSquared(b) > 1e-6)) {
      const s = this.samples[next];
      s.a.copy(a);
      s.b.copy(b);
      s.t = t;
      if (this.count < this.maxSamples) this.count++;
      else this.first = (this.first + 1) % this.maxSamples;
    }
    this.mesh.visible = this.count > 1;
    if (!this.mesh.visible) return;
    for (let i = 0; i < this.count; i++) {
      const s = this.samples[(this.first + i) % this.maxSamples];
      s.a.toArray(this.posArr, i * 6);
      s.b.toArray(this.posArr, i * 6 + 3);
      this.alphaArr[i * 2] = 0;
      this.alphaArr[i * 2 + 1] = 1 - (t - s.t) / life;
    }
    this.geo.setDrawRange(0, (this.count - 1) * 6);
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.alpha.needsUpdate = true;
  }

  clear(): void {
    this.first = this.count = 0;
    this.arc = null;
    this.geo.setDrawRange(0, 0);
    this.mesh.visible = false;
  }
}

export function makeBlobTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
  g.addColorStop(0, 'rgba(0,0,0,0.85)');
  g.addColorStop(0.5, 'rgba(0,0,0,0.4)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  return t;
}

// Глухой контакт вытянут вдоль удара. Щит даёт короткий поперечный штрих,
// звон металла — золотую искру, точный отбив — более долгую холодную звезду.
const accents = {
  hit:   { color: 0x271711, aspect: 0.56, life: 0.155, opacity: 0.84 },
  block: { color: 0x995324, aspect: 0.38, life: 0.14,  opacity: 0.94 },
  clash: { color: 0xffd477, aspect: 0.80, life: 0.145, opacity: 0.96 },
  parry: { color: 0xa0efff, aspect: 1,    life: 0.21,  opacity: 1 },
};

export class ImpactFX {
  private readonly pool: { s: THREE.Sprite; life: number; style: typeof accents.hit; size: number }[] = [];
  readonly group = new THREE.Group();

  constructor(cap = 14) {
    const map = ImpactFX.makeTex();
    for (let i = 0; i < cap; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map, transparent: true, depthWrite: false, depthTest: false, toneMapped: false }));
      s.visible = false;
      s.renderOrder = 6;
      this.group.add(s);
      this.pool.push({ s, life: 0, style: accents.hit, size: 0 });
    }
  }

  private static makeTex(): THREE.Texture {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.translate(64, 64);
    // штрихи неравной длины; самые длинные — по горизонтали текстуры (поворачивается по удару)
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const along = Math.abs(Math.cos(a));
      const len = 24 + along * along * 36;
      const g = ctx.createLinearGradient(0, 0, Math.cos(a) * len, Math.sin(a) * len);
      g.addColorStop(0.25, '#fff');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.strokeStyle = g;
      ctx.lineWidth = 3 + along * 3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * 12, Math.sin(a) * 12);
      ctx.lineTo(Math.cos(a) * len, Math.sin(a) * len);
      ctx.stroke();
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  /** screenAngle — угол направления удара на экране (рад). */
  spawn(at: THREE.Vector3, screenAngle: number, kind: keyof typeof accents, size: number): void {
    let slot = this.pool.find((p) => !p.s.visible);
    if (!slot) slot = this.pool.reduce((a, b) => (a.life > b.life ? a : b));
    const style = accents[kind];
    const mat = slot.s.material;
    mat.color.setHex(style.color);
    mat.rotation = screenAngle + (kind === 'block' ? Math.PI / 2 : 0);
    mat.opacity = style.opacity;
    slot.s.position.copy(at);
    slot.life = 0;
    slot.style = style;
    slot.size = size;
    slot.s.scale.set(size * 0.4, size * 0.4 * style.aspect, 1);
    slot.s.visible = true;
  }

  update(dt: number): void {
    for (const p of this.pool) {
      if (!p.s.visible) continue;
      p.life += dt;
      if (p.life >= p.style.life) {
        p.s.visible = false;
        continue;
      }
      const k = p.life / p.style.life;
      const size = p.size * (0.4 + 0.6 * Math.sqrt(k));
      p.s.scale.set(size, size * p.style.aspect, 1);
      p.s.material.opacity = p.style.opacity * (1 - k) * (1 - k);
    }
  }

  clear(): void {
    for (const p of this.pool) p.s.visible = false;
  }
}

interface SpraySource {
  anchor: THREE.Object3D;
  local: THREE.Vector3;
  normal: THREE.Vector3;
  pass: THREE.Vector3;
  power: number;
  age: number;
  next: number;
  pulses: number;
}

/** Капли и короткоживущие пятна в одном вызове отрисовки, без аддитивного свечения. */
export class WoundFX {
  private readonly capacity = 144;
  readonly mesh = new THREE.InstancedMesh(
    new THREE.IcosahedronGeometry(1, 0),
    new THREE.MeshStandardMaterial({ roughness: 0.4 }), this.capacity,
  );
  private readonly drops = Array.from({ length: this.capacity }, () => ({
    pos: new THREE.Vector3(), vel: new THREE.Vector3(), r: 0, life: 0, landed: false, color: new THREE.Color(),
  }));
  private readonly sources: SpraySource[] = [];
  private readonly obj = new THREE.Object3D();
  private readonly direction = new THREE.Vector3();
  private readonly origin = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private cursor = 0;

  constructor() {
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  }

  spray(anchor: THREE.Object3D, local: THREE.Vector3, normal: THREE.Vector3, pass: THREE.Vector3, power: number): void {
    if (this.sources.length === 12) this.sources.shift();
    this.sources.push({
      anchor, local: local.clone(), normal: normal.clone(), pass: pass.clone().normalize(),
      power, age: 0, next: 0, pulses: 0,
    });
  }

  private pulse(s: SpraySource): void {
    this.origin.copy(s.local).applyQuaternion(s.anchor.quaternion).add(s.anchor.position);
    this.direction.copy(s.normal).applyQuaternion(s.anchor.quaternion).normalize();
    const first = !s.pulses;
    const count = first ? Math.ceil(1 + 13 * s.power) : 2;
    for (let i = 0; i < count; i++) {
      const d = this.drops[this.cursor++ % this.capacity];
      d.pos.copy(this.origin);
      d.vel.set(Math.random() - 0.5, 0.7 * Math.random(), Math.random() - 0.5)
        .addScaledVector(this.direction, 0.68).addScaledVector(s.pass, first ? Math.random() * 0.95 : 0.05)
        .normalize().multiplyScalar((0.6 + 2.6 * s.power) * (0.4 + Math.random() * 0.75) * (first ? 1 : 0.45));
      d.r = (0.009 + s.power * 0.015) * (0.6 + 0.8 * Math.random());
      d.color.setHex(Math.random() < 0.4 ? 0x861122 : 0xb01c2b);
      d.landed = false;
      d.life = 1.1;
    }
    s.next += 0.075 + 0.038 * s.pulses++;
  }

  update(dt: number): void {
    for (let i = this.sources.length - 1; i >= 0; i--) {
      const s = this.sources[i];
      s.age += dt;
      if (!s.anchor.parent) { this.sources.splice(i, 1); continue; }
      if (s.age >= s.next) this.pulse(s);
      if (s.pulses >= 1 + Math.floor(3 * s.power)) this.sources.splice(i, 1);
    }
    const o = this.obj;
    let n = 0;
    for (const d of this.drops) {
      if (d.life <= 0) continue;
      d.life -= dt;
      if (!d.landed) {
        d.vel.y -= 9.81 * dt;
        d.pos.addScaledVector(d.vel, dt);
        if (d.pos.y <= 0.009) {
          d.pos.y = 0.009;
          d.landed = true;
          d.color.multiplyScalar(0.52);
          d.life = 2.1 + 2 * Math.random();
        }
      }
      const r = d.r * Math.min(1, Math.max(0, d.life * 2.5));
      o.position.copy(d.pos);
      if (d.landed) {
        o.scale.set(r * 2.6, 0.003, r * 1.7);
        o.quaternion.identity();
      } else {
        o.scale.set(r, r * (1 + Math.min(3, d.vel.length())), r);
        o.quaternion.setFromUnitVectors(this.up, this.direction.copy(d.vel).normalize());
      }
      o.updateMatrix();
      this.mesh.setMatrixAt(n, o.matrix);
      this.mesh.setColorAt(n++, d.color);
    }
    this.mesh.count = n;
    if (n) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.mesh.instanceColor!.needsUpdate = true;
    }
  }

  clear(): void {
    this.sources.length = this.mesh.count = this.cursor = 0;
    for (const d of this.drops) d.life = 0;
  }
}
