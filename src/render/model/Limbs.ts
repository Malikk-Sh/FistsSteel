import type { CharacterLook } from '../characterModels';
import { Sculpt, bell, tint, type Section } from './Sculpt';
const { sin, cos, abs } = Math;

// Wraps share the taper of the underlying limb. Stagger the overlaps.
function bindings(g: Sculpt, c: number | ReturnType<typeof tint>, rows: Section[], side: number) {
  g.loft(c, 10, rows, (v, a, i) => {
    const t = i / (rows.length - 1);
    v.y += sin(a + 0.94 * i) * side * (4 + 10 * sin(Math.PI * t));
    v.x += side * 4 * sin(t * 4);
    return 0.84 + sin(a * 4 + i) * 0.082;
  });
}

export function arm(g: Sculpt, side: number, { palette: p, bareArms, behavior: r }: CharacterLook) {
  const muscle = r === 'brawler' ? 1.16 : r === 'pawn' ? 0.92 : 1;
  const upper: Section[] = [
    [-187, 4, 6, -5, 0.63],
    [-176, 30, 31, -6, 0.74],
    [-151, 43, 44, -6],
    [-125, 46, 46, -7],
    [-99, 43, 43, -5],
    [-69, 46, 53],
    [-31, 54, 62, 1],
    [9, 57, 65, 3],
    [49, 59, 64, 2],
    [87, 68, 72],
    [125, 73, 75],
    [153, 68, 70],
    [182, 49, 53],
    [198, 2, 2],
  ];
  // Only the bare arms expose the shoulder under the sleeve.
  g.loft(p.skin, 12, bareArms ? upper : [...upper.slice(0, 8), [44, 33, 35], [60, 1, 1]], (v, a) => {
    const bicep = bell(v.y, -8, 58),
      deltoid = bell(v.y, 117, 43);
    v.x *= muscle;
    v.z *= muscle;
    v.x += side * (deltoid * 9 - bicep * 5);
    v.z += cos(a) > 0 ? bicep * 9 - 9 * bell(v.y, -119, 19) : -bell(v.y, -150, 22) * 5;
    return 0.98 - 0.19 * bell(v.y, -116, 13) - 0.16 * bell(v.y, 64, 16) * abs(sin(a));
  });
  if (bareArms) return;
  const hem = r === 'swordsman' ? -35 : r === 'knight' ? -69 : r === 'shieldbearer' ? 0 : -54;
  g.loft(
    p.jacket,
    14,
    [
      [hem + 8, 31, 34, 0, 0.42],
      [hem, 72, 80, 0, 0.72],
      [hem + 6, 74, 81],
      [hem + 10, 73, 80, 0, 0.72],
      [hem + 22, 75, 82],
      [hem + 46, 75, 82],
      [57, 76, 82, 0, 0.88],
      [79, 82, 87],
      [117, 89, 89],
      [151, 84, 86],
      [179, 72, 71],
      [198, 53, 49],
      [209, 2, 2],
    ],
    (v, a, j) => {
      const f = sin(5 * a + v.y * 0.026);
      v.x *= 1 + 0.04 * f;
      v.y += j < 6 ? side * sin(a) * 12 : side * sin(a) * -6;
      v.x -= side * bell(v.y, 201, 29) * 26;
      return 0.94 + f * 0.092;
    },
  );
}

export function forearm(g: Sculpt, s: number, { palette: p, behavior: r, bareArms }: CharacterLook) {
  g.loft(
    p.skin,
    12,
    [
      [-166, 1, 1],
      [-153, 25, 24],
      [-139, 33, 30],
      [-106, 33, 34],
      [-62, 38, 38],
      [-25, 43, 46],
      [18, 50, 53, 2],
      [53, 55, 57, 3],
      [80, 55, 54, 4],
      [114, 48, 46, 2],
      [134, 42, 43, -4],
      [159, 29, 30, -4],
      [173, 2, 3],
    ],
    (v, a) => {
      v.x += s * (7 * bell(v.y, 45, 56) - 5 * bell(v.y, -115, 18));
      const supinator = sin(2 * a + 0.011 * v.y);
      v.z += supinator * 4 - 7 * bell(v.y, 124, 23);
      return 0.96 + 0.08 * supinator - 0.19 * bell(v.y, 128, 20);
    },
  );
  const cuff = r === 'shieldbearer';
  const base: Section[] = [
    [-149, 28, 26],
    [-145, 41, 38],
    [-137, 42, 41],
    [-116, 40, 40, 0, 0.71],
    [-112, 43, 43],
    [-94, 44, 43],
  ];
  bindings(
    g,
    bareArms ? p.jacket : p.wraps,
    bareArms
      ? [...base, [-88, 35, 33]]
      : [
          ...base,
          [-79, 43, 43, 0, 0.57],
          [-74, 47, 45],
          [-49, 48, 49],
          [-35, 48, 50, 0, 0.52],
          [-30, 55, 56],
          [-3, 56, 60],
          [15, 59, 60, 0, 0.59],
          [21, 64, 66],
          [cuff ? 78 : 45, 65, 66],
          [cuff ? 79 : 47, 45, 43, 0, 0.67],
        ],
    s,
  );
  if (cuff)
    g.loft(0xa88050, 14, [
      [51, 67, 67],
      [66, 67, 68],
      [68, 58, 56],
    ]);
}

export function thigh(g: Sculpt, s: number, { palette: p }: CharacterLook) {
  g.loft(
    p.pants,
    12,
    [
      [-262, 7, 9],
      [-243, 42, 47],
      [-218, 56, 59, 3],
      [-189, 61, 65],
      [-172, 62, 64, -2, 0.79],
      [-154, 68, 68, -3],
      [-133, 61, 62, 0, 0.76],
      [-110, 65, 71, 3],
      [-81, 69, 75, 4],
      [-28, 77, 85, 5],
      [36, 86, 98, 1],
      [112, 96, 109, -1],
      [159, 99, 112, -4],
      [182, 94, 105, -8, 0.73],
      [207, 94, 106, -14],
      [253, 81, 91, -19],
      [288, 19, 32, -15],
    ],
    (v, a) => {
      const fold = sin(5 * a + 0.03 * v.y),
        weight = bell(v.y, -146, 47) + bell(v.y, 150, 38);
      v.x += s * (bell(v.y, 50, 95) * 8 - 7 * bell(v.y, -109, 39));
      v.z += cos(a) > 0 ? 8 * bell(v.y, -209, 25) : 11 * bell(v.y, -186, 32);
      v.y += fold * weight * 9;
      v.z *= 1 + 0.04 * weight * fold;
      return 0.96 + fold * weight * 0.18;
    },
  );
}

export function shin(g: Sculpt, s: number, { palette: p, behavior: r }: CharacterLook) {
  const c = tint(p.pants, 0.74);
  g.loft(
    p.pants,
    12,
    [
      [-243, 11, 11],
      [-219, 38, 38],
      [-183, 36, 39],
      [-120, 38, 44],
      [-52, 44, 55, -5],
      [4, 53, 62, -8],
      [61, 59, 67, -12],
      [92, 62, 64, -10],
      [108, 63, 64, -9, 0.74],
      [116, 68, 70, -8],
      [138, 58, 61, -4, 0.64],
      [156, 57, 58, -1],
      [180, 52, 53, 3],
      [206, 55, 57, 3],
      [231, 46, 47],
      [254, 3, 4],
    ],
    (v, a) => {
      v.z += 6 * bell(v.x, 0, 13) * Math.max(0, cos(a));
      v.x += s * 6 * bell(v.y, 80, 53);
      v.y += sin(a * 2 + v.y * 0.03) * 8;
      return 0.92 + 0.12 * sin(5 * a + v.y * 0.03);
    },
  );
  bindings(
    g,
    r === 'hero' ? c : p.wraps,
    [
      [-204, 39, 44],
      [-173, 45, 47],
      [-155, 44, 48, 0, 0.62],
      [-151, 48, 51],
      [-122, 47, 53],
      [-104, 46, 52, 0, 0.62],
      [-100, 50, 55],
      [-73, 51, 59, -3],
      [-46, 50, 60, -4, 0.61],
      [-40, 56, 63, -7],
      [-13, 58, 70, -9],
      [2, 59, 69, -10, 0.6],
      [8, 65, 74, -9],
      [35, 66, 76, -10],
      [52, 65, 75, -10, 0.67],
      [56, 70, 78, -10],
      [82, 71, 77, -10],
      [88, 57, 65, -10],
    ],
    s,
  );
  if (r === 'hero' || r === 'knight' || r === 'heavy') {
    g.loft(tint(p.boots, 1.3), 12, [
      [131, 20, 7, 54, 0.53],
      [143, 44, 18, 55],
      [169, 50, 23, 56],
      [214, 52, 24, 55],
      [235, 45, 19, 55],
      [242, 10, 4, 50],
    ]);
  }
}

export function boot(g: Sculpt, s: number, { palette: p }: CharacterLook) {
  // Heel to toe along +Z. Each row has its own instep and sole height.
  const stations = [
    [-120, 0.1, 1, 0],
    [-119, 14, 47, -42],
    [-113, 36, 62, -44],
    [-91, 46, 72, -44],
    [-58, 48, 86, -44],
    [-32, 46, 81, -37],
    [-5, 44, 54, -34],
    [24, 47, 38, -42],
    [57, 53, 33, -44],
    [89, 51, 29, -43],
    [109, 39, 22, -39],
    [120, 11, 9, -33],
    [121, 0.1, -11, -12],
  ];
  const outline = [
    [0, -0.01, 0.44],
    [-0.93, 0, 0.47],
    [-1, 0.11, 0.61],
    [-1, 0.16, 1.25],
    [-0.93, 0.19, 0.52],
    [-0.96, 0.49, 0.95],
    [-0.72, 0.88, 1],
    [0, 1, 1.24],
    [0.72, 0.88, 1],
    [0.96, 0.49, 0.95],
    [0.93, 0.19, 0.52],
    [1, 0.16, 1.25],
    [1, 0.11, 0.61],
    [0.93, 0, 0.47],
  ];
  g.grid(outline.length, stations.length, true, (i, j) => {
    const [z, w, h, l] = stations[j],
      [x, y, k] = outline[(outline.length - i) % outline.length];
    g.vertex(x * w - s * 6 * bell(z, 100, 40), l + (h - l) * Math.max(0, y), z, p.boots, k);
  });
  g.loft(p.boots, 12, [
    [18, 46, 54, -57, 0.67],
    [54, 53, 59, -58],
    [71, 51, 54, -56, 0.57],
    [80, 54, 58, -55],
    [105, 51, 53, -55],
    [110, 56, 58, -54, 1.35],
    [115, 53, 56, -53],
    [97, 29, 32, -53, 0.42],
  ]);
  for (let i = 0; i < 3; i++)
    g.strand(tint(p.boots, 1.58), 4, [
      [-32, 51 - i * 9, 1 + i * 14, 2],
      [0, 65 - i * 11, 0 + i * 14, 3],
      [32, 50 - i * 9, 1 + i * 14, 2],
    ]);
}
