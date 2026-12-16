import * as THREE from 'three';
import { courtyardLook } from '../presentation';
import { clamp } from '../sim/math';

const _r = new THREE.Vector3();
const _u = new THREE.Vector3();
const _f = new THREE.Vector3();
const _d = new THREE.Vector3();

/**
 * Камера: приподнятый ракурс сбоку-спереди, фиксированный азимут (бойцы стоят вдоль ширины
 * альбомного кадра). Кадр держит головы, стопы и рабочие участки оружия обоих бойцов с полями
 * под HUD; масштаб отдаляется быстро и приближается медленно — без скачков на каждом взмахе.
 */
export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  /** Положение без приближения для управления кистью и записи ввода. */
  readonly inputMatrix = new THREE.Matrix4();
  readonly inputPosition = new THREE.Vector3();
  readonly pitch = (32 * Math.PI) / 180;
  readonly vfov = 34;
  private readonly target = new THREE.Vector3(0, 0, 0);
  /** Центр кадра на полу (сглаженный): для локального света площадки. */
  get focusPoint(): THREE.Vector3 {
    return this.target;
  }
  private dist = 8;
  private shakeT = 0;
  private shakeAmp = 0;
  shakeScale = 1;
  private readonly tmp = new THREE.Vector3();
  menuMode = false;
  private menuAngle = 0;
  /** Поля кадра (доли половины экрана): сверху — полоса HUD, снизу — меньше. */
  margins = { top: 0.3, bottom: 0.1, side: 0.1 };
  /** Последний расчётный масштаб (для проверок). */
  lastWant = 0;
  /** Удержание максимума требуемого расстояния: взмах не «качает» масштаб. */
  private holdWant = 0;
  private holdT = 0;

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(this.vfov, aspect, 0.1, 200);
  }

  setAspect(a: number): void {
    this.camera.aspect = a;
    this.camera.updateProjectionMatrix();
  }

  shake(amount: number): void {
    this.shakeAmp = Math.min(0.25, this.shakeAmp + amount * this.shakeScale);
    this.shakeT = 0;
  }

  snap(hero: THREE.Vector3): void {
    this.shakeAmp = 0;
    this.target.set(hero.x, 0, hero.z);
  }

  /** Совместимость: кадр по героям и угрозам (меню, старые вызовы). */
  update(dt: number, hero: THREE.Vector3, threats: THREE.Vector3[], instant = false): void {
    if (this.menuMode) {
      const cam = this.camera;
      if (courtyardLook) {
        const distance = 4.2;
        const yaw = 0.55;
        const offset = distance * cam.aspect * 0.105;
        const x = hero.x - Math.cos(yaw) * offset;
        const z = hero.z + Math.sin(yaw) * offset;
        cam.position.set(x + Math.sin(yaw) * distance, 1.58, z + Math.cos(yaw) * distance);
        cam.lookAt(x, 1.18, z);
        return;
      }
      this.menuAngle += dt * 0.1;
      const t = this.tmp.set(hero.x, 1.1, hero.z);
      const r = 6.4;
      const a = 0.35 + Math.sin(this.menuAngle) * 0.5;
      cam.position.set(t.x + Math.sin(a) * r, 2.3, t.z + Math.cos(a) * r);
      cam.lookAt(t.x, 1.3, t.z);
      return;
    }
    const pts = [hero.clone().setY(1.9), hero.clone().setY(0), ...threats.map((p) => p.clone().setY(1.9)), ...threats.map((p) => p.clone().setY(0))];
    this.frame(dt, pts, hero, instant);
  }

  /** Кадрирование по набору мировых точек. */
  frame(dt: number, points: THREE.Vector3[], hero: THREE.Vector3, instant = false): void {
    const cam = this.camera;
    if (this.menuMode) {
      this.update(dt, hero, [], instant);
      return;
    }
    const p = this.pitch;
    // базис камеры: вправо, вверх, вперёд (взгляд к -Z, наклон вниз)
    _r.set(1, 0, 0);
    _f.set(0, -Math.sin(p), -Math.cos(p));
    _u.set(0, Math.cos(p), -Math.sin(p));
    const base = this.tmp.set(hero.x, 0, hero.z);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const q of points) {
      _d.subVectors(q, base);
      const x = _d.dot(_r), y = _d.dot(_u);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    if (!Number.isFinite(minX)) {
      minX = maxX = 0;
      minY = 0;
      maxY = 1.8;
    }
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    const tanV = Math.tan(((this.vfov / 2) * Math.PI) / 180);
    const tanH = tanV * cam.aspect;
    const m = this.margins;
    const ax = 1 - m.side;
    const ay = 1 - (m.top + m.bottom) / 2;
    // требуемое расстояние: каждая точка внутри полей с учётом её глубины
    let want = 0;
    for (const q of points) {
      _d.subVectors(q, base);
      const x = _d.dot(_r) - cx, y = _d.dot(_u) - cy, d = _d.dot(_f);
      want = Math.max(want, Math.abs(x) / (tanH * ax) - d, Math.abs(y) / (tanV * ay) - d);
    }
    // рост бойца не больше ~55% высоты экрана, в толпе — не меньше ~16%
    const dMin = 1.8 / 0.55 / (2 * tanV);
    const dMax = 1.8 / 0.16 / (2 * tanV);
    want = clamp(want, dMin, dMax);
    if (instant || want >= this.holdWant) {
      this.holdWant = want;
      this.holdT = 0;
    } else {
      this.holdT += dt;
      // после 0.8 с удержания максимум плавно спадает к текущему требованию
      if (this.holdT > 0.8) this.holdWant += (want - this.holdWant) * (1 - Math.exp(-1.5 * dt));
    }
    want = this.holdWant;
    this.lastWant = want;
    if (instant) this.dist = want;
    else if (want > this.dist) this.dist += (want - this.dist) * (1 - Math.exp(-3.5 * dt));
    else if (want < this.dist * 0.93) this.dist += (want - this.dist) * (1 - Math.exp(-0.8 * dt));
    // центр содержимого смещён вниз на разницу полей (сверху полоса HUD)
    const shiftY = ((m.bottom - m.top) / 2) * this.dist * tanV;
    const focus = _d.copy(base).addScaledVector(_r, cx).addScaledVector(_u, cy - shiftY);
    const k = instant ? 1 : 1 - Math.exp(-4 * dt);
    this.target.lerp(focus, k);
    cam.position.copy(this.target).addScaledVector(_f, -this.dist);
    if (!this.shakeScale) this.shakeAmp = 0;
    if (this.shakeAmp > 0.001) {
      this.shakeT += dt;
      const a = this.shakeAmp;
      cam.position.x += Math.sin(this.shakeT * 71) * a * 0.5;
      cam.position.y += Math.sin(this.shakeT * 53 + 1.3) * a * 0.4;
      this.shakeAmp *= Math.exp(-9 * dt);
    }
    this.inputPosition.copy(cam.position);
    cam.lookAt(this.target);
    cam.updateMatrixWorld();
    this.inputMatrix.copy(cam.matrixWorld);
  }

  /** Вращение только вокруг текущей композиции. Оси ввода сняты до акцента. */
  accent(point: THREE.Vector3, blend: number, swing = 0, extent = 0) {
    const cam = this.camera;
    const distance = Math.min(this.dist,Math.max(clamp(this.dist*0.57,2.7,4.6),
      (extent+0.38) / Math.tan(this.vfov*Math.PI/360)));
    const a = swing * blend * 0.13, pitch = this.pitch - 0.053 * blend;
    _f.set(Math.sin(a)*Math.cos(pitch), Math.sin(pitch), Math.cos(a)*Math.cos(pitch));
    const goal = _d.copy(point).addScaledVector(_f,distance);
    cam.position.lerpVectors(this.inputPosition, goal, blend);
    cam.lookAt(_r.lerpVectors(this.target,point,blend));
    cam.updateMatrixWorld();
  }

  /** Проекция точки мира на экран (0..1). */
  project(p: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
    out.copy(p).project(this.camera);
    out.x = (out.x + 1) / 2;
    out.y = (1 - out.y) / 2;
    return out;
  }
}
