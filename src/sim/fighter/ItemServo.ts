import { Quaternion, Vector3 } from 'three';
import { ARM_CHAIN, LimbSide } from '../body/skeleton';
import { GRIP_FRAME } from '../items/Item';
import { Sym3, rotVecFromQuat, smoothstep, wrapAngle } from '../math';
import type { BodyCache } from '../physics';
import type { Fighter } from './Fighter';

const _qt = new Quaternion();
const _q = new Quaternion();
const _e = new Vector3();
const _dir = new Vector3();
const _r = new Vector3();
const _v = new Vector3();
const _ang = new Vector3();
const _lin = new Vector3();
const _L = new Vector3();
const _dw = new Vector3();
const _ep = new Vector3();
const _grip = new Vector3();
const _blade = new Vector3();
const _axisGoal = new Vector3();
const _sym = new Sym3();
const bodies: BodyCache[] = [];

/** Доля реакции сервопривода, передаваемая корпусу (тяжёлое оружие тянет корпус). */
export const servoConfig = { reaction: 0 };

/**
 * Сервопривод предмета: кисть и предмет ведутся к целевой позе как жёсткое целое
 * с ограниченным моментом и силой. Инерция предмета задаёт запаздывание дуги.
 */
export function servoItem(f: Fighter, side: LimbSide, dt: number): void {
  const handId = ARM_CHAIN[side][2];
  const it = f.hands[side];
  const g = f.arms.goals[side];
  const rag = f.rag;
  if (!it || !g.set || !f.armOk(side)) {
    rag.extraDriven[handId] = false;
    return;
  }
  rag.extraDriven[handId] = true;
  const hand = rag.seg[handId].cache;
  const prof = it.profile;
  const k = g.strength * (it.gripBlend < 1 ? 0.5 : 1);
  bodies.length = 0;
  bodies.push(it.cache, hand);
  // С подвижным хватом ориентацию измеряем на самом клинке. В прежних режимах
  // ручного управления отслеживаем жёстко связанную с предметом кисть.
  const own = f.arms.drivesWrist(side);
  const driveBlade = own && prof.supportGripY !== undefined && f.intent.swordStick && !f.intent.legacyStickMode;
  const driven = own && !driveBlade ? hand : it.cache;
  _grip.copy(driven.pos);

  // --- ориентация ---
  _qt.copy(g.rot);
  if (!own || driveBlade) _qt.multiply(GRIP_FRAME);
  _q.copy(driven.rot).invert();
  _qt.multiply(_q);
  rotVecFromQuat(_qt, _e);
  const stickDrive = own && f.intent.swordStick && f.arms.manualDrive;
  const boost = stickDrive ? f.arms.stickBoost : 0;
  const level = stickDrive ? Math.max(f.arms.levelSweep, smoothstep(0.30, 0.72, Math.abs(f.intent.aimX))) *
    (1 - smoothstep(0.18, 0.5, Math.abs(f.intent.aimY))) : 0;
  if (level > 0) {
    // Проводим разворот через заданную высоту. Короткий путь полной ориентации при смене стороны
    // может вместо горизонтального поворота провести длинный клинок через пол.
    if (driveBlade) _blade.set(0, 1, 0).applyQuaternion(it.cache.rot);
    else _blade.set(0, 0, 1).applyQuaternion(hand.rot);
    _axisGoal.set(0, 0, 1).applyQuaternion(g.rot);
    const yaw = Math.atan2(_blade.x, _blade.z);
    const turn = wrapAngle(Math.atan2(_axisGoal.x, _axisGoal.z) - yaw);
    const pitch = Math.atan2(_axisGoal.y, Math.hypot(_axisGoal.x, _axisGoal.z)) - Math.atan2(_blade.y, Math.hypot(_blade.x, _blade.z));
    const roll = _e.dot(_blade) - turn * _blade.y;
    _axisGoal.set(-Math.cos(yaw) * pitch, turn, Math.sin(yaw) * pitch).addScaledVector(_blade, roll);
    _e.lerp(_axisGoal, level);
  }
  const eMag = _e.length();
  const w = driven.ang;
  let I = 1e-3;
  if (eMag > 1e-6) _dir.copy(_e).multiplyScalar(1 / eMag);
  else if (w.lengthSq() > 1e-10) _dir.copy(w).normalize();
  else _dir.set(0, 1, 0);
  I = 0;
  for (const b of bodies) {
    _sym.reset();
    b.addWorldInertia(_sym);
    _sym.mulVec(_dir, _ang);
    I += _dir.dot(_ang);
    _r.subVectors(b.com, _grip);
    _lin.crossVectors(_dir, _r);
    I += b.mass * _lin.lengthSq();
  }
  I = Math.max(I, 1e-3);
  // ручное ведение: потолок скорости и торможение своего оружия (молот тормозит раньше и мягче, ход хвата медленнее)
  const turnDrive = driveBlade && stickDrive && f.intent.aimActive ? f.arms.turnDrive : 0;
  // Правый стик задаёт поворот относительно героя. При реверсе гасим
  // остаток старого взмаха, сохраняя скорость разворота с левого стика.
  const rate = driveBlade && stickDrive && f.arms.freeSword ? f.motor.turnRate : 0;
  const braking = turnDrive !== 0 && (w.y - rate) * turnDrive < -1.5;
  const tau = (braking ? 2.4 : 1) * prof.servoTorque * k * f.sk.build.strength * (1 + 0.25 * level + 1.6 * boost);
  const alpha = tau / I;
  const kv = 13 + 9 * boost;
  const wd = Math.min(kv * eMag, Math.sqrt(2 * alpha * (own ? (prof.servoBrake ?? 0.55) : 0.55) * eMag), prof.maxAngVel * (1 + 0.65 * boost));
  const gain = 1 - Math.exp(-40 * dt);
  if (eMag > 1e-6) _dw.copy(_e).multiplyScalar(wd / eMag).sub(w).multiplyScalar(gain);
  else _dw.copy(w).multiplyScalar(-gain);
  _dw.y += rate * gain;
  if (braking) {
    _dw.y = (1.6 * turnDrive + rate - w.y) * (1 - Math.exp(-84 * dt));
  }
  // импульс жёсткого поворота вокруг хвата
  _L.set(0, 0, 0);
  for (const b of bodies) {
    _sym.reset();
    b.addWorldInertia(_sym);
    _sym.mulVec(_dw, _ang);
    _r.subVectors(b.com, _grip);
    _lin.crossVectors(_dw, _r).multiplyScalar(b.mass);
    _L.add(_ang).add(_r.cross(_lin));
  }
  const maxL = tau * dt;
  const lm = _L.length();
  const sc = lm > maxL && lm > 1e-9 ? maxL / lm : 1;
  for (const b of bodies) {
    _sym.reset();
    b.addWorldInertia(_sym);
    _sym.mulVec(_dw, _ang).multiplyScalar(sc);
    _r.subVectors(b.com, _grip);
    _lin.crossVectors(_dw, _r).multiplyScalar(b.mass * sc);
    b.body.applyTorqueImpulse(_ang, true);
    b.body.applyImpulse(_lin, true);
  }
  const chest = rag.seg.chest;
  // реакция на корпус — только в стойке (лёжа рука не толкает тело)
  const react = f.motor.mode === 'stand' ? servoConfig.reaction : 0;
  if (chest.attached && react > 0) {
    _L.multiplyScalar(-sc * react);
    chest.cache.body.applyTorqueImpulse(_L, true);
  }

  // --- положение хвата ---
  _ep.subVectors(g.pos, _grip);
  const ep = _ep.length();
  // скорость точки хвата
  _r.subVectors(_grip, driven.com);
  _v.crossVectors(driven.ang, _r).add(driven.lin);
  if (own) {
    // Скорость руки относительно движущейся цели на корпусе, включая шаг и поворот.
    _r.subVectors(g.pos, chest.cache.com);
    _ang.crossVectors(chest.cache.ang, _r).add(chest.cache.lin);
    _v.sub(_ang);
  }
  const fa = rag.seg[ARM_CHAIN[side][1]];
  const m = it.cache.mass + hand.mass + (fa.attached ? fa.cache.mass * 0.5 : 0);
  const F = prof.servoForce * k * f.sk.build.strength * (1 + 0.35 * boost);
  const amax = F / m;
  const vd = Math.min((own ? 28 : 16) * ep, Math.sqrt(2 * amax * (own ? (prof.servoBrakeLin ?? 0.8) : 0.8) * ep), own ? (prof.servoMaxLin ?? 9) : 9);
  const gp = 1 - Math.exp(-36 * dt);
  if (ep > 1e-6) _lin.copy(_ep).multiplyScalar(vd / ep).sub(_v).multiplyScalar(gp);
  else _lin.copy(_v).multiplyScalar(-gp);
  // импульс m·Δv с ограничением силы
  let J = _lin.length() * m;
  const maxJ = F * dt;
  const s2 = J > maxJ && J > 1e-9 ? maxJ / J : 1;
  _lin.multiplyScalar(s2);
  for (const b of bodies) b.body.applyImpulse(_v.copy(_lin).multiplyScalar(b.mass), true);
  if (chest.attached && react > 0) {
    J = 0;
    _lin.multiplyScalar(-(it.cache.mass + hand.mass) * react);
    const sh = rag.jointWorld(ARM_CHAIN[side][0], _r);
    chest.cache.body.applyImpulseAtPoint(_lin, sh, true);
  }
}
