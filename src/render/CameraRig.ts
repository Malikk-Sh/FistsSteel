import * as THREE from 'three';
import { clamp } from '../sim/math';

/**
 * Камера: приподнятый ракурс в три четверти, фиксированный азимут.
 * Держит героя и ближайшую угрозу в средней полосе, в группе плавно отдаляется.
 */
export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  readonly pitch = (40 * Math.PI) / 180;
  readonly vfov = 34;
  private readonly target = new THREE.Vector3(0, 0, 0);
  private dist = 11;
  private shakeT = 0;
  private shakeAmp = 0;
  shakeScale = 1;
  private readonly tmp = new THREE.Vector3();
  menuMode = false;
  private menuAngle = 0;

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
    this.target.copy(hero);
  }

  /**
   * hero — позиция героя (таз), threats — позиции активных противников (в порядке близости).
   */
  update(dt: number, hero: THREE.Vector3, threats: THREE.Vector3[], instant = false): void {
    const cam = this.camera;
    if (this.menuMode) {
      this.menuAngle += dt * 0.1;
      const t = this.tmp.set(hero.x, 1.1, hero.z);
      const r = 6.4;
      const a = 0.35 + Math.sin(this.menuAngle) * 0.5;
      cam.position.set(t.x + Math.sin(a) * r, 2.3, t.z + Math.cos(a) * r);
      cam.lookAt(t.x, 1.45, t.z);
      return;
    }
    // точка внимания: герой с поправкой к ближайшей угрозе
    const focus = this.tmp.set(hero.x, 0, hero.z);
    let minX = hero.x, maxX = hero.x, minZ = hero.z, maxZ = hero.z;
    const near = threats.filter((p) => Math.hypot(p.x - hero.x, p.z - hero.z) < 9);
    if (near.length > 0) {
      const n0 = near[0];
      focus.x = hero.x * 0.55 + n0.x * 0.45;
      focus.z = hero.z * 0.55 + n0.z * 0.45;
      for (const p of near) {
        minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
        minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
      }
    }
    const tanV = Math.tan(((this.vfov / 2) * Math.PI) / 180);
    const tanH = tanV * cam.aspect;
    const halfW = Math.max(Math.abs(maxX - focus.x), Math.abs(minX - focus.x)) + 1.15;
    const halfH = Math.max(Math.abs(maxZ - focus.z), Math.abs(minZ - focus.z)) * Math.sin(this.pitch) + 1.5;
    // рост героя 22–30% высоты экрана в дуэли; в группе — до читаемого предела
    const dMin = 1.8 / 0.3 / (2 * tanV);
    const dMax = 1.8 / (near.length > 1 ? 0.15 : 0.2) / (2 * tanV);
    let want = Math.max(halfW / tanH, halfH / tanV, dMin);
    want = clamp(want, dMin, dMax);
    const k = instant ? 1 : 1 - Math.exp(-3.2 * dt);
    this.dist += (want - this.dist) * (instant ? 1 : 1 - Math.exp(-1.6 * dt));
    this.target.x += (focus.x - this.target.x) * k;
    this.target.z += (focus.z - this.target.z) * k;
    const look = new THREE.Vector3(this.target.x, 0.95, this.target.z - 0.15);
    cam.position.set(look.x, look.y + Math.sin(this.pitch) * this.dist, look.z + Math.cos(this.pitch) * this.dist);
    if (this.shakeAmp > 0.001) {
      this.shakeT += dt;
      const a = this.shakeAmp;
      cam.position.x += Math.sin(this.shakeT * 71) * a * 0.5;
      cam.position.y += Math.sin(this.shakeT * 53 + 1.3) * a * 0.4;
      this.shakeAmp *= Math.exp(-9 * dt);
    }
    cam.lookAt(look);
  }

  /** Проекция точки мира на экран (0..1). */
  project(p: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
    out.copy(p).project(this.camera);
    out.x = (out.x + 1) / 2;
    out.y = (1 - out.y) / 2;
    return out;
  }
}
