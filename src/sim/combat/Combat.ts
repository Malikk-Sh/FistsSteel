import { Quaternion, Vector3 } from 'three';
import type { Simulation } from '../Simulation';
import type { Fighter } from '../fighter/Fighter';
import { ARM_CHAIN, LEG_CHAIN, LimbSide, SEG_IDS, SegId, isCore, limbOf } from '../body/skeleton';
import type { Item } from '../items/Item';
import { ARMOR_PROFILES } from '../items/profiles';
import { clamp, segSegClosest } from '../math';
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
  normal: Vector3;
}

interface LimbArc {
  id: number;
  kind: 'fist' | 'kick';
  side: LimbSide;
  hitKeys: Set<string>;
}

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
 * Сбор контактов после шага физики, упорядочивание по времени встречи и последствия.
 */
export class Combat {
  readonly sim: Simulation;
  private limbArcs = new Map<number, LimbArc>();
  private severQueue: { f: Fighter; seg: SegId; pos: Vector3 }[] = [];
  private releaseQueue: { f: Fighter; hand: LimbSide; pos: Vector3 }[] = [];
  /** Защита от повторного звука для одной пары предметов. */
  private clashCooldown = new Map<string, number>();
  /** Журнал последствий (для экранов исхода и тестов). */
  readonly log: string[] = [];
  hitstopRequest = 0;
  /** Счётчики для стендовых проверок. */
  stats = { parries: 0, clashes: 0, hits: 0, severs: 0, bluntHits: 0, shieldBlocks: 0, disarms: 0 };

  constructor(sim: Simulation) {
    this.sim = sim;
  }

  newWeaponArc(f: Fighter): void {
    const h = f.caps.weaponHand;
    if (!h) return;
    const it = f.hands[h];
    if (!it) return;
    it.arcId = arcSeq++;
    it.hitKeys.clear();
    it.arcSpeedOn = true;
  }

  newLimbArc(f: Fighter, kind: 'fist' | 'kick', side: LimbSide): void {
    this.limbArcs.set(f.id, { id: arcSeq++, kind, side, hitKeys: new Set() });
  }

  private record(msg: string): void {
    this.log.push(`${this.sim.time.toFixed(2)} ${msg}`);
    if (this.log.length > 200) this.log.shift();
  }

  /** Обновление скоростей предметов и автоматическое начало дуги при новом разгоне. */
  private updateArcs(dt: number): void {
    for (const it of this.sim.items) {
      if (it.removed) continue;
      const sp = it.prevTip.distanceTo(it.tip) / dt;
      it.tipSpeed = sp;
      if (!it.held) continue;
      if (sp > 5.5 && !it.arcSpeedOn) {
        it.arcSpeedOn = true;
        it.arcId = arcSeq++;
        it.hitKeys.clear();
      } else if (sp < 2.2 && it.arcSpeedOn) {
        it.arcSpeedOn = false;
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
        if (it.arcId === 0) it.arcId = arcSeq++;
        const p = it.profile;
        out.push({
          kind: 'weapon', owner: f, item: it, cache: it.cache, a: p.activeA, b: p.activeB, r: p.activeR,
          arcKey: `w${it.arcId}`, hitKeys: it.hitKeys, damage: p.damage, refSpeed: p.refSpeed,
          torsoDose: p.torsoDose, load: p.bluntLoad, knock: p.knockback,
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
            limbSide: la.side, segId,
          });
        }
      }
    }
    return out;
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
    const n = clamp(Math.ceil(disp / 0.035), 2, 14);
    const rsum = s.r + t.r + 0.006;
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
    for (const s of surfaces) {
      for (const tg of targets) {
        if (tg.owner === s.owner) continue;
        if (tg.kind === 'seg' && !this.sim.friendlyFire && tg.owner.team === s.owner.team) continue;
        if (tg.kind === 'seg' && tg.owner.status !== 'active' && tg.owner.status !== 'surrendered') {
          // по выбывшим бить можно физически, но урон не нужен
          continue;
        }
        // грубая проверка по расстоянию
        const dx = s.cache.pos.x - tg.cache.pos.x, dz = s.cache.pos.z - tg.cache.pos.z;
        if (dx * dx + dz * dz > 9) continue;
        const c: Candidate = { s, t: tg, toi: 0, point: new Vector3(), normal: new Vector3() };
        if (this.sweep(s, tg, c)) cands.push(c);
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
      const bt = blockedAt.get(c.s);
      if (bt !== undefined && c.toi >= bt - 0.01 && c.t.kind === 'seg') continue;
      if (c.t.kind === 'seg') this.applyBodyHit(c, t);
      else {
        const key = c.s.item && c.t.item ? [c.s.item.id, c.t.item.id].sort().join('-') : `${c.s.arcKey}-${c.t.item?.id}`;
        if (!clashedPairs.has(key)) {
          clashedPairs.add(key);
          this.applyDefensive(c, t);
        }
        blockedAt.set(c.s, Math.min(bt ?? 1, c.toi));
      }
    }
    // Изменение связей после обхода.
    for (const q of this.releaseQueue) {
      const it = q.f.releaseItem(q.hand, t);
      if (it) {
        this.stats.disarms++;
        this.sim.events.push({ type: 'disarm', fighter: q.f.id, item: it.id, pos: q.pos });
        q.f.lastEvent = `${q.f.name} выронил ${it.profile.name.toLowerCase()}`;
        this.record(q.f.lastEvent);
      }
    }
    this.releaseQueue.length = 0;
    for (const q of this.severQueue) this.doSever(q.f, q.seg, q.pos, t);
    this.severQueue.length = 0;
    // Пересчёт функций всех бойцов одновременно.
    for (const f of this.sim.fighters) {
      const before = f.status;
      if (f.refreshCaps(t)) {
        this.sim.events.push({ type: 'status', fighter: f.id, status: f.status, reason: f.statusReason });
        f.lastEvent = `${f.name} ${f.statusReason}`;
        this.record(f.lastEvent);
      }
      void before;
      // падение (для пыли)
      if (f.motor.mode === 'fallen' && f.motor.modeT === 0) {
        // modeT обнуляется при входе в режим
      }
    }
    // уход в сон отделённых частей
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
    const va = s.cache.velocityAt(c.point, new Vector3());
    const vb = c.t.cache.velocityAt(c.point, new Vector3());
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

  private applyBodyHit(c: Candidate, t: number): void {
    const s = c.s;
    const f = c.t.owner;
    const seg = c.t.seg!;
    const key = `${s.arcKey}:${f.id}:${seg}`;
    if (s.hitKeys.has(key)) return;
    const raw = this.intensity(c);
    const { cutOk, vrel } = raw;
    if (raw.I < 0.25) return; // покоящееся лезвие и касание не наносят урона
    s.hitKeys.add(key);
    const I = raw.I * (s.owner.spec.power ?? 1);
    let dmg: 'cut' | 'blunt' = s.damage;
    let load = s.load;
    let dose = s.torsoDose;
    if (dmg === 'cut' && !cutOk) {
      // удар плоскостью — дробящий без отделения
      dmg = 'blunt';
      load = 30;
      dose *= 0.5;
    }
    const { k: mat, armored } = this.armorFactor(f, seg, dmg);
    const segS = f.rag.seg[seg];
    // отдача
    const kdir = vrel.lengthSq() > 1e-6 ? vrel.clone().normalize() : c.normal.clone();
    kdir.y = Math.max(kdir.y, -0.2);
    const kImp = (s.kind === 'weapon' ? 9 : 6) * s.knock * I;
    segS.cache.body.applyImpulseAtPoint(kdir.multiplyScalar(kImp), c.point, true);
    // броня теряет запас
    const ar = f.armor.get(seg);
    if (ar && !ar.broken) {
      ar.durability -= (s.load >= 80 ? 45 : s.kind === 'weapon' ? 15 : 5) * I;
      if (ar.durability <= 0) {
        ar.durability = 0;
        ar.broken = true;
        this.sim.events.push({ type: 'armorBreak', fighter: f.id, seg, pos: c.point.clone() });
        this.record(`${f.name}: ${ARMOR_PROFILES[ar.kind].name.toLowerCase()} расколот`);
      }
    }
    this.stats.hits++;
    if (dmg === 'blunt') this.stats.bluntHits++;
    f.lastHitAt = t;
    f.lastInjury = { seg, at: t, kind: dmg };
    this.sim.events.push({ type: 'hit', pos: c.point.clone(), fighter: f.id, seg, intensity: I, dmg, armored, by: s.owner.id, source: s.kind });
    // прерывание подбора
    f.arms.reachItem = null;
    if (isCore(seg)) {
      // единый лимит на корпус за дугу
      const coreKey = `${s.arcKey}:${f.id}:core`;
      if (s.hitKeys.has(coreKey)) return;
      s.hitKeys.add(coreKey);
      const d = dose * I * mat;
      if (!f.invulnerable) f.stability = Math.max(0, f.stability - d);
      if (dmg === 'blunt' && (s.load >= 80 || s.kind === 'kick')) f.motor.staggerUntil = t + (s.load >= 80 ? 0.5 : 0.3);
      if (I > 1.0 && dmg === 'cut') f.motor.staggerUntil = t + 0.2;
      f.lastEvent = `${s.owner.name} попал по корпусу (${f.name})`;
      return;
    }
    // конечность
    if (f.invulnerable) return;
    if (dmg === 'cut') {
      segS.integrity -= 80 * I * mat;
      if (segS.integrity <= 0 && !this.severQueue.some((q) => q.f === f && q.seg === seg)) {
        this.severQueue.push({ f, seg, pos: c.point.clone() });
      }
    } else {
      segS.load += load * I * mat;
      segS.loadPause = t + 0.6;
      const limb = limbOf(seg);
      const chain = limb ? (limb.kind === 'arm' ? ARM_CHAIN[limb.side] : LEG_CHAIN[limb.side]) : [seg];
      if (segS.load >= 100) {
        for (const id of chain) f.rag.seg[id].actuator = 'off';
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
    // попадание по рабочей кисти расходует хват
    const limb = limbOf(seg);
    if (limb && limb.kind === 'arm' && f.hands[limb.side]) {
      this.drainGrip(f, limb.side, (s.load >= 80 ? 65 : 22) * I, c.point, t);
    }
  }

  private drainGrip(f: Fighter, hand: LimbSide, amount: number, pos: Vector3, t: number): void {
    if (!f.hands[hand]) return;
    f.grip[hand] -= amount;
    f.gripPauseUntil[hand] = t + 0.6;
    if (f.grip[hand] <= 0 && !this.releaseQueue.some((q) => q.f === f && q.hand === hand)) {
      f.grip[hand] = 0;
      this.releaseQueue.push({ f, hand, pos: pos.clone() });
    }
  }

  /** Встреча с защитным предметом: отбив, обычный звон, щит. */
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
    if (tg.kind === 'shield') {
      // щит гасит удар по закрытой зоне, если кисть удержала предмет
      this.stats.shieldBlocks++;
      const side = def.hands.L === tg.item ? 'L' : 'R';
      this.drainGrip(def, side, (s.load >= 80 ? 65 : 14) * I, c.point, t);
      const n = c.normal.clone();
      tg.cache.body.applyImpulseAtPoint(vrel.clone().multiplyScalar(0.35 * s.cache.mass * clamp(I, 0, 1.2)), c.point, true);
      // отскок атакующей поверхности
      s.cache.body.applyImpulseAtPoint(n.multiplyScalar(-Math.sign(vrel.dot(c.normal) || 1) * 1.2 * I * s.cache.mass), c.point, true);
      if (!quiet) this.sim.events.push({ type: 'clash', pos: c.point.clone(), intensity: I, parry: false, attacker: att.id, defender: def.id, material: 'shield' });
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
    const aWin = att.arms.parryActive(t) && wa.profile.parry !== null;
    const bWin = def.arms.parryActive(t) && wb.profile.parry !== null;
    let parry = false;
    let parrier: Fighter | null = null;
    let victim: Fighter | null = null;
    let victimItem: Item | null = null;
    if (crossing && movingBoth && aWin !== bWin) {
      parry = true;
      parrier = aWin ? att : def;
      victim = aWin ? def : att;
      victimItem = aWin ? wb : wa;
    }
    this.stats.clashes++;
    if (parry && parrier && victim && victimItem) {
      this.stats.parries++;
      // входящий взмах отклоняется, ведущая рука нападающего задерживается
      const vv = victimItem.cache.velocityAt(c.point, new Vector3());
      const dir = vv.clone().multiplyScalar(-1);
      dir.addScaledVector(c.normal, vv.dot(c.normal) > 0 ? -1 : 1).normalize();
      victimItem.body.applyImpulseAtPoint(dir.multiplyScalar(4.5 * victimItem.cache.mass), c.point, true);
      victim.arms.onParried(t);
      const vh = victim.hands.L === victimItem ? 'L' : 'R';
      this.drainGrip(victim, vh, 35, c.point, t);
      this.hitstopRequest = Math.max(this.hitstopRequest, 0.045);
      parrier.lastEvent = `${parrier.name} отбил удар`;
      this.record(parrier.lastEvent);
      this.sim.events.push({ type: 'clash', pos: c.point.clone(), intensity: Math.max(I, 0.8), parry: true, attacker: victim.id, defender: parrier.id, material: 'metal' });
      return;
    }
    // обычный контакт: решатель разводит тела, мелкий отскок обоих клинков
    if (I >= 0.12) {
      const n = c.normal.clone();
      const k = 1.0 * clamp(I, 0, 1.2);
      wa.body.applyImpulseAtPoint(n.clone().multiplyScalar(-k * wa.cache.mass), c.point, true);
      wb.body.applyImpulseAtPoint(n.clone().multiplyScalar(k * wb.cache.mass), c.point, true);
      // хват: эталон обычного столкновения мечей — 22, молота — 65
      const ha = att.hands.L === wa ? 'L' : 'R';
      const hb = def.hands.L === wb ? 'L' : 'R';
      this.drainGrip(def, hb, wa.profile.clashGrip * clamp(I, 0, 1.3) * (wa.profile.weight / Math.max(wb.profile.weight, 0.5)) ** 0.5, c.point, t);
      this.drainGrip(att, ha, wb.profile.clashGrip * clamp(I, 0, 1.3) * 0.5, c.point, t);
    }
    if (!quiet) this.sim.events.push({ type: 'clash', pos: c.point.clone(), intensity: I, parry: false, attacker: att.id, defender: def.id, material: 'metal' });
  }

  /** Отделение сегмента: один раз, на ближайшем разрешённом стыке. */
  private doSever(f: Fighter, seg: SegId, pos: Vector3, t: number): void {
    const s = f.rag.seg[seg];
    if (!s.attached) return;
    const list = f.rag.sever(seg);
    if (list.length === 0) return;
    this.stats.severs++;
    // предметы в отделённых кистях освобождаются на этом же шаге
    for (const side of ['L', 'R'] as LimbSide[]) {
      const hand = ARM_CHAIN[side][2];
      if (list.includes(hand) && f.hands[side]) {
        const it = f.releaseItem(side, t);
        if (it) this.sim.events.push({ type: 'disarm', fighter: f.id, item: it.id, pos: pos.clone() });
      }
    }
    // снять цели с отсутствующей ветви
    for (const id of list) {
      f.rag.seg[id].muscleScale = 0;
      f.rag.extra[id].length = 0;
    }
    f.lastInjury = { seg, at: t, kind: 'sever' };
    this.sim.events.push({ type: 'sever', pos: pos.clone(), fighter: f.id, seg, segs: list });
    const names: Record<string, string> = { upperArm: 'руку', foreArm: 'предплечье', hand: 'кисть', thigh: 'ногу', shin: 'голень', foot: 'стопу' };
    const base = seg.replace(/[LR]$/, '');
    f.lastEvent = `${f.name} потерял ${names[base] ?? 'часть тела'}`;
    this.record(f.lastEvent);
  }

  /** Стендовая операция: отделить сегмент напрямую (кнопка события). */
  forceSever(f: Fighter, seg: SegId): void {
    this.doSever(f, seg, f.rag.seg[seg].cache.pos.clone(), this.sim.time);
    if (f.refreshCaps(this.sim.time)) {
      this.sim.events.push({ type: 'status', fighter: f.id, status: f.status, reason: f.statusReason });
      f.lastEvent = `${f.name} ${f.statusReason}`;
    }
  }

  /** Стендовая операция: выбить предмет. */
  forceDisarm(f: Fighter, hand: LimbSide): void {
    const it = f.releaseItem(hand, this.sim.time);
    if (it) {
      this.sim.events.push({ type: 'disarm', fighter: f.id, item: it.id, pos: it.cache.pos.clone() });
      // предмет получает скорость из физического состояния
      it.body.applyImpulse({ x: 0.8, y: 1.5, z: 0.4 }, true);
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
