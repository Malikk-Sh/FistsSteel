import { Color, MathUtils } from 'three';
import type { CharacterLook } from '../characterModels';
import { Sculpt, bell, tint } from './Sculpt';
import { faceData } from './faceData';

const data = Uint8Array.from(atob(faceData), (c) => c.charCodeAt(0));
const mesh = new DataView(data.buffer);
const smooth = MathUtils.smoothstep;

export function portrait(look: CharacterLook) {
  const g = new Sculpt(),
    { palette: p, behavior: role } = look;
  if (role === 'dummy') {
    g.loft(
      p.skin,
      14,
      [
        [-115, 10, 9],
        [-82, 75, 78],
        [-37, 99, 94],
        [54, 103, 103],
        [95, 81, 75],
        [110, 2, 2],
      ],
      (v, a) => 0.87 + 0.09 * Math.sin(6 * a + v.y * 0.01),
    );
    g.strand(p.wraps, 5, [
      [0, -82, 76, 2],
      [0, -37, 95, 2],
      [0, 54, 104, 2],
      [0, 95, 76, 2],
    ]);
    for (let i = -5; i < 7; i++)
      g.strand(p.belt, 4, [
        [-10, i * 10, 99 + i, 1.8],
        [10, i * 10 + 4, 99 + i, 1.8],
      ]);
    return g.build();
  }
  const old = look.hair === 'knot',
    heavy = role === 'heavy',
    wide = heavy || role === 'brawler';
  const narrow = role === 'swordsman' || role === 'pawn';
  const hair = new Color(old ? (role === 'veteran' ? 0x756960 : 0x493f39) : p.hair);
  const skin = new Color(p.skin),
    c = skin.clone();
  const knight = role === 'knight',
    guard = role === 'shieldbearer';
  const beard = heavy ? 14 : role === 'captain' ? 8 : 4;
  const cheekColor = new Color(0xaa5041);
  const n = mesh.getUint16(0, true);
  for (let i = 0; i < n; i++) {
    const o = 2 + 10 * i;
    let x = mesh.getInt16(o, true) / 100,
      y = mesh.getInt16(o + 2, true) / 100,
      z = mesh.getInt16(o + 4, true) / 100;
    const a = Math.abs(x),
      jaw = smooth(-y, 27, 84),
      cheek = bell(y, -15, 21) * bell(a, 48, 20);
    const eye = bell(a, 32, 19) * bell(y, 8, 11) * smooth(z, 60, 82);
    const mouth = bell(y, -61, 8) * bell(a, 0, 24) * smooth(z, 83, 98);
    const brow = bell(y, 21, 10) * bell(a, 22, 25) * smooth(z, 72, 88);
    const line = (old ? 75 : guard ? 69 : 60) - 75 * smooth(-z, -76, 53) - 16 * bell(a, 55, 14);
    const top = smooth(y - line, -6, 5) * (a > 76 && y < 24 ? 0 : 1);
    const whisker =
      look.beard && z > 4 && a < 77
        ? smooth(-y + Math.max(0, a - 28) * 0.95 + 20 * bell(a, 65, 6), 45, 72) *
          (1 - bell(y, -68, 12) * bell(a, 0, 22))
        : 0;
    const grain = 0.96 + 0.055 * Math.sin(x * 3.1 + y * 7.7 + z);
    c.copy(skin)
      .lerp(cheekColor, 0.18 * cheek + 0.7 * mouth)
      .multiplyScalar(
        (1 - eye * 0.62 - brow * 0.07 - 0.34 * bell(y, -42, 5) * bell(a, 10, 8) * smooth(z, 92, 104)) *
          (1 - 0.36 * jaw * (1 - smooth(z, 40, 90))) *
          grain,
      );
    if (old) {
      const creases =
        bell(a, 48, 20) * bell(y, 1 - 0.28 * (a - 47), 2) + bell(a, 27 - 0.4 * (y + 51), 4) * bell(y, -53, 18);
      c.multiplyScalar(1 - 0.24 * creases);
      z -= 1.4 * creases;
    }
    if (guard || knight) c.lerp(hair, (guard ? 0.27 : 0.14) * smooth(-y + 0.68 * a, 53, 79));
    c.lerp(hair, whisker * 0.94).lerp(hair, top * (look.hair === 'shaved' ? (heavy ? 0.13 : 0.65) : 1));
    x *=
      1 +
      jaw * (wide ? 0.17 : narrow ? -0.085 : old ? -0.045 : guard ? 0.14 : 0.04) +
      cheek * (old || role === 'knight' ? 0.06 : 0);
    z += brow * (wide ? 5 : 3) + cheek * 2 - eye * (old ? 3 : 1.2) + whisker * beard * 0.74;
    if (z > 85) z += (old ? 5 : narrow ? -3 : knight ? 4 : guard ? -4 : 1) * bell(y, -30, 29) * bell(a, 0, 16);
    y -= whisker * beard * jaw;
    if (look.hair !== 'shaved') {
      const growth = top * (old ? 0.084 : guard ? 0.03 : knight ? 0.064 : 0.112);
      x *= 1 + growth;
      z *= 1 + growth;
      y += growth * 81;
    }
    if (look.headband) {
      // Fit the temples and occiput underneath the cloth, including the back.
      const fit = Math.hypot(x / 84, (z + 7) / 107);
      const inv = 1 / Math.max(1, fit);
      const k = 1 + (inv - 1) * bell(y - 8 * Math.cos(Math.atan2(x, z)), 45, 26);
      x *= k;
      z = (z + 7) * k - 7;
    }
    g.vertex(x, y, z, c, 1, mesh.getUint16(o + 6, true) / 65535, mesh.getUint16(o + 8, true) / 65535);
  }
  for (let i = 2 + 10 * n; i < data.length; i += 6)
    g.triangle(mesh.getUint16(i, true), mesh.getUint16(i + 2, true), mesh.getUint16(i + 4, true));

  // Recess the open base of the scan behind the jaw and meet the movable neck.
  g.loft(tint(p.skin, 0.73), 14, [
    [-111, 22, 25, -10],
    [-99, 44, 47, -10],
    [-66, 56, 62, -8],
    [-44, 58, 66, -8],
  ]);
  // Recessed eyes behind the imported lids. A darker limbus and small catchlight.
  for (const s of [-1, 1]) {
    g.oval(0xc5ac91, 32 * s, 8, 70, 16, 12, 16.1, 12);
    g.oval(0x452a1e, 32 * s, 8.6, 85.8, 5.9, 6.1, 1.35);
    g.oval(0x171313, 32 * s, 8.6, 86.9, 3.3, 3.4, 0.8, 6);
    g.oval(0xffe6bf, 32 * s - 1.6, 10, 87.6, 0.94, 0.87, 0.39, 4);
    g.strand(
      tint(hair, 0.63),
      6,
      [
        [10 * s, 19, 96, 1],
        [17 * s, 20, 97, 4],
        [32 * s, 24, 96, 4.6],
        [45 * s, 26, 91, 3.5],
        [58 * s, 19, 80, 0.4],
      ],
      0.85,
    );
    if (look.beard) {
      g.strand(
        hair,
        6,
        [
          [0, -50, 102, 3],
          [9 * s, -51, 103, 5],
          [22 * s, -55, 98, 5],
          [31 * s, -65, 92, 5],
          [34 * s, -78, 81 + beard * 0.58, 2],
        ],
        0.84,
      );
      for (let j = 0; j < (heavy ? 0 : 4); j++) {
        const a = 6 + j * 10;
        g.strand(tint(hair, 0.77 + j * 0.09), 5, [
          [s * a, -74, 88 - j * 3, 6],
          [s * a, -93 + j * 3, 89 + beard * 0.71 - j * j, 7],
          [s * (a - 2), -106 - beard + j * 4, 78 - j * 6, 2],
        ]);
      }
    }
  }
  if (heavy) {
    g.loft(
      hair,
      14,
      [
        [-130, 7, 5, 75],
        [-124, 32, 19, 71],
        [-106, 47, 32, 64],
        [-92, 53, 36, 64],
        [-80, 49, 32, 65],
        [-72, 34, 24, 64],
      ],
      (v, a) => {
        v.z += 2 * Math.sin(a * 6);
        return 0.92 + Math.sin(a * 6) * 0.11;
      },
    );
  }
  if (knight) {
    for (let i = -3; i <= 3; i++) {
      const x = i * 17,
        h = 16 - i * i;
      g.strand(
        hair,
        6,
        [
          [x, 49, 77 - i * i, 6],
          [x, 77, 79 - i * i, h],
          [x - 11, 104, 53 - i * i, h],
          [x - 14, 113, 1, h],
          [x - 14, 86, -44, 3],
        ],
        0.8,
        [0, 1, 0],
      );
    }
  } else if (look.hair === 'short' && !guard) {
    // Offset swept clumps. The sword fighter has a longer broken fringe.
    for (let i = -5; i <= 5; i++) {
      const a = i * 0.24,
        k = Math.cos(a),
        r = 12 + 4 * Math.sin(i * 23 + 1);
      const x = Math.sin(a) * 74;
      g.strand(
        tint(hair, 1 + 0.2 * Math.sin(i * 15)),
        6,
        [
          [x - 7, 94, 5, 7],
          [x - 12, 89 + 26 * k + 6 * Math.cos(17 * i), 35 * k, r],
          [x + 7, 70 + 24 * k + 6 * Math.sin(i * 4), k * 70, r + 4],
          [x + 14, 53 + 16 * k, k * 94, r],
          [x + 5, role === 'swordsman' ? 45 + 9 * Math.sin(i * 2) : 56, k * 97, 3],
        ],
        0.8,
        [0, 1, 0],
      );
    }
  } else if (old) {
    const high = role === 'captain';
    g.oval(hair, 0, high ? 109 : 69, high ? -45 : -92, 37, high ? 39 : 28, 37, 12);
    if (high)
      g.loft(p.wraps, 12, [
        [106, 35, 38, -45],
        [110, 39, 40, -45],
        [115, 37, 37, -45],
      ]);
  }
  if (look.headband) {
    g.loft(
      tint(p.belt, 1.23),
      24,
      [
        [29, 77, 97, -7, 0.56],
        [33, 87, 111, -7],
        [37, 88, 113, -7, 1.16],
        [51, 88, 114, -7, 0.77],
        [58, 87, 113, -7],
        [60, 80, 105, -7, 0.63],
      ],
      (v, a) => {
        v.y += 8 * Math.cos(a) + 2 * Math.sin(3 * a);
        return 0.92 + 0.08 * Math.sin(7 * a);
      },
    );
    g.oval(tint(p.belt, 0.81), -19, 40, -116, 19, 16, 16);
    for (const s of [-1, 1])
      g.strand(
        p.belt,
        6,
        [
          [-19, 38, -120, 12],
          [-19 + 12 * s, 5, -126, 14],
          [-20 + s * 20, -38 + 12 * s, -122, 10],
          [-19 + s * 20, -39 + 12 * s, -122, 0.3],
        ],
        0.28,
      );
  }
  return g.build(wide || guard ? 1.055 : narrow ? 0.96 : 1, role === 'pawn' ? 0.955 : knight ? 1.047 : 1, 1);
}

export function neck(look: CharacterLook) {
  const g = new Sculpt();
  g.loft(
    look.palette.skin,
    16,
    [
      [-72, 91, 72, -6, 0.62],
      [-31, 68, 61, -4],
      [-4, 57, 56, -3],
      [26, 55, 57, 1, 0.78],
      [62, 55, 62, 7, 0.54],
      [85, 44, 52, 13, 0.4],
    ],
    (v, a) => {
      const tendon = bell(Math.abs(v.x) - v.y * 0.27, 35, 12) * Math.max(0, Math.cos(a));
      v.z += tendon * 8;
      return 0.84 + tendon * 0.24;
    },
  );
  const w = look.behavior === 'heavy' ? 1.17 : look.bareArms ? 1.04 : 1;
  return g.build(w, 1, w);
}
