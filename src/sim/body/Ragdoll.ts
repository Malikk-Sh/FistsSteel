import RAPIER from '@dimforge/rapier3d-compat';
import { Quaternion, Vector3 } from 'three';
import { BodyCache, PhysicsWorld } from '../physics';
import { DEBRIS_GROUPS, fighterGroups } from '../constants';
import { Sym3, rotVecFromQuat, quatFromYaw } from '../math';
import { SEG_IDS, SegDef, SegId, Skeleton, subtreeOf } from './skeleton';
import { ConeStop, JointAngles, JOINTS, installStops, limitTarget } from './JointLimits';

export type ActuatorState = 'ok' | 'weak' | 'off';

export class Segment {
  readonly id: SegId;
  readonly def: SegDef;
  readonly cache: BodyCache;
  collider: RAPIER.Collider;
  /** Разрез внутри звена: плоскость y = cutY в системе звена (звено укорочено до неё), иначе null. */
  cutY: number | null = null;
  pieceParent?: BodyCache;
  readonly stop = new ConeStop();
  joint: RAPIER.ImpulseJoint | null = null;
  /** Связан ли сегмент с тазом своего бойца. */
  attached = true;
  /** Сегмент — место разреза (на нём рисуется заглушка стыка со стороны родителя). */
  cutHere = false;
  readonly relTarget = new Quaternion();
  /** Множитель силы привода на текущий тик (задаёт контроллер позы). */
  muscleScale = 1;
  actuator: ActuatorState = 'ok';
  weakTimer = 0;
  /** Временное дробящее отключение до этого времени. */
  offUntil = Infinity;
  /** Поверхностные следы и глубокие прорубы на звене (без счёта здоровья — для подсказок и HUD). */
  scratches = 0;
  deepCuts = 0;
  load = 0;
  loadPause = 0;
  readonly anchorParent = new Vector3();
  readonly anchorSelf = new Vector3();
  /** Ось шарнира в локальных координатах родителя (для колена/локтя). */
  readonly hingeAxis = new Vector3(1, 0, 0);

  constructor(id: SegId, def: SegDef, cache: BodyCache, collider: RAPIER.Collider) {
    this.id = id;
    this.def = def;
    this.cache = cache;
    this.collider = collider;
  }

  get pos(): Vector3 {
    return this.cache.pos;
  }
  get rot(): Quaternion {
    return this.cache.rot;
  }
}

const ankle = new JointAngles();
const _e = new Vector3();
const _w = new Vector3();
const _dw = new Vector3();
const _r = new Vector3();
const _lin = new Vector3();
const _ang = new Vector3();
const _L = new Vector3();
const _P = new Vector3();
const _pivot = new Vector3();
const _axis = new Vector3();
const _axis2 = new Vector3();
const _q = new Quaternion();
const _qd = new Quaternion();
const _sym = new Sym3();

export interface MuscleTuning {
  /** Доля реактивного момента, передаваемая родителю (1 — полностью внутренняя мышца). */
  reaction: number;
  recovery?: boolean;
  predictFall?: number;
  striding?: boolean;
  /** Приведённая инерция для стыков с реакцией (пассивное лежание, подъём): гасит раскачку лёгкого таза. */
  reducedInertia?: boolean;
  /** Отдельная доля реакции для ног (если задана). */
  reactionLegs?: number;
  /** Скорость отслеживания желаемой угловой скорости, 1/с. */
  damping?: number;
}

/** Обломок после разреза внутри длинного звена: дальняя часть звена вместе с дочерней ветвью. */
export interface Piece {
  /** Звено, от которого отрезан обломок. */
  readonly seg: SegId;
  readonly cache: BodyCache;
  /** Начало системы обломка в системе звена в момент разреза (повороты совпадают). */
  readonly offset: Vector3;
  /** Плоскость разреза в системе звена. */
  readonly cutY: number;
  /** Радиус сечения капсулы в месте разреза. */
  readonly r: number;
}

/**
 * Активный рэгдолл: 16 динамических тел, шарниры Rapier и приводы.
 * Привод — устойчивый ПД-регулятор в пространстве суставов с ограниченным усилием.
 */
export class Ragdoll {
  readonly sk: Skeleton;
  readonly pw: PhysicsWorld;
  readonly slot: number;
  readonly seg: Record<SegId, Segment>;
  /** Дополнительные тела, жёстко связанные с сегментом (предметы в кисти). */
  readonly extra: Record<SegId, BodyCache[]>;
  /** Учитывать ли предметы кисти в приводах руки (false — предмет ведёт собственный сервопривод). */
  readonly extraDriven: Record<SegId, boolean> = {} as Record<SegId, boolean>;
  readonly tuning: MuscleTuning = { reaction: 0.0 };
  /** Обломки разрезов внутри звеньев (отображаются отдельно, в бою не участвуют). */
  readonly pieces: Piece[] = [];
  private removed = false;

  constructor(pw: PhysicsWorld, sk: Skeleton, slot: number, pos: Vector3, yaw: number) {
    this.pw = pw;
    this.sk = sk;
    this.slot = slot;
    const world = pw.world;
    const rot = quatFromYaw(yaw);
    const seg = {} as Record<SegId, Segment>;
    const extra = {} as Record<SegId, BodyCache[]>;
    const groups = fighterGroups(slot);

    for (const id of SEG_IDS) {
      const d = sk.defs[id];
      const wc = d.center.clone().applyQuaternion(rot).add(pos);
      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(wc.x, wc.y, wc.z)
          .setRotation(rot)
          .setLinearDamping(0.08)
          .setAngularDamping(0.6)
          .setCanSleep(true),
      );
      let cd: RAPIER.ColliderDesc;
      const sh = d.shape;
      if (sh.kind === 'capsule') {
        const axis = sh.b.clone().sub(sh.a);
        const half = axis.length() / 2;
        const c = sh.a.clone().add(sh.b).multiplyScalar(0.5);
        cd = RAPIER.ColliderDesc.capsule(Math.max(half, 0.001), sh.r).setTranslation(c.x, c.y, c.z);
        if (half > 1e-4) {
          const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), axis.normalize());
          cd.setRotation(q);
        }
      } else if (sh.kind === 'box') {
        cd = RAPIER.ColliderDesc.roundCuboid(sh.h.x, sh.h.y, sh.h.z, sh.round).setTranslation(sh.c.x, sh.c.y, sh.c.z);
      } else {
        cd = RAPIER.ColliderDesc.ball(sh.r).setTranslation(sh.c.x, sh.c.y, sh.c.z);
      }
      cd.setMass(d.mass)
        .setFriction(id.startsWith('foot') ? 1.0 : 0.7)
        .setRestitution(0.0)
        .setCollisionGroups(groups);
      const collider = world.createCollider(cd, body);
      const cache = new BodyCache(body);
      seg[id] = new Segment(id, d, cache, collider);
      extra[id] = [];
    }
    // Шарниры.
    for (const id of SEG_IDS) {
      const d = sk.defs[id];
      if (!d.parent) continue;
      const p = sk.defs[d.parent];
      const s = seg[id];
      s.anchorParent.copy(d.joint).sub(p.center);
      s.anchorSelf.copy(d.joint).sub(d.center);
      let jd: RAPIER.JointData;
      if (d.jointType === 'hinge') {
        jd = RAPIER.JointData.revolute(s.anchorParent, s.anchorSelf, { x: 1, y: 0, z: 0 });
      } else {
        jd = RAPIER.JointData.spherical(s.anchorParent, s.anchorSelf);
      }
      const j = world.createImpulseJoint(jd, seg[d.parent].cache.body, s.cache.body, true);
      j.setContactsEnabled(false);
      if (id !== 'pelvis') installStops(world, j, JOINTS[id]);
      s.joint = j;
      s.relTarget.identity();
    }
    this.seg = seg;
    this.extra = extra;
  }

  readAll(): void {
    for (const id of SEG_IDS) {
      const s = this.seg[id];
      s.cache.read();
      for (const e of this.extra[id]) e.read();
    }
    for (const p of this.pieces) p.cache.read();
  }

  markStep(): void {
    for (const id of SEG_IDS) this.seg[id].cache.markStep();
    for (const p of this.pieces) p.cache.markStep();
  }

  markRender(): void {
    for (const id of SEG_IDS) this.seg[id].cache.markRender();
    for (const p of this.pieces) p.cache.markRender();
  }

  isAttached(id: SegId): boolean {
    return this.seg[id].attached;
  }

  /** Тела поддерева (только прикреплённые) + предметы в кистях поддерева. */
  subtreeBodies(id: SegId, out: BodyCache[] = []): BodyCache[] {
    const s = this.seg[id];
    if (!s.attached) return out;
    out.push(s.cache);
    if (!this.extraDriven[id]) for (const e of this.extra[id]) out.push(e);
    for (const c of this.sk.children[id]) this.subtreeBodies(c, out);
    return out;
  }

  /** Мировая позиция стыка сегмента с родителем (по родителю). */
  jointWorld(id: SegId, out = new Vector3()): Vector3 {
    const s = this.seg[id];
    const p = this.sk.defs[id].parent;
    if (!p) return out.copy(s.cache.com);
    return (s.pieceParent ?? this.seg[p].cache).localToWorld(s.anchorParent, out);
  }

  /** Мировая точка в локальных координатах сегмента. */
  pointWorld(id: SegId, local: Vector3, out = new Vector3()): Vector3 {
    return this.seg[id].cache.localToWorld(local, out);
  }

  /** Привести все прикреплённые сегменты в движение приводами. */
  applyMuscles(dt: number, relaxed?: SegId): void {
    for (const id of SEG_IDS) {
      if (id === relaxed) continue;
      const s = this.seg[id];
      const d = s.def;
      if (!d.parent || !s.attached) continue;
      const p = this.seg[d.parent];
      if (!p.attached) continue;
      let k = s.muscleScale;
      if (s.actuator === 'off') continue;
      if (s.actuator === 'weak') k *= 0.3;
      const strength = d.strength * k;
      if (strength <= 0.01) continue;
      if (id !== 'pelvis') limitTarget(JOINTS[id], s.relTarget);
      this.driveJoint(s, p, strength, d.freq, dt);
    }
    this.applyLimits(dt);
  }

  private landingBudget = 0;

  private loadedAnkle(id: 'footL' | 'footR'): boolean {
    const s = this.seg[id];
    if (!s.attached || !s.joint || !s.def.parent) return false;
    const profile = JOINTS[id];
    const parent = s.pieceParent ?? this.seg[s.def.parent].cache;
    const r = ankle.measure(profile, parent.rot, s.cache.rot);
    return r.swing > r.radius + profile.soft * 0.5 && this.pw.touchesGround(s.collider);
  }

  /** A wedged sole and the angular stop compete in the same solver island.
   * Keep the extra work local to a loaded fall, with a short contact hysteresis. */
  supportLanding(falling: boolean): void {
    if (!falling && !this.landingBudget) return;
    const wasLoaded = this.landingBudget > 0;
    const pelvis = this.seg.pelvis.cache;
    // Once folded low, the thigh or hand can take the load. Starting a new
    // boost there can drive a lateral landing into the opposite hip.
    const descending = pelvis.lin.y < 0 && pelvis.pos.y > this.sk.hipY * 0.5;
    if (!falling) this.landingBudget = 0;
    else if ((wasLoaded || descending)
      && (this.loadedAnkle('footL') || this.loadedAnkle('footR'))) this.landingBudget = 6;
    else if (wasLoaded) this.landingBudget--;
    const loaded = this.landingBudget > 0;
    if (loaded !== wasLoaded) pelvis.body.setAdditionalSolverIterations(loaded ? 16 : 0);
  }

  /** Passive joint viscosity for the irreversible loss of control. Rapier
   * solves equal and opposite angular resistance alongside floor friction.
   * Zero target speed, no position target or spring towards the bind pose. */
  beginPassiveFall(): void {
    this.landingBudget = 0;
    const pelvis = this.seg.pelvis.cache, chest = this.seg.chest;
    // Keep forward rolls free. Strong drag when the shoulders are already
    // overtaking the hips can leave the pelvis propped up on both knees.
    const forward = _e.set(0, 0, 1).applyQuaternion(pelvis.rot);
    const lead = chest.attached ? _w.subVectors(chest.cache.lin, pelvis.lin).dot(forward) : 0;
    const rolling = Math.min(1, Math.max(0, (lead - 0.2) / 0.25));
    const drag = 2 - 1.75 * rolling;
    pelvis.body.setAdditionalSolverIterations(Math.round(12 * (1 - rolling)));
    const raw = this.pw.world.impulseJoints.raw;
    for (const id of SEG_IDS) {
      const s = this.seg[id];
      if (!s.attached || !s.joint) continue;
      const end = s.def.jointType === 'hinge' ? 3 : 5;
      for (let axis = 3; axis <= end; axis++) {
        raw.jointConfigureMotorModel(s.joint.handle, axis, 1); // RawMotorModel.ForceBased
        raw.jointConfigureMotorVelocity(s.joint.handle, axis, 0, drag);
      }
    }
  }

  applyLimits(dt: number): void {
    // Limits belong to the surviving physical link, independent of muscles and root membership.
    for (const id of SEG_IDS) {
      const s = this.seg[id];
      if (id === 'pelvis' || !s.joint || !s.def.parent) continue;
      const parent = s.pieceParent ?? this.seg[s.def.parent].cache;
      const passive = this.tuning.recovery || !!this.tuning.reaction || !s.attached ||
        s.actuator === 'off' || s.muscleScale < 0.01;
      // Anticipate one and a half integration steps only at driven ankles. The existing
      // unilateral cone brake ignores inward motion and the passive chains.
      const stride = this.tuning.striding && !passive && (id === 'footL' || id === 'footR');
      const forecast = stride ? 1.5 : s.attached ? this.tuning.predictFall ?? 0 : 0;
      s.stop.update(this.pw.world, s.joint, JOINTS[id], parent, s.cache, dt, passive, forecast);
    }
  }

  private bodiesTmp: BodyCache[] = [];

  private driveJoint(s: Segment, p: Segment, strength: number, freq: number, dt: number): void {
    // Желаемая мировая ориентация: фактический родитель * относительная цель.
    _qd.copy(p.cache.rot).multiply(s.relTarget);
    _q.copy(s.cache.rot).invert();
    _qd.multiply(_q);
    rotVecFromQuat(_qd, _e);
    // С реакцией на родителя берём живые скорости: импульсы предыдущих стыков в этом же проходе
    // уже изменили их (последовательный решатель). Без реакции — кэш шага, как прежде.
    if (this.tuning.recovery || this.reactionFor(s.id) > 0) {
      const wa = s.cache.body.angvel(), wb = p.cache.body.angvel();
      _w.set(wa.x - wb.x, wa.y - wb.y, wa.z - wb.z);
    } else _w.subVectors(s.cache.ang, p.cache.ang);
    if (s.def.jointType === 'hinge') {
      _axis.copy(s.hingeAxis).applyQuaternion(p.cache.rot);
      const ea = _e.dot(_axis);
      const wa = _w.dot(_axis);
      _e.copy(_axis).multiplyScalar(ea);
      _w.copy(_axis).multiplyScalar(wa);
    }
    // Сервопривод скорости: желаемая относительная угловая скорость растёт с ошибкой,
    // но не превышает ту, которую мышца успеет погасить с доступным моментом (без колебаний при насыщении).
    const eMag = _e.length();
    let I = 1e-3;
    if (eMag > 1e-6) {
      _axis.copy(_e).multiplyScalar(1 / eMag);
      I = Math.max(this.subtreeInertiaAlong(s.id, _axis), 1e-4);
    } else if (_w.lengthSq() > 1e-10) {
      _axis.copy(_w).normalize();
      I = Math.max(this.subtreeInertiaAlong(s.id, _axis), 1e-4);
    }
    const alpha = strength / I;
    const kv = freq * 0.85;
    const wd = Math.min(kv * eMag, Math.sqrt(2 * alpha * 0.75 * eMag), this.tuning.recovery ? 4.5 : 38);
    const gain = 1 - Math.exp(-(this.tuning.damping ?? 48) * dt);
    if (eMag > 1e-6) _dw.copy(_e).multiplyScalar(wd / eMag).sub(_w).multiplyScalar(gain);
    else _dw.copy(_w).multiplyScalar(-gain);
    // С реакцией на родителя относительная скорость меняется и за счёт родителя:
    // берём приведённую инерцию, иначе лёгкий таз под тяжёлым поддеревом раскачивается (рывки лёжа).
    const react = this.reactionFor(s.id);
    if (p && react > 0 && this.tuning.reducedInertia && _dw.lengthSq() > 1e-12) {
      _axis2.copy(_dw).normalize();
      const Ip = Math.max(this.bodyInertiaAbout(p.cache, _axis2, s.id), 1e-4);
      const Is = Math.max(this.subtreeInertiaAlong(s.id, _axis2), 1e-4);
      _dw.multiplyScalar(Ip / (Ip + Is * react));
    }
    this.rotateSubtree(s.id, p, _dw, strength * dt);
  }

  reactionFor(id: SegId): number {
    if (this.tuning.reactionLegs !== undefined && (id.startsWith('thigh') || id.startsWith('shin') || id.startsWith('foot'))) return this.tuning.reactionLegs;
    return this.tuning.reaction;
  }

  /** Момент инерции одного тела относительно оси dir через стык сегмента id. */
  bodyInertiaAbout(b: BodyCache, dir: Vector3, id: SegId): number {
    this.jointWorld(id, _pivot);
    _sym.reset();
    b.addWorldInertia(_sym);
    _sym.mulVec(dir, _ang);
    _r.subVectors(b.com, _pivot);
    _lin.crossVectors(dir, _r);
    return dir.dot(_ang) + b.mass * _lin.lengthSq();
  }

  /** Момент инерции поддерева относительно оси dir через стык. */
  subtreeInertiaAlong(id: SegId, dir: Vector3): number {
    const bodies = this.subtreeBodies(id, (this.bodiesTmp.length = 0, this.bodiesTmp));
    this.jointWorld(id, _pivot);
    let I = 0;
    for (const b of bodies) {
      _sym.reset();
      b.addWorldInertia(_sym);
      _sym.mulVec(dir, _ang);
      I += dir.dot(_ang);
      _r.subVectors(b.com, _pivot);
      _lin.crossVectors(dir, _r);
      I += b.mass * _lin.lengthSq();
    }
    return I;
  }

  /**
   * Повернуть поддерево сегмента как жёсткое целое вокруг стыка на dω,
   * ограничив угловой импульс maxL. Реакция передаётся родителю.
   */
  rotateSubtree(id: SegId, parent: Segment | null, dw: Vector3, maxL: number): void {
    const bodies = this.subtreeBodies(id, (this.bodiesTmp.length = 0, this.bodiesTmp));
    if (bodies.length === 0) return;
    this.jointWorld(id, _pivot);
    _L.set(0, 0, 0);
    _P.set(0, 0, 0);
    for (const b of bodies) {
      _sym.reset();
      b.addWorldInertia(_sym);
      _sym.mulVec(dw, _ang);
      _r.subVectors(b.com, _pivot);
      _lin.crossVectors(dw, _r).multiplyScalar(b.mass);
      _L.add(_ang);
      _L.add(_r.cross(_lin));
      _P.add(_lin);
    }
    const lmag = _L.length();
    const scale = lmag > maxL && lmag > 1e-9 ? maxL / lmag : 1;
    for (const b of bodies) {
      _sym.reset();
      b.addWorldInertia(_sym);
      _sym.mulVec(dw, _ang).multiplyScalar(scale);
      _r.subVectors(b.com, _pivot);
      _lin.crossVectors(dw, _r).multiplyScalar(b.mass * scale);
      b.body.applyTorqueImpulse(_ang, true);
      b.body.applyImpulse(_lin, true);
    }
    const react = this.reactionFor(id);
    if (parent && react > 0) {
      const k = -scale * react;
      _P.multiplyScalar(k);
      _L.multiplyScalar(k);
      parent.cache.body.applyImpulseAtPoint(_P, _pivot, true);
      parent.cache.body.applyTorqueImpulse(_L, true);
    }
  }

  /** Жёсткий поворот группы тел вокруг точки (внешний момент, например опорный). */
  rotateGroup(bodies: BodyCache[], pivot: Vector3, dw: Vector3, maxL: number): number {
    _L.set(0, 0, 0);
    for (const b of bodies) {
      _sym.reset();
      b.addWorldInertia(_sym);
      _sym.mulVec(dw, _ang);
      _r.subVectors(b.com, pivot);
      _lin.crossVectors(dw, _r).multiplyScalar(b.mass);
      _L.add(_ang).add(_r.cross(_lin));
    }
    const lmag = _L.length();
    const scale = lmag > maxL && lmag > 1e-9 ? maxL / lmag : 1;
    for (const b of bodies) {
      _sym.reset();
      b.addWorldInertia(_sym);
      _sym.mulVec(dw, _ang).multiplyScalar(scale);
      _r.subVectors(b.com, pivot);
      _lin.crossVectors(dw, _r).multiplyScalar(b.mass * scale);
      b.body.applyTorqueImpulse(_ang, true);
      b.body.applyImpulse(_lin, true);
    }
    return scale;
  }

  /** Одинаковое изменение скорости группы тел. */
  pushGroup(bodies: BodyCache[], dv: Vector3): void {
    for (const b of bodies) {
      _lin.copy(dv).multiplyScalar(b.mass);
      b.body.applyImpulse(_lin, true);
    }
  }

  /**
   * Отделить сегмент от родителя. Возвращает список отделённых сегментов (вся дистальная ветвь).
   */
  sever(id: SegId): SegId[] {
    const s = this.seg[id];
    if (!s.attached || !s.joint) return [];
    this.pw.world.removeImpulseJoint(s.joint, true);
    s.joint = null;
    s.cutHere = true;
    const list = subtreeOf(this.sk, id).filter((x) => this.seg[x].attached);
    for (const x of list) {
      const sx = this.seg[x];
      sx.attached = false;
      sx.collider.setCollisionGroups(DEBRIS_GROUPS);
      sx.cache.body.setAngularDamping(1.2);
      sx.cache.body.setLinearDamping(0.25);
    }
    return list;
  }

  /**
   * Разрез внутри длинного звена (плечо, предплечье, бедро, голень) на доле t от ближнего стыка:
   * звено укорачивается до плоскости разреза, дальняя часть становится отдельным телом вместе
   * с дочерней ветвью. Возвращает отделённые сегменты (дочернюю ветвь) или null, если разрез невозможен.
   */
  severMid(id: SegId, t: number): SegId[] | null {
    const s = this.seg[id];
    const sh = s.def.shape;
    if (!s.attached || sh.kind !== 'capsule' || s.cutY !== null) return null;
    const kids = this.sk.children[id].filter((c) => this.seg[c].attached && this.seg[c].joint);
    if (kids.length === 0) return null;
    const world = this.pw.world;
    const body = s.cache.body;
    const yTop = s.def.hitA.y;
    const yBot = s.def.hitB.y;
    if (yTop - yBot < 0.04) return null;
    const yc = yTop + (yBot - yTop) * Math.min(0.88, Math.max(0.12, t));
    const r = sh.r;
    const m = s.cache.mass;
    const frac = (yTop - yc) / (yTop - yBot);
    // культя: укороченная капсула от ближнего стыка до разреза
    const groups = s.collider.collisionGroups();
    const friction = s.collider.friction();
    world.removeCollider(s.collider, true);
    const h1 = Math.max((yTop - yc) / 2, 0.001);
    s.collider = world.createCollider(
      RAPIER.ColliderDesc.capsule(h1, r).setTranslation(0, (yTop + yc) / 2, 0).setMass(m * frac).setFriction(friction).setRestitution(0).setCollisionGroups(groups),
      body,
    );
    s.cache.refreshMass();
    // обломок: дальняя часть звена, та же ориентация, скорость точки звена
    const cp = new Vector3(0, (yc + yBot) / 2, 0);
    const wp = cp.clone().applyQuaternion(s.cache.rot).add(s.cache.pos);
    const v = s.cache.velocityAt(wp, new Vector3());
    const pb = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(wp.x, wp.y, wp.z)
        .setRotation(s.cache.rot)
        .setLinvel(v.x, v.y, v.z)
        .setAngvel(s.cache.ang)
        .setLinearDamping(0.25)
        .setAngularDamping(1.2),
    );
    world.createCollider(
      RAPIER.ColliderDesc.capsule(Math.max((yc - yBot) / 2, 0.001), r).setMass(m * (1 - frac)).setFriction(0.7).setRestitution(0).setCollisionGroups(DEBRIS_GROUPS),
      pb,
    );
    const pc = new BodyCache(pb);
    // дочерняя ветвь переходит на обломок (свободный шарнир)
    const list: SegId[] = [];
    for (const c of kids) {
      const cs = this.seg[c];
      world.removeImpulseJoint(cs.joint!, true);
      cs.pieceParent = pc;
      cs.anchorParent.sub(cp);
      const jd = cs.def.jointType === 'hinge'
        ? RAPIER.JointData.revolute(cs.anchorParent, cs.anchorSelf, cs.hingeAxis)
        : RAPIER.JointData.spherical(cs.anchorParent, cs.anchorSelf);
      const j = world.createImpulseJoint(jd, pb, cs.cache.body, true);
      j.setContactsEnabled(false);
      cs.joint = j;
      if (c !== 'pelvis') installStops(world, j, JOINTS[c]);
      for (const x of subtreeOf(this.sk, c).filter((y) => this.seg[y].attached)) {
        const sx = this.seg[x];
        sx.attached = false;
        sx.collider.setCollisionGroups(DEBRIS_GROUPS);
        sx.cache.body.setAngularDamping(1.2);
        sx.cache.body.setLinearDamping(0.25);
        list.push(x);
      }
    }
    // попадания по культе — только по оставшейся части
    s.def.hitB.set(0, yc, 0);
    s.cutY = yc;
    this.pieces.push({ seg: id, cache: pc, offset: cp, cutY: yc, r });
    return list;
  }

  /** Сделать все сегменты обломками (для удаления бойца без пересоздания мира). */
  totalMass(): number {
    let m = 0;
    for (const id of SEG_IDS) {
      if (this.seg[id].attached) m += this.seg[id].cache.mass;
      for (const e of this.extra[id]) m += e.mass;
    }
    return m;
  }

  dispose(): void {
    if (this.removed) return;
    this.removed = true;
    const world = this.pw.world;
    for (const id of SEG_IDS) {
      const s = this.seg[id];
      if (s.joint) {
        world.removeImpulseJoint(s.joint, false);
        s.joint = null;
      }
    }
    for (const id of SEG_IDS) world.removeRigidBody(this.seg[id].cache.body);
    for (const p of this.pieces) world.removeRigidBody(p.cache.body);
  }
}
