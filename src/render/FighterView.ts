import { weaponRotation } from './BladeLead';
import { neck } from './model/Portrait';
import { Palm } from './model/Hands';
import * as THREE from 'three';
import { Brace } from './Brace';
import { IdleMotion } from './IdleMotion';
import { JOINTS, JointAngles, limitTarget } from '../sim/body/JointLimits';
import { Fighter } from '../sim/fighter/Fighter';
import { BendHistory, makeTwoBoneResult, solveGripArm } from '../sim/body/ik';
import { ARM_CHAIN, SEG_IDS, SegId, sideSign,isCore } from '../sim/body/skeleton';
import { PALETTES } from '../sim/fighter/profiles';
import { CUT_RULES } from '../sim/combat/Combat';
import { fabricAt, buildArmorGeometry, buildCapGeometry, buildSegmentGeometry, lookFor } from './characterModels';
import { Crown, headLayer, neckEnd } from './head';
import { splitByPlane, splitByPlaneY } from './geo';
import { carveSurface, Wound, WoundMotion } from './wounds';
import { excise, openings } from './openings';
import { trunkLayer, waistSection } from './torso';
import { fracture, limbBones, STUMP } from './limbs';
import type { Piece } from '../sim/body/Ragdoll';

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
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _o = new THREE.Vector3();
const _d = new THREE.Vector3();

const gripSides = ['L', 'R'] as const;
const gripIK = makeTwoBoneResult();
const shoulder = new THREE.Vector3();
const palm = new THREE.Vector3();
const hiltAxis = new THREE.Vector3();
const fingerAxis = new THREE.Vector3();
const palmRotation = new THREE.Quaternion();
const wristAngles = new JointAngles();
const twistRotation = new THREE.Quaternion();

/** Сохранённый след на модели: живёт в системе звена, держится до конца боя (в пределах бюджета). */
interface MarkView {
  seg: SegId;
  deep: boolean;
  armored: boolean;
  /** Середина следа в системе звена. */
  center: THREE.Vector3;
  meshes: THREE.Mesh[];
  wound?: Wound;
  surface?: THREE.Mesh;
  /** Цвета: [яркий режим, нейтральный режим] для каждого слоя. */
  colors: [number, number][];
}

/** Данные следа из события попадания (локальная система звена). */
export interface MarkData {
  lp: THREE.Vector3;
  ln: THREE.Vector3;
  lt: THREE.Vector3;
  len: number;
  depth?: number;
}

export class FighterView {
  readonly fighter: Fighter;
  readonly idleMotion: IdleMotion;
  readonly root = new THREE.Group();
  readonly segs = new Map<SegId, SegView>();
  readonly shadowBlob: THREE.Mesh;
  private readonly facing?: THREE.Mesh;
  private hitMarks = true;
  private detailed = true;
  private soft = true;
  private gripBlend = 0;
  private neck: THREE.Mesh;
  private palms = {} as Record<'L'|'R',Palm>;
  crown?: Crown;

  separateCrown(cut: { normal: THREE.Vector3; height: number }, dir: THREE.Vector3, loose: boolean) {
    if (this.crown) return;
    const sv = this.segs.get('head')!;
    const mesh = sv.mesh;
    const base = this.originals.get(mesh) ?? mesh.geometry;
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(cut.normal, new THREE.Vector3(0, cut.height, 0));
    const { above, below } = splitByPlane(base, plane);
    this.crown = new Crown(cut, plane, loose, sv.group, new THREE.Mesh(above, sv.mat), dir, this.hitMarks && this.soft);
    this.root.add(this.crown.lid);
    sv.group.add(this.crown.lower);
    // Сохраняем прежние раны на оставшейся части лица при смене режима отображения.
    this.probes.delete(base);
    this.originals.delete(mesh);
    if (mesh.geometry !== base) mesh.geometry.dispose();
    base.dispose();
    mesh.geometry = below;
    mesh.visible = true;
    sv.mat.side = THREE.DoubleSide;
    this.rebuild(mesh);
    this.inspectBones(false);
    const stain = this.stains.get('head');
    if (stain) stain.visible = false;
  }
  /** Бюджет следов на бойца (параметр правил контакта); старые поверхностные следы уходят первыми. */
  markBudget = CUT_RULES.marksPerFighter;
  readonly marks: MarkView[] = [];
  private readonly originals = new Map<THREE.Mesh, THREE.BufferGeometry>();
  private readonly cuts = new Map<THREE.Mesh, { surface: THREE.Mesh; lining: THREE.Mesh; motion: WoundMotion }>();
  private readonly look: ReturnType<typeof lookFor>;
  fine = true;
  private readonly stumps = new Map<THREE.Mesh, { plain: THREE.BufferGeometry; open: THREE.BufferGeometry }>();
  private readonly skeleton = new Map<SegId, THREE.Mesh>();

  private readonly organs = new Map<SegId, THREE.Mesh>();

  inspectBones(on: boolean, soft = false) {
    on = on && this.detailed && (!soft || this.soft);
    for (const [id, sv] of this.segs) {
      const seg = this.fighter.rag.seg[id];
      const cropped = id === 'head' && !!this.crown;
      if (id === 'chest') this.neck.visible = !(on && this.hitMarks) && !this.fighter.rag.seg.head.cutHere;
      const limb = /[LR]$/.test(id);
      const tissue = soft && !limb;
      const show = !cropped && on && this.hitMarks && seg.attached && seg.cutY === null && !sv.armor?.visible;
      let bone = this.skeleton.get(id);
      if (show && !bone && !tissue) {
        bone = new THREE.Mesh(id === 'head' ? headLayer(false) : limb ? limbBones(id, seg.def.boneLen, seg.def.hitR) : trunkLayer(id, false),
          new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.53 }));
        this.skeleton.set(id, bone);
        sv.group.add(bone);
      }
      if (bone) bone.visible = show && !tissue;
      let organic = this.organs.get(id);
      if (show && tissue && !organic) {
        organic = new THREE.Mesh(id === 'head' ? headLayer(true) : trunkLayer(id, true),
          new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.28 }));
        this.organs.set(id, organic);
        sv.group.add(organic);
      }
      if (organic) organic.visible = show && tissue;
      sv.mesh.visible = !show;
      const stain = this.stains.get(id);
      if (stain) stain.visible = !cropped && !show && this.hitMarks;
    }
  }

  private bridge?: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;

  private partialBridge() {
    const f = this.fighter;
    if (this.bridge) this.bridge.visible = false;
    if (!f.partial || !this.hitMarks || !this.detailed) return;
    const id = f.partial.seg, seg = f.rag.seg[id];
    if (!seg.attached || !seg.def.parent) return;
    const a = this.segs.get(seg.def.parent)!.group, b = this.segs.get(id)!.group;
    if (!this.bridge) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(4*6*3),3).setUsage(THREE.DynamicDrawUsage));
      this.bridge = new THREE.Mesh(geo,new THREE.MeshStandardMaterial({ color:0xca5543,roughness:0.31,side:THREE.DoubleSide }));
      this.bridge.frustumCulled = false;
      this.root.add(this.bridge);
    }
    const p = this.bridge.geometry.attributes.position;
    for (let i=0; i<4; i++) {
      const t=i*1.63, r=seg.def.hitR*1.06, x=r*Math.cos(t), z=r*Math.sin(t);
      _a.set(x,0.024,z).add(seg.anchorParent).applyQuaternion(a.quaternion).add(a.position);
      _b.set(x,-0.062,z).add(seg.anchorSelf).applyQuaternion(b.quaternion).add(b.position);
      if (_a.distanceToSquared(_b)>0.21**2) return;
      _d.set(-z,0,x).normalize().applyQuaternion(b.quaternion).multiplyScalar(0.007);
      for (let j=0; j<6; j++) {
        const base = j===0 || j===1 || j===4 ? _a : _b;
        _p.copy(base).addScaledVector(_d,j===0 || j===2 || j===3 ? 1 : -1);
        p.setXYZ(i*6+j,_p.x,_p.y,_p.z);
      }
    }
    p.needsUpdate = true;
    this.bridge.geometry.computeVertexNormals();
    this.bridge.visible = true;
  }

  private readonly planes = new Map<SegId, THREE.Vector3>();
  private readonly ray = new THREE.Raycaster();
  private readonly probes = new Map<THREE.BufferGeometry, THREE.Mesh>();
  private readonly probeMat = new THREE.MeshBasicMaterial({ side: THREE.FrontSide });
  /** Обломки разрезов внутри звеньев: группа следует за телом обломка, внутренняя — в системе звена. */
  readonly pieceViews: { piece: Piece; group: THREE.Group }[] = [];
  /** Материалы заглушек срезов внутри звеньев (цвет зависит от настройки следов). */
  private readonly midCapMats: THREE.MeshStandardMaterial[] = [];

  constructor(f: Fighter, blobTex: THREE.Texture, local = f.isHero) {
    this.fighter = f;
    this.idleMotion = new IdleMotion(f);
    const base = PALETTES[f.info.palette];
    const palette = f.spec.id === 'duel1' ? { ...base, belt: 0xb73523, accent: 0xb73523 } : base;
    const look = this.look = lookFor(f.spec.behavior, palette, f.spec.resilience);
    const capGeoCache = new Map<number, THREE.BufferGeometry>();
    for (const id of SEG_IDS) {
      const geo = buildSegmentGeometry(id, f.sk, look);
      const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0.0, emissive: 0x000000 });
      if (id==='handL'||id==='handR') {
        const side=id==='handL'?'L':'R';
        this.palms[side]=new Palm(sideSign(side),look,geo);
      }
      if(id==='head'||id.startsWith('hand'))mat.roughness=.74;
      if(id.startsWith('foot'))mat.roughness=.61;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      const group = new THREE.Group();
      group.add(mesh);
      const sv: SegView = { id, group, mesh, mat, flash: 0 };
      const d = f.sk.defs[id];
      if (d.parent) {
        // заглушки стыка на обеих сторонах
        const r = id === 'head' ? 0.055 : Math.max(0.035, d.hitR * 0.85);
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
    this.neck = new THREE.Mesh(neck(look),
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86 }));
    this.neck.position.y = 0.202 * f.sk.build.height;
    this.segs.get('chest')!.group.add(this.neck);
    // заглушки у родителя: добавляем в группу родителя
    for (const id of SEG_IDS) {
      const d = f.sk.defs[id];
      if (!d.parent) continue;
      const pv = this.segs.get(d.parent)!;
      const r = id === 'head' ? 0.055 : Math.max(0.035, d.hitR * 0.85);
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
    if (local) {
      // Маленькая метка курса на полу совпадает с серединой замаха.
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([
        -0.18, 0, 0.47, 0, 0, 0.65, 0.18, 0, 0.47, 0, 0, 0.54,
      ], 3));
      g.setIndex([0, 1, 3, 3, 1, 2]);
      this.facing = new THREE.Mesh(g, new THREE.MeshBasicMaterial({
        color: 0x83f6ea, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false,
      }));
      this.facing.renderOrder = 2;
      this.root.add(this.facing);
    }
  }

  // Обратные брызги на поверхности ткани и лица. Один пакет треугольников на зону.
  private readonly stains = new Map<SegId, THREE.Mesh>();

  runoffSurface(id: SegId) {
    if(id==='handL'||id==='handR'){
      const mesh=this.segs.get(id)!.mesh,inv=new THREE.Quaternion(),q=new THREE.Vector3(),n=new THREE.Vector3();
      return (p:THREE.Vector3,normal:THREE.Vector3,out:THREE.Vector3,outN:THREE.Vector3)=>{
        inv.copy(mesh.quaternion).invert();
        if(!this.project(id,q.copy(p).sub(mesh.position).applyQuaternion(inv),n.copy(normal).applyQuaternion(inv),false,out,outN))return false;
        out.applyQuaternion(mesh.quaternion).add(mesh.position);
        outN.applyQuaternion(mesh.quaternion);
        return true;
      };
    }
    return (p: THREE.Vector3, normal: THREE.Vector3, out: THREE.Vector3, outN: THREE.Vector3) =>
      this.project(id, p, normal, false, out, outN);
  }

  spatter(power: number, at?: THREE.Vector3) {
    for (const id of ['head', 'chest', 'upperArmR', 'upperArmL', 'handR', 'handL'] as const) {
      const sv = this.segs.get(id);
      if (!sv || (id === 'head' && this.crown) || !this.fighter.rag.seg[id].attached || sv.armor?.visible) continue;
      const prev = this.stains.get(id);
      const points: number[] = [];
      const head = id === 'head', width = head ? 0.075 : id === 'chest' ? 0.17 : 0.041;
      const toward = at ? sv.mesh.worldToLocal(at.clone()).normalize() : new THREE.Vector3(0,0,1);
      const count = Math.ceil(power * (head ? 11 : 15));
      for (let n = 0; n < count; n++) {
        const x = width * (Math.random() * 2 - 1);
        const y = (Math.random() * 2 - 1) * (head ? 0.065 : 0.103);
        this.ray.set(new THREE.Vector3(x, y, 0).projectOnPlane(toward).addScaledVector(toward,0.4), toward.clone().negate());
        this.ray.far = 0.52;
        const hit = this.ray.intersectObject(this.probe(this.originals.get(sv.mesh) ?? sv.mesh.geometry), false)[0];
        if (!hit?.face) continue;
        const normal = hit.face.normal, center = hit.point.addScaledVector(normal, 0.0015);
        const u = new THREE.Vector3(1, 0, 0).projectOnPlane(normal).normalize();
        const v = normal.clone().cross(u);
        const radius = (0.004 + Math.random() ** 2 * 0.016) * (head ? 0.69 : 1);
        const ring = Array.from({ length: 9 }, (_, i) => {
          const a = i * Math.PI * 2 / 9;
          return center.clone().addScaledVector(u, radius * Math.cos(a) * (0.65 + Math.random() * 0.55))
            .addScaledVector(v, radius * Math.sin(a) * (i === 7 ? 1.9 : 1.1));
        });
        for (let i = 0; i < ring.length; i++) points.push(...center.toArray(), ...ring[i].toArray(), ...ring[(i + 1) % ring.length].toArray());
      }
      if (!points.length) continue;
      if (prev) {
        const arr = prev.geometry.attributes.position.array;
        points.push(...arr.slice(0, Math.max(0, 81 * 38 - points.length)));
        prev.removeFromParent();
        prev.geometry.dispose();
        (prev.material as THREE.Material).dispose();
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
      g.computeVertexNormals();
      const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0x851124, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2, toneMapped: false }));
      this.stains.set(id, mesh);
      sv.mesh.add(mesh);
    }
  }

  cutAngle(id: SegId, axis: THREE.Vector3) {
    this.planes.set(id, axis.clone().normalize());
  }

  private showBreak(cap: THREE.Mesh, id: SegId, r: number, distal: boolean, host = id) {
    if (id === 'head') {
      this.neck.visible = false;
      cap.position.set(0, distal ? -0.112 : 0.189 * this.fighter.sk.build.height, 0);
      cap.rotation.set(distal ? Math.PI : 0, 0, 0);
      this.stumps.set(cap, { plain: cap.geometry, open: neckEnd(distal) });
      this.selectCap(cap);
      return;
    }
    if (id === 'lumbar') {
      cap.position.y = distal ? -0.096 : 0.104;
      cap.userData.organs = true;
      this.stumps.set(cap, { plain: cap.geometry, open: waistSection(distal) });
      this.selectCap(cap);
      return;
    }
    if (!/^(upperArm|foreArm|hand|thigh|shin|foot)/.test(id)) return;
    const rim = cap.geometry.attributes.position;
    for (let i = 0; i < rim.count; i++) r = Math.max(r, Math.hypot(rim.getX(i), rim.getZ(i)) * 0.955);
    const plane = this.planes.get(id);
    const slope = plane?.clone().applyQuaternion(_q.copy(this.fighter.rag.seg[host].cache.rot).invert())
      .applyQuaternion(_q.copy(cap.quaternion).invert());
    const phase = plane ? 3*plane.x + 7*plane.z + 2*plane.y : 0;
    const open = fracture(id, r, distal, slope?.x ?? STUMP.slope, slope?.z, phase);
    this.stumps.set(cap, { plain: cap.geometry, open });
    this.capColor(cap.material as THREE.MeshStandardMaterial);
    this.selectCap(cap);
  }

  private selectCap(cap: THREE.Mesh) {
    const pair = this.stumps.get(cap)!;
    const open = this.hitMarks && this.detailed && (this.soft || !cap.userData.organs);
    cap.geometry = open ? pair.open : pair.plain;
    const m = cap.material as THREE.MeshStandardMaterial;
    m.side = THREE.DoubleSide;
    m.roughness = this.hitMarks ? 0.31 : 0.84;
  }

  distalAnchor(id: SegId) {
    const pieces = this.fighter.rag.pieces;
    while (this.pieceViews.length < pieces.length) this.addPiece(pieces[this.pieceViews.length]);
    return this.pieceViews.find(p => p.piece.seg === id);
  }

  setHitMarks(on: boolean, detailed = this.detailed, soft = this.soft): void {
    if (on === this.hitMarks && detailed===this.detailed && soft===this.soft) return;
    this.detailed = detailed;
    this.soft = soft;
    this.hitMarks = on;
    if (!on) this.inspectBones(false);
    for (const [id, mesh] of this.stains) mesh.visible = on && !(id === 'head' && this.crown);
    this.crown?.show(on && soft);
    for (const cap of this.stumps.keys()) this.selectCap(cap);
    for (const mesh of this.originals.keys()) this.rebuild(mesh);
    for (const m of this.marks) this.paintMark(m);
    for (const m of this.midCapMats) this.capColor(m);
    for (const seg of this.segs.values()) {
      if (seg.capSelf) this.capColor(seg.capSelf.material as THREE.MeshStandardMaterial);
      if (seg.capParent) this.capColor(seg.capParent.material as THREE.MeshStandardMaterial);
    }
  }

  private capColor(m: THREE.MeshStandardMaterial): void {
    m.color.set(this.hitMarks && this.detailed ? 0xffffff : 0x9a8169);
    if (m.vertexColors !== (this.hitMarks && this.detailed)) {
      m.vertexColors = this.hitMarks && this.detailed;
      m.needsUpdate = true;
    }
  }

  exposedAt?: THREE.Vector3;
  exposed(id: SegId) {
    const wounds = this.marks.flatMap(m => m.seg === id && m.wound ? [m.wound] : []);
    return openings(id, wounds).some(o => o.repeat);
  }

  private clearOpening(mesh: THREE.Mesh) {
    const pair = this.cuts.get(mesh);
    if (!pair) return;
    for (const m of [pair.surface, pair.lining]) {
      m.removeFromParent(); m.geometry.dispose(); (m.material as THREE.Material).dispose();
    }
    this.cuts.delete(mesh);
  }

  private rebuild(mesh: THREE.Mesh): void {
    this.clearOpening(mesh);
    const wounds: Wound[] = [];
    for (const m of this.marks) if (m.surface === mesh && m.wound) wounds.push(m.wound);
    const base = this.originals.get(mesh) ?? mesh.geometry;
    this.probes.delete(mesh.geometry);
    if (mesh.geometry !== base) mesh.geometry.dispose();
    if (!wounds.length) {
      mesh.geometry = base;
      this.originals.delete(mesh);
      return;
    }
    this.originals.set(mesh, base);
    const id = this.marks.find(m => m.surface === mesh)!.seg;
    const holes = this.detailed ? openings(id, wounds) : [];
    // Only repeated limb openings reveal the shaft in limbInterior.
    if(!isCore(id) && holes.some(o=>o.lastOverlap===wounds[wounds.length-1])) this.exposedAt=wounds[wounds.length-1].center;
    if (!holes.length) {
      mesh.geometry = carveSurface(base, wounds, this.hitMarks && mesh !== this.segs.get(id)?.armor);
      return;
    }
    // Глубокие прорубы открывают оболочку. Лёгкие следы по-прежнему меняют только рельеф.
    const light = wounds.filter(w => !w.deep);
    const skin = light.length ? carveSurface(base, light, this.hitMarks) : base;
    const parts = excise(skin, holes, this.hitMarks, fabricAt(id, this.look), this.soft);
    if (skin !== base) skin.dispose();
    if (id === 'head' && this.crown && this.hitMarks) {
      // Вставка с черепом строится целиком, её тоже ограничивает плоскость среза.
      const { above, below } = splitByPlane(parts.lining, this.crown.plane);
      parts.lining.dispose();
      above.dispose();
      parts.lining = below;
    }
    mesh.geometry = parts.shell;
    const lining = new THREE.Mesh(parts.lining, new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.29, side: THREE.DoubleSide,
    }));
    const surface = new THREE.Mesh(parts.cover, new THREE.MeshStandardMaterial({
      vertexColors: true, color: 0x7f7971, roughness: 0.82,
    }));
    lining.visible = this.hitMarks;
    surface.visible = !this.hitMarks;
    if (!this.hitMarks) {
      const a = mesh.geometry.attributes.color;
      for (let i = 0; i < a.count; i++) {
        const p = _p.fromBufferAttribute(mesh.geometry.attributes.position, i);
        if (holes.some(o => p.distanceToSquared(o.w.center) < o.half ** 2)) {
          a.setXYZ(i, a.getX(i) * 0.76, a.getY(i) * 0.76, a.getZ(i) * 0.76);
        }
      }
    }
    mesh.add(surface, lining);
    (parts.lining.getAttribute('position') as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage);
    this.cuts.set(mesh, { surface, lining, motion: new WoundMotion(parts.lining) });
  }

  private remember(m: MarkView): void {
    this.marks.push(m);
    const changed = new Set<THREE.Mesh>();
    if (m.surface) changed.add(m.surface);
    while (this.marks.length > this.markBudget) {
      let i = this.marks.findIndex(x => !x.deep);
      if (i < 0) i = 0;
      const old = this.marks.splice(i, 1)[0];
      if (old.surface) changed.add(old.surface);
      for (const mesh of old.meshes) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
        (mesh.material as THREE.Material).dispose();
      }
    }
    for (const mesh of changed) this.rebuild(mesh);
  }

  /**
   * Разрез внутри звена: сетка звена режется плоскостью разреза, дальняя часть уходит к обломку,
   * на обеих сторонах — поверхности среза; следы ниже плоскости переходят на обломок.
   */
  private addPiece(p: Piece): void {
    const sv = this.segs.get(p.seg);
    const group = new THREE.Group();
    this.pieceViews.push({ piece: p, group });
    if (!sv) return;
    const old = this.originals.get(sv.mesh) ?? sv.mesh.geometry;
    if (old !== sv.mesh.geometry) sv.mesh.geometry.dispose();
    this.originals.delete(sv.mesh);
    const { above, below, radius } = splitByPlaneY(old, p.cutY);
    sv.mesh.geometry = above;
    this.probes.delete(old);
    old.dispose();
    const inner = new THREE.Group();
    inner.position.copy(p.offset).negate();
    const mat = sv.mat.clone();
    mat.emissive.setRGB(0, 0, 0);
    const pm = new THREE.Mesh(below, mat);
    pm.castShadow = true;
    inner.add(pm);
    const r = Math.max(radius * 1.03, p.r * 0.9);
    const capGeo = buildCapGeometry(r);
    for (const parent of [sv.group, inner]) {
      const cm = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 });
      this.capColor(cm);
      this.midCapMats.push(cm);
      const cap = new THREE.Mesh(parent === sv.group ? capGeo : capGeo.clone(), cm);
      cap.position.set(0, p.cutY, 0);
      if (parent === sv.group) cap.rotation.x = Math.PI;
      this.showBreak(cap, p.seg, r, parent === inner);
      parent.add(cap);
    }
    // следы на отрезанной части уходят вместе с ней
    for (const m of this.marks) {
      if (m.seg !== p.seg || m.armored || m.center.y >= p.cutY) continue;
      if (m.surface === sv.mesh) m.surface = pm;
    }
    this.rebuild(sv.mesh);
    this.rebuild(pm);
    group.add(inner);
    this.root.add(group);
  }

  private paintMark(m: MarkView): void {
    m.meshes.forEach((mesh, i) => {
      const [bright, neutral] = m.colors[i];
      const mat = mesh.material as THREE.MeshStandardMaterial;
      mat.color.setHex(this.hitMarks || m.armored ? bright : neutral);
      mat.emissive.copy(mat.color).multiplyScalar(0.22);
    });
  }

  /** Сетка для лучевой проекции в системе звена (без мировой матрицы группы). */
  private probe(geo: THREE.BufferGeometry): THREE.Mesh {
    let p = this.probes.get(geo);
    if (!p) {
      p = new THREE.Mesh(geo, this.probeMat);
      p.updateMatrixWorld(true);
      this.probes.set(geo, p);
    }
    return p;
  }

  /**
   * Проекция точки на видимую поверхность звена: луч снаружи к оси капсулы попаданий.
   * Возвращает точку и нормаль поверхности.
   */
  private project(id: SegId, q: THREE.Vector3, fallbackN: THREE.Vector3, onArmor: boolean, out: THREE.Vector3, outN: THREE.Vector3): boolean {
    const sv = this.segs.get(id)!;
    const d = this.fighter.sk.defs[id];
    // ближайшая точка оси капсулы
    _a.copy(d.hitA);
    _b.copy(d.hitB).sub(d.hitA);
    const l2 = _b.lengthSq();
    const t = l2 > 1e-9 ? Math.min(1, Math.max(0, _d.subVectors(q, d.hitA).dot(_b) / l2)) : 0;
    _a.addScaledVector(_b, t);
    _d.subVectors(q, _a);
    if (_d.lengthSq() < 1e-8) _d.copy(fallbackN);
    _d.normalize();
    _o.copy(_a).addScaledVector(_d, 0.4);
    this.ray.set(_o, _d.negate());
    this.ray.near = 0;
    this.ray.far = 0.8;
    const target = onArmor && sv.armor && sv.armor.visible ? sv.armor : sv.mesh;
    const hits = this.ray.intersectObject(this.probe(this.originals.get(target) ?? target.geometry), false);
    const h = hits[0];
    if (!h || !h.face) return false;
    out.copy(h.point);
    outN.copy(h.face.normal);
    return true;
  }

  /**
   * След контакта на модели: узкая полоса (поверхностный след) или широкий тёмный проруб.
   * Полоса идёт по поверхности звена вдоль линии разреза и остаётся в системе звена.
   */
  addMark(id: SegId, m: MarkData, kind: 'mark' | 'deep', armored: boolean): THREE.Vector3 | undefined {
    const sv = this.segs.get(id);
    if (!sv) return;
    const onArmor = armored && !!sv.armor && sv.armor.visible;
    const palm=id==='handL'||id==='handR';
    if(palm){
      const inv=sv.mesh.quaternion.clone().invert();
      m={...m,lp:m.lp.clone().sub(sv.mesh.position).applyQuaternion(inv),
        ln:m.ln.clone().applyQuaternion(inv),lt:m.lt.clone().applyQuaternion(inv)};
    }
    const center = new THREE.Vector3();
    const n0 = new THREE.Vector3();

    // точка на оси сдвигается наружу по нормали — луч из неё находит поверхность
    const q0 = m.lp.clone().addScaledVector(m.ln, 0.02);
    // Луч проходит через локальный контакт вдоль нормали, в т.ч. на торцах капсулы.
    const target = onArmor ? sv.armor! : sv.mesh;
    this.ray.set(m.lp.clone().addScaledVector(m.ln, 0.42), m.ln.clone().negate());
    this.ray.far = 0.56;
    const h = this.ray.intersectObject(this.probe(this.originals.get(target) ?? target.geometry), false)[0];
    if (h?.face) {
      center.copy(h.point);
      n0.copy(h.face.normal);
    } else if (!this.project(id, q0, m.ln, onArmor, center, n0)) return;
    const deep = kind === 'deep';
    if (armored && !onArmor) return;
    if (!onArmor) {
      // Нормаль к маленькой грани носа не задаёт направление всего окна.
      if (id === 'head' && deep) n0.copy(m.ln).normalize();
      const tangent = m.lt.clone().projectOnPlane(n0);
      if (tangent.lengthSq() < 1e-8) tangent.set(0, 1, 0).cross(n0);
      if (tangent.lengthSq() < 1e-8) tangent.set(1, 0, 0).cross(n0);
      const depth = THREE.MathUtils.clamp(m.depth ?? (deep ? 0.78 : 0.14), 0, 1);
      const wound = { center, deep, normal: n0, tangent: tangent.normalize(), length: m.len, depth };
      this.remember({ seg: id, deep, armored: false, center, surface: sv.mesh, wound, meshes: [], colors: [] });
      return palm?center.clone().applyQuaternion(sv.mesh.quaternion).add(sv.mesh.position):center;
    }
    // Металл получает только след, без деформации ткани под ним.
    const K = deep ? 7 : 5;
    const half = m.len / 2;
    const step = half / K;
    // проход по поверхности в обе стороны с параллельным переносом направления разреза
    const pts: THREE.Vector3[] = [center.clone()];
    const nrm: THREE.Vector3[] = [n0.clone()];
    for (const sign of [1, -1]) {
      const tan = m.lt.clone().multiplyScalar(sign);
      let prev = center.clone();
      let pn = n0.clone();
      for (let k = 0; k < K; k++) {
        tan.addScaledVector(pn, -tan.dot(pn));
        if (tan.lengthSq() < 1e-8) break;
        tan.normalize();
        const q = prev.clone().addScaledVector(tan, step);
        const p = new THREE.Vector3();
        const n = new THREE.Vector3();
        if (!this.project(id, q, pn, onArmor, p, n)) break;
        // разрыв поверхности (край детали) — след обрывается
        if (p.distanceTo(prev) > step * 2.5) break;
        if (sign > 0) {
          pts.push(p);
          nrm.push(n);
        } else {
          pts.unshift(p);
          nrm.unshift(n);
        }
        prev = p;
        pn = n;
      }
    }
    if (pts.length < 2) return;
    const layers: { w: number; lift: number; bright: number; neutral: number }[] = [];
    layers.push({ w: deep ? 0.04 : 0.012, lift: 0.0015, bright: deep ? 0xd9dfe6 : 0xf6f8fa, neutral: deep ? 0xd9dfe6 : 0xf6f8fa });
    if (deep) layers.push({ w: 0.016, lift: 0.0028, bright: 0x474e56, neutral: 0x474e56 });
    const mv: MarkView = { seg: id, deep, armored: onArmor, center: center.clone(), meshes: [], colors: [] };
    mv.surface = sv.armor;
    mv.wound = { center, normal:n0, tangent:m.lt.clone().normalize(), length:m.len, depth:deep ? 0.39 : 0.12 };
    const N = pts.length;
    for (const L of layers) {
      const pos = new Float32Array(N * 2 * 3);
      const idx: number[] = [];
      for (let i = 0; i < N; i++) {
        const a = pts[Math.max(0, i - 1)];
        const b = pts[Math.min(N - 1, i + 1)];
        const tan = _a.subVectors(b, a).normalize();
        const side = _b.crossVectors(nrm[i], tan).normalize();
        // сужение к концам: острый край пореза
        const u = N > 1 ? i / (N - 1) : 0.5;
        const taper = Math.pow(Math.sin(Math.PI * u), deep ? 0.5 : 0.8);
        const hw = (L.w * 0.5) * Math.max(0.12, taper) * (0.73 + 0.22 * Math.sin(i*8 + m.len));
        const c = _o.copy(pts[i]).addScaledVector(nrm[i], L.lift);
        pos.set([c.x + side.x * hw, c.y + side.y * hw, c.z + side.z * hw], i * 6);
        pos.set([c.x - side.x * hw, c.y - side.y * hw, c.z - side.z * hw], i * 6 + 3);
        if (i < N - 1) {
          const v = i * 2;
          idx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      const mat = new THREE.MeshStandardMaterial({
        color: L.bright, roughness: onArmor ? 0.35 : 0.85, metalness: onArmor ? 0.6 : 0,
        side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
      });
      // лёгкое свечение — след читается и в тени
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = 2;
      (onArmor ? sv.armor! : sv.group).add(mesh);
      if (onArmor) mesh.position.set(0, 0, 0);
      mv.meshes.push(mesh);
      mv.colors.push([L.bright, L.neutral]);
    }
    this.paintMark(mv);
    this.remember(mv);
  }

  private hitZone: SegId = 'chest';
  private recoil = 0;
  private sinceHit = 20;
  private breath = 0;
  private readonly brace = new Brace();

  private readonly bends = { L: new BendHistory(), R: new BendHistory() };
  private readonly gripTurn = { L: 0, R: 0 };
  private readonly lastPalm = { L: new THREE.Quaternion(), R: new THREE.Quaternion() };
  private gripRelease = 0;

  /** Накладываем реакцию на заново интерполированную позу. Кэши Rapier не меняются. */
  private react(dt: number) {
    const f = this.fighter, mode = f.motor.mode;
    this.sinceHit += dt;
    this.breath += dt;
    const active = f.status === 'active' && !f.headOutcome;
    const standing = active && mode === 'stand';
    const chest = this.segs.get('chest')!.group;
    const injured = this.segs.get(this.hitZone)!.group;
    const t = this.sinceHit;
    const k = this.recoil * Math.exp(-t*4.8);
    if (f.rag.seg[this.hitZone].attached && t < 1.2 && /[LR]$/.test(this.hitZone)) {
      const side = this.hitZone.endsWith('L') ? 'L' : 'R';
      if (!/Arm|hand/.test(this.hitZone) || (!f.hands[side] && f.arms.supportHand() !== side)) {
        injured.rotateZ(Math.sin(53*t)*0.064*k);
      }
    }
    if (!active || !f.rag.seg.chest.attached) return this.brace.reset();
    if (standing) {
      const sign = this.hitZone.endsWith('L') ? -1 : 1;
      const stagger = Math.sin(t*13)*k;
      const impaired = (side: 'L'|'R') => !f.legOk(side) || f.rag.seg[side === 'L' ? 'thighL':'thighR'].actuator !== 'ok';
      const limp = Number(impaired('L'))-Number(impaired('R'));
      const stride = Math.sin(this.breath * 9) * Math.min(1,f.motor.moveVel.length());
      chest.rotateZ(sign*stagger*0.066 + limp * (0.036 + stride*0.046));
      chest.rotateX(0.19*stagger + Math.sin(this.breath*5.7)*0.024*this.recoil*Math.exp(-t*0.33));
    }
    const guard = standing && this.fine ? Math.min(1,t*12)*Math.exp(-t*2.7)*this.recoil : 0;
    this.brace.update(f, dt, chest, f.rag.seg[this.hitZone].attached ? injured.position : chest.position,
      guard, this.hitZone.endsWith('L') ? 'R' : 'L', this.segs);
  }

  flash(id: SegId, k = 1): void {
    if (this.sinceHit > 0.075 || this.recoil <= k) {
      this.hitZone = id; this.sinceHit = 0; this.recoil = k;
    }
    const sv = this.segs.get(id);
    if (sv) sv.flash = Math.max(sv.flash, k);
  }

  /** Устраняет видимый зазор на быстром взмахе. Берём обе позы из того же кадра, что и модель меча. */
  private syncGrip(alpha: number, dt: number): void {
    const f = this.fighter;
    const main = f.caps.weaponHand;
    const support = f.arms.supportHand();
    const item = main && f.hands[main];
    if (!support || !item || !main) {
      this.bends.L.valid = this.bends.R.valid = false;
      this.gripBlend = 0;
      // Let go immediately. Fade only the palm orientation, never pull a
      // released arm toward a dropped weapon or keep an obsolete IK target.
      if (f.motor.mode !== 'stand' || f.status !== 'active') this.gripRelease = 0;
      if (this.gripRelease > 0) {
        this.gripRelease = Math.max(0, this.gripRelease - dt);
        for (const side of gripSides) {
          if (!f.armOk(side) || f.partial?.seg.endsWith(side) || f.hands[side]?.profile.category === 'shield') continue;
          const [, fa, hd] = ARM_CHAIN[side];
          const lower = this.segs.get(fa)!.group.quaternion;
          const hand = this.segs.get(hd)!.group.quaternion;
          const q = this.lastPalm[side];
          q.slerp(hand, dt / (this.gripRelease + dt));
          palmRotation.copy(lower).invert().multiply(q);
          limitTarget(side === 'L' ? JOINTS.handL : JOINTS.handR, palmRotation);
          hand.multiplyQuaternions(lower, palmRotation);
          q.copy(hand);
        }
      }
      return;
    }
    this.gripRelease = f.partial ? 0 : .14;
    this.gripBlend = Math.min(1, this.gripBlend + dt * 10);
    const chest = this.segs.get('chest')!.group;
    const c = item.cache;
    _p.copy(c.prevPos).lerp(c.pos, alpha);
    weaponRotation(item, alpha, _q);
    hiltAxis.set(0, 1, 0).applyQuaternion(_q);
    for (const side of [main, support]) {
      if (f.partial?.seg.endsWith(side)) continue;
      const [ua, fa, hd] = ARM_CHAIN[side];
      const upper = this.segs.get(ua)!.group;
      const lower = this.segs.get(fa)!.group;
      const hand = this.segs.get(hd)!.group;
      shoulder.copy(f.rag.seg[ua].anchorParent).applyQuaternion(chest.quaternion).add(chest.position);
      palm.copy(_p).addScaledVector(hiltAxis, side === main ? 0 : item.profile.supportGripY!);
      // Небольшой вынос плечевого пояса при полном разгибании. Кости фиксированной длины.
      const sk = f.sk;
      const excess = shoulder.distanceTo(palm) - sk.armLen - sk.handOffset + 0.003;
      if (excess > 0) shoulder.addScaledVector(_d.subVectors(palm, shoulder).normalize(), Math.min(0.08, excess));
      solveGripArm(shoulder, palm, chest.quaternion, sideSign(side), sk.upperArmLen, sk.foreArmLen, sk.handOffset, gripIK, this.bends[side], dt);
      const blend = Math.min(this.gripBlend, 0.112 / Math.max(0.001, hand.position.distanceTo(gripIK.end)));
      const joint = side === 'L' ? JOINTS.handL : JOINTS.handR;
      palmRotation.copy(lower.quaternion).invert().multiply(hand.quaternion);
      limitTarget(joint, palmRotation);
      const physicalTurn = wristAngles.read(joint, palmRotation).twist;
      upper.position.lerp(_a.lerpVectors(shoulder, gripIK.mid, 0.5), blend);
      upper.quaternion.slerp(gripIK.upper, blend);
      lower.position.lerp(_a.lerpVectors(gripIK.mid, gripIK.end, sk.foreArmLen * 0.5 / (sk.foreArmLen + sk.handOffset)), blend);
      lower.quaternion.slerp(gripIK.lower, blend);
      hand.position.lerp(gripIK.end, blend);
      // Пальцы обхватывают рукоять. Вращение вокруг предплечья сохраняет прямую линию запястья.
      // Interpolate across the *allowed* interval. A world-space shortest
      // arc can cross the forbidden back of the wrist at +/- pi in one frame.
      fingerAxis.copy(hiltAxis).applyQuaternion(twistRotation.copy(lower.quaternion).invert());
      const target = THREE.MathUtils.clamp(Math.atan2(fingerAxis.x, fingerAxis.z), ...joint.twist);
      const prev = this.gripBlend <= dt * 10 ? physicalTurn : this.gripTurn[side];
      const turn = this.gripTurn[side] = prev + THREE.MathUtils.clamp(target - prev, -dt * 18, dt * 18);
      const axis = _a.set(0, 1, 0);
      palmRotation.multiply(twistRotation.setFromAxisAngle(axis, -physicalTurn));
      palmRotation.slerp(twistRotation.identity(), blend);
      palmRotation.multiply(twistRotation.setFromAxisAngle(axis, THREE.MathUtils.lerp(physicalTurn, turn, blend)));
      hand.quaternion.multiplyQuaternions(lower.quaternion, palmRotation);
      this.lastPalm[side].copy(hand.quaternion);
    }
  }

  /** Синхронизация с физикой, alpha — доля интерполяции между тиками. */
  /** При отделении у сустава убираем старую округлую оконечность из-под среза. */
  private revealCap(id: SegId, cap: THREE.Mesh, anchor: THREE.Vector3, top: boolean): void {
    const sv = this.segs.get(id)!;
    const limb = /^(upperArm|foreArm|shin|thigh)/.test(id);
    const dir = limb ? new THREE.Vector3(0, top ? 1 : -1, 0) : anchor.clone().normalize();
    if (!dir.lengthSq()) dir.set(0, top ? 1 : -1, 0);
    cap.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    cap.visible = true;
    this.capColor(cap.material as THREE.MeshStandardMaterial);
    if (limb) {
      const old = this.originals.get(sv.mesh) ?? sv.mesh.geometry;
      const cut = anchor.y + (top ? -0.008 : 0.008);
      const { above, below, radius } = splitByPlaneY(old, cut);
      const kept = top ? below : above;
      (top ? above : below).dispose();
      if (!kept.attributes.position.count || !radius) { kept.dispose(); return; }
      this.probes.delete(old);
      this.originals.delete(sv.mesh);
      if (old !== sv.mesh.geometry) sv.mesh.geometry.dispose();
      old.dispose();
      sv.mesh.geometry = kept;
      this.rebuild(sv.mesh);
      cap.position.set(0, cut, 0);
      cap.geometry = buildCapGeometry(radius);
    } else {
      // Плечо, таз и ладонь перекрывают стык. Находим внешний слой, чтобы срез был видим.
      this.ray.set(anchor.clone().addScaledVector(dir, 0.28), dir.clone().negate());
      this.ray.far = 0.55;
      const hit = this.ray.intersectObject(this.probe(sv.mesh.geometry), false)[0];
      if (hit) cap.position.copy(hit.point);
    }
  }

  sync(alpha: number, dt: number, localStep?: THREE.Vector3): void {
    const f = this.fighter;
    for (const id of SEG_IDS) {
      const sv = this.segs.get(id)!;
      const c = f.rag.seg[id].cache;
      _p.copy(c.prevPos).lerp(c.pos, alpha);
      _q.copy(c.prevRot).slerp(c.rot, alpha);
      sv.group.position.copy(_p);
      sv.group.quaternion.copy(_q);
      const seg = f.rag.seg[id];
      if (seg.cutHere && id.startsWith('hand') && !sv.capSelf?.visible) {
        // The socket no longer constrains the detached wrist.
        sv.mesh.quaternion.identity();
        sv.mesh.position.setScalar(0);
      }
      if (seg.cutHere && sv.capSelf && !sv.capSelf.visible) {
        this.revealCap(id, sv.capSelf, seg.anchorSelf, true);
        const radius = Math.max(0.038, seg.def.hitR * 0.95);
        this.showBreak(sv.capSelf, id, radius, true);
        if (sv.capParent && seg.def.parent) {
          this.revealCap(seg.def.parent, sv.capParent, seg.anchorParent, false);
          this.showBreak(sv.capParent, id, radius, false, seg.def.parent);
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
    if (this.fine && this.hitMarks) for (const [mesh, cut] of this.cuts) {
      if (!mesh.visible || !mesh.parent) continue;
      cut.motion.update(dt, mesh.parent.position, _q.copy(mesh.parent.quaternion).invert());
    }
    this.crown?.update(dt, f.sim.arena.radius);
    this.react(dt);
    this.idleMotion.update(this.segs, dt);
    this.syncGrip(alpha, dt);
    const support=f.arms.supportHand(), main=f.caps.weaponHand;
    for(const side of gripSides){
      const id=ARM_CHAIN[side][2],sv=this.segs.get(id)!;
      if(!f.rag.seg[id].attached)continue;
      const paired=support===side;
      const item=paired && main?f.hands[main]:f.hands[side];
      const pose=item?'grip':this.brace.bracing(side)?'brace':
        !main && f.status==='active' && f.motor.mode==='stand' && !f.combatOver?'fist':'free';
      this.palms[side].update(sv.group,sv.mesh,pose,item,paired,alpha,
        paired?this.gripBlend:item?.gripBlend??0,this.originals.has(sv.mesh));
    }
    this.partialBridge();
    // обломки разрезов внутри звеньев
    const pcs = f.rag.pieces;
    while (this.pieceViews.length < pcs.length) this.addPiece(pcs[this.pieceViews.length]);
    for (const pv of this.pieceViews) {
      const c = pv.piece.cache;
      pv.group.position.copy(c.prevPos).lerp(c.pos, alpha);
      pv.group.quaternion.copy(c.prevRot).slerp(c.rot, alpha);
    }
    // тень-пятно под тазом
    const pel = f.rag.seg.pelvis.cache;
    _p.copy(pel.prevPos).lerp(pel.pos, alpha);
    this.shadowBlob.position.set(_p.x, 0.012, _p.z);
    if (this.facing) {
      this.facing.visible = f.status === 'active' && !f.combatOver && f.motor.mode === 'stand'
        && f.intent.swordStick && !f.intent.legacyStickMode;
      this.facing.position.set(_p.x, 0.018, _p.z);
      this.facing.rotation.y = f.motor.heading;
    }
    const h = Math.max(0, _p.y);
    const s = 0.9 + Math.min(h, 1.2) * 0.25;
    this.shadowBlob.scale.set(s, s, s);
    (this.shadowBlob.material as THREE.MeshBasicMaterial).opacity = 0.45 * Math.max(0.3, 1 - Math.max(0, h - 1) * 0.6);
    // Apply after grip IK, in the same space as the rendered weapon. Loose
    // limbs and pieces stay where the server placed them.
    if (localStep) {
      for (const [id, sv] of this.segs) if (f.rag.seg[id].attached) sv.group.position.add(localStep);
      this.shadowBlob.position.add(localStep);
      this.facing?.position.add(localStep);
    }
  }

  dispose(): void {
    this.probeMat.dispose();
    for(const side of gripSides)this.palms[side].dispose(this.segs.get(ARM_CHAIN[side][2])!.mesh.geometry);
    for (const [cap, pair] of this.stumps) {
      (cap.geometry === pair.open ? pair.plain : pair.open).dispose();
    }
    this.stumps.clear();
    this.cuts.clear();
    for (const base of this.originals.values()) base.dispose();
    this.originals.clear();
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
