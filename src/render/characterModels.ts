import * as THREE from 'three';
import { Sculpt } from './model/Sculpt';
import { portrait } from './model/Portrait';
import { jacket, waist, hips } from './model/Tailoring';
import { arm, forearm, thigh, shin, boot } from './model/Limbs';
import { fingers } from './model/Hands';
export { plate as buildArmorGeometry } from './model/Tailoring';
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

export function fabricAt(id: SegId, look: CharacterLook) {
  if (id === 'chest' || id === 'lumbar') return look.palette.jacket;
  if (id === 'pelvis' || /^thigh/.test(id)) return look.palette.pants;
  if (!look.bareArms && /^upperArm/.test(id)) return look.palette.jacket;
  if (!look.bareArms && /^foreArm/.test(id)) return look.palette.wraps;
  return undefined;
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

function makePart(id: SegId, sk: Skeleton, look: CharacterLook) {
  const { height: h, width: w, bulk: b } = sk.build,
    g = new Sculpt();
  if (id === 'head') return portrait(look);
  if (id === 'chest' || id === 'lumbar' || id === 'pelvis') {
    (id === 'chest' ? jacket : id === 'lumbar' ? waist : hips)(g, look);
    return g.build(w, h, b);
  }
  const s = id.endsWith('L') ? 1 : -1;
  switch (id.slice(0, -1)) {
    case 'hand':
      return fingers(s, look, 'free');
    case 'upperArm':
      arm(g, s, look);
      break;
    case 'foreArm':
      forearm(g, s, look);
      break;
    case 'thigh':
      thigh(g, s, look);
      break;
    case 'shin':
      shin(g, s, look);
      break;
    case 'foot':
      boot(g, s, look);
      return g.build(b, 1, h);
    default:
      throw Error(id);
  }
  return g.build(b, h, b);
}

// CPU templates never enter a scene. Each fighter gets writable, disposable attributes.
const templates = new Map<string, THREE.BufferGeometry>();
export function buildSegmentGeometry(id: SegId, sk: Skeleton, look: CharacterLook) {
  const key = JSON.stringify([id, sk.build, look.behavior, look.palette, id === 'pelvis' ? look.resilience : 0]);
  let source = templates.get(key);
  if (!source) {
    source = makePart(id, sk, look);
    if (templates.size >= 192) templates.delete(templates.keys().next().value!);
    templates.set(key, source);
  }
  return source.clone();
}

/** Заглушка стыка (видна после отделения). */
export function buildCapGeometry(r: number): THREE.BufferGeometry {
  // Неровный край, влажный обод, утопленные грани. Ось +Y смотрит из плоскости разделения.
  const n = 19,
    positions: number[] = [],
    colors: number[] = [];
  const rings = [
    [1.025, -0.15, 0x611523],
    [1.025, 0.026, 0x8e2430],
    [0.86, 0.105, 0xc8423b],
    [0.68, 0.036, 0x71121e],
    [0.38, 0.008, 0x9a1725],
    [0.23, 0.054, 0xd8896d],
    [0.13, 0.063, 0xd9b389],
    [0, 0.045, 0x68212a],
  ];
  function point(i: number, j: number) {
    i %= n;
    const a = (2 * Math.PI * i) / n;
    const [radius, y, tint] = rings[j];
    const wobble = Math.sin(5 * a + 31 * r) * 0.57 + Math.sin(8 * a + j) * 0.43;
    const rad = radius * (1 + (j < 2 ? 0.018 : 0.13) * wobble);
    const shift = j < 4 ? 0 : 0.062;
    positions.push(r * (Math.cos(a) * rad + shift), r * (y + (radius > 0 ? 0.033 * wobble : 0)), r * Math.sin(a) * rad);
    const color = new THREE.Color(tint).multiplyScalar(1 + 0.26 * wobble);
    colors.push(color.r, color.g, color.b);
  }
  for (let j = 0; j < rings.length - 1; j++)
    for (let i = 0; i < n; i++) {
      point(i, j);
      point(i, j + 1);
      point(i + 1, j);
      if (j < rings.length - 2) {
        point(i + 1, j);
        point(i, j + 1);
        point(i + 1, j + 1);
      }
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  g.computeVertexNormals();
  return g;
}
