import { Vector3 as V } from 'three';
import type { SegId } from '../sim/body/skeleton';
import type { Opening } from './openings';
import { Tissue, fat, ivory, marrow, red } from './tissue';

const bone = 0xffe3ac, pink = 0xe46162, liver = 0x721832;

function spine(g: Tissue, low: number, high: number) {
  g.tube(new V(0, low, -0.063), new V(0, high, -0.063), 0.014, 0xc38160);
  const count = Math.round((high - low) / 0.032);
  for (let j = 0; j < count; j++) {
    const y = low + (j + 0.5) * (high - low) / count;
    g.tube(new V(0, y - 0.012, -0.063), new V(0, y + 0.012, -0.063), 0.024, ivory, 0.021, 8);
    g.tube(new V(-0.036, y, -0.067), new V(0.036, y, -0.067), 0.008, bone);
    g.tube(new V(0, y, -0.066), new V(0, y - 0.008, -0.092), 0.012, bone, 0.006);
  }
}

// Один каркас для осмотра и проруба. Удаляем только участки на пути разреза с ближней стороны.
function cage(g: Tissue, holes: Opening[]) {
  const delta = new V();
  const section = (a: V, b: V, r: number, color: number) => {
    for (const o of holes) {
      delta.lerpVectors(a, b, 0.5).sub(o.w.center);
      if (delta.dot(o.n) > -0.09 && Math.abs(delta.dot(o.v)) < 0.028 &&
          Math.abs(delta.dot(o.u)) < o.half * 0.86) return;
    }
    g.tube(a, b, r, color, r * 0.92, 5);
  };
  for (const s of [-1, 1]) {
    g.tube(new V(0, 0.108, 0.084), new V(s * 0.089, 0.14, 0.065), 0.013, ivory, 0.01);
    g.tube(new V(s * 0.089, 0.14, 0.065), new V(s * 0.169, 0.129, 0.009), 0.01, ivory, 0.016);
    for (let i = 0; i < 8; i++) {
      const y = 0.113 - 0.031 * i;
      const span = 0.15 - 0.0037 * (i - 3.6) ** 2;
      const point = (j: number) => {
        const a = Math.PI * (0.043 + j * 0.091);
        return new V(s * span * Math.sin(a), y - 0.019 * Math.sin(a) + 0.004 * Math.cos(2 * a),
          0.015 - 0.083 * Math.cos(a));
      };
      let p = point(0);
      for (let j = 1; j <= (i < 6 ? 10 : 9); j++) {
        const q = point(j);
        section(p, q, j < 7 ? 0.008 : 0.009, j < 9 ? ivory : bone);
        p = q;
      }
    }
  }
  for (let i = 0; i < 8; i++) {
    const y = 0.119 - i * 0.026;
    section(new V(0, y, 0.094), new V(0, y - 0.027, 0.094), i < 2 ? 0.023 : 0.016, ivory);
  }
}

function bones(g: Tissue, id: SegId, holes: Opening[]) {
  if (id === 'chest') {
    spine(g, -0.165, 0.19);
    cage(g, holes);
  } else if (id === 'lumbar') spine(g, -0.055, 0.055);
  else {
    spine(g, -0.012, 0.08);
    for (const s of [-1, 1]) {
      g.oval(new V(s * 0.085, 0.022, -0.025), 0.067, 0.075, 0.034, bone, -s * 0.72);
      const hip = new V(s * 0.105, -0.039, 0.002);
      g.tube(hip, new V(0, -0.065, 0.055), 0.021, ivory, 0.018);
      g.tube(hip, new V(0, -0.011, 0.054), 0.02, ivory, 0.013);
      g.tube(new V(0, -0.011, 0.054), new V(0, -0.065, 0.055), 0.014, bone);
    }
  }
}

function loops(g: Tissue, y: number, depth: number, rows: number) {
  for (let j = 0; j < rows; j++) {
    let last: V | undefined;
    for (let i = 0; i <= 8; i += 0.5) {
      const a = 0.78 * i + j * 1.9;
      const p = new V((i - 4) * 0.019, y - j * 0.027 + Math.sin(a * 1.6) * 0.012, depth + 0.015 * Math.cos(a));
      if (last) g.tube(last, p, 0.015 + Math.sin(a*4)*0.002, j % 2 ? 0xd84d54 : 0xf38571, 0.014,5);
      last = p;
    }
  }
}

function organs(g: Tissue, id: SegId) {
  const first = g.count;
  if (id === 'chest') {
    for (const s of [-1, 1]) {
      g.oval(new V(s * 0.077, 0.021, 0.012), 0.061 - s * 0.004, 0.103, 0.058, pink, s * 0.12, 12);
      for (let j=0; j<4; j++) {
        const branch = new V(s*0.052,0.042-j*0.016,0.068);
        g.tube(branch,new V(s*(0.092+j*0.004),0.076-j*0.033,0.064),0.003,0x972542,0.0007,4);
        g.tube(branch,new V(s*0.079,0.062-j*0.027,0.071),0.0016,0xf5a07c,0.0006,4);
      }
      g.oval(new V(s * 0.076, -0.044, 0.018), 0.059, 0.054, 0.051, 0xba3b4a, -s * 0.21);
      g.tube(new V(0, 0.062, 0.029), new V(s * 0.062, 0.021, 0.057), 0.01, 0x963340, 0.006);
    }
    g.tube(new V(0, 0.13, 0.014), new V(0, 0.045, 0.027), 0.012, 0xc78672);
    g.oval(new V(0.012, -0.015, 0.054), 0.039, 0.055, 0.035, 0x9a0926, 0.36, 10);
    g.oval(new V(-0.008, 0.012, 0.058), 0.026, 0.021, 0.029, 0xd92131);
    g.tube(new V(0.006, 0.007, 0.059), new V(0.021, 0.061, 0.057), 0.011, 0xc01a27);
    g.tube(new V(0.021, 0.061, 0.057), new V(-0.014, 0.072, 0.016), 0.011, red);
    g.tube(new V(-0.011, 0.016, 0.086), new V(0.023, -0.045, 0.08), 0.003, 0xfb7e54, 0.001);
    g.oval(new V(-0.042, -0.116, 0.023), 0.094, 0.043, 0.056, liver, -0.17, 10);
    g.oval(new V(0.066, -0.117, 0.014), 0.041, 0.054, 0.044, 0xf7976b, -0.39);
    g.oval(new V(0.04, -0.145, 0.026), 0.044, 0.023, 0.035, 0xe2775e, -0.22);
  } else if (id === 'lumbar') {
    for (const s of [-1, 1]) {
      g.oval(new V(s * 0.074, 0.007, -0.036), 0.033, 0.052, 0.031, liver, -s * 0.29);
      g.tube(new V(s * 0.067, 0.01, -0.035), new V(0, 0.016, -0.028), 0.007, red);
      g.tube(new V(s * 0.097, 0.034, 0.024), new V(s * 0.092, -0.054, 0.027), 0.019, 0xbb4146);
    }
    loops(g, 0.04, 0.045, 4);
    // Связь петель между подвижными звеньями.
    g.tube(new V(-0.066, -0.064, 0.022), new V(-0.054, -0.084, 0.023), 0.016, 0xcf5050);
    g.tube(new V(0.006, 0.077, 0.019), new V(0.059, 0.035, 0.041), 0.015, 0xd9715b);
  } else loops(g, 0.046, 0.024, 3);
  g.softSince(first);
}

export function trunkLayer(id: SegId, soft: boolean) {
  const g = new Tissue();
  if (soft) organs(g, id);
  else bones(g, id, []);
  return g.build();
}

export function trunkInterior(g: Tissue, holes: Opening[], soft = true) {
  const id = holes[0].id;
  bones(g, id, holes);
  if (soft) organs(g, id);
}

/** На нижнем торце локальный Z развёрнут вместе с нормалью. */
export function waistSection(distal: boolean) {
  const g = new Tissue(), s = distal ? -1 : 1;
  const ring = (r: number, h: number) => Array.from({ length: 32 }, (_, i) => {
    const t = i * Math.PI / 16, noise = Math.sin(t * 7) + Math.cos(t * 11);
    const k = r * (1 + noise * 0.029);
    return new V(Math.cos(t) * k * (distal ? 0.15 : 0.166), h + 0.005 * noise,
      Math.sin(t) * k * (distal ? 0.109 : 0.122));
  });
  const skin = ring(1.02, 0.005), yellow = ring(0.94, 0.008), muscle = ring(0.84, 0.011), inner = ring(0.63, 0.005);
  g.band(ring(0.93, -0.026), skin, 0x862126);
  g.band(skin, yellow, 0xd46648);
  g.band(yellow, muscle, fat, 0.32);
  g.band(muscle, inner, red, 0.44);
  g.band(inner, ring(0, 0.005), marrow);
  for (let i = 0; i < 32; i += 2) {
    const end = inner[i].clone().multiplyScalar(1.26);
    end.y += i % 6 ? 0.016 : 0.044;
    g.tube(muscle[i], end, 0.009, i % 6 ? 0xcb2a31 : red, 0.003, 5);
    g.tri(muscle[i], end, inner[i + 1], i % 4 ? 0x971929 : 0xe24c34);
  }
  const z = -s * 0.054;
  for (let j = 0; j < (distal ? 2 : 3); j++) {
    const y = j * 0.021 + 0.016;
    g.tube(new V(0, y - 0.012, z), new V(0, y + 0.008, z), 0.029, ivory, 0.025, 8);
    g.tube(new V(-0.04, y, z), new V(0.04, y, z), 0.011, bone);
    g.tube(new V(0, y, z), new V(0, y + 0.01, z), 0.012, marrow);
  }
  for (const side of [-1, 1]) {
    g.oval(new V(side * 0.068, 0.016, -s * 0.021), 0.031, 0.025, 0.041, liver);
  }
  for (let i = -2; i <= 2; i++) {
    g.oval(new V(i * 0.031, 0.02, s * (0.036 - 0.004 * i * i)), 0.022, 0.023 + (i % 2) * 0.008, 0.043,
      i % 2 ? 0xe06757 : 0xb93346, -0.29);
  }
  return g.build();
}
