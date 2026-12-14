import * as T from 'three';
import type { BloodFloor } from './BloodFloor';

export const VISCERA = { points: 18, perFighter: 2, step: 0.068, radius: 0.019, sides: 7 } as const;
const { points: N, sides: M, step: length, radius } = VISCERA;
const V = T.Vector3;

/** Всё движение в мировых координатах. К физическим телам силы не прикладываются. */
class Strand {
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
  private obstacles: { joint: T.Object3D; radius: number; center: T.Vector3 }[] = [];
  private normal = new V();
  private elapsed = 0;
  private side = 1;
  private curl = new V();
  private xyz = new T.BufferAttribute(new Float32Array(N * M * 3), 3).setUsage(T.DynamicDrawUsage);

  constructor() {
    const g = new T.BufferGeometry();
    const idx = [], rgb = [];
    for (let i = 0; i < N; i++) {
      const color = new T.Color(i === N - 1 ? 0x991732 : i % 3 ? 0xe2786d : 0xcf5157);
      for (let j = 0; j < M; j++) {
        const a = i * M + j, b = i * M + (j + 1) % M;
        if (i) idx.push(a - M, b - M, a, b - M, b, a);
        rgb.push(color.r, color.g, color.b);
      }
    }
    for (let i = 2; i < M; i++) idx.push((N - 1) * M, (N - 1) * M + i - 1, (N - 1) * M + i);
    g.setAttribute('position', this.xyz);
    g.setAttribute('color', new T.Float32BufferAttribute(rgb, 3));
    g.setIndex(idx);
    this.mesh = new T.Mesh(g, new T.MeshStandardMaterial({
      vertexColors: true, side: T.DoubleSide, roughness: 0.25,
    }));
    this.mesh.frustumCulled = false;
  }

  set(anchor: T.Object3D, local: T.Vector3, normal: T.Vector3, side: number, body: T.Object3D[]) {
    this.anchor = anchor;
    this.side = side;
    this.normal.copy(normal);
    this.obstacles = body.map((joint, i) => ({ joint, radius: i === 0 ? 0.139 : 0.155, center: new V() }));
    this.local.copy(local);
    anchor.updateWorldMatrix(true, false);
    const n = this.a.copy(normal).transformDirection(anchor.matrixWorld);
    const start = this.d.copy(local).applyMatrix4(anchor.matrixWorld);
    const right = this.u.set(1, 0, 0).transformDirection(anchor.matrixWorld);
    for (let i = 0; i < N; i++) {
      const p = this.p[i].copy(start).addScaledVector(n, Math.min(i, 7) * 0.026)
        .addScaledVector(right, side * (0.048 * Math.sin(i * 0.87) + i * 0.007));
      p.y += 0.033 * (Math.cos(i * 0.86) - 1) - i * 0.008;
      this.prev[i].copy(p).addScaledVector(n, -0.00075 * i).addScaledVector(right, -side * 0.0008 * i);
      this.last[i].x = Infinity;
    }
    this.redraw();
  }

  update(dt: number, floor?: BloodFloor) {
    if (dt <= 0) return;
    this.anchor.updateWorldMatrix(true, false);
    const h = 1 / 60;
    this.elapsed = Math.min(4 * h, this.elapsed + dt);
    const steps = Math.floor(this.elapsed / h);
    this.elapsed -= steps * h;
    for (const o of this.obstacles) o.joint.getWorldPosition(o.center);
    const axis = this.v.copy(this.normal).transformDirection(this.anchor.matrixWorld);
    this.u.set(1, 0, 0).transformDirection(this.anchor.matrixWorld);
    const root = this.a.copy(this.local).applyMatrix4(this.anchor.matrixWorld);
    for (let k = 0; k < steps; k++) {
      this.p[0].lerp(root, 1 / (steps - k));
      for (let i = 1; i < N; i++) {
        const p = this.p[i], q = this.prev[i];
        this.d.subVectors(p, q).multiplyScalar(p.y <= radius + 0.0005 ? 0.65 : 0.975);
        q.copy(p);
        p.add(this.d);
        p.y -= 9.81 * h * h;
      }
      for (let j = 0; j < 6; j++) {
        for (let i = 1; i < N; i++) {
          const p = this.p[i], q = this.p[i - 1], d = this.d.subVectors(p, q);
          const dist = d.length();
          if (dist > 1e-6) {
            d.multiplyScalar((1 - length / dist) * (i === 1 ? 1 : 0.5));
            if (i > 1) q.add(d);
            p.sub(d);
          }
          // Выход наружу остаётся направлен по нормали даже при падении на спину.
          if (i <= 2) {
            const reach = this.d.subVectors(p, this.p[0]).dot(axis);
            p.addScaledVector(axis, Math.max(0, 0.032 * i - reach));
          }
          // Первые складки удерживаются у раны, дальний конец свободно скользит по полу.
          if (i <= 5) {
            this.curl.copy(this.p[0]).addScaledVector(axis, Math.min(0.139, i * 0.04))
              .addScaledVector(this.u, this.side * Math.sin(i * 1.64) * 0.065);
            this.curl.y -= i * 0.03;
            p.lerp(this.curl, 0.095);
          }
          for (const o of this.obstacles) {
            const distSq = this.d.subVectors(p, o.center).lengthSq();
            if (distSq > 1e-8 && distSq < o.radius ** 2) p.addScaledVector(this.d, o.radius / Math.sqrt(distSq) - 1);
          }
          p.y = Math.max(radius, p.y);
        }
      }
    }
    if (floor) for (let i = 2; i < N; i += 3) {
      const p = this.p[i], prev = this.last[i];
      if (p.y > radius + 0.004) { prev.x = Infinity; continue; }
      if (p.distanceToSquared(prev) < 0.036 ** 2) continue;
      floor.drop(p, this.d.subVectors(p, this.prev[i]), 0.022);
      prev.copy(p);
    }
    this.redraw();
  }

  private redraw() {
    const { u, v, d, a } = this;
    for (let i = 0; i < N; i++) {
      d.subVectors(this.p[Math.min(N - 1, i + 1)], this.p[Math.max(0, i - 1)]).normalize();
      if (!d.lengthSq()) d.set(0, 1, 0);
      if (!i || Math.abs(d.dot(u)) > 0.98) {
        if (Math.abs(d.y) < 0.9) u.set(0, 1, 0);
        else u.set(1, 0, 0);
      }
      v.crossVectors(d, u).normalize();
      u.crossVectors(v, d);
      const r = radius * (1 + 0.104 * Math.cos(i * 2.4));
      for (let j = 0; j < M; j++) {
        const angle = j * Math.PI * 2 / M;
        a.copy(this.p[i]).addScaledVector(u, r * Math.cos(angle)).addScaledVector(v, r * Math.sin(angle));
        this.xyz.setXYZ(i * M + j, a.x, a.y, a.z);
      }
    }
    this.xyz.needsUpdate = true;
    this.mesh.geometry.computeVertexNormals();
  }
}

export class Viscera {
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

  update(dt: number, floor?: BloodFloor) {
    for (const list of this.byFighter.values()) for (const c of list) c.update(dt, floor);
  }

  forget(id: number) {
    for (const c of this.byFighter.get(id) ?? []) {
      c.mesh.removeFromParent();
      c.mesh.geometry.dispose();
      c.mesh.material.dispose();
    }
    this.byFighter.delete(id);
  }

  clear() { for (const id of this.byFighter.keys()) this.forget(id); }
}
