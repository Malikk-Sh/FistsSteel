import { Quaternion, Vector3, type Object3D } from 'three';
import { BendHistory, makeTwoBoneResult, solveTwoBone } from '../sim/body/ik';
import { ARM_CHAIN, sideSign, type LimbSide } from '../sim/body/skeleton';
import { JOINTS, limitTarget } from '../sim/body/JointLimits';
import type { Fighter } from '../sim/fighter/Fighter';
import { smoothstep } from '../sim/math';

const shoulder = new Vector3(),
  goal = new Vector3(),
  delta = new Vector3();
const pole = new Vector3(),
  offset = new Vector3(),
  wrist = new Vector3();
const ik = makeTwoBoneResult(),
  local = new Quaternion(),
  elbow = new Quaternion(),
  palm = new Quaternion();
const neutral = new Quaternion();

/** Cosmetic reach. Only the free arm is eligible; no solver state is written to Rapier. */
export class Brace {
  private side?: LimbSide;
  private weight = 0;
  private floor = false;
  private bend = new BendHistory();

  bracing(side:LimbSide){return this.side===side && this.floor && this.weight>.1}

  reset() {
    this.bend.valid = false;
    this.side = undefined;
    this.weight = 0;
  }

  update(
    f: Fighter,
    dt: number,
    chest: Object3D,
    injury: Vector3,
    guard: number,
    preferred: LimbSide,
    pose: ReadonlyMap<string, { group: Object3D }>,
  ) {
    const mode = f.motor.mode;
    const fall = mode === 'fallen';
    if (mode !== 'stand' && !fall && mode !== 'getup') return this.reset();
    const support = f.arms.supportHand();
    const free = (s: LimbSide) =>
      !f.hands[s] &&
      support !== s &&
      f.armOk(s) &&
      !(f.partial && ARM_CHAIN[s].includes(f.partial.seg)) &&
      !f.intent.attack;
    const side =
      this.side && free(this.side) ? this.side : free(preferred) ? preferred : preferred === 'L' ? 'R' : 'L';
    if (!free(side)) return this.reset();
    if (side !== this.side) {
      this.reset();
      this.side = side;
    }
    // Fade while passing the old height cutoff and when getting up. Keep the same
    // target during release instead of suddenly switching from the ground to a wound.
    const desired = fall ? smoothstep(0.17, 0.34, chest.position.y) : guard;
    if (desired > 0) this.floor = fall;
    this.weight += (desired - this.weight) * (1 - Math.exp(-dt * 14));
    if (this.weight < 0.002) return this.reset();

    const [ua, fa, hd] = ARM_CHAIN[side];
    const arm = pose.get(ua)!.group,
      fore = pose.get(fa)!.group,
      hand = pose.get(hd)!.group;
    const bones = f.rag.seg,
      sk = f.sk;
    shoulder.copy(bones[ua].anchorParent).applyQuaternion(chest.quaternion).add(chest.position);
    if (this.floor) {
      goal
        .set(0.1 * sideSign(side), 0, 0.22)
        .applyQuaternion(chest.quaternion)
        .add(shoulder);
      goal.y = 0.06;
    } else
      goal
        .set(sideSign(side) * 0.044, 0, 0.144)
        .applyQuaternion(chest.quaternion)
        .add(injury);
    // Aim the wrist only as far as the animation can contribute this frame.
    delta
      .subVectors(goal, hand.position)
      .multiplyScalar(0.62)
      .clampLength(0, 0.08)
      .multiplyScalar(this.weight);
    elbow.copy(arm.quaternion).invert().multiply(fore.quaternion);
    palm.copy(fore.quaternion).invert().multiply(hand.quaternion);
    palm.slerp(neutral, 0.6 * this.weight);
    limitTarget(side === 'L' ? JOINTS.handL : JOINTS.handR, palm);
    offset.copy(bones[hd].anchorSelf).applyQuaternion(palm).applyQuaternion(fore.quaternion);
    goal.copy(hand.position).add(delta).add(offset);
    // The projected physical elbow plane gives an unambiguous starting side.
    pole.set(0, 0, -1).applyQuaternion(arm.quaternion);
    solveTwoBone(shoulder, goal, sk.upperArmLen, sk.foreArmLen, pole, -1, ik, this.bend, dt);
    local.copy(ik.upper).invert().multiply(ik.lower);
    elbow.rotateTowards(local, 0.45 * this.weight);
    limitTarget(side === 'L' ? JOINTS.foreArmL : JOINTS.foreArmR, elbow);
    arm.quaternion.rotateTowards(ik.upper, 0.36 * this.weight);
    for (let pass = 0; pass < 2; pass++) {
      local.copy(chest.quaternion).invert().multiply(arm.quaternion);
      limitTarget(side === 'L' ? JOINTS.upperArmL : JOINTS.upperArmR, local);
      arm.quaternion.multiplyQuaternions(chest.quaternion, local);
      // Forward kinematics around each parent anchor, including the offset to palm centre.
      fore.quaternion.multiplyQuaternions(arm.quaternion, elbow);
      hand.quaternion.multiplyQuaternions(fore.quaternion, palm);
      arm.position.copy(bones[ua].anchorSelf).applyQuaternion(arm.quaternion).negate().add(shoulder);
      fore.position
        .copy(bones[fa].anchorParent)
        .applyQuaternion(arm.quaternion)
        .add(arm.position)
        .sub(offset.copy(bones[fa].anchorSelf).applyQuaternion(fore.quaternion));
      wrist.copy(bones[hd].anchorParent).applyQuaternion(fore.quaternion).add(fore.position);
      hand.position.copy(wrist).sub(offset.copy(bones[hd].anchorSelf).applyQuaternion(hand.quaternion));
      // If the hand would dip into the floor, lift the chain about the shoulder.
      // Moving the hand alone would separate the wrist from the forearm.
      const shape = bones[hd].def.shape;
      const floor = shape.kind === 'ball' ? shape.r : 0.05;
      if (pass || hand.position.y >= floor) break;
      delta.subVectors(hand.position, shoulder);
      const length = delta.length();
      if (length < 0.01) break;
      const axis = pole.set(-delta.z, 0, delta.x);
      if (axis.lengthSq() < 1e-8) axis.set(1, 0, 0);
      const tilt = Math.asin(Math.min(1, (floor - shoulder.y) / length)) - Math.asin(delta.y / length);
      arm.quaternion.premultiply(local.setFromAxisAngle(axis.normalize(), Math.min(0.24, tilt)));
    }
  }
}
