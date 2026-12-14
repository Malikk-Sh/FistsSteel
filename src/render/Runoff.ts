import * as T from 'three';
import { BLOOD } from './BloodFloor';

type V = T.Vector3;
type Surface = (point: V, normal: V, out: V, outNormal: V) => boolean;
const vec = () => new T.Vector3();
const steps = 18;
const track = () => ({
  anchor: null as T.Object3D | null, surface: undefined as Surface | undefined, id: -1,
  path: Array.from({length: steps}, vec), normals: Array.from({length: steps}, vec),
  count: 0, power: 0, age: 0, next: 0, seed: 0, bead: 0, edge: false, branch: false,
});

/** Путь остаётся в координатах звена. Только растущий кончик снова проецируется на модель. */
export class Runoff {
  private readonly paths = Array.from({ length: BLOOD.sources * 2 }, track);
  private cursor = 0;
  private used = 0;
  private readonly a = vec();
  private readonly b = vec();
  private readonly side = vec();
  private readonly down = vec();
  private readonly q = vec();
  private readonly col = new T.Color();
  // Две полосы (пропитка и блестящая середина) плюс две пересекающиеся ленты струи.
  private readonly capacity = (this.paths.length * steps + BLOOD.sources * 7) * 12;
  private readonly pos = new T.BufferAttribute(new Float32Array(this.capacity * 3), 3).setUsage(T.DynamicDrawUsage);
  private readonly colors = new T.BufferAttribute(new Float32Array(this.capacity * 3), 3).setUsage(T.DynamicDrawUsage);
  readonly mesh = new T.Mesh(new T.BufferGeometry(), new T.MeshBasicMaterial({
    vertexColors: true, side: T.DoubleSide, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -1,
  }));

  constructor() {
    this.mesh.geometry.setAttribute('position', this.pos).setAttribute('color', this.colors);
    this.mesh.frustumCulled = false;
    this.clear();
  }

  start(anchor: T.Object3D, at: V, normal: V, power: number, id: number, surface: Surface, branch = false) {
    const s = this.paths[this.cursor++ % this.paths.length];
    s.anchor = anchor;
    s.surface = surface;
    s.path[0].copy(at);
    s.normals[0].copy(normal).normalize();
    s.seed = Math.random() * 6.28;
    s.age = s.bead = s.next = 0;
    s.power = power;
    s.count = 1;
    s.id = id;
    s.edge = false;
    s.branch = branch;
  }

  split(from: T.Object3D, to: T.Object3D, y: number, offset: V) {
    for (const s of this.paths) {
      if (s.anchor !== from) continue;
      const distal = s.path[0].y < y;
      for (let i = 0; i < s.count; i++) {
        if ((s.path[i].y < y) !== distal) { s.count = i; s.edge = true; break; }
        if (distal) s.path[i].sub(offset);
      }
      if (distal) { s.anchor = to; s.surface = undefined; s.edge = true; }
    }
  }

  private advance(s: ReturnType<typeof track>) {
    const i = s.count - 1, p = s.path[i], n = s.normals[i];
    const m = s.anchor!.matrixWorld.elements;
    this.down.set(-m[1], -m[5], -m[9]).normalize();
    const d = this.side.copy(this.down).projectOnPlane(n);
    const bend = (s.branch ? 0.79 : 0.18) * Math.sin(s.seed + i * 0.68);
    this.q.copy(p).addScaledVector(d.normalize().applyAxisAngle(n, bend), 0.017);
    const out = s.path[i + 1], outN = s.normals[i + 1];
    if (!s.surface?.(this.q, n, out, outN) || out.distanceToSquared(p) > 0.0016 ||
        this.q.subVectors(out, p).dot(this.down) < 0.003) { s.edge = true; return; }
    s.count++;
    s.edge = s.count === steps || (s.branch && s.count >= 8);
    if (!s.branch && s.count === 4 && s.power > 0.6) {
      this.start(s.anchor!, out, outN, s.power * 0.49, s.id, s.surface, true);
    }
  }

  private vertex(p: V, w: number) {
    const d = this.side;
    this.pos.setXYZ(this.used, p.x + w*d.x, p.y + w*d.y, p.z + w*d.z);
    this.colors.setXYZ(this.used++, this.col.r, this.col.g, this.col.b);
  }
  private strip(w: number, end: number, color: number) {
    this.col.setHex(color);
    this.vertex(this.a, w); this.vertex(this.a, -w); this.vertex(this.b, end);
    this.vertex(this.b, end); this.vertex(this.a, -w); this.vertex(this.b, -end);
  }

  jet(at: V, dir: V, power: number, t: number) {
    this.a.copy(at);
    this.side.set(dir.z, 0, -dir.x).normalize();
    if (this.side.lengthSq() < 0.1) this.side.set(1, 0, 0);
    for (let i = 1; i <= 7; i++) {
      const dt = Math.min(t, 0.14) * i / 7;
      this.b.copy(at).addScaledVector(dir, dt * (1.2 + power));
      this.b.y -= 4.905 * dt * dt;
      if (this.b.y < 0.012) break;
      const w = 0.012 * power * (1 - i * 0.091) * Math.min(1, (0.18 - t) * 16);
      this.strip(w, w * 0.86, 0x9e0717);
      this.side.applyAxisAngle(dir, Math.PI / 2);
      this.strip(w * 0.72, w * 0.6, 0xce2834);
      this.side.applyAxisAngle(dir, -Math.PI / 2);
      this.a.copy(this.b);
    }
  }

  update(dt: number, duration: number, low: boolean, emit: (p: V, r: number) => V) {
    this.used = 0;
    for (const s of this.paths) {
      if (!s.anchor || !s.anchor.parent) continue;
      s.anchor.updateWorldMatrix(true, false);
      const mat = s.anchor.matrixWorld;
      s.age += dt;
      if (!s.edge && s.age >= s.next && s.age < duration) {
        this.advance(s);
        s.next = s.age + (low ? 0.1 : 0.065) / (0.54 + s.power);
      }
      const wet = s.age < duration, width = (0.003 + s.power * 0.006) * (1 + Math.min(1, s.age * 0.5));
      for (let i = 1; i < s.count; i++) {
        this.a.copy(s.path[i-1]).addScaledVector(s.normals[i-1], 0.0016).applyMatrix4(mat);
        this.b.copy(s.path[i]).addScaledVector(s.normals[i], 0.0016).applyMatrix4(mat);
        this.side.subVectors(this.b, this.a).cross(this.q.copy(s.normals[i]).transformDirection(mat)).normalize();
        const w = width * (1.04 + 0.19 * Math.cos(i * 1.4 + s.seed) - 0.025 * i);
        this.strip(w, w * 0.94, wet ? 0x620e18 : 0x471a15);
        if (!low && wet) {
          this.q.multiplyScalar(0.0007);
          this.a.add(this.q); this.b.add(this.q);
          this.strip(w * 0.4, w * 0.3, i % 4 ? 0x991322 : 0xc13e45);
        }
      }
      if (s.edge && wet) {
        s.bead += dt * (1.1 + s.power);
        const p = this.a.copy(s.path[s.count - 1]).applyMatrix4(mat);
        if (s.bead > 1) {
          emit(p, 0.011).set(0, -0.22, 0);
          s.bead = 0;
        } else if (s.bead > 0.1 && !low) {
          this.b.copy(p); this.b.y -= 0.021 * s.bead;
          this.side.setFromMatrixColumn(mat, 0).normalize();
          this.strip(0.004, 0.009 * s.bead, 0xa60816);
        }
      }
    }
  }

  flush() {
    this.mesh.geometry.setDrawRange(0, this.used);
    this.mesh.visible = this.used > 0;
    if (this.used) for (const a of [this.pos, this.colors]) {
      a.clearUpdateRanges(); a.addUpdateRange(0, this.used * 3); a.needsUpdate = true;
    }
  }
  forget(id: number) {
    for (const s of this.paths) if (s.id === id || id === -1) { s.anchor = null; s.surface = undefined; }
  }
  clear() { this.forget(-1); this.used = this.cursor = 0; this.flush(); }
  dispose() { this.clear(); this.mesh.removeFromParent(); this.mesh.material.dispose(); this.mesh.geometry.dispose(); }
}
