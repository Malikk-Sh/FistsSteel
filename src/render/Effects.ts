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

/** Шлейф клинка: лента по последним ~80 мс пути рабочей части. */
export class Trail {
  readonly mesh: THREE.Mesh;
  private samples: { a: THREE.Vector3; b: THREE.Vector3; t: number }[] = [];
  private readonly maxSamples = 14;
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
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.posArr, 3));
    this.geo.setAttribute('alpha', new THREE.BufferAttribute(this.alphaArr, 1));
    const mat = new THREE.ShaderMaterial({
      uniforms: { color: { value: new THREE.Color(color) } },
      vertexShader: `attribute float alpha; varying float vA; void main(){ vA = alpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `uniform vec3 color; varying float vA; void main(){ gl_FragColor = vec4(color, vA); }`,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
  }

  push(a: THREE.Vector3, b: THREE.Vector3, t: number, active: boolean): void {
    if (active) {
      this.samples.push({ a: a.clone(), b: b.clone(), t });
      if (this.samples.length > this.maxSamples) this.samples.shift();
    }
    // хранить только ~80 мс
    while (this.samples.length > 0 && t - this.samples[0].t > 0.085) this.samples.shift();
    const n = this.samples.length;
    for (let i = 0; i < this.maxSamples; i++) {
      const s = this.samples[Math.min(i, Math.max(n - 1, 0))];
      const k = n > 1 ? Math.min(i, n - 1) / (n - 1) : 0;
      const alpha = n > 1 && i < n ? k * 0.55 : 0;
      if (s) {
        this.posArr.set([s.a.x, s.a.y, s.a.z], i * 6);
        this.posArr.set([s.b.x, s.b.y, s.b.z], i * 6 + 3);
      }
      this.alphaArr[i * 2] = alpha * 0.15;
      this.alphaArr[i * 2 + 1] = alpha;
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.alpha.needsUpdate = true;
    this.mesh.visible = n > 1;
  }

  clear(): void {
    this.samples.length = 0;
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

/**
 * Короткий контур удара в точке контакта: радиальные штрихи, вытянутые по направлению удара.
 * Тёмный — попадание, светлый — встреча клинков и точный отбив. Живёт ~0.16 с и остаётся
 * локальным, чтобы следующее движение оружия было видно.
 */
export class ImpactFX {
  private readonly pool: { s: THREE.Sprite; life: number; max: number; s0: number; s1: number }[] = [];
  private readonly dark: THREE.Texture;
  private readonly light: THREE.Texture;
  readonly group = new THREE.Group();

  constructor(cap = 14) {
    this.dark = ImpactFX.makeTex('rgba(25,18,16,1)', 'rgba(25,18,16,0)');
    this.light = ImpactFX.makeTex('rgba(255,244,200,1)', 'rgba(255,220,140,0)');
    for (let i = 0; i < cap; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.dark, transparent: true, depthWrite: false, depthTest: false }));
      s.visible = false;
      s.renderOrder = 6;
      this.group.add(s);
      this.pool.push({ s, life: 0, max: 0.16, s0: 0.2, s1: 0.7 });
    }
  }

  private static makeTex(c0: string, c1: string): THREE.Texture {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.translate(64, 64);
    // штрихи неравной длины; самые длинные — по горизонтали текстуры (поворачивается по удару)
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2 + (i % 2) * 0.12;
      const along = Math.abs(Math.cos(a));
      const len = 26 + along * 34 + (i % 3) * 4;
      const g = ctx.createLinearGradient(0, 0, Math.cos(a) * len, Math.sin(a) * len);
      g.addColorStop(0, c0);
      g.addColorStop(1, c1);
      ctx.strokeStyle = g;
      ctx.lineWidth = 3 + along * 3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * 8, Math.sin(a) * 8);
      ctx.lineTo(Math.cos(a) * len, Math.sin(a) * len);
      ctx.stroke();
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  /** screenAngle — угол направления удара на экране (рад). */
  spawn(at: THREE.Vector3, screenAngle: number, kind: 'dark' | 'light', size: number): void {
    let slot = this.pool.find((p) => !p.s.visible);
    if (!slot) slot = this.pool.reduce((a, b) => (a.life > b.life ? a : b));
    const mat = slot.s.material as THREE.SpriteMaterial;
    mat.map = kind === 'dark' ? this.dark : this.light;
    mat.blending = kind === 'dark' ? THREE.NormalBlending : THREE.AdditiveBlending;
    mat.rotation = screenAngle;
    mat.opacity = kind === 'dark' ? 0.85 : 1;
    mat.needsUpdate = true;
    slot.s.position.copy(at);
    slot.life = 0;
    slot.max = kind === 'dark' ? 0.16 : 0.2;
    slot.s0 = size * 0.35;
    slot.s1 = size;
    slot.s.scale.setScalar(slot.s0);
    slot.s.visible = true;
  }

  update(dt: number): void {
    for (const p of this.pool) {
      if (!p.s.visible) continue;
      p.life += dt;
      if (p.life >= p.max) {
        p.s.visible = false;
        continue;
      }
      const k = p.life / p.max;
      p.s.scale.setScalar(p.s0 + (p.s1 - p.s0) * Math.sqrt(k));
      (p.s.material as THREE.SpriteMaterial).opacity = (1 - k) * (1 - k);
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
