import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Деталь модели: геометрия с вершинным цветом и трансформацией. */
export class PartBuilder {
  private parts: THREE.BufferGeometry[] = [];

  add(
    g: THREE.BufferGeometry,
    color: number,
    pos: [number, number, number] = [0, 0, 0],
    rot: [number, number, number] = [0, 0, 0],
    scale: [number, number, number] = [1, 1, 1],
  ): this {
    let geo = g.index ? g.toNonIndexed() : g.clone();
    // нормализуем набор атрибутов для слияния
    for (const name of Object.keys(geo.attributes)) {
      if (name !== 'position' && name !== 'normal') geo.deleteAttribute(name);
    }
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(...pos),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)),
      new THREE.Vector3(...scale),
    );
    geo.applyMatrix4(m);
    const c = new THREE.Color(color);
    const n = geo.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      arr[i * 3] = c.r;
      arr[i * 3 + 1] = c.g;
      arr[i * 3 + 2] = c.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    this.parts.push(geo);
    g.dispose();
    return this;
  }

  /** Деталь, ориентированная вдоль отрезка a→b (ось Y геометрии). */
  along(g: THREE.BufferGeometry, color: number, a: THREE.Vector3, b: THREE.Vector3, scaleXZ: [number, number] = [1, 1]): this {
    const dir = b.clone().sub(a);
    const len = dir.length();
    const mid = a.clone().add(b).multiplyScalar(0.5);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    const e = new THREE.Euler().setFromQuaternion(q);
    void len;
    return this.add(g, color, [mid.x, mid.y, mid.z], [e.x, e.y, e.z], [scaleXZ[0], 1, scaleXZ[1]]);
  }

  build(): THREE.BufferGeometry {
    const g = this.parts.length === 1 ? this.parts[0] : mergeGeometries(this.parts, false)!;
    g.computeBoundingSphere();
    return g;
  }
}

export const G = {
  box: (w: number, h: number, d: number, r = 0.02, seg = 2) => new RoundedBoxGeometry(w, h, d, seg, Math.min(r, w / 2 - 1e-3, h / 2 - 1e-3, d / 2 - 1e-3)),
  capsule: (r: number, len: number, rad = 10, cap = 4) => new THREE.CapsuleGeometry(r, Math.max(len, 0.001), cap, rad),
  sphere: (r: number, w = 14, h = 10) => new THREE.SphereGeometry(r, w, h),
  cyl: (rt: number, rb: number, h: number, seg = 12) => new THREE.CylinderGeometry(rt, rb, h, seg),
  cone: (r: number, h: number, seg = 10) => new THREE.ConeGeometry(r, h, seg),
  torus: (r: number, tube: number, rs = 6, ts = 16) => new THREE.TorusGeometry(r, tube, rs, ts),
};

/** Сглаженный «конус» туловища: эллиптический цилиндр с разными радиусами. */
export function taperedBody(wTop: number, wBot: number, dTop: number, dBot: number, h: number, seg = 14): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(1, 1, h, seg, 3);
  const pos = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const t = (y + h / 2) / h; // 0 снизу, 1 сверху
    const w = wBot + (wTop - wBot) * t;
    const d = dBot + (dTop - dBot) * t;
    pos.setX(i, pos.getX(i) * w);
    pos.setZ(i, pos.getZ(i) * d);
  }
  g.computeVertexNormals();
  return g;
}

export function shade(c: number, k: number): number {
  const col = new THREE.Color(c);
  col.multiplyScalar(k);
  return col.getHex();
}

/**
 * Разрезать геометрию плоскостью y = cut (система звена): треугольники, пересекающие плоскость,
 * обрезаются с интерполяцией всех атрибутов. Возвращает части выше и ниже плоскости и радиус сечения
 * (наибольшее удаление новых вершин на плоскости от оси Y) — для заглушки среза.
 */
export function splitByPlaneY(src: THREE.BufferGeometry, cut: number): { above: THREE.BufferGeometry; below: THREE.BufferGeometry; radius: number } {
  const g = src.index ? src.toNonIndexed() : src;
  const names = Object.keys(g.attributes);
  const attrs = names.map((n) => g.getAttribute(n) as THREE.BufferAttribute);
  const pos = g.getAttribute('position') as THREE.BufferAttribute;
  const outA: number[][] = names.map(() => []);
  const outB: number[][] = names.map(() => []);
  let radius = 0;
  const vert = (i: number): number[][] => attrs.map((a) => {
    const v: number[] = [];
    for (let k = 0; k < a.itemSize; k++) v.push(a.array[i * a.itemSize + k] as number);
    return v;
  });
  const lerpV = (p: number[][], q: number[][], t: number): number[][] => p.map((a, j) => a.map((x, k) => x + (q[j][k] - x) * t));
  const pushTri = (out: number[][], a: number[][], b: number[][], c: number[][]) => {
    for (const v of [a, b, c]) v.forEach((vals, j) => out[j].push(...vals));
  };
  const pi = names.indexOf('position');
  // Сазерленд–Ходжмен для одной плоскости: многоугольник с нужной стороны, затем веер треугольников
  const clip = (tri: number[][][], keepAbove: boolean): number[][][] => {
    const res: number[][][] = [];
    for (let i = 0; i < 3; i++) {
      const p = tri[i], q = tri[(i + 1) % 3];
      const dp = p[pi][1] - cut, dq = q[pi][1] - cut;
      const inP = keepAbove ? dp >= 0 : dp < 0;
      const inQ = keepAbove ? dq >= 0 : dq < 0;
      if (inP) res.push(p);
      if (inP !== inQ) {
        const t = dp / (dp - dq);
        const x = lerpV(p, q, t);
        x[pi][1] = cut;
        radius = Math.max(radius, Math.hypot(x[pi][0], x[pi][2]));
        res.push(x);
      }
    }
    return res;
  };
  for (let i = 0; i < pos.count; i += 3) {
    const tri = [vert(i), vert(i + 1), vert(i + 2)];
    const ys = tri.map((v) => v[pi][1] - cut);
    if (ys.every((y) => y >= 0)) pushTri(outA, tri[0], tri[1], tri[2]);
    else if (ys.every((y) => y < 0)) pushTri(outB, tri[0], tri[1], tri[2]);
    else {
      for (const [keep, out] of [[true, outA], [false, outB]] as [boolean, number[][]][]) {
        const poly = clip(tri, keep);
        for (let k = 1; k + 1 < poly.length; k++) pushTri(out, poly[0], poly[k], poly[k + 1]);
      }
    }
  }
  const make = (out: number[][]) => {
    const geo = new THREE.BufferGeometry();
    names.forEach((n, j) => geo.setAttribute(n, new THREE.Float32BufferAttribute(out[j], attrs[j].itemSize)));
    geo.computeBoundingSphere();
    return geo;
  };
  if (g !== src) g.dispose();
  return { above: make(outA), below: make(outB), radius };
}
