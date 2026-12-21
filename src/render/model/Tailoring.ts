import type { CharacterLook } from '../characterModels';
import type { SegId, Skeleton } from '../../sim/body/skeleton';
import { Sculpt, bell, tint, type Section, type Node } from './Sculpt';

const { sin, cos, abs } = Math;
const hide = 0x513326,
  brass = 0xb88a54;
export function jacket(g: Sculpt, look: CharacterLook) {
  const { palette: p, behavior: r } = look;
  const heavy = r === 'heavy',
    dress = r === 'captain',
    quilt = heavy || r === 'knight',
    slim = r === 'swordsman';
  // From abdomen to acromion. Blend shoulder slope into the trapezius.
  const back = r === 'shieldbearer' ? 9 : 0;
  const levels: Section[] = [
    [-211, 62, 54, 0, 0.62],
    [-184, 126, 91, 0, 0.8],
    [-162, 147, 106, -3, 0.88],
    [-134, 151, 108, -3],
    [-119, 148, 105, -4, 0.79],
    [-103, 155, 111, -4],
    [-72, 160, 111, -5],
    [-47, 171, 115, -5],
    [-21, 179, 117, -4],
    [14, 185, 120, -3],
    [55, 193, 118, -4],
    [87, 209, 111, -6],
    [113, 218, 101, -6],
    [132, 207, 87, -8],
    [147, 171, 77, -8],
    [166, 107, 68, -7],
    [178, 70, 62, -4],
    [165, 4, 4],
  ];
  const rows: Node[] = [],
    belt: Node[] = [];
  g.loft(p.jacket, quilt ? 40 : 24, levels, (v, a, j) => {
    const x = abs(v.x),
      y = v.y,
      flank = abs(sin(a)),
      front = cos(a) > 0;
    const waist = bell(y, -136, 73);
    const fold = sin(5 * a + 0.014 * y) * sin(9 * a - 0.031 * y) * waist;
    const pleat = quilt ? Math.cos(20 * a) : 0;
    const pec = bell(x, 90, 58) * bell(y, 43, 59);
    const blade = bell(x, 102, 57) * bell(y, 56, 66);
    v.z += front ? pec * 13 - 6 * bell(x, 0, 27) * bell(y, 51, 70) : -blade * (10 + back) + 6 * bell(x, 0, 32);
    v.y -= flank * flank * bell(y, 145, 35) * 15;
    v.y += sin(a * 3 + 1) * waist * 6;
    const scale = 1 + fold * 0.045 + (heavy ? 0.046 : slim ? -0.044 : 0) * waist + pleat * 0.021;
    v.x *= scale;
    v.z *= scale;
    if (!a && j >= 2 && j <= 15) rows.push([0, v.y, v.z, slim ? 5 : 3.3]);
    const seam = bell(x, 144, 24) * bell(y, 101, 44);
    return (
      0.94 + fold * 0.22 + pleat * 0.195 - 0.21 * seam - 0.25 * flank ** 4 * bell(y, 17, 88) - 0.14 * bell(x, 0, 28)
    );
  });
  const trim = dress ? brass : p.jacketDark;
  g.strand(trim, 5, rows, 0.64);
  if (slim || dress || r === 'knight') {
    for (const i of [5, 7, 9, 11]) {
      const [, y, z] = rows[i];
      g.strand(p.belt, 5, [
        [-24, y, z - 1, 2.4],
        [2, y, z + 6, 3.8],
        [22, y + 1, z, 2.4],
      ]);
    }
  }
  if (heavy || dress || r === 'veteran') {
    for (let i = 2; i <= 14; i++) {
      const [y, rx, rz, z = 0] = levels[i];
      const x = -0.76 * y;
      const front = rz * Math.sqrt(1 - (x / rx) ** 2) + z;
      belt.push([x, y, front + 4 + 11 * bell(abs(x), 90, 58) * bell(y, 43, 66), heavy ? 26 : dress ? 18 : 12]);
    }
    const width = belt[0][3];
    belt.push(
      [-125, 144, 55, width],
      [-129, 157, -16, width],
      [-120, 134, -73, width],
      [-108, 84, -116, width],
      [-43, 15, -133, width],
      [50, -82, -120, width],
      [96, -133, -92, width],
      [113, -170, -56, width * 0.63],
    );
    belt.unshift([128, -174, 47, width * 0.58]);
    g.strand(hide, 8, belt, 0.34);
    const [x, y, z] = belt[6];
    g.oval(brass, x, y, z + 7, 5, 5, 3, 6);
  }
  const h = dress ? 206 : look.bareArms ? 185 : 190;
  g.loft(
    trim,
    18,
    [
      [148, 81, 76, -2, 0.64],
      [166, 79, 73],
      [h, 72, 70],
      [h + 2, 68, 65],
      [150, 48, 46, -2, 0.51],
    ],
    (v, a) => {
      v.y -= bell(cos(a), 1, 0.25) * (look.bareArms ? 16 : 9);
      return 0.86 + 0.15 * sin(a * 5);
    },
  );
  if (dress)
    g.loft(
      p.jacketDark,
      18,
      [
        [161, 81, 75],
        [200, 76, 73],
      ],
      (v) => {
        v.y -= 12 * bell(v.z, 70, 16);
        return 1;
      },
    );
}

export function waist(g: Sculpt, { palette: p, behavior: r }: CharacterLook) {
  g.loft(
    p.jacket,
    16,
    [
      [-111, 91, 60],
      [-87, 143, 102, -1, 0.59],
      [-56, 154, 112, -4, 0.78],
      [-41, 160, 117, -3],
      [-24, 153, 111, -1, 0.74],
      [-10, 157, 114, 0],
      [4, 149, 109, 0, 0.78],
      [19, 155, 113],
      [46, 151, 109],
      [70, 144, 103],
      [99, 128, 95],
      [120, 45, 38],
    ],
    (v, a) => {
      const fold = sin(8 * a + v.y * 0.025);
      v.y += 10 * sin(a * 2) + 5 * sin(5 * a + 0.03 * v.y);
      v.x *= 1 + 0.023 * fold + (r === 'heavy' ? 0.04 : 0);
      return 0.93 + fold * 0.1;
    },
  );
}

export function hips(g: Sculpt, { palette: p, behavior: r, resilience }: CharacterLook) {
  const coat = r === 'captain' || r === 'knight',
    leather = coat || r === 'veteran' || r === 'heavy';
  const low = coat ? -89 : r === 'shieldbearer' ? -19 : -51;
  g.loft(
    p.pants,
    18,
    [
      [-141, 42, 37],
      [-114, 134, 83, -11, 0.78],
      [-88, 168, 100, -13],
      [-47, 174, 113, -9],
      [21, 169, 116, -6],
      [84, 134, 93],
    ],
    (v, a) => {
      v.z += bell(v.x, 0, 22) * 8;
      return 0.81 + 0.09 * sin(6 * a + v.y * 0.02);
    },
  );
  g.loft(
    p.jacket,
    24,
    [
      [low + 9, 159, 112, -4, 0.45],
      [low, 191, 139, -5, 0.74],
      [low + 6, 191, 139, -5],
      [low + 14, 190, 138, -5],
      [6, 173, 128, -3],
      [29, 165, 122, 0, 0.72],
      [52, 149, 103],
    ],
    (v, a, j) => {
      const k = sin(10 * a + 0.007 * v.y);
      v.x *= 1 + 0.018 * k;
      if (j < 4) v.y += 7 * sin(3 * a) + bell(v.x, 0, 29) * (coat ? 32 : 10);
      return 0.96 + 0.096 * k;
    },
  );
  if (coat) {
    g.loft(
      r === 'captain' ? brass : p.jacketDark,
      24,
      [
        [low + 3, 193, 141, -5],
        [low + 9, 193, 141, -5],
      ],
      (v) => {
        v.y += 32 * bell(v.x, 0, 29);
        return 0.87;
      },
    );
  }
  const color = leather ? hide : p.belt;
  const band: Section[] = [
    [13, 156, 113, 0, 0.44],
    [17, 172, 129, 0, 0.62],
    [23, 174, 130],
    [39, 172, 128, 0, 0.8],
    [50, 172, 129],
    [69, 169, 126, 0, 0.84],
    [78, 168, 124],
    [81, 156, 114, 0, 0.59],
  ];
  g.loft(color, 24, band, (v, a, j) => {
    if (!leather) v.y += sin(a * 3 + j) * 2 + sin(a) * 4;
    return 0.9 + sin(a * 5) * 0.11;
  });
  for (let k = 0; k < resilience; k++)
    for (const turn of [0, Math.PI]) {
      g.grid(3, band.length, false, (i, j) => {
        const [y, w, d, , value] = band[j],
          a = turn - 0.57 + k * 0.148 + i * 0.042;
        g.vertex((w + 1) * sin(a), y, (d + 1) * cos(a), 0xf3e7c7, value);
      });
    }
  if (leather) {
    g.strand(brass, 6, [
      [-31, 24, 129, 4],
      [32, 24, 129, 4],
      [32, 72, 126, 4],
      [-31, 72, 126, 4],
      [-31, 24, 129, 4],
    ]);
    g.strand(brass, 4, [
      [29, 48, 128, 3],
      [-8, 48, 134, 3],
    ]);
  } else {
    g.strand(
      p.belt,
      6,
      [
        [83, 42, 120, 23],
        [104, 9, 119, 26],
        [113, -41, 120, 25],
        [120, low - 32, 116, 20],
      ],
      0.32,
    );
    g.oval(tint(p.belt, 0.81), 85, 44, 117, 30, 34, 26, 10);
  }
}

export function plate(kind: 'chest_plate' | 'pauldron', id: SegId, sk: Skeleton) {
  const { width: w, bulk: b, height: s } = sk.build,
    g = new Sculpt();
  const metal = 0xa9b4b8;
  if (kind === 'chest_plate') {
    g.loft(
      metal,
      24,
      [
        [-149, 149, 119, 0, 0.53],
        [-146, 171, 133],
        [-139, 172, 135, 0, 1.3],
        [-133, 168, 130, 0, 0.53],
        [-95, 170, 134],
        [-49, 184, 148],
        [5, 192, 154],
        [47, 192, 152],
        [96, 186, 140],
        [122, 169, 123],
        [125, 171, 125, 0, 1.45],
        [130, 167, 122],
        [127, 155, 111, 0, 0.48],
      ],
      (v, a) => {
        v.z += cos(a) > 0 ? 17 * bell(v.x, 0, 22) : 0;
        v.y += bell(v.y, 127, 30) * sin(a) ** 2 * 23;
        return 0.87 + 0.15 * cos(4 * a);
      },
    );
    for (const t of [-1, 1]) for (const y of [106, -120]) g.oval(brass, 123 * t, y, y > 0 ? 100 : 91, 8, 8, 6, 6);
    return g.build(w, s, b);
  }
  const h = sk.defs[id].boneLen * 500;
  g.loft(
    metal,
    16,
    [
      [h - 106, 77, 83, 0, 0.4],
      [h - 109, 99, 104],
      [h - 99, 102, 106, 0, 1.3],
      [h - 94, 98, 102, 0, 0.52],
      [h - 48, 102, 106],
      [h + 8, 99, 102],
      [h + 51, 80, 87],
      [h + 77, 54, 60],
      [h + 89, 1, 1],
    ],
    (v, a) => {
      v.y -= 20 * sin(a) * (id.endsWith('L') ? 1 : -1) * bell(v.y, h - 90, 55);
      return 1;
    },
  );
  for (const z of [-1, 1]) g.oval(brass, 0, h - 66, z * 104, 9, 9, 5);
  return g.build(b, 1, b);
}
