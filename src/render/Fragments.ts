import * as T from 'three';
import { STUMP } from './limbs';

/** Все осколки, в том числе лежащие, делят кольцевой буфер и один вызов отрисовки. */
export class Fragments {
  readonly mesh = new T.InstancedMesh(new T.DodecahedronGeometry(1),
    new T.MeshStandardMaterial({ roughness: 0.33, flatShading: true }), STUMP.fragments);
  private parts = Array.from({ length: STUMP.fragments }, () => ({
    p: new T.Vector3(), v: new T.Vector3(), size: 0, organ: false, chip: false, tooth: false, tilt: 0, moving: false,
  }));
  private cursor = 0;
  private tmp = new T.Object3D();

  constructor() {
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
  }

  burst(p: T.Vector3, dir: T.Vector3, power: number, bone: boolean, viscera = false, cranial = false, tooth = false) {
    const count = Math.min(4, Math.max(1, Math.round(power * 3)));
    for (let i = 0; i < count; i++) {
      const index = this.cursor++ % STUMP.fragments;
      const f = this.parts[index];
      f.p.copy(p);
      f.tooth = tooth;
      f.organ = viscera && i === count - 1;
      f.chip = !f.organ && bone && (cranial || i % 2 === 0);
      f.v.set(Math.random() - 0.5, 0.22 + Math.random(), Math.random() - 0.5)
        .addScaledVector(dir, 0.72).normalize().multiplyScalar(1.2 + Math.random() * 1.55);
      f.tilt = Math.random() * 6;
      f.size = cranial ? (f.organ ? 0.026 : 0.007) : f.organ ? 0.041 : f.chip ? 0.009 : 0.014 + Math.random() * 0.012;
      f.moving = true;
      this.mesh.setColorAt(index, new T.Color(f.organ ? (cranial ? 0xed747e : 0x791632) : f.chip ? 0xffecbf : i % 2 ? 0xaa152c : 0x650d24));
    }
    this.mesh.count = Math.min(STUMP.fragments, this.cursor);
    this.mesh.instanceColor!.needsUpdate = true;
  }

  readonly landing = new T.Vector3();
  landed = false;
  update(dt: number) {
    this.landed = false;
    const o = this.tmp;
    for (let i = 0; i < this.mesh.count; i++) {
      const f = this.parts[i];
      if (!f.moving) continue;
      f.v.y -= dt * 9.81;
      f.p.addScaledVector(f.v, dt);
      const r = Math.hypot(f.p.x, f.p.z);
      if (r > 6.39) { f.p.x *= 6.39 / r; f.p.z *= 6.39 / r; }
      if (f.p.y < f.size * 0.66) {
        f.p.y = f.size * 0.66;
        this.landed = true;
        this.landing.copy(f.p);
        f.moving = false;
      }
      f.tilt += dt * 8;
      o.position.copy(f.p);
      o.rotation.set(0, f.tilt, f.moving ? f.tilt : 0);
      o.scale.set(f.size * (f.tooth ? 1.24 : f.chip ? 2.9 : 1.6), f.size * 0.71, f.size);
      o.updateMatrix();
      this.mesh.setMatrixAt(i, o.matrix);
      this.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  clear() { this.cursor = this.mesh.count = 0; }
  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.dispose();
  }
}
