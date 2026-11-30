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
