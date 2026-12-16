import RAPIER from '@dimforge/rapier3d-compat';
import { Quaternion, Vector3 } from 'three';
import { DT, GRAVITY, GROUND_GROUPS, WALL_GROUPS, G_BLADE_FLOOR, G_HELD0, MAX_FIGHTER_SLOTS, BLADE_GROUND_DEPTH, groups } from './constants';
import { Sym3 } from './math';

export type Rapier = typeof RAPIER;
export { RAPIER };

let ready: Promise<Rapier> | null = null;
export function initPhysics(): Promise<Rapier> {
  if (!ready) {
    ready = (async () => {
      await RAPIER.init();
      return RAPIER;
    })();
  }
  return ready;
}

export type Surface = 'sand' | 'stone' | 'metal';
export interface ArenaGeom {
  surface?: Surface;
  radius: number;
  /** Высота видимого бортика (физическая стенка выше). */
  curbHeight: number;
}

export class PhysicsWorld {
  readonly world: RAPIER.World;
  readonly eventQueue: RAPIER.EventQueue;
  readonly arena: ArenaGeom;
  private disposed = false;
  groundCollider!: RAPIER.Collider;
  bladeGroundCollider!: RAPIER.Collider;

  /** Centre of the loaded patch in world space, sampled after the solver. */
  solePoint(c: RAPIER.Collider, out: Vector3): boolean {
    let count = 0;
    out.set(0, 0, 0);
    this.world.contactPair(this.groundCollider, c, m => {
      for (let i = 0; i < m.numSolverContacts(); i++) {
        const p = m.solverContactPoint(i);
        if (!p) continue;
        out.x += p.x;
        out.z += p.z;
        count++;
      }
    });
    if (count) out.multiplyScalar(1 / count);
    return count > 0;
  }

  /** Фактический контакт коллайдера с полом (по многообразиям контактов последнего шага). */
  touchesGround(c: RAPIER.Collider): boolean {
    let hit = false;
    this.world.contactPair(this.groundCollider, c, (m) => {
      if (m.numContacts() > 0) hit = true;
    });
    if (!hit) this.world.contactPair(this.bladeGroundCollider, c, (m) => {
      if (m.numContacts() > 0) hit = true;
    });
    return hit;
  }

  constructor(arena: ArenaGeom) {
    this.arena = arena;
    this.world = new RAPIER.World({ x: 0, y: -GRAVITY, z: 0 });
    this.world.timestep = DT;
    this.world.numSolverIterations = 8;
    this.eventQueue = new RAPIER.EventQueue(true);

    // Земля.
    const ground = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0));
    this.groundCollider = this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(40, 0.5, 40).setFriction(0.9).setRestitution(0).setCollisionGroups(GROUND_GROUPS),
      ground,
    );
    // Фильтр допускает лишь удерживаемые предметы, чья активная часть явно выбрала эту поверхность.
    const heldMask = ((1 << MAX_FIGHTER_SLOTS) - 1) * G_HELD0;
    this.bladeGroundCollider = this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(40, 0.5, 40).setTranslation(0, -BLADE_GROUND_DEPTH, 0)
        .setFriction(0.35).setRestitution(0).setCollisionGroups(groups(G_BLADE_FLOOR, heldMask)), ground,
    );
    // Мягкая граница: кольцо стенок. Пружинящий отскок задаём низкой упругостью.
    const n = 40;
    const R = arena.radius;
    const wallH = 2.4;
    const segLen = ((2 * Math.PI * (R + 0.2)) / n) * 0.55;
    const q = new Quaternion();
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const x = Math.sin(a) * (R + 0.2);
      const z = Math.cos(a) * (R + 0.2);
      q.setFromAxisAngle(new Vector3(0, 1, 0), a);
      const body = this.world.createRigidBody(
        RAPIER.RigidBodyDesc.fixed().setTranslation(x, wallH / 2, z).setRotation(q),
      );
      this.world.createCollider(
        RAPIER.ColliderDesc.cuboid(segLen, wallH / 2, 0.2)
          .setFriction(0.3)
          .setRestitution(0.25)
          .setCollisionGroups(WALL_GROUPS),
        body,
      );
    }
  }

  step(): void {
    this.world.step(this.eventQueue);
    this.eventQueue.clear();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.eventQueue.free();
    this.world.free();
  }
}

/** Кэш состояния твёрдого тела на текущем тике. */
export class BodyCache {
  readonly body: RAPIER.RigidBody;
  mass = 0;
  readonly ip = new Vector3();
  readonly ipFrame = new Quaternion();
  readonly pos = new Vector3();
  readonly rot = new Quaternion();
  readonly lin = new Vector3();
  readonly ang = new Vector3();
  readonly com = new Vector3();
  readonly prevPos = new Vector3();
  readonly prevRot = new Quaternion();
  /** Положение на начало текущего физического шага (для проверки пройденного объёма). */
  readonly stepPos = new Vector3();
  readonly stepRot = new Quaternion();
  /** Скорости и центр масс перед шагом (после приводов): скорость подхода к контакту без отклика решателя. */
  readonly stepLin = new Vector3();
  readonly stepAng = new Vector3();
  readonly stepCom = new Vector3();

  constructor(body: RAPIER.RigidBody) {
    this.body = body;
    this.refreshMass();
    this.read();
    this.prevPos.copy(this.pos);
    this.prevRot.copy(this.rot);
    this.stepPos.copy(this.pos);
    this.stepRot.copy(this.rot);
  }

  refreshMass(): void {
    this.mass = this.body.mass();
    const p = this.body.principalInertia();
    this.ip.set(p.x, p.y, p.z);
    const f = this.body.principalInertiaLocalFrame();
    this.ipFrame.set(f.x, f.y, f.z, f.w);
  }

  read(): void {
    const b = this.body;
    const t = b.translation();
    this.pos.set(t.x, t.y, t.z);
    const r = b.rotation();
    this.rot.set(r.x, r.y, r.z, r.w);
    const l = b.linvel();
    this.lin.set(l.x, l.y, l.z);
    const a = b.angvel();
    this.ang.set(a.x, a.y, a.z);
    const c = b.worldCom();
    this.com.set(c.x, c.y, c.z);
  }

  /** Запомнить позу перед физическим шагом. */
  markStep(): void {
    this.stepPos.copy(this.pos);
    this.stepRot.copy(this.rot);
    this.prevPos.copy(this.pos);
    this.prevRot.copy(this.rot);
    const l = this.body.linvel();
    this.stepLin.set(l.x, l.y, l.z);
    const a = this.body.angvel();
    this.stepAng.set(a.x, a.y, a.z);
    this.stepCom.copy(this.com);
  }

  /** Скорость точки тела перед шагом; u — доля шага, в которой взята точка. */
  velocityAtStep(p: Vector3, u: number, out = new Vector3()): Vector3 {
    _r.copy(this.stepCom).lerp(this.com, u);
    _r.subVectors(p, _r);
    return out.crossVectors(this.stepAng, _r).add(this.stepLin);
  }

  markRender(): void {
    this.prevPos.copy(this.pos);
    this.prevRot.copy(this.rot);
  }

  addWorldInertia(out: Sym3): void {
    _q.copy(this.rot).multiply(this.ipFrame);
    out.addRotatedDiag(_q, this.ip);
  }

  /** Скорость точки тела. */
  velocityAt(p: Vector3, out = new Vector3()): Vector3 {
    _r.subVectors(p, this.com);
    return out.crossVectors(this.ang, _r).add(this.lin);
  }

  localToWorld(local: Vector3, out = new Vector3()): Vector3 {
    return out.copy(local).applyQuaternion(this.rot).add(this.pos);
  }

  applyImpulse(j: Vector3): void {
    this.body.applyImpulse(j, true);
    // поддерживаем кэш скорости в актуальном виде
    if (this.mass > 0) this.lin.addScaledVector(j, 1 / this.mass);
  }

  applyImpulseAt(j: Vector3, p: Vector3): void {
    this.body.applyImpulseAtPoint(j, p, true);
    if (this.mass > 0) this.lin.addScaledVector(j, 1 / this.mass);
    // угловую часть кэша не обновляем точно — достаточно для одного тика
  }

  applyTorqueImpulse(t: Vector3): void {
    this.body.applyTorqueImpulse(t, true);
  }
}
const _q = new Quaternion();
const _r = new Vector3();
