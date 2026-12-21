import { BufferGeometry, Color, Float32BufferAttribute, Vector3 } from 'three';

// Authoring coordinates in millimetres. Indexed within a patch for continuous
// normals, expanded once for the game's per-triangle cuts and software renderer.
export type Section = [y: number, width: number, depth: number, z?: number, value?: number, x?: number];
export type Node = [x: number, y: number, z: number, radius: number, value?: number];
type Paint = number | Color;
const tmp = new Color();
const tau = 2 * Math.PI;
export const bell = (v: number, center: number, spread: number) => Math.exp(-(((v - center) / spread) ** 2));
export const tint = (paint: Paint, k: number) => new Color(paint).multiplyScalar(k);

export class Sculpt {
  private p: number[] = [];
  private rgb: number[] = [];
  private uv: number[] = [];
  private indices: number[] = [];

  vertex(x: number, y: number, z: number, paint: Paint, k = 1, u?: number, v?: number) {
    if (u !== undefined || this.uv.length) {
      while (this.uv.length < (this.p.length * 2) / 3) this.uv.push(0, 0);
      this.uv.push(u ?? 0, v ?? 0);
    }
    this.p.push(x * 0.001, y * 0.001, z * 0.001);
    tmp.set(paint);
    this.rgb.push(tmp.r * k, tmp.g * k, tmp.b * k);
  }

  triangle(a: number, b: number, c: number) {
    this.indices.push(a, b, c);
  }

  grid(cols: number, rows: number, wrap: boolean, emit: (i: number, j: number) => void) {
    const start = this.p.length / 3;
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        emit(i, j);
        if (j === 0 || (!wrap && !i)) continue;
        const b = start + cols * (j - 1) + i,
          a = i ? b - 1 : b + cols - 1;
        this.indices.push(a, b, a + cols, b, b + cols, a + cols);
      }
  }

  loft(color: Paint, n: number, rows: Section[], shape?: (p: Vector3, a: number, index: number) => number) {
    const p = new Vector3();
    this.grid(n, rows.length, true, (i, j) => {
      const [y, rx, rz, z = 0, value = 1, x = 0] = rows[j],
        a = (i * tau) / n;
      p.set(x + rx * Math.sin(a), y, z + rz * Math.cos(a));
      const k = shape ? shape(p, a, j) : 1;
      this.vertex(p.x, p.y, p.z, color, value * k);
    });
  }

  // Fan closures are only needed at exposed ends (e.g. thumb and strands).
  private cap(start: number, n: number, top: boolean) {
    for (let i = 1; i < n - 1; i++) {
      if (top) this.triangle(start, start + i, start + i + 1);
      else this.triangle(start, start + i + 1, start + i);
    }
  }

  // Parallel transport keeps a flat ribbon from flipping along tight bends.
  strand(color: Paint, n: number, path: Node[], flat = 1, axis = [0, 0, 1]) {
    const start = this.p.length / 3;
    const up = new Vector3(...axis),
      left = new Vector3(),
      t = new Vector3(),
      p = new Vector3();
    this.grid(n, path.length, true, (i, j) => {
      const [x, y, z, r, k = 1] = path[j];
      if (!i) {
        const a = path[Math.min(path.length - 1, j + 1)],
          b = path[Math.max(j - 1, 0)];
        t.set(a[0] - b[0], a[1] - b[1], a[2] - b[2]).normalize();
        if (Math.abs(t.dot(up)) > 0.999) up.set(1, 0, 0);
        if (Math.abs(t.dot(up)) > 0.999) up.set(0, 1, 0);
        left.crossVectors(t, up).normalize();
        up.crossVectors(left, t);
      }
      const a = (i * tau) / n;
      p.set(x, y, z)
        .addScaledVector(left, r * Math.sin(a))
        .addScaledVector(up, r * flat * Math.cos(a));
      this.vertex(p.x, p.y, p.z, color, k);
    });
    this.cap(start, n, false);
    this.cap(start + n * (path.length - 1), n, true);
  }

  oval(color: Paint, x: number, y: number, z: number, w: number, h: number, d: number, n = 8) {
    this.loft(
      color,
      n,
      [-0.999, -0.72, 0, 0.72, 0.999].map((t) => {
        const r = Math.sqrt(1 - t * t);
        return [y + h * t, r * w, r * d, z, 1, x];
      }),
    );
  }

  build(x = 1, y = 1, z = 1) {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(this.p, 3));
    g.setAttribute('color', new Float32BufferAttribute(this.rgb, 3));
    if (this.uv.length) g.setAttribute('uv', new Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.indices);
    g.scale(x, y, z);
    g.computeVertexNormals();
    const out = g.toNonIndexed();
    out.computeBoundingSphere();
    return out;
  }
}
