import * as THREE from 'three';
import { G, PartBuilder, shade, taperedBody } from './geo';
import { SegId, Skeleton } from '../sim/body/skeleton';
import { Behavior, Palette } from '../sim/fighter/profiles';

export interface CharacterLook {
  palette: Palette;
  behavior: Behavior;
  resilience: number;
  beard: boolean;
  headband: boolean;
  bareArms: boolean;
  hair: 'short' | 'shaved' | 'knot';
}

export function lookFor(behavior: Behavior, palette: Palette, resilience: number): CharacterLook {
  switch (behavior) {
    case 'hero':
      return { palette, behavior, resilience, beard: true, headband: true, bareArms: false, hair: 'short' };
    case 'pawn':
      return { palette, behavior, resilience, beard: false, headband: false, bareArms: true, hair: 'shaved' };
    case 'brawler':
      return { palette, behavior, resilience, beard: true, headband: false, bareArms: true, hair: 'shaved' };
    case 'heavy':
      return { palette, behavior, resilience, beard: true, headband: false, bareArms: false, hair: 'shaved' };
    case 'veteran':
    case 'captain':
      return { palette, behavior, resilience, beard: true, headband: false, bareArms: false, hair: 'knot' };
    case 'dummy':
      return { palette, behavior, resilience, beard: false, headband: false, bareArms: false, hair: 'shaved' };
    default:
      return { palette, behavior, resilience, beard: false, headband: false, bareArms: false, hair: 'short' };
  }
}


/** Геометрия сегмента в локальной системе его физического тела. */
export function buildSegmentGeometry(id: SegId, sk: Skeleton, look: CharacterLook): THREE.BufferGeometry {
  const d = sk.defs[id];
  const s = sk.build.height;
  const w = sk.build.width;
  const b = sk.build.bulk;
  const P = look.palette;
  const pb = new PartBuilder();
  const half = d.boneLen / 2;
  const dummy = look.behavior === 'dummy';

  switch (id) {
    case 'pelvis': {
      pb.add(G.box(0.31 * w, 0.2 * s, 0.215 * b, 0.07), P.pants, [0, -0.02 * s, 0]);
      for (const sx of [1, -1]) pb.add(G.sphere(0.084 * b), P.pants, [sx * sk.hipX, -0.06 * s, 0]);
      // пояс
      pb.add(G.box(0.335 * w, 0.065 * s, 0.24 * b, 0.03), P.belt, [0, 0.07 * s, 0]);
      pb.add(G.box(0.07, 0.07 * s, 0.03, 0.012), shade(P.belt, 0.75), [0.03 * w, 0.07 * s, 0.12 * b]);
      // концы пояса
      pb.add(G.box(0.035, 0.13 * s, 0.015, 0.006), P.belt, [0.06 * w, 0.0, 0.121 * b], [0, 0, 0.18]);
      pb.add(G.box(0.03, 0.11 * s, 0.015, 0.006), shade(P.belt, 0.9), [0.085 * w, 0.005, 0.119 * b], [0, 0, 0.35]);
      // полосы стойкости: 0, 1 или 2 поперечные полосы
      for (let i = 0; i < look.resilience; i++) {
        const x = -0.05 * w - i * 0.04;
        pb.add(G.box(0.016, 0.072 * s, 0.248 * b, 0.004), 0xf1e8d6, [x, 0.07 * s, 0]);
      }
      break;
    }
    case 'lumbar': {
      pb.add(taperedBody(0.155 * w, 0.158 * w, 0.112 * b, 0.118 * b, 0.19 * s), P.jacket, [0, 0, 0]);
      pb.add(G.box(0.012, 0.18 * s, 0.01, 0.004), P.jacketDark, [0.0, 0, 0.115 * b]);
      break;
    }
    case 'chest': {
      pb.add(taperedBody(0.205 * w, 0.158 * w, 0.122 * b, 0.115 * b, 0.33 * s), P.jacket, [0, -0.005 * s, 0]);
      // плечевые накладки закрывают стык
      const sy = sk.shoulderY - d.center.y;
      for (const sx of [1, -1]) pb.add(G.sphere(0.078 * b), look.bareArms ? P.jacketDark : P.jacket, [sx * (sk.shoulderX - 0.012), sy, 0]);
      // ворот
      pb.add(G.torus(0.075, 0.026, 6, 16), P.jacketDark, [0, 0.165 * s, 0.0], [Math.PI / 2, 0, 0]);
      pb.add(G.cyl(0.052, 0.058, 0.12, 10), P.skin, [0, 0.2 * s, 0.0]);
      // запах куртки
      pb.add(G.box(0.014, 0.3 * s, 0.012, 0.005), P.jacketDark, [0.035 * w, -0.01, 0.123 * b], [0, 0, -0.12]);
      if (dummy) break;
      // ремень через грудь у ветеранов
      if (look.behavior === 'veteran' || look.behavior === 'captain' || look.behavior === 'heavy') {
        pb.add(G.box(0.045, 0.42 * s, 0.25 * b, 0.01), P.belt, [0, -0.01, 0], [0, 0, 0.62]);
      }
      break;
    }
    case 'head': {
      const neckY = sk.defs.head.joint.y - d.center.y;
      void neckY;
      const skin = P.skin;
      pb.add(G.sphere(0.112, 18, 14), skin, [0, 0, 0], [0, 0, 0], [0.94, 1.08, 1.0]);
      if (!dummy) {
        // волосы
        if (look.hair === 'short' || look.hair === 'knot') {
          pb.add(new THREE.SphereGeometry(0.118, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.52), P.hair, [0, 0.012, -0.008], [-0.25, 0, 0], [0.97, 1.08, 1.04]);
        } else {
          pb.add(new THREE.SphereGeometry(0.114, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.4), shade(P.hair, 1.6), [0, 0.015, -0.01], [-0.3, 0, 0], [0.96, 1.08, 1.03]);
        }
        if (look.hair === 'knot') pb.add(G.sphere(0.04), P.hair, [0, 0.09, -0.08]);
        // лицо
        pb.add(G.box(0.028, 0.05, 0.04, 0.012), shade(skin, 0.92), [0, -0.012, 0.11]);
        for (const sx of [1, -1]) {
          pb.add(G.sphere(0.014, 8, 6), 0x1d1a18, [sx * 0.04, 0.015, 0.098]);
          pb.add(G.box(0.04, 0.011, 0.012, 0.004), P.hair, [sx * 0.042, 0.043, 0.1], [0, 0, sx * -0.12]);
          pb.add(G.sphere(0.026, 8, 6), shade(skin, 0.95), [sx * 0.106, -0.005, -0.005], [0, 0, 0], [0.5, 1, 0.8]);
        }
        if (look.beard) {
          pb.add(new THREE.SphereGeometry(0.11, 16, 8, Math.PI / 2 - 0.95, 1.9, Math.PI * 0.66, Math.PI * 0.26), P.hair, [0, 0.0, 0.006], [0, 0, 0], [0.98, 1.1, 1.02]);
          pb.add(G.box(0.05, 0.01, 0.012, 0.004), P.hair, [0, -0.042, 0.106]);
        }
        if (look.headband) {
          pb.add(G.torus(0.113, 0.012, 6, 22), P.accent, [0, 0.045, -0.004], [Math.PI / 2 - 0.22, 0, 0], [0.97, 1.05, 1]);
          pb.add(G.box(0.02, 0.07, 0.012, 0.005), P.accent, [0.02, 0.0, -0.118], [0.3, 0, 0.3]);
        }
      } else {
        pb.add(G.box(0.06, 0.03, 0.02, 0.01), shade(skin, 0.8), [0, 0, 0.11]);
      }
      break;
    }
    case 'upperArmL':
    case 'upperArmR': {
      const col = look.bareArms ? P.skin : P.jacket;
      pb.add(G.capsule(0.064 * b, d.boneLen, 12), col, [0, 0, 0]);
      if (!look.bareArms) pb.add(G.cyl(0.069 * b, 0.069 * b, 0.05, 12), P.jacketDark, [0, -half + 0.045, 0]);
      else pb.add(G.cyl(0.07 * b, 0.07 * b, 0.07, 12), P.jacketDark, [0, half - 0.02, 0]);
      break;
    }
    case 'foreArmL':
    case 'foreArmR': {
      pb.add(G.capsule(0.054 * b, d.boneLen, 12), look.bareArms ? P.skin : P.wraps, [0, 0, 0]);
      const ring = look.bareArms ? P.wraps : shade(P.wraps, 1.35);
      for (let i = 0; i < 3; i++) pb.add(G.torus(0.055 * b, 0.008, 5, 14), ring, [0, -half * 0.75 + i * 0.07, 0], [Math.PI / 2, 0, 0]);
      break;
    }
    case 'handL':
    case 'handR': {
      pb.add(G.box(0.078 * b, 0.1, 0.09, 0.034), P.skin, [0, -0.01, 0.0]);
      pb.add(G.capsule(0.017, 0.03, 6), shade(P.skin, 0.95), [0, -0.01, 0.048], [0.5, 0, 0]);
      // костяшки
      pb.add(G.box(0.07 * b, 0.03, 0.05, 0.012), shade(P.skin, 0.9), [0, -0.055, 0.0]);
      break;
    }
    case 'thighL':
    case 'thighR': {
      pb.add(taperedBody(0.088 * b, 0.07 * b, 0.088 * b, 0.072 * b, d.boneLen), P.pants, [0, 0, 0]);
      pb.add(G.sphere(0.074 * b, 12, 8), P.pants, [0, -half, 0]);
      break;
    }
    case 'shinL':
    case 'shinR': {
      pb.add(G.capsule(0.06 * b, d.boneLen, 12), P.wraps, [0, 0, 0]);
      for (let i = 0; i < 4; i++) pb.add(G.torus(0.061 * b, 0.008, 5, 14), shade(P.wraps, 1.35), [0, -half * 0.8 + i * 0.075, 0], [Math.PI / 2, 0, 0]);
      // наколенник закрывает стык
      pb.add(G.box(0.105 * b, 0.11, 0.06, 0.025), shade(P.boots, 1.15), [0, half - 0.01, 0.045 * b]);
      break;
    }
    case 'footL':
    case 'footR': {
      pb.add(G.box(0.105 * b, 0.078, 0.235 * s, 0.032), P.boots, [0, 0.002, 0.0]);
      pb.add(G.box(0.108 * b, 0.018, 0.24 * s, 0.006), shade(P.boots, 0.6), [0, -0.035, 0.0]);
      pb.add(G.cyl(0.066 * b, 0.07 * b, 0.07, 12), P.boots, [0, 0.045, -0.055 * s]);
      break;
    }
  }
  return pb.build();
}

/** Броня — отдельные металлические детали. */
export function buildArmorGeometry(kind: 'chest_plate' | 'pauldron', seg: SegId, sk: Skeleton): THREE.BufferGeometry {
  const s = sk.build.height;
  const w = sk.build.width;
  const b = sk.build.bulk;
  const pb = new PartBuilder();
  const steel = 0xb9c0c8;
  const dark = 0x6d757e;
  if (kind === 'chest_plate') {
    pb.add(taperedBody(0.218 * w, 0.17 * w, 0.138 * b, 0.128 * b, 0.27 * s, 16), steel, [0, 0.01, 0]);
    pb.add(G.box(0.012, 0.26 * s, 0.02, 0.005), dark, [0, 0.01, 0.135 * b]);
    for (const sx of [1, -1]) {
      pb.add(G.sphere(0.012, 6, 5), dark, [sx * 0.16 * w, 0.12 * s, 0.09 * b]);
      pb.add(G.sphere(0.012, 6, 5), dark, [sx * 0.13 * w, -0.1 * s, 0.11 * b]);
    }
  } else {
    const d = sk.defs[seg];
    const half = d.boneLen / 2;
    pb.add(new THREE.SphereGeometry(0.1 * b, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.55), steel, [0, half - 0.03, 0], [0, 0, 0], [1.05, 0.9, 1.0]);
    pb.add(G.torus(0.088 * b, 0.012, 5, 14), dark, [0, half - 0.06, 0], [Math.PI / 2, 0, 0]);
  }
  return pb.build();
}

/** Заглушка стыка (видна после отделения). */
export function buildCapGeometry(r: number): THREE.BufferGeometry {
  const pb = new PartBuilder();
  pb.add(G.cyl(r, r, 0.012, 14), 0x7a2a22, [0, 0, 0]);
  pb.add(G.cyl(r * 0.55, r * 0.55, 0.016, 10), 0xd8c7b0, [0, 0, 0]);
  return pb.build();
}
