import RAPIER from '@dimforge/rapier3d-compat';
import { Quaternion, Vector3 } from 'three';
import { BodyCache, PhysicsWorld } from '../physics';
import { FREE_GROUPS, heldGroups, fighterBit, G_DEBRIS, G_GROUND, G_BLADE_FLOOR } from '../constants';
import { ItemProfile } from './profiles';
import type { LimbSide } from '../body/skeleton';

/** Поворот предмета относительно кисти в штатном хвате: ось клинка +Y предмета = +Z кисти. */
export const GRIP_FRAME = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2);
export const GRIP_FRAME_INV = GRIP_FRAME.clone().invert();

let nextItemId = 1;

export interface ItemHolderRef {
  fighterId: number;
  slot: number;
  hand: LimbSide;
}

export class Item {
  readonly id: number;
  readonly profile: ItemProfile;
  readonly pw: PhysicsWorld;
  readonly body: RAPIER.RigidBody;
  readonly cache: BodyCache;
  readonly colliders: RAPIER.Collider[] = [];
  holder: ItemHolderRef | null = null;
  joint: RAPIER.ImpulseJoint | null = null;
  /** Переход хвата после подбора: доля выравнивания 0..1. */
  gripBlend = 1;
  private readonly swordFrame = GRIP_FRAME.clone();
  readonly gripFromAnchor = new Vector3();
  readonly gripFromRot = new Quaternion();
  /** Текущая подтверждённая дуга (уникальный идентификатор), 0 — дуги не было. */
  arcId = 0;
  /** Идёт активная фаза подтверждённой дуги: урон, шлейф и отметка попадания привязаны к ней. */
  activeArc = false;
  /** Пик скорости текущей дуги уже озвучен (свист в районе максимальной скорости). */
  arcPeakDone = false;
  arcPeakSpeed = 0;
  /** Выпавший предмет ещё не касался пола значимо (для звона о землю). */
  awaitFloor = false;
  /** Начисленные пары «дуга:боец:сегмент». */
  readonly hitKeys = new Set<string>();
  /** Время выпадения из руки (игровые часы) и прежний владелец. */
  droppedAt = -100;
  lastHolderId = -1;
  /** Скорость рабочей точки на последнем тике. */
  tipSpeed = 0;
  readonly prevTip = new Vector3();
  readonly tip = new Vector3();
  /** Предмет лежит вне досягаемости (за бортиком). */
  unreachable = false;
  removed = false;

  constructor(pw: PhysicsWorld, profile: ItemProfile, pos: Vector3, rot: Quaternion) {
    this.id = nextItemId++;
    this.pw = pw;
    this.profile = profile;
    const world = pw.world;
    const p = profile;
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(pos.x, pos.y, pos.z)
        .setRotation(rot)
        .setLinearDamping(0.05)
        .setAngularDamping(0.4)
        .setCcdEnabled(true)
        .setCanSleep(true)
        .setAdditionalMassProperties(p.mass, p.com, p.inertia, { x: 0, y: 0, z: 0, w: 1 }),
    );
    for (const part of p.parts) {
      let cd: RAPIER.ColliderDesc;
      if (part.kind === 'capsule') {
        const a = part.a, b = part.b!;
        const axis = b.clone().sub(a);
        const half = axis.length() / 2;
        const c = a.clone().add(b).multiplyScalar(0.5);
        cd = RAPIER.ColliderDesc.capsule(half, part.r!).setTranslation(c.x, c.y, c.z);
        const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), axis.normalize());
        cd.setRotation(q);
      } else if (part.kind === 'box') {
        const h = part.half!;
        cd = RAPIER.ColliderDesc.cuboid(h.x, h.y, h.z).setTranslation(part.a.x, part.a.y, part.a.z);
      } else {
        cd = RAPIER.ColliderDesc.cylinder(part.half!.y, part.r!).setTranslation(part.a.x, part.a.y, part.a.z);
        if (part.axis === 'z') cd.setRotation(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2));
      }
      cd.setDensity(0).setFriction(0.5).setRestitution(0.1).setCollisionGroups(FREE_GROUPS);
      this.colliders.push(world.createCollider(cd, this.body));
    }
    // Дополнительные массовые свойства применяются лениво — пересчитываем сразу.
    this.body.recomputeMassPropertiesFromColliders();
    this.cache = new BodyCache(this.body);
    this.updateTip();
    this.prevTip.copy(this.tip);
  }

  get held(): boolean {
    return this.holder !== null;
  }

  // Только рабочая часть проходит уже засчитанный контакт. Следующая
  // дуга снова встречает сопротивление, даже если палец не отрывался.
  private throughMask = 0;
  private throughArc = 0;
  private throughEnd = 0;

  followThrough(slot: number, now: number): void {
    if (!this.holder || !this.activeArc || this.profile.damage !== 'cut') return;
    this.throughArc = this.arcId;
    if (!this.throughMask) this.throughEnd = now + 0.24;
    this.setBladeMask(this.throughMask | fighterBit(slot) | G_DEBRIS);
  }

  checkFollowThrough(now: number): void {
    if (this.throughMask && (!this.activeArc || this.arcId !== this.throughArc || now >= this.throughEnd)) {
      this.setBladeMask(0);
    }
  }

  private setBladeMask(mask: number): void {
    if (!this.holder) return;
    this.throughMask = mask;
    const base = heldGroups(this.holder.slot);
    const group = this.profile.kind === 'long_sword' ? (base & ~G_GROUND) | G_BLADE_FLOOR : base;
    for (let i = 0; i < this.colliders.length; i++) {
      if (this.profile.parts[i].role === 'active') this.colliders[i].setCollisionGroups(group & ~mask);
    }
  }

  setGroups(g: number): void {
    this.throughMask = 0;
    for (const c of this.colliders) c.setCollisionGroups(g);
  }

  /** Конец рабочей поверхности в мире. */
  updateTip(): void {
    this.cache.localToWorld(this.profile.activeB, this.tip);
  }

  /**
   * Прикрепить к кисти. snap=true — штатный хват сразу (появление в начале боя);
   * иначе — связь в текущем положении и плавный переход к штатному.
   */
  attach(handBody: RAPIER.RigidBody, handRot: Quaternion, handPos: Vector3, holder: ItemHolderRef, snap: boolean): void {
    const world = this.pw.world;
    if (this.joint) {
      world.removeImpulseJoint(this.joint, true);
      this.joint = null;
    }
    this.swordFrame.copy(GRIP_FRAME);
    let anchor1: Vector3;
    let frame1: Quaternion;
    if (snap) {
      anchor1 = new Vector3(0, 0, 0);
      frame1 = GRIP_FRAME.clone();
      this.gripBlend = 1;
    } else {
      const inv = handRot.clone().invert();
      anchor1 = this.cache.pos.clone().sub(handPos).applyQuaternion(inv);
      frame1 = inv.clone().multiply(this.cache.rot);
      this.gripFromAnchor.copy(anchor1);
      this.gripFromRot.copy(frame1);
      this.gripBlend = 0;
    }
    const jd = RAPIER.JointData.fixed(anchor1, frame1, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 });
    this.joint = world.createImpulseJoint(jd, handBody, this.body, true);
    this.joint.setContactsEnabled(false);
    this.holder = holder;
    this.setGroups(heldGroups(holder.slot));
    this.setBladeMask(0);
    this.arcId = 0;
    this.activeArc = false;
    this.awaitFloor = false;
  }

  /** Поворот меча в ладони не должен выворачивать запястье. Угол хранится в системе кисти. */
  turnInHand(target: Quaternion, dt: number): void {
    if (!this.joint || this.gripBlend < 1 || this.swordFrame.angleTo(target) < 0.001) return;
    this.swordFrame.rotateTowards(target, dt * 13);
    this.joint.setLocalFrame1({ x: 0, y: 0, z: 0 }, this.swordFrame);
  }

  /** Плавное выравнивание хвата после подбора. */
  updateGrip(dt: number): void {
    if (!this.joint || this.gripBlend >= 1) return;
    this.gripBlend = Math.min(1, this.gripBlend + dt / 0.3);
    const t = this.gripBlend * this.gripBlend * (3 - 2 * this.gripBlend);
    const a = this.gripFromAnchor.clone().multiplyScalar(1 - t);
    const q = this.gripFromRot.clone().slerp(GRIP_FRAME, t);
    this.joint.setLocalFrame1(a, q);
  }

  /** Освободить связку на этом же шаге симуляции. */
  release(time: number): void {
    if (this.joint) {
      this.pw.world.removeImpulseJoint(this.joint, true);
      this.joint = null;
    }
    if (this.holder) this.lastHolderId = this.holder.fighterId;
    this.holder = null;
    this.droppedAt = time;
    this.setGroups(FREE_GROUPS);
    this.arcId = 0;
    this.activeArc = false;
    this.awaitFloor = true;
  }

  dispose(): void {
    if (this.removed) return;
    this.removed = true;
    if (this.joint) {
      this.pw.world.removeImpulseJoint(this.joint, false);
      this.joint = null;
    }
    this.pw.world.removeRigidBody(this.body);
  }
}

export function resetItemIds(): void {
  nextItemId = 1;
}
