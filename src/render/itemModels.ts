import * as THREE from 'three';
import { G, PartBuilder, shade } from './geo';
import { ItemProfile } from '../sim/items/profiles';

/** Клинок: ромбическое сечение (кромки по ±Z, плоскости по ±X), сужение к острию. */
function bladeGeometry(y0: number, y1: number, w0: number, w1: number, t: number, tipLen: number): THREE.BufferGeometry {
  const pts: number[] = [];
  const ring = (y: number, w: number, th: number) => [
    [0, y, w / 2],
    [th / 2, y, 0],
    [0, y, -w / 2],
    [-th / 2, y, 0],
  ];
  const yTipStart = y1 - tipLen;
  const r0 = ring(y0, w0, t);
  const r1 = ring(yTipStart, w1, t * 0.8);
  const tip = [0, y1, 0];
  const quad = (a: number[], b: number[], c: number[], d: number[]) => {
    pts.push(...a, ...b, ...c, ...a, ...c, ...d);
  };
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    quad(r0[i], r0[j], r1[j], r1[i]);
    pts.push(...r1[i], ...r1[j], ...tip);
  }
  // торец у гарды
  pts.push(...r0[0], ...r0[2], ...r0[1], ...r0[0], ...r0[3], ...r0[2]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  g.computeVertexNormals();
  return g;
}

export interface ItemMeshes {
  group: THREE.Group;
  bladeMats: THREE.Material[];
}

export function buildItemMesh(p: ItemProfile, quality: 'high' | 'low'): ItemMeshes {
  const group = new THREE.Group();
  const steel = new THREE.MeshStandardMaterial({ color: 0xe9eef3, metalness: 0.55, roughness: 0.32, emissive: 0x2a2f36, emissiveIntensity: 0.6 });
  const wood = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0.05 });
  const metal = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.6 });
  const bladeMats: THREE.Material[] = [steel];
  void quality;
  if (p.look === 'long' || p.look === 'short') {
    const long = p.look === 'long';
    const lengthScale = p.lengthScale ?? 1;
    const y1 = p.reach / lengthScale;
    group.scale.y = lengthScale;
    const blade = new THREE.Mesh(bladeGeometry(0.07, y1, long ? 0.085 : 0.09, long ? 0.062 : 0.07, 0.02, long ? 0.2 : 0.14), steel);
    blade.castShadow = true;
    group.add(blade);
    // дол
    const fuller = new PartBuilder();
    for (const sx of [1, -1]) fuller.add(G.box(0.004, (y1 - 0.4) * 0.8, 0.014, 0.001), 0x8f9aa6, [sx * 0.0075, 0.1 + (y1 - 0.4) * 0.4, 0]);
    group.add(new THREE.Mesh(fuller.build(), metal));
    const gripEnd = p.parts.find(part => part.role === 'haft')!.a.y / lengthScale;
    const hilt = new PartBuilder();
    hilt.add(G.box(0.034, 0.04, long ? 0.27 : 0.2, 0.012), 0xb08a3e, [0, 0.045, 0]);
    hilt.add(G.sphere(0.022, 8, 6), 0xb08a3e, [0, 0.045, long ? 0.135 : 0.1]);
    hilt.add(G.sphere(0.022, 8, 6), 0xb08a3e, [0, 0.045, long ? -0.135 : -0.1]);
    hilt.add(G.sphere(0.036, 10, 8), 0xb08a3e, [0, gripEnd - 0.012, 0]);
    group.add(new THREE.Mesh(hilt.build(), metal));
    const grip = new PartBuilder();
    grip.add(G.cyl(0.021, 0.023, 0.01 - gripEnd, 8), 0x4a2c1c, [0, (0.01 + gripEnd) / 2, 0]);
    for (let i = 0; -0.02 - i * 0.035 > gripEnd; i++) grip.add(G.torus(0.022, 0.004, 4, 10), 0x2c1a10, [0, -0.02 - i * 0.035, 0], [Math.PI / 2, 0, 0]);
    group.add(new THREE.Mesh(grip.build(), wood));
  } else if (p.look === 'hammer') {
    const haft = new PartBuilder();
    haft.add(G.cyl(0.022, 0.026, 1.45, 8), 0x7a5532, [0, 0.6, 0]);
    for (let i = 0; i < 3; i++) haft.add(G.torus(0.025, 0.006, 4, 10), 0x3a2414, [0, -0.06 + i * 0.05, 0], [Math.PI / 2, 0, 0]);
    group.add(new THREE.Mesh(haft.build(), wood));
    const head = new PartBuilder();
    const hy = p.reach - 0.1;
    head.add(G.box(0.17, 0.2, 0.32, 0.04), 0x8a929b, [0, hy, 0]);
    head.add(G.box(0.19, 0.06, 0.34, 0.015), 0x4b5158, [0, hy + 0.07, 0]);
    head.add(G.box(0.19, 0.06, 0.34, 0.015), 0x4b5158, [0, hy - 0.07, 0]);
    head.add(G.box(0.2, 0.22, 0.05, 0.015), shade(0x8a929b, 1.15), [0, hy, 0.17]);
    head.add(G.box(0.2, 0.22, 0.05, 0.015), shade(0x8a929b, 1.15), [0, hy, -0.17]);
    const hm = new THREE.Mesh(head.build(), metal);
    hm.castShadow = true;
    group.add(hm);
    bladeMats.push(metal);
  } else if (p.look === 'shield') {
    const r = p.shieldRadius ?? 0.34;
    const c = p.shieldCenter ?? new THREE.Vector3(0, 0, 0.06);
    // диск лицом вдоль +Z предмета
    const board = new PartBuilder();
    const R: [number, number, number] = [Math.PI / 2, 0, 0];
    board.add(G.cyl(r, r, 0.04, 22), 0xa0662e, [c.x, c.y, c.z], R);
    for (let i = -2; i <= 2; i++) board.add(G.box(0.006, r * 1.9 * Math.cos((i / 3) * 0.9), 0.042, 0.002), 0x7a4a20, [i * 0.12, c.y, c.z + 0.001]);
    board.add(G.cyl(r * 0.62, r * 0.62, 0.045, 22), 0xb5783a, [c.x, c.y, c.z + 0.001], R);
    const bm = new THREE.Mesh(board.build(), wood);
    bm.castShadow = true;
    group.add(bm);
    const rim = new PartBuilder();
    rim.add(G.torus(r, 0.022, 6, 28), 0x80878f, [c.x, c.y, c.z]);
    rim.add(new THREE.SphereGeometry(0.085, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), 0xb9c0c8, [c.x, c.y, c.z + 0.02], [Math.PI / 2, 0, 0]);
    group.add(new THREE.Mesh(rim.build(), metal));
  }
  for (const ch of group.children) {
    (ch as THREE.Mesh).castShadow = true;
  }
  return { group, bladeMats };
}

/** Неровный потёк вдоль обеих граней. Геометрия создаётся при первом контакте. */
export function wetBlade(group: THREE.Group, p: ItemProfile, amount: number, at?: THREE.Vector3) {
  const end = p.reach / (p.lengthScale ?? 1);
  let layer = group.getObjectByName('blade-stain') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> | undefined;
  if (!layer) {
    const pts: number[] = [];
    const long = p.look === 'long', taper = end - (long ? 0.2 : 0.14);
    for (const face of [-1, 1]) for (const side of [-1, 1]) {
      const row = (n: number) => {
        const u = n / 20;
        const y = 0.12 + (end - 0.12) * u;
        const k = THREE.MathUtils.clamp((end - y) / (end - taper), 0, 1);
        const w = ((long ? 0.0425 : 0.045) - 0.01 * u) * k;
        const fraction = Math.min(1, 0.04 + u * 0.74 + 0.18 * Math.sin(n * 1.7 + side) + (n % 4) * 0.07);
        return [[face * 0.001, y, side * w], [face * (0.0017 + 0.01 * fraction) * k, y, side * w * (1 - fraction)]];
      };
      for (let n = 0; n < 20; n++) {
        const [a, b] = row(n), [c, d] = row(n + 1);
        pts.push(...a, ...b, ...c, ...c, ...b, ...d);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    geo.computeVertexNormals();
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(pts.length / 3 * 4),4));
    layer = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, depthWrite: false, color: 0xffffff, side: THREE.DoubleSide,
      transparent: true, opacity: 0, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -1 }));
    layer.name = 'blade-stain';
    group.add(layer);
  }
  const y = THREE.MathUtils.clamp(at ? group.worldToLocal(at.clone()).y : end * 0.73, 0.14, end);
  const { position, color } = layer.geometry.attributes;
  for (let i = 0; i < position.count; i += 6) {
    const d = Math.abs(position.getY(i) - y);
    const wet = Math.max(0, 1 - d / (0.18 + amount * 0.34)) * (0.43 + 0.62 * Math.random());
    const alpha = Math.min(1, color.getW(i) + wet + (Math.random() < 0.1 ? 0.43 : 0));
    for (let j=i; j<i+6; j++) color.setXYZW(j, 0.134 + 0.29*wet, 0.004, 0.012, alpha);
  }
  color.needsUpdate = true;
  layer.visible = true;
  layer.material.opacity = Math.min(1, layer.material.opacity + amount);
  return end;
}
