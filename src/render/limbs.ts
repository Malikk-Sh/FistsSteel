import { Vector3 as V } from 'three';
import type { SegId } from '../sim/body/skeleton';
import { Tissue, ivory, marrow, fat } from './tissue';
import type { Opening } from './openings';

// Радиусы и смещения в долях сечения. Мелкие косточки объединены в лучи.
export function shafts(id: SegId) {
  if (id.startsWith('foreArm')) return [[-0.32, 0.221], [0.27, 0.245]];
  if (id.startsWith('shin')) return [[-0.35, 0.16], [0.18, 0.32]];
  if (/^(hand|foot)/.test(id)) return [[-0.43, 0.135], [-0.14, 0.125], [0.14, 0.125], [0.43, 0.135]];
  return [[0, id.startsWith('thigh') ? 0.37 : 0.34]];
}

export const STUMP = { projection: 0.047, slope: 0.27, fragments: 30 } as const;

/** Ось Y направлена наружу. Противоположные кромки скола имеют обратный профиль. */
export function fracture(id: SegId, r: number, distal: boolean, slope: number, tilt = 0, phase = 0) {
  const g = new Tissue();
  const sign = distal ? -1 : 1;
  const ring = (radius: number, y: number, uneven: number) => Array.from({ length: 28 }, (_, i) => {
    const a = Math.PI * i / 14, noise = Math.sin(a * 7 + 0.3 + phase) + Math.cos(a * 11 - phase);
    const s = r * radius * (1 + uneven * noise);
    return new V(Math.cos(a) * s, r * (y + noise * uneven + 0.19 * sign * (slope * Math.cos(a) + tilt * Math.sin(a))), Math.sin(a) * s);
  });
  const skin = ring(1.03, 0.045, 0.026), yellow = ring(0.91, 0.082, 0.054);
  const muscle = ring(0.755, 0.075, 0.061), core = ring(0.48, 0.015, 0.076);
  g.band(ring(0.99, -0.23, 0.01), skin, 0x8a1825);
  g.band(skin, yellow, 0xda6e52);
  g.band(yellow, muscle, fat, 0.32);
  g.band(muscle, core, 0xad1123, 0.45);
  g.band(core, ring(0, -0.024, 0), marrow);
  for (let i = 0; i < 28; i += 2) {
    const a = muscle[i], b = core[(i + 1) % core.length];
    g.tube(a, b, 0.052 * r, i % 4 ? 0xed4840 : 0x6a0b20, 0.019 * r, 4);
    if (i % 6) continue;
    const tip = a.clone().multiplyScalar(1.14);
    tip.y += r * (0.25 + 0.22 * Math.abs(Math.cos(i)));
    tip.x += 0.13 * r;
    g.tri(a, skin[(i + 1) % skin.length], tip, i % 4 ? 0xe1845f : 0xb2242f);
    g.tube(a, tip, 0.094 * r, 0x9c1323, 0.04 * r);
    g.tube(tip, tip.clone().add(new V(-0.09, 0.2, 0.06).multiplyScalar(r)), 0.026 * r, 0xffcc9b, 0.008 * r);
  }
  for (const [x, size] of shafts(id)) {
    const radius = size * r, base = x * r;
    const height = (distal ? 0.016 : STUMP.projection) * (1 - Math.abs(x) * 0.27);
    const rim = (scale: number, y: number, jag: number) => Array.from({ length: 12 }, (_, i) => {
      const a = i * Math.PI / 6, k = Math.cos(a), l = Math.sin(a);
      const crack = (0.34 * Math.cos(a * 5 + phase) + 0.1 * Math.sin(a * 3) + k * slope + l * tilt) * radius;
      return new V(base + k * scale * radius, Math.min(distal ? 0.033 : 0.06, y + sign * jag * crack), l * scale * radius);
    });
    const end = rim(0.93, height, 1), hole = rim(0.56, height - 0.001, 1);
    const middle = rim(1.02, height * 0.42, 0.3);
    g.band(rim(1.14, -0.003, 0), middle, 0xeac090);
    g.band(middle, end, ivory, 0.06);
    g.band(end, hole, 0xfff7d2);
    const inner = rim(0.39,height - 0.003,0.64);
    g.band(hole, inner, 0xc88255, 0.34);
    g.band(inner, rim(0, height - 0.009, 0), marrow);
    for (let j=0; j<12; j+=3) {
      g.tri(hole[j],inner[(j+1)%12],inner[(j+2)%12],0xf7de9d);
      g.tube(middle[j],end[(j+1)%12],radius*0.095,0xffdb9a,radius*0.034,4);
    }
    g.tri(middle[2], end[3], end[3].clone().add(new V(0.006, 0.009, 0.004)), ivory);
  }
  return g.build();
}

/** Повторное попадание открывает участок кости под раной, ориентированный вдоль звена. */
export function limbInterior(g: Tissue, o: Opening) {
  const { w, u, v, n, width, half, id, repeat } = o;
  const at = (a: number, b: number, z: number) =>
    w.center.clone().addScaledVector(u, a * half).addScaledVector(v, b * width).addScaledVector(n, -z);
  for (let i = -3; i <= 3; i++) {
    const d = 0.015 + 0.002 * Math.abs(i), bend = Math.sin(4 * i + 0.2);
    const a = at(-0.82, i * 0.16 + 0.08, d), b = at(0.82, i * 0.19 - 0.16, d);
    const mid = at(0.15 * bend, i * 0.23, d + bend * 0.003);
    const color = i % 2 ? 0x981729 : 0xcd3442;
    g.tube(a, mid, width * 0.09, color, width * (0.14 + 0.045 * bend), 5);
    g.tube(mid, b, width * (0.14 + 0.045 * bend), color, width * 0.073, 5);
    if (i % 2) g.tube(a, mid.clone().addScaledVector(n, 0.003), 0.0016, 0xff9a79, 0.0004, 4);
  }
  if (!repeat) return;
  const axis = (id.startsWith('foot') ? new V(0, 0, 1) : new V(0, 1, 0)).projectOnPlane(n);
  if (axis.lengthSq() < 0.04) axis.copy(v);
  axis.normalize();
  const across = n.clone().cross(axis);
  const span = (a: V) => 1 / Math.hypot(a.dot(u) / half, a.dot(v) / width);
  const bones = shafts(id);
  for (const [offset, size] of bones) {
    const t = offset * 1.28;
    const center = w.center.clone().addScaledVector(n, -0.014).addScaledVector(across, span(across) * t);
    const d = span(axis) * (0.87 - t * t * 0.57);
    const r = size * Math.min(span(across) * 0.86, 0.041);
    const a = center.clone().addScaledVector(axis, -d), b = center.clone().addScaledVector(axis, d);
    const left = center.clone().addScaledVector(axis,-r*0.27);
    const right = center.clone().addScaledVector(axis,r*0.34);
    g.tube(a, left, r, ivory, r * 0.91, 9);
    g.tube(right,b,r*0.92,0xffda9b,r,9);
    g.tube(left,right,r*0.46,marrow,r*0.52,6);
    for (const sign of [-1,1]) {
      const tip = center.clone().addScaledVector(n,r).addScaledVector(axis,r*0.35*sign);
      g.tri(center.clone().addScaledVector(axis,-sign*r*1.6), left.clone().addScaledVector(across,r*sign),tip,ivory);
    }
    for (const p of [a, b]) g.oval(p, r * 1.19, r * 1.15, r * 1.18, 0xffdda3, 0, 7);
  }
}

/** Целые кости для осмотра. Начало координат и ось совпадают со звеном рэгдолла. */
export function limbBones(id: SegId, length: number, radius: number) {
  const g = new Tissue(), hand = id.startsWith('hand'), foot = id.startsWith('foot');
  const half = length * 0.5;
  for (const [x,k] of shafts(id)) {
    const r = radius * k, d = radius * x;
    const a = foot ? new V(d, 0.025, -0.068) : new V(d, hand ? 0.025 : half - r, 0);
    const b = foot ? new V(d * 1.6, -0.006, 0.066) : new V(d * 1.14, hand ? -0.029 : r - half, 0);
    const mid = a.clone().lerp(b, 0.52);
    mid.x += d * 0.18;
    mid.z += r * 0.45;
    g.tube(a, mid, r, ivory, r * 0.7, 9);
    g.tube(mid, b, r * 0.7, 0xffe2ab, r, 9);
    for (const p of [a,b]) g.oval(p,r * 1.24,r * 1.06,r * 1.16,ivory);
    if (hand || foot) {
      const end = b.clone().add(foot ? new V(0, 0, 0.033) : new V(0, -0.021, 0.014));
      g.tube(b, end, r * 0.9, ivory, r * 0.72);
      g.oval(end,r,r,r,ivory);
    }
  }
  if (hand) g.tube(new V(-0.018,0.017,0), new V(-0.03,-0.008,0.04),0.009,ivory);
  return g.build();
}
