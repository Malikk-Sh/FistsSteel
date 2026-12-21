import { Quaternion, Vector3 } from 'three';
import type { Simulation } from '../Simulation';
import type { Fighter } from '../fighter/Fighter';
import { ARM_CHAIN, LEG_CHAIN, LimbSide, SEG_IDS, SEG_NAMES_RU, SegId, isCore, limbOf } from '../body/skeleton';
import type { Item } from '../items/Item';
import { ARMOR_PROFILES } from '../items/profiles';
import { clamp, segSegClosest } from '../math';
import { fighterGroups } from '../constants';
import { BodyCache } from '../physics';

/** Поверхность, наносящая удар в этом тике. */
interface Surface {
  kind: 'weapon' | 'fist' | 'kick';
  owner: Fighter;
  item: Item | null;
  cache: BodyCache;
  a: Vector3;
  b: Vector3;
  r: number;
  arcKey: string;
  hitKeys: Set<string>;
  damage: 'cut' | 'blunt';
  refSpeed: number;
  torsoDose: number;
  load: number;
  knock: number;
  limbSide?: LimbSide;
  segId?: SegId;
  /** Пассивная поверхность (оружие вне активной дуги): только встречи предметов, без урона телу. */
  passive: boolean;
  /** Намеренный слабый проход кромкой (палец ведёт клинок вне сильной дуги): не глубже поверхностного следа. */
  weak?: boolean;
  /** Для слабого прохода: пассивная поверхность того же предмета в этом тике (упор в щит или клинок — общий). */
  base?: Surface;
}

/** Цель: сегмент тела или защитный предмет. */
interface Target {
  kind: 'seg' | 'blade' | 'shield';
  owner: Fighter;
  cache: BodyCache;
  a: Vector3;
  b: Vector3;
  r: number;
  seg?: SegId;
  item?: Item;
  /** Для щита: центр и нормаль локально. */
  normal?: Vector3;
}

interface Candidate {
  s: Surface;
  t: Target;
  toi: number;
  point: Vector3;
  /** От рабочей поверхности к оси цели. */
  normal: Vector3;
  /** Доля по оси рабочей поверхности (от основания к острию) в точке встречи. */
  sParam: number;
  /** Доля по оси капсулы цели (hitA → hitB) в точке встречи. */
  tParam: number;
  /** Поворот тела цели в момент встречи (для локальных координат следа). */
  tRot: Quaternion;
  /** Ось рабочей поверхности в мире в момент встречи. */
  sAxis: Vector3;
}

interface LimbArc {
  id: number;
  kind: 'fist' | 'kick';
  side: LimbSide;
  hitKeys: Set<string>;
}

/** Окно, в котором выпадение оружия засчитывается тому, кто перед этим ослабил хват активным действием, с. */
const GRIP_CREDIT_S = 1.5;

const _pa0 = new Vector3();
const _pb0 = new Vector3();
const _pa1 = new Vector3();
const _pb1 = new Vector3();
const _c1 = new Vector3();
const _c2 = new Vector3();
const _q = new Quaternion();
const _p = new Vector3();
const _v1 = new Vector3();
const _v2 = new Vector3();
const _n = new Vector3();

/** Мировые концы капсулы в момент s ∈ [0,1] шага (интерполяция позы тела). */
function capsuleAt(c: BodyCache, a: Vector3, b: Vector3, s: number, outA: Vector3, outB: Vector3): void {
  _p.copy(c.stepPos).lerp(c.pos, s);
  _q.copy(c.stepRot).slerp(c.rot, s);
  outA.copy(a).applyQuaternion(_q).add(_p);
  outB.copy(b).applyQuaternion(_q).add(_p);
}

/** Доля проекции точки на отрезок [a, b]. */
function paramOn(a: Vector3, b: Vector3, p: Vector3): number {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const l2 = dx * dx + dy * dy + dz * dz;
  if (l2 < 1e-12) return 0.5;
  return clamp(((p.x - a.x) * dx + (p.y - a.y) * dy + (p.z - a.z) * dz) / l2, 0, 1);
}

/** Верхняя граница шага для оценки поворота цели внутри шага. */
const DT_MAX = 1 / 30;

/** Расстояние от отрезка до диска (центр c, нормаль n, радиус R). */
function segDiskDistance(p0: Vector3, p1: Vector3, c: Vector3, n: Vector3, R: number, outPoint: Vector3): number {
  const d0 = _v1.subVectors(p0, c).dot(n);
  const d1 = _v2.subVectors(p1, c).dot(n);
  let best = Infinity;
  if ((d0 <= 0 && d1 >= 0) || (d0 >= 0 && d1 <= 0)) {
    const t = Math.abs(d0 - d1) < 1e-9 ? 0 : d0 / (d0 - d1);
    const x = _c1.lerpVectors(p0, p1, t);
    const radial = _c2.subVectors(x, c);
    const rl = radial.length();
    if (rl <= R) {
      outPoint.copy(x);
      return 0;
    }
    best = rl - R;
    outPoint.copy(c).addScaledVector(radial, R / rl);
  }
  // концы отрезка
  for (const p of [p0, p1]) {
    const dn = _v1.subVectors(p, c).dot(n);
    const proj = _v2.copy(p).addScaledVector(n, -dn);
    const radial = proj.sub(c);
    const rl = radial.length();
    let dist: number;
    if (rl <= R) dist = Math.abs(dn);
    else dist = Math.hypot(rl - R, dn);
    if (dist < best) {
      best = dist;
      outPoint.copy(p);
    }
  }
  return best;
}

let arcSeq = 1;

/**
 * Пороги трёх результатов контакта клинка (доли эталонной скорости кромки) и зоны разделения.
 * Слабое подтверждённое движение кромки — поверхностный след; сильный контакт — глубокий проруб;
 * сильный чистый проход поперёк поддерживаемого сечения конечности — отделение там же.
 */
export const CUT_RULES = {
  markMin: 0.18,
  deepMin: 0.5,
  severMin: 0.7,
  crownMin: 1.0,
  neckMin: 0.95,
  crownY: 0.036,
  neckY: -0.058,
  waistMin: 1.15,
  waistPlane: 0.91,
  waistRise: 0.27,
  waistSpan: 0.11,
  /** |cos| угла между нормалью плоскости реза и осью конечности — не меньше этого для прохода поперёк. */
  severAcross: 0.5,
  /** Ход кромки внутрь сечения (косинус с направлением к оси конечности) — не меньше этого. */
  severInto: 0.3,
  /** У стыка (ближе этой доли длины) разрез идёт по самому стыку; дальше — по сечению внутри звена. */
  zoneNear: 0.22,
  zoneFar: 0.78,
  /** Разрез внутри длинного звена (плечо, предплечье, бедро, голень) по месту прохода клинка. */
  midCut: true,
  /** Бюджет следов на бойца. */
  marksPerFighter: 20,
  /**
   * Намеренный слабый проход (палец ведёт клинок вне сильной дуги): след при ходе кромки по поверхности от weakMin
   * (доля эталона; медленная проводка 55 px за 0,9 с — около 0,15), из них собственный ход оружия — не меньше
   * weakOwn, и чистом входе — зона свободна от этого клинка weakClear, с.
   */
  weakMin: 0.1,
  weakOwn: 0.07,
  weakClear: 0.25,
};

export type CutKind = 'mark' | 'deep' | 'sever';

/** Отложенное решение по встрече с телом: в пределах тика на зону остаётся самое весомое. */
interface BodyDecision {
  c: Candidate;
  key: string;
  f: Fighter;
  seg: SegId;
  /** Интенсивность с учётом силы бойца (до брони). */
  I: number;
  dmg: 'cut' | 'blunt';
  cut: CutKind | null;
  severSeg: SegId | null;
  /** Разрез внутри звена: доля по оси от ближнего стыка (null — по стыку). */
  severMid: number | null;
  armored: boolean;
  mat: number;
  load: number;
  vrel: Vector3;
  /** Ход кромки относительно поверхности (поперёк оси клинка), мир. */
  pass: Vector3;
  score: number;
}

/** Зона одной встречи: конечность целиком или корпус с головой. */
function zoneOf(seg: SegId): string {
  const l = limbOf(seg);
  return l ? `${l.kind}${l.side}` : 'core';
}

const CUT_RANK: Record<CutKind, number> = { mark: 1, deep: 2, sever: 3 };

/** Геометрия и скорость одного контакта кромки с телом (мировые векторы в момент встречи). */
export interface EdgeContact {
  seg?: SegId;
  activeSword?: boolean;
  /** Высота контакта относительно центра головы в локальных координатах. */
  headY?: number;
  /** Скорость кромки относительно поверхности, доля эталона оружия (с учётом силы бойца). */
  I: number;
  /** Звено принадлежит руке или ноге. У поясницы своё правило. */
  limb: boolean;
  /** Индекс звена в цепочке конечности: 0 — плечо/бедро, 1 — предплечье/голень, 2 — кисть/стопа. */
  idx: number;
  /** Дочернее звено ещё на месте (иначе у дальнего стыка резать нечего). */
  childAttached: boolean;
  armored: boolean;
  invulnerable: boolean;
  /** Ось рабочей части клинка, ход кромки (поперёк оси клинка), направление от клинка к оси звена. */
  bladeAxis: Vector3;
  pass: Vector3;
  normalIn: Vector3;
  /** Ось сечения: для кисти и стопы — ось предплечья / голени. */
  limbAxis: Vector3;
  /** Звено уже укорочено разрезом (культя). */
  stump?: boolean;
  /** Доля по клинку (от основания к острию), длина рабочей части, радиус звена, доля по оси звена. */
  sParam: number;
  bladeLen: number;
  limbR: number;
  tParam: number;
}

/**
 * Три результата контакта кромки (чистая функция правил):
 * слабый подтверждённый ход — поверхностный след; сильный контакт — глубокий проруб;
 * сильный чистый проход поперёк сечения конечности в поддерживаемой зоне у стыка — отделение.
 * `why` объясняет, почему сильный контакт остался прорубом.
 */
export function classifyEdgeContact(e: EdgeContact): { cut: CutKind; sever: 'self' | 'child' | 'mid' | null; why: string } {
  const R = CUT_RULES;
  const deep = (why: string) => ({ cut: 'deep' as CutKind, sever: null, why });
  if (e.I < R.deepMin) return { cut: 'mark', sever: null, why: '' };
  if (!e.limb) {
    if (e.seg === 'head' && e.headY !== undefined && e.activeSword && !e.invulnerable && !e.armored) {
      if ((e.headY >= R.crownY && e.I >= R.crownMin) || (e.headY <= R.neckY && e.I >= R.neckMin)) {
        return { cut: 'sever', sever: 'self', why: '' };
      }
      return deep('head');
    }
    if (e.seg !== 'lumbar' || !e.activeSword || e.invulnerable || e.armored) return deep('');
    if (e.I < R.waistMin) return deep('waist-speed');
    const plane = _n.crossVectors(e.bladeAxis, e.pass).normalize();
    if (Math.abs(plane.y) < R.waistPlane || Math.abs(e.pass.y) > R.waistRise) return deep('waist-plane');
    if (Math.min(e.sParam, 1 - e.sParam) * e.bladeLen < R.waistSpan ||
        e.pass.dot(e.normalIn) < 0.2) return deep('waist-edge');
    return { cut: 'sever', sever: 'self', why: '' };
  }
  if (e.I < R.severMin) return deep('speed');
  if (e.armored) return deep('armor');
  if (e.invulnerable) return deep('');
  // плоскость реза (ось клинка × ход кромки) должна пересекать конечность поперёк
  const planeN = _n.crossVectors(e.bladeAxis, e.pass);
  if (planeN.lengthSq() < 1e-6) return deep('thrust');
  planeN.normalize();
  const axis = _v2.copy(e.limbAxis);
  if (axis.lengthSq() < 1e-9) return deep('axis');
  axis.normalize();
  const across = Math.abs(planeN.dot(axis));
  if (across < R.severAcross) return deep(`along ${across.toFixed(2)}`);
  // кромка идёт внутрь сечения, а не скользит по поверхности
  const into = e.pass.dot(e.normalIn);
  if (into < R.severInto) return deep(`graze ${into.toFixed(2)}`);
  // клинок перекрывает сечение: встреча не самым острием и не у основания рабочей части
  if ((1 - e.sParam) * e.bladeLen < e.limbR * 0.8 || e.sParam * e.bladeLen < e.limbR * 0.5) return deep(`cover ${e.sParam.toFixed(2)}`);
  // поддерживаемые зоны: у собственного стыка, у стыка с дочерним звеном, иначе — сечение внутри звена
  // (если за ним ещё есть дочерняя ветвь; культю по середине повторно не режем)
  if (e.idx === 2 || e.tParam <= R.zoneNear) return { cut: 'sever', sever: 'self', why: '' };
  if (e.tParam >= R.zoneFar && e.childAttached) return { cut: 'sever', sever: 'child', why: '' };
  if (R.midCut && e.childAttached && !e.stump) return { cut: 'sever', sever: 'mid', why: '' };
  return deep(`zone ${e.tParam.toFixed(2)}`);
}

// Один подтверждённый контакт без накопления очков урона.
export const KNOCKDOWN = { head: 0.85, body: 1.0 } as const;

/** Сбор контактов после шага физики, упорядочивание по времени встречи и последствия. */
export class Combat {
  readonly sim: Simulation;
  private limbArcs = new Map<number, LimbArc>();
  private readonly passiveKeys = new Set<string>();
  /** Слабые проходы: ключи «ход:боец:зона» с временем результата и поверхности ходов (на предмет — текущий ход). */
  private readonly weakKeys = new Set<string>();
  private readonly weakSurfaces = new Map<number, Surface>();
  /** Отладка слабого реза: почему пересечение кромки с телом вне сильной дуги не дало следа. */
  weakDebug: ((why: string, info: { I: number; own: number; seg: SegId }) => void) | null = null;
  /** Решения по встречам с телом за тик: на одну встречу с зоной — один, самый весомый результат. */
  private readonly decisions = new Map<string, BodyDecision>();
  /** Касания поверхность↔зона тела: номер последнего тика с контактом (выход из контакта — условие новой дуги). */
  private readonly touch = new Map<string, number>();
  private readonly touchNow = new Set<string>();
  /** Дуги, остановленные щитом: ключ «дуга:защитник» → щит и время встречи. */
  private readonly shieldBlocks = new Map<string, { item: Item; t: number }>();
  private tickNo = 0;
  private lastDt = 1 / 60;
  private severQueue: { crown?: { normal: Vector3; height: number }; f: Fighter; seg: SegId; pos: Vector3; dir: Vector3; by: number; I: number; plane: Vector3; mid?: number | null }[] = [];
  private releaseQueue: { f: Fighter; hand: LimbSide; pos: Vector3; dir: Vector3; by: number }[] = [];
  /**
   * Кто последним ослабил хват руки активным действием: «боец+рука» → автор и время. Если меч выпал вскоре после
   * этого (например, соперник сам ударил в неподвижный клинок), выбивание засчитывается ослабившему хват.
   */
  private readonly gripCredit = new Map<string, { by: number; t: number }>();
  /** Защита от повторного звука для одной пары предметов. */
  private clashCooldown = new Map<string, number>();
  /** Журнал последствий (для экранов исхода и тестов). */
  readonly log: string[] = [];
  hitstopRequest = 0;
  /** Счётчики для стендовых проверок. */
  stats = { parries: 0, clashes: 0, hits: 0, severs: 0, bluntHits: 0, shieldBlocks: 0, disarms: 0, marks: 0, deepCuts: 0 };

  constructor(sim: Simulation) {
    this.sim = sim;
  }

  /** Only called between arena waves, after all contacts have resolved. */
  clearWave() {
    this.weakSurfaces.clear();
    this.limbArcs.clear();
    this.decisions.clear();
    this.shieldBlocks.clear();
    this.gripCredit.clear();
    this.clashCooldown.clear();
    this.touch.clear();
    this.touchNow.clear();
    this.weakKeys.clear();
    this.passiveKeys.clear();
  }

  /** Подтверждённая дуга: новый идентификатор, сброс начислений и отслеживания пика скорости. */
  newWeaponArc(f: Fighter): void {
    const h = f.caps.weaponHand;
    if (!h) return;
    const it = f.hands[h];
    if (!it) return;
    it.arcId = arcSeq++;
    it.hitKeys.clear();
    it.activeArc = true;
    it.arcPeakDone = false;
    // отрицательное значение: ждём, пока скорость замаха спадёт
    it.arcPeakSpeed = -Math.max(it.tipSpeed, 0.01);
  }

  newLimbArc(f: Fighter, kind: 'fist' | 'kick', side: LimbSide): void {
    this.limbArcs.set(f.id, { id: arcSeq++, kind, side, hitKeys: new Set() });
  }

  private record(msg: string): void {
    this.log.push(`${this.sim.time.toFixed(2)} ${msg}`);
    if (this.log.length > 200) this.log.shift();
  }

  /**
   * Скорости предметов; свист — в районе максимальной скорости подтверждённой дуги;
   * звон выпавшего предмета — при первом значимом контакте с полом.
   * Новая дуга от скачка скорости не начинается: дуги рождаются только командами.
   */
  private updateArcs(dt: number): void {
    for (const it of this.sim.items) {
      if (it.removed) continue;
      const sp = it.prevTip.distanceTo(it.tip) / dt;
      it.tipSpeed = sp;
      if (it.held) {
        if (!it.activeArc || it.arcPeakDone) continue;
        const heavy = it.profile.kind === 'hammer';
        const thr = heavy ? 4 : 9;
        // инерция замаха гасится, затем отслеживается пик рабочей дуги
        if (it.arcPeakSpeed < 0) {
          if (sp < -it.arcPeakSpeed * 0.75 || sp < 3) it.arcPeakSpeed = 0;
          continue;
        }
        if (sp >= it.arcPeakSpeed) it.arcPeakSpeed = sp;
        else if (it.arcPeakSpeed > thr && sp < it.arcPeakSpeed * 0.92) {
          it.arcPeakDone = true;
          const owner = it.holder!.fighterId;
          this.sim.events.push({ type: 'swing', fighter: owner, item: it.id, heavy, pos: it.tip.clone(), speed: it.arcPeakSpeed });
        }
        continue;
      }
      if (it.awaitFloor) {
        const low = Math.min(it.cache.pos.y, it.tip.y);
        const vy = it.cache.lin.y;
        if (low < 0.1 && (vy < -0.9 || sp > 2.5)) {
          it.awaitFloor = false;
          const p = it.cache.pos.y < it.tip.y ? it.cache.pos.clone() : it.tip.clone();
          p.y = 0.02;
          this.sim.events.push({ type: 'itemFloor', item: it.id, kind: it.profile.kind, pos: p, intensity: clamp(Math.max(-vy, sp * 0.4) / 4, 0.2, 1.2) });
        } else if (this.sim.time - it.droppedAt > 3) it.awaitFloor = false;
      }
    }
  }

  private collectSurfaces(): Surface[] {
    const out: Surface[] = [];
    for (const f of this.sim.fighters) {
      if (f.status !== 'active') continue;
      for (const s of ['L', 'R'] as LimbSide[]) {
        const it = f.hands[s];
        if (!it || it.profile.category !== 'weapon') continue;
        const p = it.profile;
        // урон телу — только в активной фазе подтверждённой дуги; вне её клинок лишь встречает предметы
        const active = f.arms.weaponActive(it) && it.arcId > 0;
        out.push({
          kind: 'weapon', owner: f, item: it, cache: it.cache, a: p.activeA, b: p.activeB, r: p.activeR,
          arcKey: active ? `w${it.arcId}` : `p${it.id}`, hitKeys: active ? it.hitKeys : this.passiveKeys, damage: p.damage, refSpeed: p.refSpeed,
          torsoDose: p.torsoDose, load: p.bluntLoad, knock: p.knockback, passive: !active,
        });
      }
      const la = this.limbArcs.get(f.id);
      if (la) {
        const active = la.kind === 'fist' ? f.arms.fActiveHand === la.side : f.arms.kActiveLeg === la.side;
        const segId = la.kind === 'fist' ? ARM_CHAIN[la.side][2] : LEG_CHAIN[la.side][2];
        const seg = f.rag.seg[segId];
        const free = la.kind === 'kick' || !f.hands[la.side];
        if (active && seg.attached && free) {
          const d = seg.def;
          out.push({
            kind: la.kind, owner: f, item: null, cache: seg.cache, a: d.hitA, b: d.hitB, r: d.hitR + 0.01,
            arcKey: `l${la.id}`, hitKeys: la.hitKeys, damage: 'blunt', refSpeed: la.kind === 'fist' ? 6.5 : 6.0,
            torsoDose: la.kind === 'fist' ? 18 : 27, load: 22, knock: la.kind === 'fist' ? 0.5 : 0.9,
            limbSide: la.side, segId, passive: false,
          });
        }
      }
    }
    return out;
  }

  /**
   * Поверхность намеренного слабого прохода: палец ведёт режущее оружие вне сильной дуги. Свой ключ на каждый ход
   * пальца — один след на зону за ход; продолжающийся контакт (клинок лёг на тело, пила) нового следа не даёт.
   */
  private weakSurface(s: Surface, t: number): Surface | null {
    if (s.kind !== 'weapon' || s.damage !== 'cut' || !s.item) return null;
    const stroke = s.owner.arms.weakStrokeNow(t);
    if (stroke < 0) return null;
    const key = `q${s.item.id}.${stroke}`;
    let ws = this.weakSurfaces.get(s.item.id);
    if (!ws || ws.arcKey !== key) {
      if (this.weakKeys.size > 128) this.weakKeys.clear();
      ws = { ...s, arcKey: key, hitKeys: this.weakKeys, weak: true };
      this.weakSurfaces.set(s.item.id, ws);
    }
    ws.cache = s.cache;
    ws.base = s;
    return ws;
  }

  /**
   * Собственный ход кромки в точке встречи (м/с): скорость оружия за вычетом той, с которой точку нёс бы корпус
   * владельца, поперёк оси клинка. Ходьба и поворот корпуса с клинком на теле цели собственного хода не дают.
   */
  private ownEdgeSpeed(c: Candidate): number {
    const chest = c.s.owner.rag.seg.chest;
    const va = c.s.cache.velocityAtStep(c.point, c.toi, new Vector3());
    if (chest.attached) va.sub(chest.cache.velocityAtStep(c.point, c.toi, _v1));
    const axis = _v2.set(0, 1, 0).applyQuaternion(c.s.cache.rot);
    return va.addScaledVector(axis, -va.dot(axis)).length();
  }

  private collectTargets(): Target[] {
    const out: Target[] = [];
    for (const f of this.sim.fighters) {
      for (const id of SEG_IDS) {
        const s = f.rag.seg[id];
        if (!s.attached) continue;
        out.push({ kind: 'seg', owner: f, cache: s.cache, a: s.def.hitA, b: s.def.hitB, r: s.def.hitR, seg: id });
      }
      for (const side of ['L', 'R'] as LimbSide[]) {
        const it = f.hands[side];
        if (!it) continue;
        const p = it.profile;
        if (p.category === 'shield') {
          out.push({ kind: 'shield', owner: f, cache: it.cache, a: p.shieldCenter!, b: p.shieldCenter!, r: p.shieldRadius!, item: it, normal: new Vector3(0, 0, 1) });
        } else {
          // клинок и рукоять — защитные поверхности
          out.push({ kind: 'blade', owner: f, cache: it.cache, a: new Vector3(0, -0.1, 0), b: p.activeB, r: Math.max(0.03, p.kind === 'hammer' ? 0.05 : 0.03), item: it });
        }
      }
    }
    return out;
  }

  /** Проверка пройденного объёма: время первой встречи в [0,1] или -1. */
  private sweep(s: Surface, t: Target, out: Candidate): boolean {
    // число подшагов по пройденному пути
    capsuleAt(s.cache, s.a, s.b, 0, _pa0, _pb0);
    capsuleAt(s.cache, s.a, s.b, 1, _pa1, _pb1);
    const disp = Math.max(_pa0.distanceTo(_pa1), _pb0.distanceTo(_pb1));
    const rsum = s.r + t.r + 0.006;
    // грубое отсечение по описанным сферам пройденных объёмов
    {
      const halfS = s.a.distanceTo(s.b) * 0.5;
      const halfT = t.a.distanceTo(t.b) * 0.5;
      const cs = _c1.addVectors(_pa1, _pb1).multiplyScalar(0.5);
      const mid = _p.copy(t.a).add(t.b).multiplyScalar(0.5);
      const tdisp = t.cache.stepPos.distanceTo(t.cache.pos) + t.cache.ang.length() * mid.length() * DT_MAX;
      mid.applyQuaternion(t.cache.rot).add(t.cache.pos);
      if (cs.distanceTo(mid) > halfS + halfT + rsum + disp + tdisp + 0.05) return false;
    }
    const n = clamp(Math.ceil(disp / 0.035), 2, 14);
    const A = new Vector3(), B = new Vector3(), TA = new Vector3(), TB = new Vector3();
    for (let k = 0; k <= n; k++) {
      const u = k / n;
      capsuleAt(s.cache, s.a, s.b, u, A, B);
      let dist: number;
      if (t.kind === 'shield') {
        _p.copy(t.cache.stepPos).lerp(t.cache.pos, u);
        _q.copy(t.cache.stepRot).slerp(t.cache.rot, u);
        const c = TA.copy(t.a).applyQuaternion(_q).add(_p);
        const nrm = _n.copy(t.normal!).applyQuaternion(_q);
        dist = segDiskDistance(A, B, c, nrm, t.r, _c1) - (s.r + 0.025);
        if (dist <= 0.004) {
          out.point = _c1.clone();
          out.normal = nrm.clone();
        }
      } else {
        capsuleAt(t.cache, t.a, t.b, u, TA, TB);
        const d2 = segSegClosest(A, B, TA, TB, _c1, _c2);
        dist = Math.sqrt(d2) - rsum;
        if (dist <= 0) {
          out.point = _c1.clone().add(_c2).multiplyScalar(0.5);
          out.normal = _c2.clone().sub(_c1);
          if (out.normal.lengthSq() < 1e-9) out.normal.set(0, 1, 0);
          out.normal.normalize();
          out.tRot = _q.clone();
          out.sParam = paramOn(A, B, _c1);
          out.tParam = paramOn(TA, TB, _c2);
          out.sAxis = B.clone().sub(A);
          if (out.sAxis.lengthSq() < 1e-9) out.sAxis.set(0, 1, 0).applyQuaternion(s.cache.rot);
          out.sAxis.normalize();
        }
      }
      const inside = dist <= (t.kind === 'shield' ? 0.004 : 0);
      if (inside) {
        out.toi = u;
        out.s = s;
        out.t = t;
        // стоячее пересечение с начала шага — тоже контакт (дедупликация решит)
        return true;
      }
    }
    return false;
  }

  /** Время начала боя: первые мгновения оружие поднимается в стойку без последствий. */
  graceUntil = 0.6;

  /** Главный проход после шага физики. */
  process(dt: number, t: number): void {
    this.updateArcs(dt);
    if (t < this.graceUntil) {
      for (const f of this.sim.fighters) f.refreshCaps(t);
      return;
    }
    for (const [k, v] of this.clashCooldown) if (v < t) this.clashCooldown.delete(k);
    const surfaces = this.collectSurfaces();
    const targets = this.collectTargets();
    const cands: Candidate[] = [];
    this.tickNo++;
    this.lastDt = dt;
    this.touchNow.clear();
    for (const s of surfaces) {
      for (const tg of targets) {
        if (tg.owner === s.owner) continue;
        if (tg.kind === 'seg' && !this.sim.friendlyFire && tg.owner.team === s.owner.team) continue;
        // грубая проверка по расстоянию
        const dx = s.cache.pos.x - tg.cache.pos.x, dz = s.cache.pos.z - tg.cache.pos.z;
        if (dx * dx + dz * dz > 9) continue;
        const c: Candidate = { s, t: tg, toi: 0, point: new Vector3(), normal: new Vector3(), sParam: 0.5, tParam: 0.5, tRot: new Quaternion(), sAxis: new Vector3(0, 1, 0) };
        if (!this.sweep(s, tg, c)) continue;
        if (tg.kind === 'seg') {
          // касание учитывается всегда (и вне дуги): продолжающийся контакт новой отметки не даёт
          this.touchNow.add(this.touchKey(s, tg.owner, zoneOf(tg.seg!)));
          if (s.passive) {
            // вне сильной дуги тело получает только намеренный слабый проход кромкой
            const ws = this.weakSurface(s, t);
            if (!ws) continue;
            c.s = ws;
          }
          // по выбывшим бить можно физически, но последствия не нужны
          if (tg.owner.status !== 'active' && tg.owner.status !== 'surrendered') continue;
        }
        cands.push(c);
      }
    }
    // упорядочивание по времени встречи; защитный контакт выигрывает при равенстве (допуск 1/100 шага)
    cands.sort((a, b) => {
      const d = a.toi - b.toi;
      if (Math.abs(d) <= 0.01) {
        const da = a.t.kind === 'seg' ? 1 : 0;
        const db = b.t.kind === 'seg' ? 1 : 0;
        return da - db;
      }
      return d;
    });
    const blockedAt = new Map<Surface, number>();
    const clashedPairs = new Set<string>();
    for (const c of cands) {
      const bt = blockedAt.get(c.s.base ?? c.s);
      if (bt !== undefined && c.toi >= bt - 0.01 && c.t.kind === 'seg') continue;
      if (c.t.kind === 'seg') this.decideBodyHit(c, t);
      else {
        const key = c.s.item && c.t.item ? [c.s.item.id, c.t.item.id].sort().join('-') : `${c.s.arcKey}-${c.t.item?.id}`;
        if (!clashedPairs.has(key)) {
          clashedPairs.add(key);
          this.applyDefensive(c, t);
        }
        blockedAt.set(c.s, Math.min(bt ?? 1, c.toi));
        // дуга остановлена щитом: закрытая им часть тела в этой дуге следа не получает
        if (!c.s.passive && c.t.kind === 'shield' && c.t.item) this.shieldBlocks.set(`${c.s.arcKey}:${c.t.owner.id}`, { item: c.t.item, t });
      }
    }
    // Последствия встреч с телом: по одному результату на зону за непрерывный контакт.
    for (const d of this.decisions.values()) this.applyDecision(d, t);
    this.decisions.clear();
    for (const k of this.touchNow) this.touch.set(k, this.tickNo);
    if (this.touch.size > 256) for (const [k, v] of this.touch) if (v < this.tickNo - 60) this.touch.delete(k);
    for (const [k, v] of this.shieldBlocks) if (t - v.t > 1.5) this.shieldBlocks.delete(k);
    // Изменение связей после обхода.
    for (const q of this.releaseQueue) {
      const it = q.f.releaseItem(q.hand, t);
      if (it) {
        this.stats.disarms++;
        this.flingItem(it, q.dir);
        this.sim.events.push({ type: 'disarm', fighter: q.f.id, item: it.id, pos: q.pos, dir: q.dir.clone(), by: q.by });
        q.f.lastEvent = `${q.f.name} выронил ${it.profile.name.toLowerCase()}`;
        this.record(q.f.lastEvent);
      }
    }
    this.releaseQueue.length = 0;
    const severed = new Set<Fighter>();
    for (const q of this.severQueue) {
      if (this.doSever(q.f, q.seg, q.pos, t, q.dir, q.by, q.I, q.mid ?? null, q.plane, q.crown)) severed.add(q.f);
    }
    this.severQueue.length = 0;
    // Пересчёт функций всех бойцов одновременно.
    for (const f of this.sim.fighters) {
      if (f.refreshCaps(t)) {
        this.sim.events.push({ type: 'status', fighter: f.id, status: f.status, reason: f.statusReason });
        f.lastEvent = `${f.name} ${f.statusReason}`;
        this.record(f.lastEvent);
        // решающее событие: короткая остановка подлиннее, чтобы контакт и первые последствия читались
        if (f.lastHitAt >= t - 1e-6 || severed.has(f)) this.requestHitstop(0.06);
      }
    }
  }

  /** Запрос остановки времени: внутри тика берётся самый важный сигнал. */
  requestHitstop(s: number): void {
    this.hitstopRequest = Math.max(this.hitstopRequest, s);
  }

  /** Выпавший предмет отлетает по импульсу удара и вращается. */
  private flingItem(it: Item, dir: Vector3): void {
    const m = it.cache.mass;
    const d = _v1.copy(dir).setY(0);
    if (d.lengthSq() < 1e-6) d.set(1, 0, 0);
    d.normalize();
    it.body.applyImpulse({ x: d.x * m * 1.6, y: m * 1.8, z: d.z * m * 1.6 }, true);
    const axis = _v2.set(0, 1, 0).applyQuaternion(it.cache.rot).cross(d);
    if (axis.lengthSq() < 1e-6) axis.set(0, 0, 1);
    axis.normalize();
    const I = Math.max(it.profile.inertia.x, 0.05);
    it.body.applyTorqueImpulse({ x: axis.x * I * 8, y: axis.y * I * 8, z: axis.z * I * 8 }, true);
  }

  private armorFactor(f: Fighter, seg: SegId, dmg: 'cut' | 'blunt'): { k: number; armored: boolean } {
    const a = f.armor.get(seg);
    if (!a || a.broken) return { k: 1, armored: false };
    const pr = ARMOR_PROFILES[a.kind];
    return { k: dmg === 'cut' ? pr.cutFactor : pr.bluntFactor, armored: true };
  }

  /** Интенсивность контакта: скорость прохода рабочей поверхности, нормированная к эталону. */
  private intensity(c: Candidate): { I: number; cutOk: boolean; vrel: Vector3 } {
    const s = c.s;
    // скорость подхода — до отклика решателя на этот же контакт (скорости перед шагом)
    const va = s.cache.velocityAtStep(c.point, c.toi, new Vector3());
    const vb = c.t.cache.velocityAtStep(c.point, c.toi, new Vector3());
    const vrel = va.sub(vb);
    let speed: number;
    let cutOk = true;
    if (s.damage === 'cut' && s.item) {
      // ось клинка
      const axis = new Vector3(0, 1, 0).applyQuaternion(s.cache.rot);
      const perp = vrel.clone().addScaledVector(axis, -vrel.dot(axis));
      speed = perp.length();
      // ориентация кромки: скорость близка к плоскости лезвия (кромка ±Z)
      const edge = new Vector3(0, 0, 1).applyQuaternion(s.cache.rot);
      if (speed > 1e-3) cutOk = Math.abs(perp.dot(edge)) / speed >= 0.5;
    } else {
      speed = vrel.length();
    }
    return { I: clamp(speed / s.refSpeed, 0, 1.5), cutOk, vrel };
  }

  /** Точка тела в тени щита (внутри цилиндра по его нормали с небольшим запасом у края). */
  private behindShield(it: Item, p: Vector3): boolean {
    if (!it.held) return false;
    const prof = it.profile;
    const c = _v1.copy(prof.shieldCenter!).applyQuaternion(it.cache.rot).add(it.cache.pos);
    const n = _v2.set(0, 0, 1).applyQuaternion(it.cache.rot);
    const d = _p.subVectors(p, c);
    const along = d.dot(n);
    d.addScaledVector(n, -along);
    return d.length() <= prof.shieldRadius! + 0.08 && Math.abs(along) < 0.6;
  }

  /** Ключ касания: конкретная поверхность (предмет или конечность) и зона тела соперника. */
  private touchKey(s: Surface, f: Fighter, zone: string): string {
    const src = s.item ? `i${s.item.id}` : `l${s.owner.id}${s.kind}${s.limbSide ?? ''}`;
    return `${src}:${f.id}:${zone}`;
  }

  /** Поверхность касалась этой зоны в предыдущем тике — контакт продолжается. */
  private wasTouching(s: Surface, f: Fighter, zone: string): boolean {
    const last = this.touch.get(this.touchKey(s, f, zone));
    return last !== undefined && last >= this.tickNo - 1;
  }

  /** Поверхность касалась этой зоны за последние sec секунд (не считая текущего тика). */
  private touchedWithin(s: Surface, f: Fighter, zone: string, sec: number): boolean {
    const last = this.touch.get(this.touchKey(s, f, zone));
    return last !== undefined && (this.tickNo - last) * this.lastDt < sec;
  }

  /**
   * Встреча рабочей поверхности с телом: решение откладывается до конца тика, чтобы
   * одна встреча с зоной (конечностью или корпусом) дала один, самый весомый результат.
   */
  private decideBodyHit(c: Candidate, t: number): void {
    const s = c.s;
    const f = c.t.owner;
    const seg = c.t.seg!;
    const zone = zoneOf(seg);
    const key = `${s.arcKey}:${f.id}:${zone}`;
    if (s.hitKeys.has(key)) return;
    const blk = this.shieldBlocks.get(`${s.arcKey}:${f.id}`);
    if (blk && this.behindShield(blk.item, c.point)) return;
    // продолжающийся контакт (давление, пила, клинок лёг на руку до дуги) нового результата не даёт
    if (this.wasTouching(s, f, zone)) return;
    const raw = this.intensity(c);
    const { cutOk, vrel } = raw;
    const edge = s.damage === 'cut' && cutOk;
    if (s.weak) {
      // слабый проход: только кромкой, с ходом кромки по поверхности быстрее порога следа, и ход этот — собственный
      // ход оружия (перенос корпусом при ходьбе и повороте не режет); вход в зону чистый — клинок перед этим не
      // лежал на ней (пила туда-обратно по одному месту и дрожание на границе касания новых следов не дают)
      const own = this.ownEdgeSpeed(c) / s.refSpeed;
      const why = this.touchedWithin(s, f, zone, CUT_RULES.weakClear) ? 'saw' : !edge ? 'flat' : raw.I < CUT_RULES.weakMin ? 'slow'
        : own < CUT_RULES.weakOwn ? 'carried' : '';
      if (this.weakDebug) this.weakDebug(why || 'mark', { I: raw.I, own, seg });
      if (why) return;
    } else if (raw.I < (edge ? CUT_RULES.markMin : 0.25)) return; // покоящееся лезвие и касание без хода кромки последствий не дают
    // слабый проход не глубже следа: глубокий проруб и отделение — только сильная дуга
    const I = s.weak ? Math.min(raw.I * (s.owner.spec.power ?? 1), CUT_RULES.deepMin - 0.01) : raw.I * (s.owner.spec.power ?? 1);
    let dmg: 'cut' | 'blunt' = s.damage;
    let load = s.load;
    if (dmg === 'cut' && !cutOk) {
      // плоскостью — дробящий контакт без следа кромки и без отделения
      dmg = 'blunt';
      load = 30;
    }
    const { k: mat, armored } = this.armorFactor(f, seg, dmg);
    // ход кромки относительно поверхности: относительная скорость поперёк оси клинка
    const pass = vrel.clone().addScaledVector(c.sAxis, -vrel.dot(c.sAxis));
    if (pass.lengthSq() < 1e-8) pass.copy(c.normal);
    pass.normalize();
    let cut: CutKind | null = null;
    let severSeg: SegId | null = null;
    let severMid: number | null = null;
    if (dmg === 'cut') {
      const r = this.classifyEdge(c, I, f, seg, armored, pass);
      cut = r.cut;
      severSeg = r.severSeg;
      severMid = r.mid;
    }
    const score = (cut ? CUT_RANK[cut] * 10 : 5) + I;
    const prev = this.decisions.get(key);
    if (prev && prev.score >= score) return;
    this.decisions.set(key, { c, key, f, seg, I, dmg, cut, severSeg, severMid, armored, mat, load, vrel, pass, score });
    void t;
  }

  /**
   * Три результата контакта кромки: поверхностный след, глубокий проруб, отделение.
   * Для разделения по поясу нужна активная дуга меча с проверкой положения и защиты.
   */
  /** Отладка настройки порогов: почему сильный контакт стал прорубом, а не отделением. */
  cutDebug: ((why: string, I: number, seg: SegId) => void) | null = null;

  private headHeight(c: Candidate) {
    const axis = new Vector3().lerpVectors(c.t.a, c.t.b, c.tParam);
    const inward = c.normal.clone().applyQuaternion(c.tRot.clone().invert());
    return axis.y - inward.y * c.t.r;
  }

  private classifyEdge(c: Candidate, I: number, f: Fighter, seg: SegId, armored: boolean, pass: Vector3): { cut: CutKind; severSeg: SegId | null; mid: number | null } {
    const limb = limbOf(seg);
    const chain = limb ? (limb.kind === 'arm' ? ARM_CHAIN[limb.side] : LEG_CHAIN[limb.side]) : null;
    const idx = chain ? chain.indexOf(seg) : -1;
    // кисть и стопа отделяются по запястью / лодыжке — сечение поперёк предплечья / голени
    const axisSeg = chain ? f.rag.seg[idx === 2 ? chain[1] : seg] : f.rag.seg[seg];
    const limbAxis = new Vector3().subVectors(axisSeg.def.hitB, axisSeg.def.hitA).applyQuaternion(axisSeg.cache.rot);
    const r = classifyEdgeContact({
      seg, headY: seg === 'head' ? this.headHeight(c) : undefined,
      activeSword: (seg !== 'head' || f.spec.behavior !== 'dummy') && c.s.damage === 'cut' && !c.s.passive && !c.s.weak &&
        !this.waistProtected(f, seg) && f.status === 'active',
      I, limb: !!limb, idx, childAttached: !!chain && idx < 2 && f.rag.seg[chain[idx + 1]].attached,
      armored, invulnerable: f.invulnerable, bladeAxis: c.sAxis, pass, normalIn: c.normal, limbAxis,
      sParam: c.sParam, bladeLen: c.s.a.distanceTo(c.s.b), limbR: c.t.r, tParam: c.tParam, stump: f.rag.seg[seg].cutY !== null,
    });
    if (this.cutDebug && r.why) this.cutDebug(r.why, I, seg);
    const severSeg = r.sever === 'self' || r.sever === 'mid' ? seg : r.sever === 'child' && chain ? chain[idx + 1] : null;
    return { cut: r.cut, severSeg, mid: r.sever === 'mid' ? c.tParam : null };
  }

  /** Локальные данные следа: точка на оси, наружная нормаль и направление разреза (система звена). */
  private markLocal(d: BodyDecision): { lp: Vector3; ln: Vector3; lt: Vector3; len: number; depth: number } {
    const c = d.c;
    const inv = _q.copy(c.tRot).invert();
    const lp = new Vector3().lerpVectors(c.t.a, c.t.b, c.tParam);
    const nOut = c.normal.clone().negate();
    const planeN = new Vector3().crossVectors(c.sAxis, d.pass);
    let tw: Vector3;
    if (planeN.lengthSq() > 1e-6) {
      tw = new Vector3().crossVectors(nOut, planeN.normalize());
    } else tw = new Vector3();
    if (tw.lengthSq() < 1e-6) {
      // вырожденный случай (укол): проекция оси клинка на касательную плоскость
      tw = c.sAxis.clone().addScaledVector(nOut, -c.sAxis.dot(nOut));
      if (tw.lengthSq() < 1e-6) tw.set(1, 0, 0).addScaledVector(nOut, -nOut.x);
    }
    tw.normalize();
    const R = CUT_RULES;
    // длина следа растёт со скоростью кромки; проруб заметно длиннее следа
    const len = d.cut === 'deep'
      ? 0.13 + 0.06 * clamp((d.I - R.deepMin) / 0.6, 0, 1)
      : 0.07 + 0.05 * clamp((d.I - R.markMin) / (R.deepMin - R.markMin), 0, 1);
    // Нормированная глубина нужна модели и эффекту, на правила урона не влияет.
    const incidence = Math.abs(d.pass.dot(nOut));
    const depth = d.cut === 'deep'
      ? 0.38 + 0.62 * clamp((d.I - R.deepMin) / 0.85, 0, 1) * (0.7 + 0.3 * Math.min(1, incidence))
      : 0.06 + 0.16 * clamp((d.I - R.markMin) / (R.deepMin - R.markMin), 0, 1);
    return { lp, ln: nOut.applyQuaternion(inv).normalize(), lt: tw.applyQuaternion(inv).normalize(), len, depth };
  }

  private applyDecision(d: BodyDecision, t: number): void {
    const { c, f, seg, I, dmg, cut, armored, mat, load, vrel } = d;
    const s = c.s;
    s.hitKeys.add(d.key);
    if (s.item && s.owner.arms.freeSword && !s.passive && !s.weak && !armored
        && (cut === 'sever' || cut === 'deep')) {
      s.item.followThrough(f.slot, t);
    }
    const segS = f.rag.seg[seg];
    // отдача: локальная реакция в точке контакта, часть импульса уходит соседнему звену;
    // след — лёгкий толчок, проруб — сильный рывок звена, отделение — толчок остатку тела
    const kdir = vrel.lengthSq() > 1e-6 ? vrel.clone().normalize() : c.normal.clone();
    kdir.y = Math.max(kdir.y, -0.2);
    kdir.normalize();
    // Корпус уже объединён в одну зону на дугу. Тихое ведение, скольжение и голова акцента не дают.
    const torsoImpact = isCore(seg) && seg !== 'head' && s.damage === 'cut' && !s.passive && !s.weak
      && (cut === 'deep' || (dmg === 'blunt' && I >= 0.65))
      ? clamp(0.35 + (I - CUT_RULES.deepMin) * 0.9, 0.35, 1) : 0;
    const kScale = cut === 'mark' ? 0.3 : cut === 'deep' ? 1.15 : cut === 'sever' ? 0.7 : 1;
    const kImp = Math.min((s.kind === 'weapon' ? 9 : 6) * s.knock * I * kScale * (1 + 0.28 * torsoImpact), 20);
    segS.cache.body.applyImpulseAtPoint(_v1.copy(kdir).multiplyScalar(kImp * 0.7), c.point, true);
    const parent = segS.def.parent ? f.rag.seg[segS.def.parent] : null;
    if (parent && parent.attached) parent.cache.body.applyImpulse(_v1.copy(kdir).multiplyScalar(kImp * 0.3), true);
    else segS.cache.body.applyImpulseAtPoint(_v1.copy(kdir).multiplyScalar(kImp * 0.3), c.point, true);
    // броня теряет запас: царапина — немного, вмятина — заметно
    const ar = f.armor.get(seg);
    if (ar && !ar.broken) {
      const k = cut === 'mark' ? 0.4 : 1;
      ar.durability -= (s.load >= 80 ? 45 : s.kind === 'weapon' ? 15 : 5) * I * k;
      if (ar.durability <= 0) {
        ar.durability = 0;
        ar.broken = true;
        if (segS.attached) segS.collider.setCollisionGroups(fighterGroups(f.slot));
        this.sim.events.push({ type: 'armorBreak', fighter: f.id, seg, pos: c.point.clone() });
        this.record(`${f.name}: ${ARMOR_PROFILES[ar.kind].name.toLowerCase()} расколот`);
      }
    }
    const hammer = s.load >= 80;
    const heavy = cut
      ? cut === 'sever' || (cut === 'deep' && I >= 0.85)
      : (hammer && I >= 0.55) || (s.kind === 'weapon' && I >= 0.85) || (s.kind === 'kick' && I >= 0.8);
    // сильное попадание — заметная перестановка опорной стопы; молот вдобавок сразу сбивает шаг цели (перенос веса):
    // его попадание отличается от удара мечом движением соперника, даже если оба пришлись по руке
    if (f.motor.mode === 'stand') {
      if (torsoImpact) f.motor.knock(kdir, 0.6 + torsoImpact, 0.36 * torsoImpact);
      else if (heavy) f.motor.knock(kdir, hammer ? 1.6 + 0.6 * I : 0.9 + 0.4 * I, hammer ? 0.8 * Math.min(I, 1.2) : 0);
    }
    // остановка времени по уровням: след — без остановки, проруб — 25 мс, мощный молот — 45 мс
    if (torsoImpact) this.requestHitstop(0.025 + 0.03 * torsoImpact);
    else if (cut === 'deep') this.requestHitstop(0.025);
    else if (cut === 'mark') { /* без остановки */ }
    else if (hammer && I >= 0.7) this.requestHitstop(0.045);
    else if (I >= 0.75 && s.kind === 'weapon') this.requestHitstop(0.02);
    else if (I >= 0.9) this.requestHitstop(0.015);
    this.stats.hits++;
    if (dmg === 'blunt') this.stats.bluntHits++;
    if (cut === 'mark') {
      this.stats.marks++;
      segS.scratches++;
    } else if (cut === 'deep') {
      this.stats.deepCuts++;
      segS.deepCuts++;
    }
    f.lastHitAt = t;
    f.lastInjury = { seg, at: t, kind: dmg };
    const at = t - (1 - c.toi) * this.lastDt;
    const mark = cut === 'mark' || cut === 'deep' ? this.markLocal(d) : undefined;
    this.sim.events.push({
      type: 'hit', pos: c.point.clone(), dir: kdir.clone(), fighter: f.id, seg, intensity: I, dmg, armored, by: s.owner.id,
      attackKey: s.passive || s.weak ? undefined : s.arcKey,
      source: s.kind, heavy, torsoImpact, material: armored ? 'armor' : 'cloth',
      cut: cut ?? undefined, normal: c.normal.clone().negate(), pass: d.pass.clone(), at, mark,
    });
    // прерывание подбора
    f.arms.reachItem = null;
    // У корпуса отдельная ветвь реакции. Отделение в обоих случаях выполняется после всех контактов тика.
    if (cut === 'sever' && d.severSeg && !f.invulnerable && !this.severQueue.some((q) => q.f === f && q.seg === d.severSeg)) {
      const arcDir = s.cache.velocityAt(c.point, new Vector3());
      if (arcDir.lengthSq() < 1e-6) arcDir.copy(kdir);
      const plane = new Vector3().crossVectors(c.sAxis, d.pass).normalize();
      const y = seg === 'head' ? this.headHeight(c) : 0;
      let crown;
      if (seg === 'head' && y >= CUT_RULES.crownY) {
        const normal = plane.clone().applyQuaternion(c.tRot.clone().invert());
        if (normal.y < 0) normal.negate();
        // Наклон крышки ограничен, чтобы плоскость не пересекала нижнюю челюсть.
        normal.y = Math.max(1.7 * Math.hypot(normal.x, normal.z), normal.y, 0.001);
        crown = { normal: normal.normalize(), height: clamp(y, 0.046, 0.076) };
      }
      this.severQueue.push({ f, seg: d.severSeg, pos: c.point.clone(), dir: arcDir.normalize(),
        by: s.owner.id, I, mid: d.severMid, plane, crown });
    }
    if (isCore(seg)) {
      // корпус и голова: локальный след, отдача и падение при достаточном импульсе — без счёта здоровья
      if (dmg === 'blunt' && (s.load >= 80 || s.kind === 'kick')) f.motor.staggerUntil = t + (s.load >= 80 ? 0.5 : 0.3);
      // Тяжёлый незащищённый контакт расшатывает хват вместе с корпусом.
      // Устойчивый двуручный хват теряет меньше, чем одноручный.
      const holding = f.caps.weaponHand;
      if (holding && cut === 'deep' && !armored && torsoImpact > 0 && !f.invulnerable) {
        this.drainGrip(f, holding, (f.arms.supportHand() ? 9 : 15) * torsoImpact, c.point, t, kdir, s.owner.id);
      }
      if (s.damage === 'cut' && !s.passive && !s.weak && cut === 'deep' && !armored) {
        this.coreReaction(f, seg, I);
      }
      if (cut === 'deep') f.motor.staggerUntil = Math.max(f.motor.staggerUntil, t + (I > 1.0 ? 0.35 : 0.2));
      f.lastEvent = cut === 'deep' ? `${f.name}: глубокий проруб — ${SEG_NAMES_RU[seg]}` : `${s.owner.name} попал по корпусу (${f.name})`;
      if (cut === 'deep') this.record(f.lastEvent);
      return;
    }
    // конечность
    const limb = limbOf(seg);
    const chain = limb ? (limb.kind === 'arm' ? ARM_CHAIN[limb.side] : LEG_CHAIN[limb.side]) : [seg];
    if (dmg === 'cut') {
      if (cut === 'deep' && !armored && !f.invulnerable) {
        if (this.sim.partialCuts && I >= 0.97 && !s.passive && !s.weak) f.relaxLimb(seg);
        // проруб: звено на короткое время теряет силу (необратимо — только отделение)
        for (const id of chain) {
          const g = f.rag.seg[id];
          if (g.actuator === 'ok' || g.actuator === 'weak') {
            g.actuator = 'weak';
            g.weakTimer = Math.max(g.weakTimer, t + 1.2);
          }
        }
        if (limb && limb.kind === 'leg') f.motor.staggerUntil = Math.max(f.motor.staggerUntil, t + 0.3);
        f.lastEvent = `${f.name}: глубокий проруб — ${SEG_NAMES_RU[seg]}`;
        this.record(f.lastEvent);
      }
    } else if (!f.invulnerable) {
      segS.load += load * I * mat;
      segS.loadPause = t + 0.6;
      if (segS.load >= 100) {
        // дробящий удар отключает конечность временно (необратимо — только отделение)
        for (const id of chain) {
          f.rag.seg[id].actuator = 'off';
          f.rag.seg[id].offUntil = t + 2.5;
        }
        this.sim.events.push({ type: 'disable', fighter: f.id, seg });
        this.record(`${f.name}: ${seg} отключена`);
      } else if (segS.load >= 45) {
        for (const id of chain) {
          if (f.rag.seg[id].actuator === 'ok') {
            f.rag.seg[id].actuator = 'weak';
            f.rag.seg[id].weakTimer = t + 0.5;
          }
        }
      }
      if (limb && limb.kind === 'leg' && s.load >= 80) f.motor.staggerUntil = t + 0.45;
    }
    // Обе ладони удерживают один предмет. Удар по вспомогательной руке
    // слабее расшатывает тот же хват. Свободная рука на него не влияет.
    if (limb && limb.kind === 'arm' && cut !== 'sever') {
      const support = f.arms.supportHand() === limb.side;
      const holding = support ? f.caps.weaponHand : limb.side;
      const k = (cut === 'mark' ? 0.4 : 1) * (support ? 0.7 : 1);
      if (holding && f.hands[holding]) {
        this.drainGrip(f, holding, (s.load >= 80 ? 65 : 22) * I * k, c.point, t, kdir, s.owner.id);
      }
    }
  }

  private drainGrip(f: Fighter, hand: LimbSide, amount: number, pos: Vector3, t: number, dir?: Vector3, by = -1): void {
    if (!f.hands[hand]) return;
    const key = `${f.id}${hand}`;
    if (by >= 0) this.gripCredit.set(key, { by, t });
    else {
      const c = this.gripCredit.get(key);
      if (c && t - c.t <= GRIP_CREDIT_S) by = c.by;
    }
    f.grip[hand] -= amount;
    f.gripPauseUntil[hand] = t + (f.spec.gripRecoveryDelay ?? 0.6);
    if (f.grip[hand] <= 0 && !this.releaseQueue.some((q) => q.f === f && q.hand === hand)) {
      f.grip[hand] = 0;
      this.releaseQueue.push({ f, hand, pos: pos.clone(), dir: (dir ?? new Vector3(0, 1, 0)).clone(), by });
    }
  }

  /** Встреча с защитным предметом: точный отбив, обычное столкновение, щит; пассивное касание — тихо. */
  private applyDefensive(c: Candidate, t: number): void {
    const s = c.s;
    const tg = c.t;
    const att = s.owner;
    const def = tg.owner;
    const { I, vrel } = this.intensity(c);
    const ids = [s.item?.id ?? -1, tg.item?.id ?? -1].sort((a, b) => a - b);
    const pairKey = `${ids[0]}-${ids[1]}`;
    const quiet = this.clashCooldown.has(pairKey);
    this.clashCooldown.set(pairKey, t + 0.12);
    // продолжающийся контакт той же пары — одно событие
    if (quiet) return;
    const ndir = c.normal.clone();
    if (tg.kind === 'shield') {
      // пассивное касание щита клинком в стойке не даёт события
      if (s.passive && I < 0.35) return;
      // ручное ведение: удар упёрся в щит — недостижимый остаток хода сброшен, дуга окончена
      att.arms.onWeaponBlocked(t);
      // щит гасит удар по закрытой зоне, если кисть удержала предмет
      this.stats.shieldBlocks++;
      const side = def.hands.L === tg.item ? 'L' : 'R';
      this.drainGrip(def, side, (s.load >= 80 ? 65 : 14) * I, c.point, t, vrel.clone().normalize(), s.passive ? -1 : att.id);
      const n = c.normal.clone();
      tg.cache.body.applyImpulseAtPoint(vrel.clone().multiplyScalar(0.35 * s.cache.mass * clamp(I, 0, 1.2)), c.point, true);
      // отскок атакующей поверхности
      s.cache.body.applyImpulseAtPoint(n.multiplyScalar(-Math.sign(vrel.dot(c.normal) || 1) * 1.2 * I * s.cache.mass), c.point, true);
      if (s.load >= 80 && I >= 0.7) this.requestHitstop(0.035);
      this.sim.events.push({ type: 'clash', pos: c.point.clone(), dir: ndir, intensity: I, parry: false, attacker: att.id, defender: def.id, material: 'shield', kind: 'block', heavy: s.load >= 80 });
      return;
    }
    // клинок против клинка/рукояти
    if (!s.item || !tg.item) return;
    const wa = s.item, wb = tg.item;
    const axA = new Vector3(0, 1, 0).applyQuaternion(wa.cache.rot);
    const axB = new Vector3(0, 1, 0).applyQuaternion(wb.cache.rot);
    const ang = (Math.acos(clamp(Math.abs(axA.dot(axB)) * Math.sign(axA.dot(axB)), -1, 1)) * 180) / Math.PI;
    const crossing = ang >= 35 && ang <= 145;
    const vA = wa.cache.velocityAt(c.point, new Vector3()).length();
    const vB = wb.cache.velocityAt(c.point, new Vector3()).length();
    const movingBoth = vA > 1.0 && vB > 0.6;
    const aWin = att.arms.parryActive(t) && wa.profile.parry !== null && att.grip[att.hands.L === wa ? 'L' : 'R'] > 0;
    const bWin = def.arms.parryActive(t) && wb.profile.parry !== null && def.grip[def.hands.L === wb ? 'L' : 'R'] > 0;
    const aAct = att.arms.weaponActive(wa);
    const bAct = def.arms.weaponActive(wb);
    let parry = false;
    let parrier: Fighter | null = null;
    let victim: Fighter | null = null;
    let victimItem: Item | null = null;
    // точный отбив: встреча в окне защиты с клинком, который действительно атакует
    if (crossing && movingBoth && aWin !== bWin) {
      const v = aWin ? def : att;
      const vItem = aWin ? wb : wa;
      const vActive = aWin ? bAct : aAct;
      if (vActive) {
        parry = true;
        parrier = aWin ? att : def;
        victim = v;
        victimItem = vItem;
      }
    }
    if (parry && parrier && victim && victimItem) {
      this.stats.clashes++;
      this.stats.parries++;
      // входящий взмах отклоняется, ведущая рука нападающего отводится, короткая потеря готовности
      const vv = victimItem.cache.velocityAt(c.point, new Vector3());
      const dir = vv.clone().multiplyScalar(-1);
      dir.addScaledVector(c.normal, vv.dot(c.normal) > 0 ? -1 : 1).normalize();
      victimItem.body.applyImpulseAtPoint(dir.clone().multiplyScalar(4.5 * victimItem.cache.mass), c.point, true);
      victim.arms.onParried(t);
      parrier.arms.onParrySuccess(t);
      const vh = victim.hands.L === victimItem ? 'L' : 'R';
      this.drainGrip(victim, vh, 35, c.point, t, dir, parrier.id);
      this.requestHitstop(0.045);
      parrier.lastEvent = `${parrier.name} отбил удар`;
      this.record(parrier.lastEvent);
      this.sim.events.push({ type: 'clash', pos: c.point.clone(), dir, intensity: Math.max(I, 0.8), parry: true, attacker: victim.id, defender: parrier.id, material: 'metal', kind: 'parry', heavy: false });
      return;
    }
    // оба клинка вне активной дуги: тихое касание без события
    if (!aAct && !bAct && I < 0.35) return;
    this.stats.clashes++;
    // ручное ведение: удар встретил оружие — остаток хода сброшен у обоих, дуги окончены
    att.arms.onWeaponBlocked(t);
    def.arms.onWeaponBlocked(t);
    // нападающий — тот, чьё оружие в активной дуге (оба или ни одного — у кого клинок быстрее в точке встречи);
    // порядок пары в поиске контактов роли не задаёт
    const aLead = aAct !== bAct ? aAct : vA >= vB;
    const sa = aLead ? att : def, sd = aLead ? def : att;
    const ia = aLead ? wa : wb, id = aLead ? wb : wa;
    // обычный контакт: решатель разводит тела, мелкий отскок обоих клинков
    if (I >= 0.12) {
      const n = c.normal.clone();
      const k = 1.0 * clamp(I, 0, 1.2);
      wa.body.applyImpulseAtPoint(n.clone().multiplyScalar(-k * wa.cache.mass), c.point, true);
      wb.body.applyImpulseAtPoint(n.clone().multiplyScalar(k * wb.cache.mass), c.point, true);
      // хват: эталон обычного столкновения мечей — 22, молота — 65
      const hA = sa.hands.L === ia ? 'L' : 'R';
      const hD = sd.hands.L === id ? 'L' : 'R';
      const rdir = vrel.clone().normalize();
      if (!aLead) rdir.negate();
      // выбивание засчитывается сопернику только за его действие: удар активной дугой; упор в неподвижное
      // оружие в стойке — потеря хвата по своей вине
      const actA = aLead ? aAct : bAct, actD = aLead ? bAct : aAct;
      // Две ладони смягчают обычное столкновение. Точный отбив по-прежнему расходует полный хват.
      const shock = clamp(I, 0, 1.3);
      this.drainGrip(sd, hD, ia.profile.clashGrip * shock * (sd.arms.supportHand() ? 0.88 : 1) * (ia.profile.weight / Math.max(id.profile.weight, 0.5)) ** 0.5, c.point, t, rdir, actA ? sa.id : -1);
      this.drainGrip(sa, hA, id.profile.clashGrip * shock * (sa.arms.supportHand() ? 0.88 : 1) * 0.5, c.point, t, rdir.clone().negate(), actD ? sd.id : -1);
    }
    const heavy = wa.profile.kind === 'hammer' || wb.profile.kind === 'hammer';
    if (ia.profile.kind === 'hammer' && I >= 0.7) this.requestHitstop(0.03);
    this.sim.events.push({ type: 'clash', pos: c.point.clone(), dir: ndir, intensity: I, parry: false, attacker: sa.id, defender: sd.id, material: 'metal', kind: 'clash', heavy });
  }

  /**
   * Отделение сегмента: один раз, на ближайшем разрешённом стыке, в тот же тик.
   * Ветвь сохраняет свои скорости и получает ограниченный импульс по дуге; предмет в отделённой
   * кисти освобождается в тот же момент; остаток тела получает локальный отклик.
   */
  /** Кираса защищает от разделения по поясу. Тренировочный манекен сохраняем целым в поясе. */
  private waistProtected(f: Fighter, seg: SegId) {
    if (seg !== 'lumbar') return false;
    if (f.spec.behavior === 'dummy') return true;
    const plate = f.armor.get('chest');
    return !!plate && !plate.broken;
  }

  private doSever(f: Fighter, seg: SegId, pos: Vector3, t: number, dir?: Vector3, by = -1, I = 1, mid: number | null = null, plane?: Vector3, crown?: { normal: Vector3; height: number }): boolean {
    const s = f.rag.seg[seg];
    if (!s.attached) return false;
    if (seg === 'head' && (f.status !== 'active' || f.spec.behavior === 'dummy' || f.invulnerable ||
        this.armorFactor(f, seg, 'cut').armored)) return false;
    if (seg === 'lumbar' && (f.invulnerable || this.waistProtected(f, seg) ||
        this.armorFactor(f, seg, 'cut').armored)) return false;
    // разрез внутри звена: культя остаётся, отделяется дальняя часть вместе с дочерней ветвью
    const parentId = mid !== null ? seg : s.def.parent;
    const list = crown ? [] : mid !== null ? (f.rag.severMid(seg, mid) ?? []) : f.rag.sever(seg);
    if (!crown && list.length === 0) return false;
    const piece = mid !== null ? f.rag.pieces[f.rag.pieces.length - 1] : null;
    this.stats.severs++;
    const d = (dir ?? new Vector3(0, 0, 1)).clone();
    if (d.lengthSq() < 1e-6) d.set(0, 0, 1);
    d.normalize();
    // ограниченный импульс по дуге (+ немного вверх), по массе ветви
    const k = clamp(1.2 + 1.6 * I, 1.2, 3.2);
    for (const id of list) {
      const b = f.rag.seg[id].cache;
      b.body.applyImpulse({ x: d.x * b.mass * k, y: b.mass * 0.9, z: d.z * b.mass * k }, true);
    }
    if (piece) piece.cache.body.applyImpulse({ x: d.x * piece.cache.mass * k, y: piece.cache.mass * 0.9, z: d.z * piece.cache.mass * k }, true);
    // местный отклик остатка тела
    if (parentId && f.rag.seg[parentId].attached) {
      const pb = f.rag.seg[parentId].cache;
      pb.body.applyImpulse({ x: d.x * pb.mass * 0.8, y: 0, z: d.z * pb.mass * 0.8 }, true);
    }
    // предметы в отделённых кистях освобождаются на этом же шаге
    for (const side of ['L', 'R'] as LimbSide[]) {
      const hand = ARM_CHAIN[side][2];
      if ((list.includes(hand) || seg === 'head') && f.hands[side]) {
        const it = f.releaseItem(side, t);
        if (it) {
          this.stats.disarms++;
          this.sim.events.push({ type: 'disarm', fighter: f.id, item: it.id, pos: pos.clone(), dir: d.clone(), by });
        }
      }
    }
    // снять цели с отсутствующей ветви
    for (const id of list) {
      f.rag.seg[id].muscleScale = 0;
      f.rag.extra[id].length = 0;
    }
    f.lastInjury = { seg, at: t, kind: 'sever' };
    this.requestHitstop(0.035);
    this.sim.events.push({ type: 'sever', pos: pos.clone(), dir: d.clone(), fighter: f.id, seg, segs: list, by, intensity: I, mid: mid !== null, plane, crown });
    if (seg === 'head') {
      f.headOutcome = crown ? 'crown' : 'neck';
      for (const id of SEG_IDS) f.rag.seg[id].muscleScale = 0;
    }
    const reason = seg === 'lumbar' ? 'Рассечение по поясу' : crown ? 'Срез макушки' : 'Обезглавливание';
    if ((seg === 'lumbar' || seg === 'head') && f.leaveFight('out', reason, t)) {
      this.sim.events.push({ type: 'status', fighter: f.id, status: f.status, reason: f.statusReason });
      f.lastEvent = f.name + ' выбывает · ' + f.statusReason;
      this.record(f.lastEvent);
      return true;
    }
    const names: Record<string, string> = { upperArm: 'руку', foreArm: 'предплечье', hand: 'кисть', thigh: 'ногу', shin: 'голень', foot: 'стопу' };
    const base = seg.replace(/[LR]$/, '');
    f.lastEvent = `${f.name} потерял ${names[base] ?? 'часть тела'}`;
    this.record(f.lastEvent);
    return true;
  }

  private coreReaction(f: Fighter, seg: SegId, intensity: number): void {
    if (!isCore(seg) || f.invulnerable || f.status !== 'active' || f.motor.mode !== 'stand') return;
    if (intensity < (seg === 'head' ? KNOCKDOWN.head : KNOCKDOWN.body)) return;
    f.arms.interrupt();
    f.motor.setMode('fallen');
  }

  /** Тестовая кромка в локальных координатах передней стороны звена. */
  benchCut(f: Fighter, seg: SegId, cut: 'mark' | 'deep', actor?: Fighter, partial = false): void {
    const s = f.rag.seg[seg];
    if (!s.attached) return;
    const deep = cut === 'deep', intensity = deep ? 1.05 : 0.24;
    const plate = f.armor.get(seg);
    const armored = !!plate && !plate.broken;
    // Направление задаёт корпус. У согнутой руки локальный +Z может смотреть в грудь.
    const yaw = f.motor.heading + (seg.endsWith('L') ? 0.65 : seg.endsWith('R') ? -0.65 : 0);
    const inv = s.cache.rot.clone().invert();
    const ln = new Vector3(Math.sin(yaw), 0.08, Math.cos(yaw)).normalize().applyQuaternion(inv);
    const lt = new Vector3(Math.cos(yaw), -0.28, -Math.sin(yaw)).normalize().applyQuaternion(inv);
    const normal = ln.clone().applyQuaternion(s.cache.rot), pass = lt.clone().applyQuaternion(s.cache.rot);
    const pos = s.cache.pos.clone().addScaledVector(normal, s.def.hitR);
    this.sim.events.push({
      type: 'hit', fighter: f.id, seg, by: actor?.id ?? -1, pos, normal, pass, dir: pass.clone(),
      at: this.sim.time, source: 'weapon', dmg: 'cut', cut, intensity, heavy: deep, armored,
      material: armored ? 'armor' : 'cloth',
      mark: { lp: new Vector3(), ln, lt, len: Math.min(s.def.hitR * 1.8, deep ? 0.19 : 0.09), depth: deep ? 0.92 : 0.16 },
    });
    if (partial && deep && !armored && this.sim.partialCuts) f.relaxLimb(seg);
    if (deep && !armored) this.coreReaction(f, seg, intensity);
  }

  /** Стендовая операция: отделить сегмент напрямую (кнопка события). */
  benchCrown(f: Fighter, by = -1): void {
    const h = f.rag.seg.head.cache;
    const pos = new Vector3(0, 0.062, 0).applyQuaternion(h.rot).add(h.pos);
    this.doSever(f, 'head', pos, this.sim.time, new Vector3(0.82, 0.32, 0.26), by, 1.14, null, undefined,
      { normal: new Vector3(-0.2, 1, 0.16).normalize(), height: 0.062 });
  }

  forceSever(f: Fighter, seg: SegId, by = -1): void {
    if (f.invulnerable || (isCore(seg) && (this.armorFactor(f, seg, 'cut').armored ||
        this.waistProtected(f, seg === 'pelvis' ? 'lumbar' : seg)))) return;
    // У корневого таза
    // нет родителя, поэтому освобождаем его три дочерних сустава.
    const cuts: SegId[] = seg === 'pelvis' ? ['lumbar', 'thighL', 'thighR'] : [seg];
    let separated = false;
    for (const id of cuts) {
      const s = f.rag.seg[id];
      if (!s.attached) continue;
      const pos = s.anchorSelf.clone().applyQuaternion(s.cache.rot).add(s.cache.pos);
      if (this.doSever(f, id, pos, this.sim.time, undefined, by)) separated = true;
    }
    const out = separated && isCore(seg) && f.leaveFight('out', 'Отделение на стенде', this.sim.time);
    if (f.refreshCaps(this.sim.time) || out) {
      this.sim.events.push({ type: 'status', fighter: f.id, status: f.status, reason: f.statusReason });
      f.lastEvent = `${f.name} ${f.statusReason}`;
    }
  }

  /** Стендовая операция: выбить предмет. */
  forceDisarm(f: Fighter, hand: LimbSide): void {
    const it = f.releaseItem(hand, this.sim.time);
    if (it) {
      const dir = new Vector3(0.8, 0, 0.4).normalize();
      this.flingItem(it, dir);
      this.sim.events.push({ type: 'disarm', fighter: f.id, item: it.id, pos: it.cache.pos.clone(), dir, by: -1 });
    }
    f.refreshCaps(this.sim.time);
  }

  /** Стендовая операция: необратимо отключить привод конечности. */
  forceDisable(f: Fighter, seg: SegId): void {
    const limb = limbOf(seg);
    const chain = limb ? (limb.kind === 'arm' ? ARM_CHAIN[limb.side] : LEG_CHAIN[limb.side]) : [seg];
    for (const id of chain) f.rag.seg[id].actuator = 'off';
    if (f.refreshCaps(this.sim.time)) {
      this.sim.events.push({ type: 'status', fighter: f.id, status: f.status, reason: f.statusReason });
    }
  }
}
