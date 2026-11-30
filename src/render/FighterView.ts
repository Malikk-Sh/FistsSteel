import * as THREE from 'three';
import { Fighter } from '../sim/fighter/Fighter';
import { SEG_IDS, SegId } from '../sim/body/skeleton';
import { PALETTES } from '../sim/fighter/profiles';
import { buildArmorGeometry, buildCapGeometry, buildSegmentGeometry, lookFor } from './characterModels';

interface SegView {
  id: SegId;
  group: THREE.Group;
  mesh: THREE.Mesh;
  mat: THREE.MeshStandardMaterial;
  capParent?: THREE.Mesh;
  capSelf?: THREE.Mesh;
  armor?: THREE.Mesh;
  armorMat?: THREE.MeshStandardMaterial;
  flash: number;
}

const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();

export class FighterView {
  readonly fighter: Fighter;
  readonly root = new THREE.Group();
  readonly segs = new Map<SegId, SegView>();
  readonly shadowBlob: THREE.Mesh;
  private hitMarks = true;

  constructor(f: Fighter, blobTex: THREE.Texture) {
    this.fighter = f;
    const palette = PALETTES[f.info.palette];
    const look = lookFor(f.spec.behavior, palette, f.spec.resilience);
    const capGeoCache = new Map<number, THREE.BufferGeometry>();
    for (const id of SEG_IDS) {
      const geo = buildSegmentGeometry(id, f.sk, look);
      const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0.0, emissive: 0x000000 });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      const group = new THREE.Group();
      group.add(mesh);
      const sv: SegView = { id, group, mesh, mat, flash: 0 };
      const d = f.sk.defs[id];
      if (d.parent) {
        // заглушки стыка на обеих сторонах
        const r = Math.max(0.035, d.hitR * 0.85);
        const key = Math.round(r * 1000);
        let cg = capGeoCache.get(key);
        if (!cg) {
          cg = buildCapGeometry(r);
          capGeoCache.set(key, cg);
        }
        const capMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 });
        const capSelf = new THREE.Mesh(cg, capMat);
        const a = f.rag.seg[id].anchorSelf;
        capSelf.position.copy(a);
        capSelf.visible = false;
        group.add(capSelf);
        sv.capSelf = capSelf;
      }
      const arm = f.armor.get(id);
      if (arm) {
        const ag = buildArmorGeometry(arm.kind, id, f.sk);
        const am = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.38, metalness: 0.65 });
        const amesh = new THREE.Mesh(ag, am);
        amesh.castShadow = true;
        group.add(amesh);
        sv.armor = amesh;
        sv.armorMat = am;
      }
      this.root.add(group);
      this.segs.set(id, sv);
    }
    // заглушки у родителя: добавляем в группу родителя
    for (const id of SEG_IDS) {
      const d = f.sk.defs[id];
      if (!d.parent) continue;
      const pv = this.segs.get(d.parent)!;
      const r = Math.max(0.035, d.hitR * 0.85);
      const cap = new THREE.Mesh(buildCapGeometry(r), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 }));
      cap.position.copy(f.rag.seg[id].anchorParent);
      cap.visible = false;
      pv.group.add(cap);
      this.segs.get(id)!.capParent = cap;
    }
    this.shadowBlob = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false, opacity: 0.55, color: 0x000000 }),
    );
    this.shadowBlob.rotation.x = -Math.PI / 2;
    this.shadowBlob.renderOrder = 1;
    this.root.add(this.shadowBlob);
  }

  setHitMarks(on: boolean): void {
    this.hitMarks = on;
  }

  flash(id: SegId, k = 1): void {
    const sv = this.segs.get(id);
    if (sv) sv.flash = Math.max(sv.flash, k);
  }

  /** Синхронизация с физикой, alpha — доля интерполяции между тиками. */
  sync(alpha: number, dt: number): void {
    const f = this.fighter;
    for (const id of SEG_IDS) {
      const sv = this.segs.get(id)!;
      const c = f.rag.seg[id].cache;
      _p.copy(c.prevPos).lerp(c.pos, alpha);
      _q.copy(c.prevRot).slerp(c.rot, alpha);
      sv.group.position.copy(_p);
      sv.group.quaternion.copy(_q);
      const seg = f.rag.seg[id];
      // разрез: показать заглушки
      if (seg.cutHere) {
        if (sv.capSelf) {
          sv.capSelf.visible = true;
          const anchor = seg.anchorSelf;
          sv.capSelf.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), anchor.clone().normalize());
          (sv.capSelf.material as THREE.MeshStandardMaterial).color.set(this.hitMarks ? 0xffffff : 0xb8a58e);
        }
        if (sv.capParent) {
          sv.capParent.visible = true;
          const anchor = seg.anchorParent;
          const dir = anchor.lengthSq() > 1e-6 ? anchor.clone().normalize() : new THREE.Vector3(0, -1, 0);
          sv.capParent.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
          (sv.capParent.material as THREE.MeshStandardMaterial).color.set(this.hitMarks ? 0xffffff : 0xb8a58e);
        }
      }
      // броня
      if (sv.armor) {
        const a = f.armor.get(id);
        if (a) {
          const k = a.broken ? 0.35 : 0.5 + 0.5 * (a.durability / 100);
          sv.armorMat!.color.setScalar(k);
          if (a.broken && sv.armor.visible) {
            sv.armor.visible = false;
          }
        }
      }
      // вспышка попадания
      if (sv.flash > 0) {
        sv.flash = Math.max(0, sv.flash - dt * 5);
        sv.mat.emissive.setRGB(sv.flash * 0.9, sv.flash * 0.35, sv.flash * 0.2);
      } else if (sv.mat.emissive.r !== 0) sv.mat.emissive.setRGB(0, 0, 0);
      // ослабленный привод — чуть темнее
      const act = seg.actuator;
      const tone = act === 'off' ? 0.7 : act === 'weak' ? 0.88 : 1;
      sv.mat.color.setScalar(tone);
    }
    // тень-пятно под тазом
    const pel = f.rag.seg.pelvis.cache;
    _p.copy(pel.prevPos).lerp(pel.pos, alpha);
    this.shadowBlob.position.set(_p.x, 0.012, _p.z);
    const h = Math.max(0, _p.y);
    const s = 0.9 + Math.min(h, 1.2) * 0.25;
    this.shadowBlob.scale.set(s, s, s);
    (this.shadowBlob.material as THREE.MeshBasicMaterial).opacity = 0.45 * Math.max(0.3, 1 - Math.max(0, h - 1) * 0.6);
  }

  dispose(): void {
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else if (mat) mat.dispose();
    });
    this.root.removeFromParent();
  }
}
