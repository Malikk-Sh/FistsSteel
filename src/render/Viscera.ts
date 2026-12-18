import * as T from 'three';
import type { BloodFloor } from './BloodFloor';

export const VISCERA = { points: 18, samples: 52, perFighter: 2, step: 0.068, radius: 0.019, sides: 7 } as const;
const { points: N, sides: M, step: length, radius } = VISCERA;
const V = T.Vector3, S = VISCERA.samples;

/** Всё движение в мировых координатах. К физическим телам силы не прикладываются. */
class Strand {
  landed=false;
  firstTouch?:T.Vector3;
  readonly p = Array.from({ length: N }, () => new V());
  readonly mesh: T.Mesh<T.BufferGeometry, T.MeshStandardMaterial>;
  private prev = this.p.map(() => new V());
  private last = this.p.map(() => new V(Infinity, 0, 0));
  private a = new V();
  private u = new V();
  private v = new V();
  private d = new V();
  private local = new V();
  private anchor!: T.Object3D;
  private obstacles: { joint: T.Object3D; radius: number; center: T.Vector3; axis: T.Vector3; half: number }[] = [];
  private normal = new V();
  private elapsed = 0;
  private side = 1;
  private curl = new V();
  private readonly spline = Array.from({length: S}, () => new V());
  private readonly tmp = new V();
  private age = 0;
  private readonly obstaclesNear: typeof this.obstacles = [];
  private refresh = 0;
  private spacing = 0;
  private xyz = new T.BufferAttribute(new Float32Array(S * M * 3), 3).setUsage(T.DynamicDrawUsage);

  constructor() {
    const g = new T.BufferGeometry();
    const idx = [], rgb = [];
    for (let i = 0; i < S; i++) {
      const color = new T.Color(0xc03047).lerp(new T.Color(0xf6917a),
        0.53 + 0.24 * Math.sin(i*0.68) + 0.2 * Math.cos(i * 2.4));
      color.lerp(new T.Color(0x800e27), Math.max(0, 1 - (S - i - 1) / 4));
      for (let j = 0; j < M; j++) {
        const a = i * M + j, b = i * M + (j + 1) % M;
        if (i) idx.push(a - M, b - M, a, b - M, b, a);
        const fold = 1 + 0.13 * Math.sin(j * 3 + i * 0.45);
        rgb.push(color.r*fold, color.g*fold, color.b*fold);
      }
    }
    for (let i = 2; i < M; i++) idx.push((S - 1) * M, (S - 1) * M + i - 1, (S - 1) * M + i);
    g.setAttribute('position', this.xyz);
    g.setAttribute('color', new T.Float32BufferAttribute(rgb, 3));
    g.setIndex(idx);
    this.mesh = new T.Mesh(g, new T.MeshStandardMaterial({
      vertexColors: true, side: T.DoubleSide, roughness: 0.32,
    }));
    this.mesh.frustumCulled = false;
  }

  set(anchor: T.Object3D, local: T.Vector3, normal: T.Vector3, side: number, body: T.Object3D[]) {
    this.anchor = anchor;
    this.side = side;
    this.spacing = length * (side < 0 ? 0.81 : 0.94 + Math.sin(local.x * 91) * 0.055);
    this.normal.copy(normal);
    this.obstacles = body.map((joint, i) => ({ joint, radius: i >= 3 ? (i < 5 ? 0.103 : 0.084) : i === 0 ? 0.136 : 0.158,
      center: new V(), axis: new V(), half: i>=3 ? 0.143 : 0.046 }));
    this.local.copy(local);
    anchor.updateWorldMatrix(true, false);
    const n = this.a.copy(normal).transformDirection(anchor.matrixWorld);
    const start = this.d.copy(local).applyMatrix4(anchor.matrixWorld);
    const right = this.u.set(1, 0, 0).transformDirection(anchor.matrixWorld);
    for (let i = 0; i < N; i++) {
      const p = this.p[i].copy(start).addScaledVector(n, Math.min(i, 7) * 0.026)
        .addScaledVector(right, side * (0.048 * Math.sin(i * (side > 0 ? 0.87 : 1.24)) + i * 0.007));
      p.y += 0.033 * (Math.cos(i * 0.86) - 1) - i * 0.008;
      this.prev[i].copy(p).addScaledVector(n, -0.00075 * i).addScaledVector(right, -side * 0.0008 * i);
      this.last[i].x = Infinity;
    }
    this.redraw();
  }

  update(dt: number, floor?: BloodFloor, low = false) {
    this.firstTouch=undefined;
    if (dt <= 0) return;
    this.age += dt;
    this.refresh += dt;
    this.anchor.updateWorldMatrix(true, false);
    const h = low ? 1/30 : 1/60;
    this.elapsed = Math.min(4 * h, this.elapsed + dt);
    const steps = Math.floor(this.elapsed / h);
    this.elapsed -= steps * h;
    this.obstaclesNear.length=0;
    for (const o of this.obstacles) {
      o.joint.getWorldPosition(o.center);
      if (o.center.distanceToSquared(this.p[0])<2.1) this.obstaclesNear.push(o);
      o.axis.setFromMatrixColumn(o.joint.matrixWorld,1).normalize();
    }
    const axis = this.v.copy(this.normal).transformDirection(this.anchor.matrixWorld);
    this.u.set(1, 0, 0).transformDirection(this.anchor.matrixWorld);
    const root = this.a.copy(this.local).applyMatrix4(this.anchor.matrixWorld);
    if (!steps) this.p[0].copy(root);
    for (let k = 0; k < steps; k++) {
      this.p[0].lerp(root, 1 / (steps - k));
      for (let i = 1; i < N; i++) {
        const p = this.p[i], q = this.prev[i];
        this.d.subVectors(p, q).multiplyScalar(p.y <= radius + 0.0005 ? 0.59 : 0.975).clampLength(0, this.spacing * 1.3);
        q.copy(p);
        p.add(this.d);
        p.y -= 9.81 * h * h;
      }
      for (let j = 0; j < 8; j++) {
        for (let i = 1; i < N; i++) {
          const p = this.p[i], q = this.p[i - 1], d = this.d.subVectors(p, q);
          const dist = d.length();
          if (dist > 1e-6) {
            d.multiplyScalar((1 - this.spacing / dist) * (i === 1 || j === 7 ? 1 : 0.5));
            if (i > 1 && j !== 7) q.add(d);
            p.sub(d);
          }
          // Выход наружу остаётся направлен по нормали даже при падении на спину.
          if (i <= 2) {
            const reach = this.d.subVectors(p, this.p[0]).dot(axis);
            p.addScaledVector(axis, Math.max(0, 0.032 * i - reach));
          }
          // Первые складки удерживаются у раны, дальний конец свободно скользит по полу.
          if (i <= 5 && j < 6) {
            this.curl.copy(this.p[0]).addScaledVector(axis, Math.min(0.139, i * 0.04))
              .addScaledVector(this.u, this.side * Math.sin(i * 1.22 + this.side*0.32) * 0.051);
            this.curl.y -= i * 0.03;
            p.lerp(this.curl, 0.058);
          }
          this.collide(p);
        }
      }
    }
    if(!this.landed)for(let i=2;i<N && i<=1+this.age*21;i++){
      if(this.p[i].y>radius+.0005)continue;
      this.landed=true;this.firstTouch=this.p[i];break;
    }
    if (floor) for (let i = 2; i < N && i <= 1 + this.age*21; i += 3) {
      const p = this.p[i], prev = this.last[i];
      if (p.y > radius + 0.004) { prev.x = Infinity; continue; }
      if (p.distanceToSquared(prev) < 0.036 ** 2) continue;
      if (p.distanceToSquared(prev) < 0.04) floor.trace?.(prev, p, 0.53, 0.18);
      floor.drop(p, this.d.subVectors(p, this.prev[i]), 0.022);
      prev.copy(p);
    }
    if (!low || this.refresh >= 1/30) { this.redraw(); this.refresh = 0; }
  }

  private collide(p: T.Vector3) {
    for (const o of this.obstaclesNear) {
      const delta = this.tmp.subVectors(p, o.center);
      delta.addScaledVector(o.axis, -T.MathUtils.clamp(delta.dot(o.axis),-o.half,o.half));
      const d = delta.lengthSq();
      if (d < o.radius**2 && d > 1e-10) p.addScaledVector(delta, o.radius/Math.sqrt(d)-1);
    }
    p.y = Math.max(radius, p.y);
  }

  private redraw() {
    const { u, v, d, a } = this;
    // Кубический B-сплайн с повтором конечных точек. Не даёт выбросов на тесном сгибе.
    const reveal = 0.065 + 0.935 * Math.min(1,this.age / (this.side > 0 ? 0.59 : 0.8));
    for (let i=0; i<S; i++) {
      const t = i/(S-1)*(N-1)*reveal, j=Math.floor(t), x=t-j, y=1-x;
      const p = this.spline[i].copy(this.p[Math.max(0,j-1)]).multiplyScalar(y*y*y/6)
        .addScaledVector(this.p[j], (4-6*x*x+3*x*x*x)/6)
        .addScaledVector(this.p[Math.min(N-1,j+1)],(4-6*y*y+3*y*y*y)/6)
        .addScaledVector(this.p[Math.min(N-1,j+2)],x*x*x/6);
      if (i===0) p.copy(this.p[0]);
      else if (i>2) this.collide(p);
    }
    for (let i = 0; i < S; i++) {
      d.subVectors(this.spline[Math.min(S - 1, i + 1)], this.spline[Math.max(0, i - 1)]).normalize();
      if (!d.lengthSq()) d.set(0, 1, 0);
      if (!i || Math.abs(d.dot(u)) > 0.98) {
        if (Math.abs(d.y) < 0.9) u.set(0, 1, 0);
        else u.set(1, 0, 0);
      }
      v.crossVectors(d, u).normalize();
      u.crossVectors(v, d);
      const r = radius * (1 + 0.13 * Math.cos(i * 0.48) + 0.054 * Math.sin(i*2.82)) *
        Math.min(1,0.42 + (S-i-1)*0.28);
      for (let j = 0; j < M; j++) {
        const angle = j * Math.PI * 2 / M;
        a.copy(this.spline[i]).addScaledVector(u, r * Math.cos(angle)).addScaledVector(v, r * 0.89 * Math.sin(angle));
        a.y = Math.max(0.005, a.y);
        this.xyz.setXYZ(i * M + j, a.x, a.y, a.z);
      }
    }
    this.xyz.needsUpdate = true;
    this.mesh.geometry.computeVertexNormals();
  }
}

export class Viscera {
  low = false;
  readonly root = new T.Group();
  private byFighter = new Map<number, Strand[]>();

  attach(id: number, anchor: T.Object3D, local: T.Vector3, normal: T.Vector3, body: T.Object3D[] = []) {
    const list = this.byFighter.get(id) ?? [];
    if (list.length === VISCERA.perFighter) return;
    const chain = new Strand();
    chain.set(anchor, local, normal, list.length ? -1 : 1, body);
    this.root.add(chain.mesh);
    list.push(chain);
    this.byFighter.set(id, list);
  }

  firstTouch?: T.Vector3;
  update(dt: number, floor?: BloodFloor) {
    this.firstTouch=undefined;
    for (const list of this.byFighter.values()) for (const c of list){
      c.update(dt, floor, this.low);
      this.firstTouch??=c.firstTouch;
    }
  }

  forget(id: number) {
    for (const c of this.byFighter.get(id) ?? []) {
      c.mesh.removeFromParent();
      c.mesh.geometry.dispose();
      c.mesh.material.dispose();
    }
    this.byFighter.delete(id);
  }

  clear() { this.firstTouch=undefined; for (const id of this.byFighter.keys()) this.forget(id); }
}
