import * as THREE from 'three';
import { courtyardLook } from '../presentation';
import { G, PartBuilder, shade } from './geo';

export type ArenaId = 'yard' | 'foundry' | 'terrace';

export interface ArenaTheme {
  id: ArenaId;
  name: string;
  background: number;
  fog: [number, number, number];
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  sun: number;
  sunIntensity: number;
  sunDir: [number, number, number];
  floor: number;
  floorOuter: number;
  line: number;
  rim: number;
  /** Сила рабочего света над схваткой (0 — нет). */
  pool: number;
}

export const ARENA_THEMES: Record<ArenaId, ArenaTheme> = {
  yard: {
    id: 'yard', name: 'Учебный двор', ...courtyardLook ? {
      background: 0x9ca6a1, fog: [0x9ca6a1, 16, 42],
      hemiSky: 0xf2f9f3, hemiGround: 0x798778, hemiIntensity: 1.25, sun: 0xfaf0d7, sunIntensity: 2.4,
      sunDir: [-0.45, 1, 0.55], floor: 0xa79e84, floorOuter: 0x8c8672, line: 0xbeb397, rim: 0x514638, pool: 0,
    } : {
    background: 0xe9dfca, fog: [0xe9dfca, 16, 42],
    hemiSky: 0xfff6e8, hemiGround: 0xa89b84, hemiIntensity: 1.25, sun: 0xfff1d6, sunIntensity: 2.4,
    sunDir: [-0.45, 1, 0.55], floor: 0xd8c8a2, floorOuter: 0xc4b089, line: 0xf7f2e6, rim: 0x8a6a46, pool: 0,
    },
  },
  foundry: {
    id: 'foundry', name: 'Литейный зал', background: 0x1f1c1b, fog: [0x1f1c1b, 12, 30],
    hemiSky: 0xb4b9c0, hemiGround: 0x57504a, hemiIntensity: 1.3, sun: 0xffc48a, sunIntensity: 2.6,
    // высокое солнце — короткие тени не закрывают стопы; рабочий свет над схваткой
    sunDir: [0.5, 1.35, 0.35], floor: 0x6e7279, floorOuter: 0x3a3c40, line: 0x9aa0a8, rim: 0x6a4b36, pool: 52,
  },
  terrace: {
    id: 'terrace', name: 'Открытая терраса', background: 0xd6e6ee, fog: [0xe8eef0, 20, 60],
    hemiSky: 0xf2f7fb, hemiGround: 0x9a958c, hemiIntensity: 1.2, sun: 0xfff8ec, sunIntensity: 2.5,
    sunDir: [0.35, 1, 0.65], floor: 0xcfc6b6, floorOuter: 0xb8ae9c, line: 0xe9e3d6, rim: 0x9b9184, pool: 0,
  },
};

function noiseTexture(base: number, var_: number, size = 256, seed = 7, tiles = false): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const col = new THREE.Color(base);
  ctx.fillStyle = `#${col.getHexString()}`;
  ctx.fillRect(0, 0, size, size);
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < size * size * 0.06; i++) {
    const x = rnd() * size, y = rnd() * size;
    const k = 1 + (rnd() - 0.5) * var_;
    const cc = col.clone().multiplyScalar(k);
    ctx.fillStyle = `#${cc.getHexString()}`;
    const r = rnd() * 2.2 + 0.4;
    ctx.fillRect(x, y, r, r);
  }
  if (tiles) {
    ctx.strokeStyle = `#${col.clone().multiplyScalar(0.82).getHexString()}`;
    ctx.lineWidth = 2;
    for (let i = 0; i <= 4; i++) {
      ctx.beginPath(); ctx.moveTo(0, (i * size) / 4); ctx.lineTo(size, (i * size) / 4); ctx.stroke();
      ctx.beginPath(); ctx.moveTo((i * size) / 4, 0); ctx.lineTo((i * size) / 4, size); ctx.stroke();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Строит декорации арены. Декор за оградой не перекрывает участников. */
export function buildArena(id: ArenaId, radius: number): THREE.Group {
  const th = ARENA_THEMES[id];
  const g = new THREE.Group();
  g.name = 'arena';
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0.0 });

  // внешний пол
  const outerTex = noiseTexture(th.floorOuter, 0.18, 256, 3, id !== 'yard');
  outerTex.repeat.set(10, 10);
  const outer = new THREE.Mesh(
    new THREE.CircleGeometry(60, 48),
    new THREE.MeshStandardMaterial({ map: outerTex, roughness: 1, metalness: 0 }),
  );
  outer.rotation.x = -Math.PI / 2;
  outer.position.y = -0.005;
  outer.receiveShadow = true;
  g.add(outer);
  // площадка боя — светлее/темнее по тону
  const innerTex = noiseTexture(th.floor, 0.12, 256, 11, id === 'terrace');
  innerTex.repeat.set(id === 'terrace' ? 5 : 3, id === 'terrace' ? 5 : 3);
  const inner = new THREE.Mesh(
    new THREE.CircleGeometry(radius + 0.35, 64),
    new THREE.MeshStandardMaterial({ map: innerTex, roughness: id === 'foundry' ? 0.7 : 0.95, metalness: id === 'foundry' ? 0.15 : 0 }),
  );
  inner.rotation.x = -Math.PI / 2;
  inner.receiveShadow = true;
  g.add(inner);

  // разметка
  const lines = new PartBuilder();
  if (id === 'yard') {
    lines.add(G.torus(radius - 0.25, 0.035, 3, 96), th.line, [0, 0.004, 0], [Math.PI / 2, 0, 0], [1, 1, 0.05]);
    lines.add(G.torus(2.2, 0.03, 3, 64), th.line, [0, 0.004, 0], [Math.PI / 2, 0, 0], [1, 1, 0.05]);
    lines.add(G.torus(0.35, 0.03, 3, 32), th.line, [0, 0.004, 0], [Math.PI / 2, 0, 0], [1, 1, 0.05]);
    for (const z of [-2.6, 2.6]) lines.add(G.box(0.9, 0.004, 0.05, 0.001), th.line, [0, 0.004, z]);
  } else if (id === 'foundry') {
    lines.add(G.torus(radius - 0.2, 0.05, 3, 96), 0xc98f2e, [0, 0.004, 0], [Math.PI / 2, 0, 0], [1, 1, 0.05]);
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      lines.add(G.box(0.25, 0.004, 0.08, 0.001), 0x26272a, [Math.sin(a) * (radius - 0.2), 0.006, Math.cos(a) * (radius - 0.2)], [0, a + Math.PI / 4, 0]);
    }
  } else {
    lines.add(G.torus(radius - 0.2, 0.06, 3, 96), 0xb7a88f, [0, 0.004, 0], [Math.PI / 2, 0, 0], [1, 1, 0.05]);
    lines.add(G.torus(1.2, 0.04, 3, 64), 0xb7a88f, [0, 0.004, 0], [Math.PI / 2, 0, 0], [1, 1, 0.05]);
  }
  const lm = new THREE.Mesh(lines.build(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }));
  lm.receiveShadow = true;
  g.add(lm);

  // граница: низкий бортик / ограда
  const fence = new PartBuilder();
  const R = radius + 0.25;
  const n = 36;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const x = Math.sin(a) * R, z = Math.cos(a) * R;
    if (id === 'yard') {
      fence.add(G.box(0.12, 0.62, 0.12, 0.02), th.rim, [x, 0.31, z], [0, a, 0]);
      fence.add(G.box(((2 * Math.PI * R) / n) * 1.02, 0.07, 0.06, 0.01), shade(th.rim, 1.15), [Math.sin(a + Math.PI / n) * R, 0.48, Math.cos(a + Math.PI / n) * R], [0, a + Math.PI / n + Math.PI / 2, 0]);
      fence.add(G.box(((2 * Math.PI * R) / n) * 1.02, 0.07, 0.06, 0.01), shade(th.rim, 1.15), [Math.sin(a + Math.PI / n) * R, 0.22, Math.cos(a + Math.PI / n) * R], [0, a + Math.PI / n + Math.PI / 2, 0]);
    } else if (id === 'foundry') {
      fence.add(G.box(((2 * Math.PI * R) / n) * 1.04, 0.22, 0.3, 0.03), i % 2 ? 0x3c3a38 : 0x34322f, [x, 0.11, z], [0, a + Math.PI / 2, 0]);
    } else {
      fence.add(G.cyl(0.07, 0.09, 0.5, 8), 0xe2dccf, [x, 0.25, z]);
      fence.add(G.box(((2 * Math.PI * R) / n) * 1.02, 0.08, 0.18, 0.02), 0xd9d2c3, [Math.sin(a + Math.PI / n) * R, 0.54, Math.cos(a + Math.PI / n) * R], [0, a + Math.PI / n + Math.PI / 2, 0]);
    }
  }
  const fm = new THREE.Mesh(fence.build(), mat);
  const boundary = new THREE.Group();
  boundary.name = 'blood-boundary';
  fm.castShadow = true;
  fm.receiveShadow = true;
  g.add(boundary);
  boundary.add(fm);

  // декор за оградой
  const deco = new PartBuilder();
  const rnd = mulberry(id === 'yard' ? 5 : id === 'foundry' ? 9 : 13);
  if (id === 'yard') {
    const stone = courtyardLook ? 0x827d6a : 0xcdbb98;
    const wood = courtyardLook ? 0x514638 : 0x7a5532;
    const straw = courtyardLook ? 0xab9868 : 0xd9bf7a;
    // Каменная стена на заднем плане. Под ворота оставлены два пролёта.
    for (let i = 0; i < 26; i++) {
      const a = Math.PI + (i / 25 - 0.5) * 2.4;
      const rr = R + 4.8;
      const h = 1.6 + rnd() * 0.3;
      const tint = shade(stone, 0.9 + rnd() * 0.15);
      if (courtyardLook && (i === 12 || i === 13)) continue;
      deco.add(G.box(1.35, h, 0.6, 0.05), tint, [Math.sin(a) * rr, 0.8, Math.cos(a) * rr], [0, a, 0]);
    }
    if (courtyardLook) {
      const z = -(R + 3.9);
      for (const x of [-1.12, 1.12]) {
        deco.add(G.box(0.46, 2.7, 0.74, 0.028), 0x726856, [x, 1.35, z]);
        deco.add(G.box(0.57, 0.16, 0.79, 0.026), 0x968874, [x, 2.52, z]);
        deco.add(G.box(0.6, 0.15, 0.83, 0.028), 0x5d5547, [x, 0.075, z]);
      }
      deco.add(G.box(2.84, 0.32, 0.82, 0.025), 0x5f5647, [0, 2.82, z]);
      deco.add(G.box(2.94, 0.09, 0.91, 0.018), 0xb2a28a, [0, 3.015, z]);
      deco.add(G.box(1.81, 2.46, 0.17, 0.03), 0x4c4940, [0, 1.23, z - 0.22]);
      for (let i = -3; i <= 3; i++) {
        deco.add(G.box(0.032, 2.37, 0.05, 0.01), 0x635a49, [i * 0.22, 1.19, z - 0.11]);
      }
    }
    // Соломенные манекены.
    for (const [a, rr] of [[2.6, R + 1.6], [3.5, R + 2.0], [-2.3, R + 1.8]] as [number, number][]) {
      const x = Math.sin(a) * rr, z = Math.cos(a) * rr;
      deco.add(G.cyl(0.05, 0.05, 1.5, 6), wood, [x, 0.75, z]);
      deco.add(G.capsule(0.2, 0.45, 8), straw, [x, 1.2, z]);
      deco.add(G.sphere(0.14, 8, 6), straw, [x, 1.72, z]);
      deco.add(G.box(0.7, 0.08, 0.08, 0.02), wood, [x, 1.4, z], [0, a, 0]);
    }
    // ящики и бочки
    for (const [a, rr] of [[1.9, R + 1.3], [2.1, R + 1.5], [-1.7, R + 1.4], [-3.0, R + 2.4]] as [number, number][]) {
      deco.add(G.box(0.6, 0.55, 0.6, 0.04), courtyardLook ? 0x635749 : 0xa87b4c, [Math.sin(a) * rr, 0.275, Math.cos(a) * rr], [0, a * 1.3, 0]);
    }
    for (const [a, rr] of [[2.35, R + 1.2], [-2.0, R + 1.1]] as [number, number][]) {
      deco.add(G.cyl(0.28, 0.25, 0.8, 12), courtyardLook ? 0x5d5547 : 0x8a5a32, [Math.sin(a) * rr, 0.4, Math.cos(a) * rr]);
    }
    // деревья
    for (const [a, rr] of [[2.9, R + 6.5], [-2.9, R + 6.8], [2.2, R + 7.2], [-2.4, R + 7.5], [3.14, R + 8.5]] as [number, number][]) {
      const x = Math.sin(a) * rr, z = Math.cos(a) * rr;
      deco.add(G.cyl(0.14, 0.2, 1.6, 8), courtyardLook ? 0x51473b : 0x6b4a2e, [x, 0.8, z]);
      deco.add(G.sphere(1.0, 10, 8), shade(courtyardLook ? 0x606956 : 0x8aa05a, 0.9 + rnd() * 0.2), [x, 2.3, z], [0, 0, 0], [1, 0.85, 1]);
      deco.add(G.sphere(0.7, 10, 8), shade(courtyardLook ? 0x757b5e : 0x9bb065, 0.9 + rnd() * 0.2), [x + 0.4, 2.9, z], [0, 0, 0], [1, 0.9, 1]);
    }
  } else if (id === 'foundry') {
    // колонны и печи
    for (let i = 0; i < 10; i++) {
      const a = Math.PI + (i / 9 - 0.5) * 3.0;
      const rr = R + 3.2;
      deco.add(G.box(0.7, 6, 0.7, 0.05), 0x3a3735, [Math.sin(a) * rr, 3, Math.cos(a) * rr], [0, a, 0]);
      deco.add(G.box(0.9, 0.3, 0.9, 0.04), 0x2c2a28, [Math.sin(a) * rr, 0.15, Math.cos(a) * rr], [0, a, 0]);
    }
    for (const [a, rr] of [[2.5, R + 1.6], [-2.6, R + 1.8], [3.1, R + 2.2]] as [number, number][]) {
      const x = Math.sin(a) * rr, z = Math.cos(a) * rr;
      deco.add(G.box(0.7, 0.18, 0.3, 0.03), 0x2a2b2e, [x, 0.75, z], [0, a, 0]);
      deco.add(G.box(0.3, 0.6, 0.25, 0.03), 0x2a2b2e, [x, 0.33, z], [0, a, 0]);
    }
    // стена
    for (let i = 0; i < 18; i++) {
      const a = Math.PI + (i / 17 - 0.5) * 2.8;
      const rr = R + 6.5;
      deco.add(G.box(2.4, 7, 0.6, 0.05), shade(0x2e2a27, 0.9 + rnd() * 0.15), [Math.sin(a) * rr, 3.5, Math.cos(a) * rr], [0, a, 0]);
    }
  } else {
    // балюстрада у края террасы и далёкие горы
    for (let i = 0; i < 9; i++) {
      const a = Math.PI + (i / 8 - 0.5) * 2.6;
      const rr = R + 2.6;
      deco.add(G.cyl(0.32, 0.25, 0.6, 12), 0xc77b4a, [Math.sin(a) * rr, 0.3, Math.cos(a) * rr]);
      deco.add(G.sphere(0.38, 8, 6), shade(0x7f9a5a, 0.9 + rnd() * 0.2), [Math.sin(a) * rr, 0.78, Math.cos(a) * rr], [0, 0, 0], [1, 0.8, 1]);
    }
    for (let i = 0; i < 12; i++) {
      const a = Math.PI + (i / 11 - 0.5) * 2.0;
      const rr = 42 + rnd() * 10;
      deco.add(G.cone(6 + rnd() * 6, 5 + rnd() * 6, 7), shade(0xa9bccb, 0.95 + rnd() * 0.1), [Math.sin(a) * rr, 1.5, Math.cos(a) * rr]);
    }
  }
  const dm = new THREE.Mesh(deco.build(), mat);
  dm.castShadow = true;
  dm.receiveShadow = true;
  boundary.add(dm);

  if (id === 'foundry') {
    // светящиеся печи
    const glow = new THREE.MeshBasicMaterial({ color: 0xff8a3c });
    for (const a of [2.8, -2.8]) {
      const rr = R + 5.6;
      const m = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.9, 0.2), glow);
      m.position.set(Math.sin(a) * rr, 1.0, Math.cos(a) * rr);
      m.rotation.y = a;
      g.add(m);
    }
  }
  return g;
}

function mulberry(seed: number) {
  let s = seed >>> 0;
  return () => {
    s += 0x6d2b79f5;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
