import { BufferGeometry, Color, Float32BufferAttribute, Vector3 as V } from 'three';

const TAU = Math.PI * 2;
export const ivory = 0xffedba;
export const red = 0x9d1d29;
export const marrow = 0x611228;
export const fat = 0xffb541;

/** Один пакет вершин на вскрытие, без отдельных объектов для волокон и слоёв. */
export class Tissue {
  private xyz: number[] = [];
  private rgb: number[] = [];
  private c = new Color();
  private deform: number[] = [];
  /** Маска смещения только для подвижных вершин. Без отдельных объектов лоскутов. */
  motion(a: number, b: number, c: number, axis: V) {
    const first = this.xyz.length / 3 - 3;
    let i = first;
    for (const weight of [a,b,c]) {
      if (weight) this.deform.push(i, weight, axis.x, axis.y, axis.z);
      i++;
    }
  }
  get count() { return this.xyz.length / 3; }
  softSince(first: number) {
    for (let i=first; i<this.count; i++) this.deform.push(i, 0.41, 0,0,0);
  }

  tri(a: V, b: V, c: V, tint: number, shade = 1) {
    this.xyz.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    const { r, g, b: blue } = this.c.setHex(tint).multiplyScalar(shade);
    for (let j = 0; j < 3; j++) this.rgb.push(r, g, blue);
  }

  band(a: V[], b: V[], tint: number, contrast = 0.14) {
    for (let i = 0; i < a.length; i++) {
      const j = (i + 1) % a.length, k = 1 + Math.sin(i * 19.72) * contrast;
      this.tri(a[i], a[j], b[i], tint, k);
      this.tri(b[i], a[j], b[j], tint, k);
    }
  }

  tube(a: V, b: V, r: number, tint: number, end = r, n = 6) {
    const axis = b.clone().sub(a).normalize();
    const x = (Math.abs(axis.z) < 0.9 ? new V(0, 0, 1) : new V(1, 0, 0)).cross(axis).normalize();
    const y = axis.clone().cross(x);
    const p = [], q = [];
    for (let i = 0; i < n; i++) {
      const t = TAU * i / n;
      const u = x.clone().multiplyScalar(Math.cos(t)).addScaledVector(y, Math.sin(t));
      p.push(a.clone().addScaledVector(u, r));
      q.push(b.clone().addScaledVector(u, end));
    }
    this.band(p, q, tint);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      this.tri(p[j], p[i], a, tint);
      this.tri(q[i], q[j], b, tint);
    }
  }

  oval(center: V, x: number, y: number, z: number, tint: number, tilt = 0, n = 8) {
    let prev: V[] = [];
    const bands = Math.ceil(n * 0.6);
    for (let j = 0; j <= bands; j++) {
      const b = Math.PI * (j / bands - 0.5);
      const ring = Array.from({ length: n }, (_, i) => {
        const a = TAU * i / n, u = x * Math.cos(a) * Math.cos(b), v = y * Math.sin(b);
        return new V(u * Math.cos(tilt) - v * Math.sin(tilt), v * Math.cos(tilt) + u * Math.sin(tilt),
          z * Math.sin(a) * Math.cos(b)).add(center);
      });
      if (j) this.band(prev, ring, tint, 0.07);
      prev = ring;
    }
  }

  build() {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(this.xyz, 3));
    g.setAttribute('color', new Float32BufferAttribute(this.rgb, 3));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    if (this.deform.length) g.userData.flex = new Float32Array(this.deform);
    return g;
  }
}
