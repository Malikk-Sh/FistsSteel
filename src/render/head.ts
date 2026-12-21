import * as T from 'three';
import { Vector3 as V } from 'three';
import { Tissue, fat, ivory, marrow, red } from './tissue';

const tau = Math.PI * 2;
const ring = (count: number, at: (angle: number, i: number) => V) =>
  Array.from({ length: count }, (_, i) => at(tau * i / count, i));

/** Внутренняя и наружная поверхности свода соединены по нижней кромке. */
export function mouthContact(p: V) {
  return p.z > 0.072 && Math.abs(p.x)<0.041 && p.y < -0.038 && p.y > -0.081;
}

export function skull(g: Tissue, damaged: boolean, hits: V[] = []) {
  const rim: V[][] = [];
  for (const k of [1, 0.88]) {
    let prev: V[] = [];
    for (let j = 0; j <= 9; j++) {
      const t = j / 9 * 2.26, r = k * Math.sin(t);
      const points = ring(20, a => new V(0.093 * r * Math.cos(a), 0.021 + 0.088 * k * Math.cos(t),
        -0.009 + 0.09 * r * Math.sin(a)));
      if (j) g.band(prev, points, k === 1 ? 0xf0cc92 : 0xb98062, 0.05);
      prev = points;
    }
    rim.push(prev);
  }
  g.band(rim[0], rim[1], ivory);
  for (const hit of hits) {
    const n = hit.clone().sub(new V(0,0.021,-0.009)).normalize();
    const u = new V(0,1,0).cross(n).normalize(), v = n.clone().cross(u);
    const origin = new V(0,0.021,-0.009).addScaledVector(n,0.094);
    for (let j=0; j<5; j++) {
      const t = j*1.29 + hit.y*46;
      const tip = origin.clone().addScaledVector(u,Math.cos(t)*0.024).addScaledVector(v,Math.sin(t)*0.027);
      g.tube(origin,tip,0.0026,0x76232b,0.0007,4);
      g.tri(tip,origin,origin.clone().addScaledVector(n,0.004).addScaledVector(u,0.009),0xffe6bc);
    }
  }
  g.oval(new V(0, -0.014, 0.05), 0.066, 0.048, 0.036, ivory);
  g.oval(new V(0, -0.044, 0.074), 0.042, 0.02, 0.013, 0x481325);
  for (const s of [-1, 1]) {
    const x = s * 0.036;
    g.oval(new V(x, 0.013, 0.077), 0.032, 0.028, 0.015, 0x41172b);
    const socket = (r: number, z: number) => ring(12, a =>
      new V(x + 0.032 * r * Math.cos(a), 0.014 + 0.028 * r * Math.sin(a), z - 0.009 * s * Math.cos(a)));
    g.band(socket(1.13, 0.074), socket(0.86, 0.093), ivory);
    g.band(socket(0.86, 0.093), socket(0.73, 0.076), 0xbe875a);
    if (!damaged || !hits.some(p=>p.distanceToSquared(new V(x,0.014,0.103))<0.043**2)) {
      g.oval(new V(x, 0.014, 0.085), 0.016, 0.016, 0.013, 0xfff3d9);
      g.oval(new V(x, 0.014, 0.099), 0.0065, 0.0065, 0.004, 0x332220);
    }
    g.tube(new V(s * 0.064, -0.008, 0.022), new V(s * 0.052, -0.068, 0.027), 0.014, ivory);
    g.tube(new V(s * 0.052, -0.068, 0.027), new V(s * 0.014, -0.074, 0.062), 0.014, ivory);
    g.oval(new V(s * 0.006, -0.016, 0.087), 0.006, 0.013, 0.005, 0x492125, s * 0.35);
  }
  g.oval(new V(0, -0.069, 0.061), 0.039, 0.016, 0.016, ivory);
  for (let j = 0; j < 2; j++) for (let i = -3; i <= 3; i++) {
    if (damaged && hits.some(p=>mouthContact(p) && Math.abs(p.x-i*0.0105)<0.016 && Math.abs(p.y+0.045+j*0.023)<0.024)) continue;
    const x = i * 0.0105, z = 0.091 - i * i * 0.00155 - j * 0.004;
    const y = -0.044 - j * 0.027;
    g.tube(new V(x, y, z), new V(x, y + (j ? 0.013 : -0.015), z + 0.002), 0.0052, 0xfff2ce, 0.0047, 5);
  }
}

function brain(g: Tissue, loose: boolean) {
  for (const s of [-1, 1]) {
    const x = s * 0.036;
    g.oval(new V(x, 0.047, -0.012), 0.034, 0.041, 0.066, 0xbb414d, -0.12 * s, 12);
    for (let j = 0; j < 7; j++) {
      if (loose && s < 0 && j === 2) continue;
      const z = -0.066 + 0.018 * j;
      const size = Math.sqrt(1 - ((z + 0.012) / 0.071) ** 2);
      let last: V | undefined;
      for (let i = 0; i <= 7; i++) {
        const a = i * Math.PI / 7;
        const p = new V(x + 0.029 * size * Math.cos(a),
          0.05 + size * Math.sin(a) * 0.039, z + Math.sin(i * 1.77 + j * 2 + s) * 0.005);
        if (last) g.tube(last, p, 0.0101, (j + i) % 3 ? 0xf78783 : 0xe76e78, 0.0103, 6);
        last = p;
      }
    }
    g.oval(new V(s * 0.024, -0.014, -0.051), 0.027, 0.026, 0.032, 0xab3346);
    for (let i = 0; i < 5; i++) {
      g.oval(new V(s * 0.023, -0.033 + 0.009 * i, -0.065), 0.022, 0.005, 0.019, 0xe77067, s * -0.11, 6);
    }
  }
  g.tube(new V(0, 0.048, -0.027), new V(0, -0.08, -0.026), 0.023, 0xc76868, 0.013);
  g.oval(new V(0, 0.006, -0.042), 0.031, 0.024, 0.027, 0xb44e5e);
}

export function headLayer(soft: boolean) {
  const g = new Tissue();
  if (soft) brain(g, false);
  else {
    skull(g, false);
    for (let i = 0; i < 6; i++) {
      const y = -0.046 - 0.014 * i;
      g.tube(new V(0, y, -0.03), new V(0, y - 0.012, -0.03), 0.017, ivory, 0.021);
    }
  }
  return g.build();
}

export function neckEnd(upper: boolean) {
  const g = new Tissue();
  const r = (radius: number, y: number) => ring(24, a => {
    const k = radius * (1 + 0.056 * Math.sin(7 * a));
    return new V(Math.cos(a) * k, y + Math.sin(a * 11) * 0.002, Math.sin(a) * k);
  });
  const a = r(0.058, 0.002), b = r(0.051, 0.005), c = r(0.045, 0.004), d = r(0.027, 0.003);
  g.band(r(0.054, -0.019), a, 0xb85d4b);
  g.band(a, b, 0xd57351);
  g.band(b, c, fat);
  g.band(c, d, red, 0.45);
  g.band(d, r(0, 0.001), marrow);
  for (let i = 0; i < 24; i += 2) {
    const p = d[i].clone();
    p.y += i % 3 ? 0.007 : 0.016;
    g.tube(c[i], p, 0.0041, i % 4 ? 0xeb5349 : 0x851124, 0.0019);
    if (i % 3 === 0) g.tri(c[i], b[i + 1], p, 0xce5935);
  }
  for (let i=0;i<9;i++) {
    const p = d[(i*5)%24], end=p.clone().multiplyScalar(0.7);
    end.y+=0.009+0.006*Math.sin(i+0.5);
    g.tube(p,end,0.003,i%2 ? 0x7d1623 : 0xf49c7a,0.001,5);
  }
  const z = upper ? 0.019 : -0.019;
  g.tube(new V(0, 0.002, z), new V(0, 0.026, z), 0.017, ivory, 0.015, 8);
  g.tube(new V(-0.024, 0.016, z), new V(0.024, 0.016, z), 0.007, ivory);
  g.tube(new V(0, 0.026, z), new V(0, 0.027, z), 0.007, marrow);
  for (let i = 0; i < 4; i++) {
    const p = new V(0, i * 0.005, -z);
    g.tube(p, p.clone().add(new V(0, 0.005, 0)), 0.012, 0xf0a487, 0.0105, 9);
  }
  g.tube(new V(0, 0.02, -z), new V(0, 0.021, -z), 0.007, 0x381120);
  return g.build();
}

type Cut = { normal: V; height: number };
function crownEnd(cut: Cut, top: boolean, plain: boolean, loose: boolean) {
  const g = new Tissue(), n = cut.normal;
  const u = new V(1, 0, 0).projectOnPlane(n).normalize(), v = n.clone().cross(u);
  const center = n.clone().multiplyScalar(cut.height * n.y);
  const dir = top ? -1 : 1;
  const r = (k: number, h: number) => ring(32, a => {
    const ray = u.clone().multiplyScalar(Math.cos(a)).addScaledVector(v, Math.sin(a));
    const radius = Math.sqrt(0.112 ** 2 - center.lengthSq()) * k;
    return center.clone().addScaledVector(ray, radius).addScaledVector(n, dir * (h + 0.0018 * Math.cos(a * 9)));
  });
  const edge = r(1.08, 0), bone = r(0.87, 0.004), inside = r(0.72, 0.003);
  if (plain) g.band(edge, r(0, 0.001), 0x977762, 0.02);
  else {
    g.band(edge, r(0.99, 0.001), red);
    g.band(r(0.99, 0.001), r(0.95, 0.002), fat);
    g.band(r(0.95, 0.002), bone, 0xaa2635);
    g.band(bone, inside, ivory);
    g.band(inside, r(0.69, -0.012), 0xb3714a);
    g.band(r(0.69, -0.012), r(0, -0.024), marrow);
    if (!top) brain(g, loose);
  }
  return g.build();
}

/** Одна крышка на бойца. Она не участвует в столкновениях симуляции. */
export class Crown {
  readonly lid = new T.Group();
  readonly lower = new T.Group();
  private velocity = new V();
  private spin = new V();
  private pivot = new V();
  private rest = false;
  private ends: T.Mesh[] = [];
  constructor(private cut: Cut, readonly plane: T.Plane, private loose: boolean, anchor: T.Object3D, skin: T.Mesh, dir: V, visible: boolean) {
    this.pivot.copy(cut.normal).multiplyScalar(cut.height * cut.normal.y);
    skin.geometry.translate(-this.pivot.x, -this.pivot.y, -this.pivot.z);
    const mat = (skin.material as T.MeshStandardMaterial).clone();
    mat.side = T.DoubleSide;
    skin.material = mat;
    this.lid.add(skin);
    this.lid.position.copy(this.pivot).applyQuaternion(anchor.quaternion).add(anchor.position);
    this.lid.quaternion.copy(anchor.quaternion);
    this.velocity.copy(dir).normalize().multiplyScalar(1.95);
    this.velocity.y = Math.max(1.36, Math.abs(this.velocity.y));
    this.spin.set(6, -4, 8);
    this.show(visible);
  }
  show(on: boolean) {
    for (const mesh of this.ends) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
      (mesh.material as T.Material).dispose();
    }
    this.ends = [];
    for (const top of [true, false]) {
      const mesh = new T.Mesh(crownEnd(this.cut, top, !on, this.loose),
        new T.MeshStandardMaterial({ vertexColors: true, roughness: on ? 0.34 : 0.82, side: T.DoubleSide }));
      if (top) mesh.position.copy(this.pivot).negate();
      (top ? this.lid : this.lower).add(mesh);
      this.ends.push(mesh);
    }
  }
  update(dt: number, radius: number) {
    if (this.rest || !dt) return;
    const o = this.lid;
    this.velocity.y -= 9.81 * dt;
    o.position.addScaledVector(this.velocity, dt);
    const r = Math.hypot(o.position.x, o.position.z);
    const limit = radius - 0.13;
    if (r > limit) {
      const wall = new V(o.position.x / r, 0, o.position.z / r);
      o.position.addScaledVector(wall, limit - r);
      this.velocity.addScaledVector(wall, -1.35 * Math.max(0, this.velocity.dot(wall)));
    }
    o.rotateX(this.spin.x * dt); o.rotateY(this.spin.y * dt); o.rotateZ(this.spin.z * dt);
    const n = this.cut.normal.clone().applyQuaternion(o.quaternion);
    const floor = 0.099 * Math.sqrt(Math.max(0, 1 - n.y * n.y)) + 0.064 * Math.max(0, -n.y);
    if (o.position.y < floor) {
      o.position.y = floor + 0.002;
      this.velocity.multiplyScalar(0.55);
      this.velocity.y *= -0.53;
      this.spin.multiplyScalar(0.44);
      if (Math.abs(this.velocity.y) < 0.29) this.rest = true;
    }
  }
}
