import { BufferGeometry, Float32BufferAttribute, Vector3 as V } from 'three';
import { isCore, type SegId } from '../sim/body/skeleton';
import type { Wound } from './wounds';
import { Tissue, fat, marrow, red } from './tissue';
import { limbInterior } from './limbs';
import { skull } from './head';
import { trunkInterior } from './torso';

export interface Opening {
  w: Wound; u: V; v: V; n: V; half: number; width: number;
  id: SegId; repeat: boolean; lastOverlap?: Wound;
}

/** Состояние только для представления. Пересекающиеся разрезы берут одну общую полость. */
export function openings(id: SegId, wounds: Wound[]) {
  const list: Opening[] = [];
  for (const w of wounds) {
    if (!w.deep) continue;
    const n = w.normal, u = w.tangent, v = n.clone().cross(u).normalize();
    const prev = list.find(o => {
      const d = w.center.clone().sub(o.w.center);
      return n.dot(o.n) > 0.48 && Math.abs(d.dot(o.n)) < 0.034 &&
        Math.hypot(d.dot(o.u) / o.half, d.dot(o.v) / o.width) < 1.14;
    });
    if (prev) {
      if (!prev.repeat) { prev.width *= 1.24; prev.half *= 1.06; }
      prev.repeat = true;
      prev.lastOverlap = w;
      continue;
    }
    if (id === 'head') {
      const k = Math.min(1,0.25 + 0.56*w.depth + 0.15*Math.min(1,w.length/0.18));
      list.push({ id, w, u, v, n, half: 0.088*k, width: (0.036 + 0.032*w.depth)*k, repeat: false });
      continue;
    }
    if (isCore(id)) {
      const chest = id === 'chest', k = 0.82 + 0.18 * w.depth;
      list.push({ id, w, u, v, n, half: (chest ? 0.155 : 0.113) * k,
        width: (chest ? 0.106 : 0.056) * k, repeat: false });
      continue;
    }
    const small = /^(hand|foot)/.test(id);
    const half = Math.min(small ? 0.036 : 0.071, Math.max(0.034, w.length * 0.47));
    const width = Math.min(half * 0.61, 0.017 + 0.014 * w.depth);
    list.push({ id, w, u, v, n, half, width, repeat: false });
  }
  return list.slice(-3);
}

type Vertex = { p: V; c: V; n:V; u?:number; v?:number };
type Plane = { axis: V; d: number };
class Surface {
  positions: number[] = [];
  colors: number[] = [];
  coords:number[]=[];
  normals:number[]=[];
  add(tri: Vertex[]) {
    for (let j = 2; j < tri.length; j++) for (const { p, c, n, u, v } of [tri[0], tri[j - 1], tri[j]]) {
      this.positions.push(p.x, p.y, p.z);
      this.colors.push(c.x, c.y, c.z);
      this.normals.push(n.x,n.y,n.z);
      if(u!==undefined)this.coords.push(u,v!);
    }
  }
  build() {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(this.positions, 3));
    g.setAttribute('color', new Float32BufferAttribute(this.colors, 3));
    if(this.coords.length)g.setAttribute('uv',new Float32BufferAttribute(this.coords,2));
    g.setAttribute('normal',new Float32BufferAttribute(this.normals,3));
    return g;
  }
}

function planes(o: Opening) {
  const { u, v, n, half, width, w } = o;
  const side = (axis: V, r: number) => ({ axis, d: axis.dot(w.center) + r });
  const list = [side(n.clone().negate(), o.id === 'head' ? 0.106 : isCore(o.id) ? 0.135 : Math.min(0.061, width * 1.6))];
  for (let i = 0; i < 12; i++) {
    const a = i * Math.PI / 6;
    const axis = u.clone().multiplyScalar(Math.cos(a) / half).addScaledVector(v, Math.sin(a) / width);
    const phase = w.center.x*105 + w.center.y*77 + w.center.z*62 + w.depth*4 + u.y;
    const k = (0.965 + 0.089 * Math.cos(a * 5 + phase) + 0.056*Math.sin(3*a-phase)) / axis.length();
    list.push(side(axis.normalize(), k));
  }
  return list;
}

/** Вычитаем выпуклое окно из каждого треугольника. Внешние части уходят в оболочку,
 * внутренние сохраняются для восстановления поверхности при отключении эффектов. */
function subtract(tri: Vertex[], planes: Plane[], out: Surface, cover: Surface, edges: [V,V][]) {
  if (planes.some(({ axis, d }) => tri.every(v => v.p.dot(axis) >= d))) { out.add(tri); return; }
  let rest = tri;
  for (const { axis, d } of planes) {
    const inner: Vertex[] = [], outer: Vertex[] = [];
    let a = rest[rest.length - 1], da = a.p.dot(axis) - d;
    for (const b of rest) {
      const db = b.p.dot(axis) - d;
      if (da * db < 0) {
        const t = da / (da - db);
        const crossing = { p: a.p.clone().lerp(b.p, t), c: a.c.clone().lerp(b.c, t),
          n:a.n.clone().lerp(b.n,t).normalize(),
          u:a.u===undefined?undefined:a.u+t*(b.u!-a.u),v:a.v===undefined?undefined:a.v+t*(b.v!-a.v) };
        inner.push(crossing); outer.push(crossing);
      }
      if (db <= 0) inner.push(b);
      if (db >= 0) outer.push(b);
      a = b; da = db;
    }
    out.add(outer);
    if (inner.length < 3) return;
    rest = inner;
  }
  cover.add(rest);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i].p, b = rest[(i + 1) % rest.length].p;
    if (planes.some(({ axis, d }) => Math.abs(a.dot(axis) - d) < 1e-6 && Math.abs(b.dot(axis) - d) < 1e-6)) edges.push([a,b]);
  }
}

function walls(g: Tissue, o: Opening, edges: [V,V][], cloth?: number) {
  const { w, n } = o;
  const base = w.center.clone().addScaledVector(n, isCore(o.id) ? -0.164 : -0.048);
  const pt = (p: V, k: number, z: number) => {
    const a = p.clone().sub(w.center);
    return w.center.clone().addScaledVector(a, k).addScaledVector(n, -z);
  };
  let flaps = 0, bridges = 0;
  for (const [a,b] of edges) {
    const seed = Math.sin(a.x * 486 + b.z * 731 + a.y * 357);
    const outward = a.clone().sub(w.center).projectOnPlane(n).normalize();
    const length = a.distanceTo(b);
    if (cloth !== undefined && length > 0.007 && seed > -0.5 && flaps++ < 10) {
      const t = a.clone().lerp(b, 0.37).addScaledVector(n, 0.008 + seed * 0.004)
        .addScaledVector(outward, 0.012);
      t.y -= 0.026 + 0.013 * seed;
      const end = t.clone().lerp(b, 0.36).addScaledVector(n, 0.006);
      g.tri(a,b,t,cloth,0.64); g.motion(0,0,1,outward);
      g.tri(b,t,end,cloth,0.45); g.motion(0,1,0.67,outward);
      const thread = t.clone().addScaledVector(o.u, 0.002);
      g.tri(t, thread, a, 0xc98d68); g.motion(1,1,0,outward);
    }
    let p = a, q = b;
    for (const [scale, z, color] of [[1.16, -0.0015, 0x8e1521], [1.03, -0.004, 0xcc4c3b], [0.91, 0.001, fat], [0.84, 0.009, red], [0.68, 0.027, 0x751425]]) {
      const layer = (point: V) => {
        const rough = Math.sin(point.x*242 + point.y*398 + point.z*247);
        return pt(point, scale + 0.034*rough, z + rough*0.0025);
      };
      const x = layer(a), y = layer(b);
      const tint = z === -0.0015 && cloth !== undefined ? 0x53151a : color;
      const soft = z < 0.01 ? 0.24 : 0;
      g.tri(p,q,x,tint,0.92+0.12*seed); g.motion(p===a ? 0 : 0.24, p===a ? 0 : 0.24,soft,outward);
      g.tri(x,q,y,tint,0.85+0.12*seed); g.motion(soft,p===a ? 0 : 0.24,soft,outward);
      p = x; q = y;
    }
    g.tri(p,q,base,marrow);
    if (length > 0.008 && seed > 0.35 && bridges++ < 3) {
      const left = pt(a,0.79,0.008), right = pt(b,0.76,0.017);
      right.addScaledVector(o.v, -1.73*right.clone().sub(w.center).dot(o.v));
      const middle = left.clone().lerp(right,0.61).addScaledVector(n, -0.007);
      g.tube(left,middle,0.0028,0xe68870,0.0012,4);
      g.tube(middle,right,0.0012,0xa93238,0.0025,4);
    }
    if (seed > 0.1 && a.distanceToSquared(b) > 0.000014) {
      const tip = pt(a, 0.78, -0.006).addScaledVector(o.v, -0.009 * seed);
      g.tri(a,b,tip,seed > 0.6 ? 0xba2830 : 0xd96553);
      g.tube(tip, pt(b, 0.6, 0.012), 0.0017, 0xfee1b8, 0.00065, 4);
    }
  }
}

export function excise(src: BufferGeometry, list: Opening[], visible = true, cloth?: number, organs = true) {
  let shell = src;
  const lining = new Tissue(), cover = new Surface();
  for (const o of list) {
    const { position: pos, color: rgb, normal, uv } = shell.attributes;
    const set = planes(o), out = new Surface(), edges: [V,V][] = [];
    const at = (i: number) => ({ p: new V().fromBufferAttribute(pos, i), c: new V().fromBufferAttribute(rgb, i),
      n:new V().fromBufferAttribute(normal,i),u:uv?.getX(i),v:uv?.getY(i) });
    for (let i = 0; i < pos.count; i += 3) subtract([at(i),at(i+1),at(i+2)], set, out, cover, edges);
    if (shell !== src) shell.dispose();
    shell = out.build();
    if (!visible) continue;
    walls(lining, o, edges, cloth);
    if (!isCore(o.id)) limbInterior(lining, o);
  }
  if (visible && list.length && isCore(list[0].id)) {
    if (list[0].id === 'head') skull(lining, true, list.map(o=>o.w.center));
    else trunkInterior(lining, list, organs);
  }
  return { shell, cover: cover.build(), lining: lining.build() };
}
