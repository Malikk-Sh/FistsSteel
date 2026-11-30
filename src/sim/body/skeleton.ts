import { Vector3 } from 'three';

/** 16 сегментов тела (раздел 05). */
export type SegId =
  | 'pelvis' | 'lumbar' | 'chest' | 'head'
  | 'upperArmL' | 'foreArmL' | 'handL'
  | 'upperArmR' | 'foreArmR' | 'handR'
  | 'thighL' | 'shinL' | 'footL'
  | 'thighR' | 'shinR' | 'footR';

export type Side = 'L' | 'R' | 'C';
export type LimbSide = 'L' | 'R';

export const SEG_IDS: SegId[] = [
  'pelvis', 'lumbar', 'chest', 'head',
  'upperArmL', 'foreArmL', 'handL',
  'upperArmR', 'foreArmR', 'handR',
  'thighL', 'shinL', 'footL',
  'thighR', 'shinR', 'footR',
];

export const SEG_NAMES_RU: Record<SegId, string> = {
  pelvis: 'таз', lumbar: 'поясница', chest: 'грудь', head: 'голова',
  upperArmL: 'левое плечо', foreArmL: 'левое предплечье', handL: 'левая кисть',
  upperArmR: 'правое плечо', foreArmR: 'правое предплечье', handR: 'правая кисть',
  thighL: 'левое бедро', shinL: 'левая голень', footL: 'левая стопа',
  thighR: 'правое бедро', shinR: 'правая голень', footR: 'правая стопа',
};

/** Центральная группа: попадания списывают устойчивость корпуса. */
export const CORE_SEGS: SegId[] = ['pelvis', 'lumbar', 'chest', 'head'];
export const ARM_CHAIN: Record<LimbSide, [SegId, SegId, SegId]> = {
  L: ['upperArmL', 'foreArmL', 'handL'],
  R: ['upperArmR', 'foreArmR', 'handR'],
};
export const LEG_CHAIN: Record<LimbSide, [SegId, SegId, SegId]> = {
  L: ['thighL', 'shinL', 'footL'],
  R: ['thighR', 'shinR', 'footR'],
};

export function isCore(id: SegId): boolean {
  return id === 'pelvis' || id === 'lumbar' || id === 'chest' || id === 'head';
}
export function limbOf(id: SegId): { kind: 'arm' | 'leg'; side: LimbSide } | null {
  for (const s of ['L', 'R'] as LimbSide[]) {
    if (ARM_CHAIN[s].includes(id)) return { kind: 'arm', side: s };
    if (LEG_CHAIN[s].includes(id)) return { kind: 'leg', side: s };
  }
  return null;
}
export function otherSide(s: LimbSide): LimbSide {
  return s === 'L' ? 'R' : 'L';
}
/** Знак стороны: левая сторона бойца лежит на +X при взгляде на +Z. */
export function sideSign(s: LimbSide): number {
  return s === 'L' ? 1 : -1;
}

export type ShapeDef =
  | { kind: 'capsule'; a: Vector3; b: Vector3; r: number }
  | { kind: 'box'; c: Vector3; h: Vector3; round: number }
  | { kind: 'ball'; c: Vector3; r: number };

export interface SegDef {
  id: SegId;
  parent: SegId | null;
  side: Side;
  /** Позиция стыка с родителем в позе привязки (мир персонажа: ось +Z — вперёд, начало у земли). */
  joint: Vector3;
  /** Центр тела в позе привязки. */
  center: Vector3;
  shape: ShapeDef;
  /** Капсула для расчёта попаданий (локальные координаты тела). */
  hitA: Vector3;
  hitB: Vector3;
  hitR: number;
  mass: number;
  jointType: 'ball' | 'hinge';
  hingeLimits?: [number, number];
  strength: number;
  freq: number;
  /** Длина кости от стыка до дочернего стыка (для конечностей). */
  boneLen: number;
}

export interface BuildParams {
  height: number;
  width: number;
  bulk: number;
  strength: number;
}

export const BUILD_HERO: BuildParams = { height: 1, width: 1, bulk: 1, strength: 1 };

export interface Skeleton {
  build: BuildParams;
  defs: Record<SegId, SegDef>;
  children: Record<SegId, SegId[]>;
  totalMass: number;
  hipY: number;
  standPelvisY: number;
  legLen: number;
  armLen: number;
  upperArmLen: number;
  foreArmLen: number;
  thighLen: number;
  shinLen: number;
  shoulderY: number;
  shoulderX: number;
  hipX: number;
  ankleY: number;
  /** Смещение центра кисти от запястья вниз по кости. */
  handOffset: number;
  height: number;
}

export function buildSkeleton(bp: BuildParams): Skeleton {
  const s = bp.height;
  const w = bp.width;
  const b = bp.bulk;
  const ms = b * b * s;
  const st = bp.strength;

  const ankleY = 0.085 * s;
  const kneeY = 0.5 * s;
  const hipY = 0.92 * s;
  const hipX = 0.095 * w;
  const lumbarJ = 1.06 * s;
  const chestJ = 1.17 * s;
  const neckJ = 1.5 * s;
  const shoulderY = 1.435 * s;
  const shoulderX = 0.205 * w;
  const elbowY = 1.15 * s;
  const wristY = 0.885 * s;
  const handOffset = 0.055 * s;

  const defs = {} as Record<SegId, SegDef>;
  const add = (d: Omit<SegDef, 'boneLen'> & { boneLen?: number }) => {
    defs[d.id] = { boneLen: 0, ...d } as SegDef;
  };
  const v = (x: number, y: number, z: number) => new Vector3(x, y, z);

  // Таз — горизонтальная капсула.
  {
    const c = v(0, 0.98 * s, 0);
    add({
      id: 'pelvis', parent: null, side: 'C', joint: c.clone(), center: c,
      shape: { kind: 'capsule', a: v(-0.075 * w, 0, 0), b: v(0.075 * w, 0, 0), r: 0.105 * b },
      hitA: v(-0.075 * w, 0, 0), hitB: v(0.075 * w, 0, 0), hitR: 0.105 * b,
      mass: 11 * ms, jointType: 'ball', strength: 0, freq: 0,
    });
  }
  {
    const c = v(0, 1.115 * s, 0);
    add({
      id: 'lumbar', parent: 'pelvis', side: 'C', joint: v(0, lumbarJ, 0), center: c,
      shape: { kind: 'capsule', a: v(-0.04 * w, 0, 0), b: v(0.04 * w, 0, 0), r: 0.1 * b },
      hitA: v(-0.05 * w, 0, 0), hitB: v(0.05 * w, 0, 0), hitR: 0.1 * b,
      mass: 7 * ms, jointType: 'ball', strength: 700 * st, freq: 16,
    });
  }
  {
    const c = v(0, 1.335 * s, 0);
    add({
      id: 'chest', parent: 'lumbar', side: 'C', joint: v(0, chestJ, 0), center: c,
      shape: { kind: 'box', c: v(0, 0, 0), h: v(0.15 * w, 0.13 * s, 0.075 * b), round: 0.035 },
      hitA: v(-0.085 * w, 0, 0), hitB: v(0.085 * w, 0, 0), hitR: 0.16 * b,
      mass: 17 * ms, jointType: 'ball', strength: 700 * st, freq: 16,
    });
  }
  {
    const c = v(0, 1.635 * s, 0.01);
    add({
      id: 'head', parent: 'chest', side: 'C', joint: v(0, neckJ, 0), center: c,
      shape: { kind: 'ball', c: v(0, 0, 0), r: 0.115 },
      hitA: v(0, -0.02, 0), hitB: v(0, 0.02, 0), hitR: 0.115,
      mass: 5 * ms, jointType: 'ball', strength: 90 * st, freq: 14,
    });
  }
  for (const side of ['L', 'R'] as LimbSide[]) {
    const sx = sideSign(side);
    const ua = ARM_CHAIN[side][0], fa = ARM_CHAIN[side][1], hd = ARM_CHAIN[side][2];
    const sh = v(sx * shoulderX, shoulderY, 0);
    const el = v(sx * shoulderX, elbowY, 0);
    const wr = v(sx * shoulderX, wristY, 0);
    {
      const c = sh.clone().add(el).multiplyScalar(0.5);
      const half = (shoulderY - elbowY) / 2;
      add({
        id: ua, parent: 'chest', side, joint: sh.clone(), center: c,
        shape: { kind: 'capsule', a: v(0, half, 0), b: v(0, -half, 0), r: 0.058 * b },
        hitA: v(0, half, 0), hitB: v(0, -half, 0), hitR: 0.06 * b,
        mass: 2.3 * ms, jointType: 'ball', strength: 260 * st, freq: 20, boneLen: shoulderY - elbowY,
      });
    }
    {
      const c = el.clone().add(wr).multiplyScalar(0.5);
      const half = (elbowY - wristY) / 2;
      add({
        id: fa, parent: ua, side, joint: el.clone(), center: c,
        shape: { kind: 'capsule', a: v(0, half, 0), b: v(0, -half, 0), r: 0.05 * b },
        hitA: v(0, half, 0), hitB: v(0, -half, 0), hitR: 0.052 * b,
        mass: 1.5 * ms, jointType: 'hinge', hingeLimits: [-2.6, 0.05], strength: 170 * st, freq: 22,
        boneLen: elbowY - wristY,
      });
    }
    {
      const c = v(sx * shoulderX, wristY - handOffset, 0);
      add({
        id: hd, parent: fa, side, joint: wr.clone(), center: c,
        shape: { kind: 'ball', c: v(0, 0, 0), r: 0.05 * b },
        hitA: v(0, 0.01, 0), hitB: v(0, -0.01, 0), hitR: 0.055 * b,
        mass: 0.55 * ms, jointType: 'ball', strength: 120 * st, freq: 24, boneLen: handOffset,
      });
    }
    const th = LEG_CHAIN[side][0], sn = LEG_CHAIN[side][1], ft = LEG_CHAIN[side][2];
    const hp = v(sx * hipX, hipY, 0);
    const kn = v(sx * hipX, kneeY, 0);
    const an = v(sx * hipX, ankleY, 0);
    {
      const c = hp.clone().add(kn).multiplyScalar(0.5);
      const half = (hipY - kneeY) / 2;
      add({
        id: th, parent: 'pelvis', side, joint: hp.clone(), center: c,
        shape: { kind: 'capsule', a: v(0, half, 0), b: v(0, -half, 0), r: 0.075 * b },
        hitA: v(0, half, 0), hitB: v(0, -half, 0), hitR: 0.078 * b,
        mass: 8 * ms, jointType: 'ball', strength: 520 * st, freq: 20, boneLen: hipY - kneeY,
      });
    }
    {
      const c = kn.clone().add(an).multiplyScalar(0.5);
      const half = (kneeY - ankleY) / 2;
      add({
        id: sn, parent: th, side, joint: kn.clone(), center: c,
        shape: { kind: 'capsule', a: v(0, half, 0), b: v(0, -half, 0), r: 0.06 * b },
        hitA: v(0, half, 0), hitB: v(0, -half, 0), hitR: 0.062 * b,
        mass: 3.8 * ms, jointType: 'hinge', hingeLimits: [-0.05, 2.5], strength: 380 * st, freq: 22,
        boneLen: kneeY - ankleY,
      });
    }
    {
      const c = v(sx * hipX, 0.044, 0.055 * s);
      add({
        id: ft, parent: sn, side, joint: an.clone(), center: c,
        shape: { kind: 'box', c: v(0, 0, 0), h: v(0.048 * b, 0.04, 0.11 * s), round: 0.006 },
        hitA: v(0, 0, -0.07 * s), hitB: v(0, 0, 0.07 * s), hitR: 0.05,
        mass: 1.1 * ms, jointType: 'ball', strength: 150 * st, freq: 22, boneLen: 0.1,
      });
    }
  }

  const children = {} as Record<SegId, SegId[]>;
  for (const id of SEG_IDS) children[id] = [];
  for (const id of SEG_IDS) {
    const p = defs[id].parent;
    if (p) children[p].push(id);
  }
  let totalMass = 0;
  for (const id of SEG_IDS) totalMass += defs[id].mass;

  return {
    build: bp,
    defs,
    children,
    totalMass,
    hipY,
    standPelvisY: 0.98 * s - 0.035 * s,
    legLen: hipY - ankleY,
    thighLen: hipY - kneeY,
    shinLen: kneeY - ankleY,
    armLen: shoulderY - wristY,
    upperArmLen: shoulderY - elbowY,
    foreArmLen: elbowY - wristY,
    shoulderY,
    shoulderX,
    hipX,
    ankleY,
    handOffset,
    height: 1.8 * s,
  };
}

/** Все потомки сегмента включительно. */
export function subtreeOf(sk: Skeleton, id: SegId, out: SegId[] = []): SegId[] {
  out.push(id);
  for (const c of sk.children[id]) subtreeOf(sk, c, out);
  return out;
}

/** Разбор идентификатора вида "upperArm.right" из JSON. */
export function parseSegId(s: string): SegId | null {
  const m = /^([a-zA-Z]+)(?:\.(left|right|L|R))?$/.exec(s.trim());
  if (!m) return null;
  const base = m[1];
  const side = m[2] ? (m[2] === 'left' || m[2] === 'L' ? 'L' : 'R') : '';
  const id = (base + side) as SegId;
  return (SEG_IDS as string[]).includes(id) ? id : null;
}
