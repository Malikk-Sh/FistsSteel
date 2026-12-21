import { BufferGeometry, Color, Float32BufferAttribute, Vector3 } from 'three';

export interface Wound {
  deep?: boolean;
  center: Vector3;
  normal: Vector3;
  tangent: Vector3;
  length: number;
  depth: number;
}

const clamp = (x: number) => Math.min(1, Math.max(0, x));

/**
 * Вблизи разреза добавляем рёбра вдоль и поперёк его направления,
 * оттеняем ткань, сдвигаем вершины внутрь. Исходная геометрия остаётся доступной
 * для проекции следующих контактов и восстановления при вытеснении старого следа.
 * Работа выполняется при попадании, а не на каждом кадре.
 */
export function carveSurface(base: BufferGeometry, marks: Wound[], red: boolean): BufferGeometry {
  const src = base.attributes.position, rgb = base.attributes.color;
  // При пересечении следов берём максимальное смещение, чтобы поверхность не проваливалась насквозь.
  const pos: number[] = [], colors: number[] = [];
  const cuts = marks.map(m => ({
    ...m, across: new Vector3().crossVectors(m.normal, m.tangent).normalize(),
    half: m.length * 0.5, width: 0.0085 + m.depth * 0.022,
    phase: 47 * m.center.y + 81 * m.center.x + 67 * m.center.z,
  }));
  const stain = new Color(0x861120), fresh = new Color(0xbd2230), inner = new Color(0x390814);
  const rim = new Color(0xf57465), c = new Color(), diff = new Vector3(), offset = new Vector3();
  const uv=base.attributes.uv, coords:number[]=[], smooth:number[]=[];
  type Vertex = { p: Vector3; c: Color; u:number; v:number; n:Vector3 };
  const vertex = (i: number): Vertex => ({
    p: new Vector3().fromBufferAttribute(src, i),
    n: new Vector3().fromBufferAttribute(base.attributes.normal, i),
    u:uv?.getX(i)??0,v:uv?.getY(i)??0,
    c: new Color().fromBufferAttribute(rgb, i),
  });
  const emit = (v: Vertex) => {
    c.copy(v.c);
    let deepest = 0;
    offset.set(0, 0, 0);
    for (const w of cuts) {
      diff.subVectors(v.p, w.center);
      const u = diff.dot(w.tangent) / w.half;
      if (Math.abs(u) > 1.45) continue;
      const z = Math.abs(diff.dot(w.normal));
      if (z > 0.055) continue;
      const wobble = Math.sin(9 * u + w.phase) + 0.55 * Math.sin(23 * u - w.phase);
      const vSide = diff.dot(w.across) / w.width - 0.154 * wobble;
      const fade = clamp((0.055 - z) / 0.024);
      const taper = Math.sqrt(Math.max(0, 1 - u * u));
      const edge = Math.abs(vSide) / Math.max(0.05, taper * (0.94 + 0.08 * wobble));
      const groove = clamp(1 - edge) * taper * fade;
      const stainAmount = clamp(1 - 0.58 * u * u - 0.10 * vSide * vSide + 0.11 * wobble) * fade;
      const depth = groove * (0.0024 + w.depth * w.depth * 0.021);
      if (depth > deepest) {
        deepest = depth;
        offset.copy(w.normal).multiplyScalar(-depth)
          .addScaledVector(w.across, Math.sign(vSide) * 0.0031 * taper * fade * clamp(1 - Math.abs(edge-0.8)*3));
      }
      if (red) {
        c.lerp(stain, stainAmount * (0.7 + 0.3 * w.depth));
        if (groove > 0) {
          c.lerp(fresh, clamp(groove * 5));
          if (vSide > 0) c.lerp(rim, clamp(1 - Math.abs(edge - 0.74) * 5) * 0.66 * taper * fade);
          c.lerp(inner, clamp(groove * 1.45) * (0.5 + 0.5 * w.depth));
        }
      } else c.multiplyScalar(1 - 0.77 * groove);
    }
    pos.push(v.p.x + offset.x, v.p.y + offset.y, v.p.z + offset.z);
    colors.push(c.r, c.g, c.b);
    if(uv)coords.push(v.u,v.v);
    if(offset.lengthSq()>1e-10)smooth.push(0,0,0);
    else smooth.push(v.n.x,v.n.y,v.n.z);
  };
  // Линии сгущаются у кромок и дна. Нарезка полосами особенно важна на длинных
  // тонких гранях рукавов и швов: рекурсивное деление там давало тысячи треугольников.
  type Poly = Vertex[];
  function strips(polygon: Poly, axis: Vector3, origin: number, size: number, stops: number[]): Poly[] {
    const pieces: Poly[] = [];
    let rest = polygon;
    let min = Infinity, max = -Infinity;
    for (const v of polygon) {
      const x = v.p.dot(axis);
      min = Math.min(min, x);
      max = Math.max(max, x);
    }
    for (const t of stops) {
      const threshold = origin + t * size;
      if (threshold <= min + 1e-8) continue;
      if (threshold >= max - 1e-8) break;
      const low: Poly = [], high: Poly = [];
      let prev = rest[rest.length - 1];
      let d = prev.p.dot(axis) - threshold;
      for (const cur of rest) {
        const e = cur.p.dot(axis) - threshold;
        if (d * e < 0) {
          const f = d / (d - e);
          const h = { p: prev.p.clone().lerp(cur.p, f), c: prev.c.clone().lerp(cur.c, f),
            u:prev.u+f*(cur.u-prev.u),v:prev.v+f*(cur.v-prev.v),n:prev.n.clone().lerp(cur.n,f).normalize() };
          low.push(h); high.push(h);
        }
        if (e <= 0) low.push(cur);
        if (e >= 0) high.push(cur);
        prev = cur; d = e;
      }
      if (low.length >= 3) pieces.push(low);
      if (high.length < 3) return pieces;
      rest = high;
    }
    pieces.push(rest);
    return pieces;
  }
  function outside(poly: Poly, axis: Vector3, mid: number, radius: number): boolean {
    let min = Infinity, max = -Infinity;
    for (const v of poly) {
      const d = v.p.dot(axis) - mid;
      min = Math.min(min, d); max = Math.max(max, d);
    }
    return min >= radius || max <= -radius;
  }
  const long = [-1.4, -1, -0.74, -0.47, -0.25, 0, 0.25, 0.47, 0.74, 1, 1.4];
  const cross = [-3.7, -1.8, -1, -0.65, 0, 0.65, 1, 1.8, 3.7];
  // Ограничиваем число пересечений на одной детали. Более старые следы
  // сохраняют окраску и рельеф на уже существующих вершинах.
  const detail = cuts.slice(-3);
  const pa = new Vector3(), pb = new Vector3(), pc = new Vector3();
  const bounds = cuts.map(w => {
    const v = new Vector3();
    for (const axis of ['x', 'y', 'z'] as const) {
      v[axis] = Math.abs(w.normal[axis]) * 0.055 + Math.abs(w.tangent[axis]) * w.half * 1.4 +
        Math.abs(w.across[axis]) * w.width * 3.7;
    }
    return { min: w.center.clone().sub(v), max: w.center.clone().add(v) };
  });
  for (let i = 0; i < src.count; i += 3) {
    pa.fromBufferAttribute(src, i); pb.fromBufferAttribute(src, i + 1); pc.fromBufferAttribute(src, i + 2);
    if (!bounds.some(({ min, max }) =>
      Math.min(pa.x, pb.x, pc.x) <= max.x && Math.max(pa.x, pb.x, pc.x) >= min.x &&
      Math.min(pa.y, pb.y, pc.y) <= max.y && Math.max(pa.y, pb.y, pc.y) >= min.y &&
      Math.min(pa.z, pb.z, pc.z) <= max.z && Math.max(pa.z, pb.z, pc.z) >= min.z)) {
      for (let k = i; k < i + 3; k++) {
        pos.push(src.getX(k), src.getY(k), src.getZ(k));
        colors.push(rgb.getX(k), rgb.getY(k), rgb.getZ(k));
        if(uv)coords.push(uv.getX(k),uv.getY(k));
        const n=base.attributes.normal;
        smooth.push(n.getX(k),n.getY(k),n.getZ(k));
      }
      continue;
    }
    let polys = [[vertex(i), vertex(i + 1), vertex(i + 2)]];
    for (const w of detail) {
      const tx = w.tangent.dot(w.center), ty = w.across.dot(w.center), tz = w.normal.dot(w.center);
      const next: Poly[] = [];
      for (const poly of polys) {
        if (outside(poly, w.normal, tz, 0.055) || outside(poly, w.tangent, tx, w.half * 1.4) ||
            outside(poly, w.across, ty, w.width * 3.7) || polys.length >= 220) {
          next.push(poly);
          continue;
        }
        for (const strip of strips(poly, w.tangent, tx, w.half, long)) {
          if (outside(strip, w.tangent, tx, w.half * 1.4)) next.push(strip);
          else next.push(...strips(strip, w.across, ty, w.width, cross));
        }
      }
      polys = next;
    }
    for (const poly of polys) for (let j = 2; j < poly.length; j++) {
      emit(poly[0]); emit(poly[j - 1]); emit(poly[j]);
    }
  }
  const out = new BufferGeometry();
  out.setAttribute('position', new Float32BufferAttribute(pos, 3));
  out.setAttribute('color', new Float32BufferAttribute(colors, 3));
  if(uv)out.setAttribute('uv',new Float32BufferAttribute(coords,2));
  out.computeVertexNormals();
  // Preserve soft normals everywhere outside the displaced wound.
  for(let i=0;i<smooth.length;i+=3)if(smooth[i]||smooth[i+1]||smooth[i+2]){
    out.attributes.normal.setXYZ(i/3,smooth[i],smooth[i+1],smooth[i+2]);
  }
  out.computeBoundingSphere();
  return out;
}

/** Реакция подвижных вершин на ускорение звена. Меняет только буфер представления. */
export class WoundMotion {
  private age = 0;
  private prev = new Vector3();
  private velocity = new Vector3();
  private dv = new Vector3();
  private offset = new Vector3();
  private readonly rest: Float32Array;
  private readonly weights: Float32Array;
  constructor(private readonly g: BufferGeometry) {
    this.weights = g.userData.flex ?? new Float32Array();
    const p = g.getAttribute('position');
    this.rest = new Float32Array(this.weights.length / 5 * 3);
    for (let i=0, j=0; i<this.weights.length; i+=5) {
      const k = this.weights[i];
      this.rest[j++]=p.getX(k); this.rest[j++]=p.getY(k); this.rest[j++]=p.getZ(k);
    }
  }
  update(dt: number, at: Vector3, inverse: import('three').Quaternion) {
    if (!dt || !this.weights.length) return;
    if (!this.age) this.prev.copy(at);
    this.age += dt;
    this.dv.subVectors(at,this.prev).multiplyScalar(1/dt).clampLength(0,12);
    this.prev.copy(at);
    this.velocity.sub(this.dv).applyQuaternion(inverse).multiplyScalar(0.006).clampLength(0,0.021);
    this.offset.lerp(this.velocity,1-Math.exp(-dt*17));
    this.velocity.copy(this.dv);
    const spread = 0.034 * Math.sin(this.age*21) * Math.exp(-this.age*9);
    const p = this.g.getAttribute('position'), w = this.weights, r = this.rest;
    for (let i=0,j=0; i<w.length; i+=5,j+=3) {
      const k=w[i+1];
      p.setXYZ(w[i], r[j]+k*(this.offset.x+spread*w[i+2]), r[j+1]+k*(this.offset.y+spread*w[i+3]),
        r[j+2]+k*(this.offset.z+spread*w[i+4]));
    }
    p.needsUpdate = true;
  }
}
