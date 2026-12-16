import { Runoff } from './Runoff';
import { Viscera } from './Viscera';
import { Fragments } from './Fragments';
import { BloodFloor, BLOOD } from './BloodFloor';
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

export const dropAspect = (speed: number) => 1 + Math.min(1.24, speed * speed * 0.079);
type Spray = {
  id?: number; jet: number;
  anchor: THREE.Object3D; local: THREE.Vector3; normal: THREE.Vector3; pass: THREE.Vector3;
  power: number; age: number; next: number; pulses: number; detached: boolean;
  still: number; poolAge: number; poolAt: THREE.Vector3; seed: number;
};

/** Один буфер вытянутых капель. Координаты источника локальны для движущегося звена. */
export class WoundFX {
  readonly runoff = new Runoff();
  private readonly wall = new THREE.InstancedMesh(new THREE.CircleGeometry(1, 8),
    new THREE.MeshBasicMaterial({ color: 0x6e0d19, side: THREE.DoubleSide }), 64);
  private readonly ray = new THREE.Raycaster();
  private readonly prev = new THREE.Vector3();
  private readonly motion = new THREE.Vector3();
  private readonly contacts = new Map<THREE.Object3D, { id: number; at: THREE.Vector3; ink: number }>();
  private wallCursor = 0;
  radius = 6.4;
  fence?: THREE.Object3D;
  readonly viscera = new Viscera();
  readonly fragments = new Fragments();
  readonly mesh = new THREE.InstancedMesh(
    new THREE.SphereGeometry(1, 9, 6),
    new THREE.MeshStandardMaterial({ roughness: 0.22, metalness: 0.07 }), BLOOD.drops,
  );
  private readonly drops = Array.from({ length: BLOOD.drops }, () => ({
    pos: new THREE.Vector3(), vel: new THREE.Vector3(), r: 0, life: 0, secondary: false, clot: false, color: new THREE.Color(),
  }));
  private readonly sources: Spray[] = [];
  private readonly clouds: { sprite: THREE.Sprite; age: number; dir: THREE.Vector3; power: number }[] = [];
  private readonly drips = new Map<THREE.Object3D, { tip: number; age: number; next: number; prev: THREE.Vector3; wet: number }>();
  private readonly wetSteps = new Map<number, number>();
  private readonly drag = new Map<number, THREE.Vector3>();
  private readonly wounded = new Set<number>();
  private readonly obj = new THREE.Object3D();
  private readonly direction = new THREE.Vector3();
  private readonly origin = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private cursor = 0;
  private clock = 0;
  private low = false;
  level = 2;
  private arenaBlood = true;
  private layer?: BloodFloor;
  private get floor() { return this.arenaBlood ? this.layer : undefined; }
  configure(level: number, arena: boolean) {
    if (level < this.level || !level) this.clear();
    this.level = level;
    this.arenaBlood = arena;
    if (!arena) {
      this.layer?.clear();
      this.wall.count = this.wallCursor = 0;
      this.contacts.clear();
      this.wetSteps.clear();
      this.drag.clear();
    }
  }

  pool(p: THREE.Vector3) {
    for(let i=0;i<5;i++) this.floor?.grow(p.x+0.29*Math.sin(i*1.35),p.z+0.28*Math.cos(i*1.35),BLOOD.poolRadius,i);
  }
  private mist?: THREE.Texture;

  constructor() {
    const pos = this.mesh.geometry.attributes.position;
    for (let i=0; i<pos.count; i++) {
      const width = 1 + pos.getY(i) * 0.18;
      pos.setXYZ(i,pos.getX(i)*width,pos.getY(i),pos.getZ(i)*width);
    }
    this.mesh.geometry.computeVertexNormals();
    this.wall.count = 0;
    this.wall.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  }

  mount(scene: THREE.Scene) {
    this.layer = new BloodFloor();
    scene.add(this.wall, this.runoff.mesh, this.mesh, this.layer.plane, this.fragments.mesh, this.viscera.root);
    this.mist = makeBlobTexture();
    for (let i = 0; i < BLOOD.clouds; i++) {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
        map: this.mist, color: 0x910821, transparent: true, depthWrite: false,
        blending: THREE.NormalBlending, toneMapped: false,
      }));
      sprite.visible = false;
      sprite.renderOrder = 3;
      scene.add(sprite);
      this.clouds.push({ sprite, age: 1, dir: new THREE.Vector3(), power: 0 });
    }
  }

  quality(q: 'high' | 'low') {
    this.low = this.viscera.low = q === 'low';
    this.layer?.quality(q);
  }

  stainBlade(blade: THREE.Object3D, tip: number) {
    this.drips.set(blade, { tip, age: 0, next: 0.1, prev: blade.localToWorld(new THREE.Vector3(0,tip,0)), wet: 1 });
  }

  touchFloor(id: number, foot: THREE.Vector3) {
    if (foot.y < 0.14 && this.floor?.wet(foot)) this.wetSteps.set(id, BLOOD.prints);
  }

  step(id: number, pos: THREE.Vector3, angle: number) {
    const n = this.wetSteps.get(id) ?? 0;
    if (this.floor?.wet(pos)) this.wetSteps.set(id, BLOOD.prints);
    else if (n > 0) {
      this.floor?.print(pos, angle, n);
      this.wetSteps.set(id, n - 1);
    }
  }

  track(id: number, pos: THREE.Vector3, crawl: boolean) {
    if (!crawl) { this.drag.delete(id); return; }
    const last = this.drag.get(id);
    if (!last) {
      if (this.wounded.has(id) || this.floor?.wet(pos)) this.drag.set(id, pos.clone());
      return;
    }
    const d = Math.hypot(last.x - pos.x, last.z - pos.z);
    if (d < 0.055) return;
    if (d < 0.7) this.floor?.trace(last, pos);
    last.copy(pos);
  }

  contact(id: number, anchor: THREE.Object3D, kind: 'palm'|'knee'|'part', yaw = 0) {
    const p = anchor.position;
    if (p.y > (kind === 'palm' ? 0.096 : 0.17)) { this.contacts.delete(anchor); return; }
    const last = this.contacts.get(anchor);
    if (!last) {
      if (!this.floor || (!this.wounded.has(id) && !this.floor.wet(p))) return;
      this.contacts.set(anchor, { id, at: p.clone(), ink: 1 });
      if (kind !== 'part') this.floor.contact(p, yaw, kind === 'palm');
      if (this.floor.wet(p)) this.splash(p, 0.4);
      return;
    }
    const d = last.at.distanceToSquared(p);
    if (d < 0.003) return;
    if (d < 0.36 && last.ink > 0.05) this.floor?.trace(last.at, p, last.ink, 0.44);
    last.at.copy(p);
    last.ink = this.wet(p) ? 1 : last.ink * 0.82;
  }

  split(from: THREE.Object3D, to: THREE.Object3D, y: number, offset: THREE.Vector3) {
    this.runoff.split(from, to, y, offset);
    for (const s of this.sources) if (s.anchor === from && s.local.y < y) {
      s.anchor = to; s.local.sub(offset);
    }
  }

  landing(p: THREE.Vector3, item?: THREE.Object3D) {
    if (this.wet(p)) this.splash(p, item ? 0.6 : 1);
    if (item && this.drips.has(item)) this.floor?.splatter(p, this.direction.setFromMatrixColumn(item.matrixWorld, 1), 0.22);
  }

  private splash(p: THREE.Vector3, k: number) {
    for (let i = 0; i < k * (this.low ? 7 : 13); i++) {
      const v = this.drop(p, 0.005 + 0.004 * k, true);
      v.set(Math.random()-0.5, 0.35+Math.random()*0.7, Math.random()-0.5).multiplyScalar(0.65 + k * 1.65);
    }
  }

  private hitWall(p: THREE.Vector3, v: THREE.Vector3, r: number, dt: number) {
    if (!this.fence || Math.hypot(p.x,p.z) < this.radius || !dt) return false;
    this.ray.set(this.prev.copy(p).addScaledVector(v, -dt), this.direction.copy(v).normalize());
    this.ray.far = v.length() * dt + r;
    const h = this.ray.intersectObject(this.fence, true)[0];
    if (!h?.face) return false;
    const o = this.obj;
    const n = this.direction.copy(h.face.normal).transformDirection(h.object.matrixWorld);
    o.position.copy(h.point).addScaledVector(n, 0.002);
    o.quaternion.setFromUnitVectors(this.prev.set(0,0,1), n);
    o.scale.set(r * 2.2, r * 3.1, 1);
    o.updateMatrix();
    this.wall.setMatrixAt(this.wallCursor++ % 64, o.matrix);
    this.wall.count = Math.min(64, this.wallCursor);
    this.wall.instanceMatrix.needsUpdate = true;
    return true;
  }

  forget(id: number) {
    this.runoff.forget(id);
    for (let i = this.sources.length-1; i >= 0; i--) if (this.sources[i].id === id) this.sources.splice(i,1);
    for (const [a, state] of this.contacts) if (state.id === id) this.contacts.delete(a);
    this.viscera.forget(id);
    this.drag.delete(id);
    this.wetSteps.delete(id * 2);
    this.wetSteps.delete(id * 2 + 1);
    this.wounded.delete(id);
  }

  spray(anchor: THREE.Object3D, local: THREE.Vector3, normal: THREE.Vector3, pass: THREE.Vector3,
    power: number, detached = false, id?: number): void {
    if (id !== undefined) this.wounded.add(id);
    if (this.level===1) { power=Math.min(0.23,power*0.25); detached=false; }
    else if (this.level===3) power=Math.min(1.43,power*1.21);
    if (this.sources.length >= BLOOD.sources) {
      const i = this.sources.findIndex(s => !s.detached);
      this.sources.splice(Math.max(0, i), 1);
    }
    this.sources.push({
      id, jet: 1, anchor, local: local.clone(), normal: normal.clone(), pass: pass.clone().normalize(),
      power, age: 0, next: 0, pulses: 0, detached,
      still: 0, poolAge: 0, poolAt: new THREE.Vector3(), seed: Math.random() * Math.PI * 2,
    });
  }

  private drop = (p: THREE.Vector3, r: number, secondary = false, clot = false) => {
    const d = this.drops[this.cursor++ % BLOOD.drops];
    d.pos.copy(p);
    d.pos.y = Math.max(0.018, p.y);
    d.secondary = secondary;
    d.clot = clot;
    d.r = r;
    d.life = 1.6;
    d.color.setHex(clot ? 0x53091a : r < 0.007 ? 0xe91f32 : Math.random() < 0.5 ? 0x8d0918 : 0xb31626);
    return d.vel;
  }

  /** На кадр передаём самый сильный из одновременных импульсов с двух торцов. */
  readonly dripPos = new THREE.Vector3();
  readonly pulsePos = new THREE.Vector3();
  dripSound = false;
  pulsePower = 0;
  wet = (p: THREE.Vector3) => this.floor?.wet(p) ?? false;

  private pulse(s: Spray) {
    this.direction.copy(s.normal).transformDirection(s.anchor.matrixWorld);
    const first = s.pulses === 0;
    const k = s.detached ? Math.max(0, 1 - s.age / BLOOD.pulseSeconds) : first ? 1 : 0.44;
    if (s.detached && s.pulses >= 2 && k*s.power > this.pulsePower) {
      this.pulsePower = k*s.power;
      this.pulsePos.copy(this.origin);
    }
    const n = Math.ceil((this.low ? 0.65 : 1) * (first ? 3 + 22 * s.power : 1 + 6 * k * s.power));
    if (s.power * k > 0.56 && s.pulses !== 1) s.jet = 0;
    if (first) {
      this.floor?.splatter(this.origin, s.pass, s.power);
      const cloud = this.clouds.find(c => !c.sprite.visible);
      if (s.power > 0.45 && cloud) {
        cloud.sprite.visible = true;
        cloud.sprite.position.copy(this.origin);
        cloud.dir.copy(s.pass);
        cloud.power = s.power;
        cloud.age = 0;
      }
    }
    for (let j = 0; j < n; j++) {
      const r = (0.0045 + 0.005 * s.power) * (0.65 + Math.random() * 0.8);
      const clot = j % 8 === 0 && s.power * k > 0.64;
      const heavy = j % 4 === 1;
      const vel = this.drop(this.origin, r * (clot ? 1.47 : heavy ? 1.23 : 0.72), false, clot);
      vel.set(Math.random() - 0.5, 0.24 + Math.random() * 0.63, Math.random() - 0.5)
        .addScaledVector(this.direction, first ? 0.48 : 0.96)
        .addScaledVector(s.pass, first ? 0.26 + Math.random() * 1.24 : 0.1)
        .normalize().multiplyScalar((0.7 + 2.4 * s.power) * (0.35 + Math.random() * 0.8) * k);
      vel.multiplyScalar(clot ? 0.61 : heavy ? 0.85 : 1.36);
      if (!first && this.origin.y < 0.16) vel.y = Math.abs(vel.y) * 0.6;
    }
    s.pulses++;
    s.next = s.age + (s.pulses === 1 ? 0.072 : s.detached ? 0.29 + s.age * 0.084 : 0.11);
  }

  private updateSource(s: Spray, dt: number, stamp: boolean) {
    if (!s.anchor.parent) return false;
    s.anchor.updateWorldMatrix(true, false);
    this.origin.copy(s.local).applyMatrix4(s.anchor.matrixWorld);
    s.age += dt;
    if (s.age >= s.next && (s.detached ? s.age < BLOOD.pulseSeconds : s.pulses < (s.power > 0.45 ? 3 : 1))) this.pulse(s);
    s.jet += dt;
    if (!this.low && s.jet < 0.18) {
      this.direction.copy(s.normal).transformDirection(s.anchor.matrixWorld).addScaledVector(s.pass, 0.47).normalize();
      this.runoff.jet(this.origin, this.direction, s.power * (1 - s.age / BLOOD.pulseSeconds), s.jet);
    }
    // Ждём, пока звено ляжет на землю. При перемещении тела старая лужа остаётся на месте.
    if (s.power > 0.3 && s.poolAge < BLOOD.poolSeconds) {
      if (Math.min(this.origin.y, s.anchor.matrixWorld.elements[13]) > 0.3 || Math.hypot(this.origin.x - s.poolAt.x, this.origin.z - s.poolAt.z) > 0.12) {
        s.still = 0;
        s.poolAt.copy(this.origin);
      } else {
        s.still += dt;
        if (s.still > 0.32) {
          s.poolAge += dt;
          if (stamp || s.poolAge >= BLOOD.poolSeconds) {
            const r = BLOOD.poolRadius * Math.min(1, s.power) * Math.sqrt(Math.min(1, s.poolAge / BLOOD.poolSeconds));
            this.floor?.grow(s.poolAt.x, s.poolAt.z, r, s.seed);
          }
        }
      }
    }
    return s.age < (s.power <= 0.3 ? 0.5 : 14) && s.poolAge < BLOOD.poolSeconds;
  }

  update(dt: number) {
    if (dt <= 0) return;
    this.runoff.update(dt, this.level===3 ? 8.4 : BLOOD.dripSeconds, this.low, this.drop);
    this.dripSound = false;
    this.fragments.update(dt);
    this.viscera.update(dt, this.floor);
    this.clock += dt;
    const stamp = this.clock >= BLOOD.interval;
    if (stamp) this.clock = 0;
    for (let i = this.sources.length - 1; i >= 0; i--) {
      if (!this.updateSource(this.sources[i], dt, stamp)) this.sources.splice(i, 1);
    }
    this.runoff.flush();
    for (const [blade, s] of this.drips) {
      s.age += dt;
      if (!blade.parent || s.age > BLOOD.dripSeconds) { this.drips.delete(blade); continue; }
      blade.localToWorld(this.origin.set(0, s.tip, 0));
      this.motion.subVectors(this.origin, s.prev).multiplyScalar(1/dt).clampLength(0, 7);
      s.prev.copy(this.origin);
      const fling = this.motion.lengthSq() > 15;
      if (s.wet > 0 && s.age >= s.next) {
        if (!fling && blade.matrixWorld.elements[5] > 0) blade.localToWorld(this.origin.set(0, 0.14, 0));
        this.drop(this.origin, 0.007 + 0.005 * s.wet).copy(this.motion).multiplyScalar(0.62).y -= 0.46;
        s.wet -= fling ? 0.24 : 0.09;
        const stain = blade.getObjectByName('blade-stain') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
        if (stain && fling) stain.material.opacity *= 0.88;
        s.next = s.age + 0.21 + s.age * 0.12;
      }
    }
    for (const c of this.clouds) {
      if (!c.sprite.visible) continue;
      c.age += dt;
      const t = c.age / 0.26;
      c.sprite.visible = t < 1;
      c.sprite.material.opacity = Math.max(0, 0.63 * (1 - t));
      c.sprite.position.addScaledVector(c.dir, 0.78 * dt);
      const size = (0.23 + t * 0.77) * c.power;
      c.sprite.scale.set(size * 1.36, size, 1);
    }
    const o = this.obj;
    let n = 0;
    for (const d of this.drops) {
      if (d.life <= 0) continue;
      d.life -= dt;
      if (d.clot) d.vel.multiplyScalar(Math.exp(-dt * 0.9));
      d.vel.y -= 9.81 * dt;
      d.pos.addScaledVector(d.vel, dt);
      if (this.level>1 && this.floor && this.hitWall(d.pos, d.vel, d.r, dt)) { d.life = 0; continue; }
      if (d.pos.y <= 0.01) {
        if (!d.secondary && d.r >= 0.009 && d.vel.y < -1.6) { this.dripSound = true; this.dripPos.copy(d.pos); }
        this.floor?.drop(d.pos, d.vel, d.r);
        d.life = 0;
        if (!d.secondary && d.r >= 0.011 && d.vel.y < -2.7) this.splash(d.pos, d.clot ? 0.27 : 0.13);
        continue;
      }
      o.position.copy(d.pos);
      const aspect = d.clot ? 1.19 : dropAspect(d.vel.length());
      const radius = d.r / Math.cbrt(aspect);
      o.scale.set(radius, radius * aspect, radius);
      o.quaternion.setFromUnitVectors(this.up, this.direction.copy(d.vel).normalize());
      o.updateMatrix();
      this.mesh.setMatrixAt(n, o.matrix);
      this.mesh.setColorAt(n++, d.color);
    }
    this.mesh.count = n;
    if (n) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.mesh.instanceColor!.needsUpdate = true;
    }
    this.floor?.flush(dt);
  }

  clear() {
    this.runoff.clear();
    this.contacts.clear();
    this.wall.count = this.wallCursor = 0;
    this.sources.length = this.mesh.count = this.cursor = this.clock = 0;
    this.layer?.clear();
    this.fragments.clear();
    this.viscera.clear();
    this.drips.clear();
    this.wetSteps.clear();
    this.pulsePower = 0;
    this.wounded.clear();
    this.drag.clear();
    for (const c of this.clouds) c.sprite.visible = false;
    for (const d of this.drops) d.life = 0;
  }

  dispose() {
    this.clear();
    this.runoff.dispose();
    this.wall.geometry.dispose(); this.wall.material.dispose(); this.wall.dispose(); this.wall.removeFromParent();
    this.layer?.dispose();
    this.fragments.dispose();
    this.viscera.root.removeFromParent();
    this.mist?.dispose();
    for (const c of this.clouds) { c.sprite.material.dispose(); c.sprite.removeFromParent(); }
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.dispose();
  }
}
