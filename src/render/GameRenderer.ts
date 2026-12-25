import { weaponRotation } from './BladeLead';
import * as THREE from 'three';
import { Simulation, SimEvent } from '../sim/Simulation';
import { Item } from '../sim/items/Item';
import { ArenaId, ARENA_THEMES, buildArena } from './arenas';
import { CanvasRenderer } from './CanvasRenderer';
import { CameraRig } from './CameraRig';
import { ImpactFX, Particles, WoundFX, Trail, makeBlobTexture } from './Effects';
import { mouthContact } from './head';
import { FighterView } from './FighterView';
import { buildItemMesh, wetBlade } from './itemModels';

interface ItemView {
  item: Item;
  group: THREE.Group;
  trail: Trail | null;
}

export type Quality = 'high' | 'low';

const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();

export class GameRenderer {
  readonly renderer: THREE.WebGLRenderer | CanvasRenderer;
  readonly scene = new THREE.Scene();
  readonly rig: CameraRig;
  readonly particles = new Particles(700);
  readonly wounds = new WoundFX();
  readonly impacts = new ImpactFX();
  private arena: THREE.Group | null = null;
  private arenaId: ArenaId | null = null;
  private hemi: THREE.HemisphereLight;
  private sun: THREE.DirectionalLight;
  private fill: THREE.PointLight;
  /** Рабочий свет площадки: тёплое пятно над схваткой, чтобы стопы и опора читались на тёмном полу. */
  private pool: THREE.SpotLight;
  private poolBase = 0;
  private fighters = new Map<number, FighterView>();
  private items = new Map<number, ItemView>();
  private blobTex = makeBlobTexture();
  private sim: Simulation | null = null;
  quality: Quality = 'high';
  hitMarks = true;
  private detailed = true;
  private organs = true;
  private extreme = false;
  private readonly visible = new THREE.Frustum();
  private readonly vp = new THREE.Matrix4();

  configureGore(level: number, details: boolean, organs: boolean, arena: boolean) {
    this.detailed = level>=2 && details;
    this.organs = this.detailed && organs;
    this.extreme = level===3;
    this.wounds.configure(level,arena);
    if (!this.organs) { this.wounds.viscera.clear(); this.wounds.fragments.clear(); }
    this.setHitMarks(level>0);
  }
  heroId = -1;
  inspectWithoutItem = -1;
  private time = 0;
  private shakeAt = -1;
  private peakShake = 0;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'high-performance' });
    if (gl) {
      this.renderer = new THREE.WebGLRenderer({ canvas, context: gl, antialias: true, powerPreference: 'high-performance' });
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.0;
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFShadowMap;
    } else {
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) throw new Error('Включите поддержку WebGL 2 или Canvas в браузере');
      this.renderer = new CanvasRenderer(canvas, ctx);
    }
    this.rig = new CameraRig(1);
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x888888, 1);
    this.sun = new THREE.DirectionalLight(0xffffff, 2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -9; sc.right = 9; sc.top = 9; sc.bottom = -9; sc.near = 1; sc.far = 40;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.02;
    this.fill = new THREE.PointLight(0xff9a50, 0, 30, 1.6);
    this.pool = new THREE.SpotLight(0xffe6c4, 0, 18, 0.72, 0.8, 1.3);
    this.pool.castShadow = false;
    this.scene.add(this.hemi, this.sun, this.sun.target, this.fill, this.pool, this.pool.target);
    this.scene.add(this.particles.points);
    this.wounds.mount(this.scene);
    this.scene.add(this.impacts.group);
    this.resize();
  }

  setQuality(q: Quality): void {
    this.quality = q;
    this.wounds.quality(q);
    const dpr = Math.min(window.devicePixelRatio || 1, q === 'high' ? 2 : 1.25);
    if (this.renderer instanceof THREE.WebGLRenderer) this.renderer.setPixelRatio(dpr);
    this.sun.shadow.mapSize.set(q === 'high' ? 2048 : 1024, q === 'high' ? 2048 : 1024);
    if (this.sun.shadow.map) {
      this.sun.shadow.map.dispose();
      (this.sun.shadow as unknown as { map: null }).map = null;
    }
    this.resize();
  }

  setArena(id: ArenaId, radius: number): void {
    if (this.arenaId === id && this.arena) return;
    if (this.arena) {
      this.arena.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        const mat = m.material as THREE.Material | undefined;
        if (mat) {
          const mm = mat as THREE.MeshStandardMaterial;
          mm.map?.dispose();
          mat.dispose();
        }
      });
      this.scene.remove(this.arena);
    }
    this.wounds.radius = radius;
    this.arenaId = id;
    if (this.renderer instanceof CanvasRenderer) {
      this.renderer.setArena(id, radius);
      return;
    }
    this.arena = buildArena(id, radius);
    this.scene.add(this.arena);
    this.wounds.fence = this.arena.getObjectByName('blood-boundary');
    const th = ARENA_THEMES[id];
    this.scene.background = new THREE.Color(th.background);
    this.scene.fog = new THREE.Fog(th.fog[0], th.fog[1], th.fog[2]);
    this.hemi.color.set(th.hemiSky);
    this.hemi.groundColor.set(th.hemiGround);
    this.hemi.intensity = th.hemiIntensity;
    this.sun.color.set(th.sun);
    this.sun.intensity = th.sunIntensity;
    this.sun.position.set(th.sunDir[0] * 14, th.sunDir[1] * 14, th.sunDir[2] * 14);
    this.fill.intensity = id === 'foundry' ? 18 : 0;
    this.fill.position.set(-7, 2.5, -3);
    this.poolBase = th.pool;
    this.pool.intensity = th.pool;
  }

  /** Привязать к новому миру: пересоздать представления. */
  attach(sim: Simulation): void {
    this.inspectWithoutItem = -1;
    this.rig.camera.up.set(0, 1, 0);
    this.detach();
    this.sim = sim;
    this.syncViews();
  }

  detach(): void {
    for (const fv of this.fighters.values()) fv.dispose();
    this.fighters.clear();
    for (const iv of this.items.values()) this.disposeItem(iv);
    this.items.clear();
    this.particles.clear();
    this.wounds.clear();
    this.impacts.clear();
    this.shakeAt = -1;
    this.peakShake = 0;
    this.sim = null;
  }

  private disposeItem(iv: ItemView): void {
    iv.group.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mat = m.material as THREE.Material | undefined;
      mat?.dispose();
    });
    iv.group.removeFromParent();
    if (iv.trail) {
      iv.trail.mesh.geometry.dispose();
      (iv.trail.mesh.material as THREE.Material).dispose();
      iv.trail.mesh.removeFromParent();
    }
  }

  private readonly alive = new Set<number>();
  private readonly aliveItems = new Set<number>();
  private syncViews(): void {
    const sim = this.sim;
    if (!sim) return;
    const alive = this.alive;
    alive.clear();
    for (const f of sim.fighters) {
      alive.add(f.id);
      if (!this.fighters.has(f.id)) {
        const fv = new FighterView(f, this.blobTex, f.isHero && f.id === this.heroId);
        fv.setHitMarks(this.hitMarks,this.detailed,this.organs);
        this.fighters.set(f.id, fv);
        this.scene.add(fv.root);
      }
    }
    for (const [id, fv] of this.fighters) {
      if (!alive.has(id)) {
        fv.dispose();
        this.fighters.delete(id);
        this.wounds.forget(id);
      }
    }
    const aliveItems = this.aliveItems;
    aliveItems.clear();
    for (const it of sim.items) {
      if (it.removed) continue;
      aliveItems.add(it.id);
      if (!this.items.has(it.id)) {
        const m = buildItemMesh(it.profile, this.quality);
        const trail = it.profile.category === 'weapon' ? new Trail(it.profile.kind === 'hammer' ? 0xffd2a0 : 0xfff1d8) : null;
        if (trail) this.scene.add(trail.mesh);
        this.scene.add(m.group);
        this.items.set(it.id, { item: it, group: m.group, trail });
      }
    }
    for (const [id, iv] of this.items) {
      if (!aliveItems.has(id)) {
        this.disposeItem(iv);
        this.items.delete(id);
      }
    }
  }

  fighterView(id: number): FighterView | undefined {
    return this.fighters.get(id);
  }

  setHitMarks(on: boolean): void {
    this.hitMarks = on;
    if (!on) this.wounds.clear();
    for (const iv of this.items.values()) {
      const stain = iv.group.getObjectByName('blade-stain');
      if (stain) stain.visible = on;
    }
    for (const fv of this.fighters.values()) fv.setHitMarks(on,this.detailed,this.organs);
  }

  /** Угол направления в мире на экране (для вытянутого контура удара). */
  private screenAngle(at: THREE.Vector3, dir: THREE.Vector3): number {
    const a = this.rig.project(at, _a);
    const b = this.rig.project(_b.copy(at).addScaledVector(dir, 0.3), _b);
    // project возвращает доли ширины и высоты. Для угла нужны одинаковые единицы.
    return Math.atan2(a.y - b.y, (b.x - a.x) * this.rig.camera.aspect);
  }

  /** Несколько контактов одного взмаха дают один толчок по самому сильному событию. */
  private shake(amount: number, fatal = false): void {
    if (this.time - this.shakeAt > 0.075) {
      this.shakeAt = this.time;
      this.peakShake = 0;
    }
    const peak = Math.min(fatal ? 0.125 : 0.07, amount);
    if (peak > this.peakShake) {
      this.rig.shake(peak - this.peakShake);
      this.peakShake = peak;
    }
  }

  /**
   * Реакция на события симуляции. Каждый эффект привязан к точке и направлению контакта
   * и остаётся локальным: искра встречи, тёмный контур попадания, пыль, тряска по настройке.
   */
  private transfer(id: number, power: number, at: THREE.Vector3, dir: THREE.Vector3, victim: number) {
    for (const [other, v] of this.fighters) {
      if (other === victim || this.wounds.level===1 || (!this.extreme && other!==id && power<0.7)) continue;
      const delta = _a.subVectors(v.segs.get('chest')!.group.position, at);
      const distance = delta.length();
      const exposure = delta.normalize().dot(dir);
      if (distance > 2.15 || (other !== id && exposure < 0.39)) continue;
      v.spatter(power * (1 - 0.38 * distance) * (other === id ? 0.89 : exposure), at);
    }
    if (this.wounds.level===1) return;
    const source = this.fighters.get(id);
    if (!source) return;
    const hand = source.fighter.caps.weaponHand;
    const item = hand && source.fighter.hands[hand];
    if (!item || item.profile.damage !== 'cut') return;
    const view = this.items.get(item.id);
    if (!view) return;
    const tip = wetBlade(view.group, item.profile, power, at);
    this.wounds.stainBlade(view.group, tip);
  }

  boneContacts?: Set<SimEvent>;
  handleEvents(events: SimEvent[], fatal = false): void {
    this.boneContacts?.clear();
    if (fatal) this.shake(0.125, true);
    for (const e of events) {
      switch (e.type) {
        case 'step':
          if (this.hitMarks) this.wounds.step(e.fighter * 2 + +(e.side === 'R'), e.pos, e.yaw);
          break;
        case 'clash': {
          const parry = e.kind === 'parry';
          const shield = e.kind === 'block';
          const n = parry ? 14 : shield ? 5 : 8;
          const col = parry ? 0x8be4ff : shield ? 0xd9b38a : 0xffc25e;
          this.particles.burst(e.pos, n, col, parry ? 4.5 : 3, { size: parry ? 0.048 : 0.033, life: parry ? 0.31 : 0.22, gravity: 6, dir: e.dir });
          this.impacts.spawn(e.pos, this.screenAngle(e.pos, e.dir), e.kind, parry ? 0.8 : 0.46 + 0.14 * Math.min(1, e.intensity));
          if (e.attacker === this.heroId || e.defender === this.heroId) this.shake(parry ? 0.048 : 0.024 * e.intensity * (e.heavy ? 1.5 : 1));
          break;
        }
        case 'hit': {
          const fv = this.fighters.get(e.fighter);
          const impact = e.torsoImpact ?? 0;
          const mine = e.by === this.heroId || e.fighter === this.heroId;
          if (impact) {
            this.particles.burst(e.pos, 4, e.armored ? 0xffdf98 : 0xe9d5b7, 2.2 + impact, {
              size: 0.041, life: 0.18, gravity: 3, drag: 3, up: 0.25, dir: e.dir,
            });
          }
          if (e.cut === 'mark' || e.cut === 'deep') {
            const deep = e.cut === 'deep';
            fv?.flash(e.seg, deep ? Math.min(0.8, 0.4 + e.intensity * 0.25 + impact * 0.15) : 0.24);
            if (this.hitMarks && !e.armored && e.dmg === 'cut') this.transfer(e.by, deep ? 0.88 : 0.25, e.pos, e.pass, e.fighter);
            if (fv && e.mark) {
              const local = fv.addMark(e.seg, e.mark, e.cut, e.armored);
              if (deep && local && local === fv.exposedAt) (this.boneContacts ??= new Set()).add(e);
              const anchor = fv.segs.get(e.seg)?.group;
              if (this.hitMarks && !e.armored && local && anchor) {
                const volume = Math.min(1.2, (deep ? 0.4 + e.mark.depth * 0.58 : 0.05 + e.mark.depth * 0.53)
                  * (0.72 + Math.min(0.52, e.intensity * 0.3)));
                if (this.wounds.level>1) this.wounds.runoff.start(anchor, local, e.mark.ln, volume, e.fighter, fv.runoffSurface(e.seg));
                if (this.detailed && deep && e.dmg === 'cut' && e.seg === 'head') {
                  if (mouthContact(local)) this.wounds.fragments.burst(e.pos, e.pass, 0.66, true, false, true, true);
                  else if (e.mark.depth > 0.84) this.wounds.fragments.burst(e.pos,e.pass,0.55,true,false,true);
                }
                if (this.detailed && deep && e.dmg === 'cut' && e.seg !== 'head') {
                  if (e.heavy) this.wounds.fragments.burst(e.pos, e.pass, e.intensity,
                    e.seg === 'chest' || fv.exposed(e.seg), this.organs && e.seg === 'lumbar' && e.intensity > 1.14 && Math.random() < 0.28);
                  if (this.organs && e.seg === 'lumbar') {
                    this.wounds.viscera.attach(e.fighter, anchor, local, e.mark.ln,
                      [anchor, fv.segs.get('pelvis')!.group, fv.segs.get('chest')!.group,
                        fv.segs.get('thighL')!.group, fv.segs.get('thighR')!.group,
                        fv.segs.get('shinL')!.group, fv.segs.get('shinR')!.group]);
                  }
                }
                const flow = _b.copy(e.pass).addScaledVector(e.normal, 0.24).normalize();
                this.wounds.spray(anchor, local, e.mark.ln, flow, volume, false, e.fighter);
              }
            }
            if (e.armored || !this.hitMarks) {
              this.particles.burst(e.pos, deep ? 7 : 3, e.armored ? 0xeef2f6 : 0xd8ccb8, deep ? 2.8 : 1.4,
                { size: deep ? 0.04 : 0.03, life: deep ? 0.26 : 0.18, gravity: 9, up: 0.5, dir: e.pass });
            }
            if (deep) {
              this.impacts.spawn(e.pos, this.screenAngle(e.pos, e.pass), e.armored ? 'clash' : 'hit', 0.5 + 0.25 * Math.min(1.2, e.intensity) + 0.21 * impact);
              if (mine) this.shake(0.035 * e.intensity * (e.heavy ? 1.3 : 1) + 0.025 * impact);
            }
            break;
          }
          if (e.cut === 'sever') {
            // отделение показывает своё событие; здесь — только вспышка звена
            fv?.flash(e.seg, 0.8);
            break;
          }
          fv?.flash(e.seg, Math.min(0.72, 0.32 + e.intensity * 0.5));
          this.particles.burst(e.pos, e.armored ? 7 : 4, e.armored ? 0xd8dde3 : 0xc9b8a0, 2.4, { size: 0.04, life: 0.27, gravity: 9, up: 0.5, dir: e.dir });
          this.impacts.spawn(e.pos, this.screenAngle(e.pos, e.dir), e.armored ? 'clash' : 'hit', 0.35 + 0.3 * Math.min(1.2, e.intensity));
          if (mine) this.shake(0.042 * e.intensity * (e.heavy ? 1.4 : 1));
          break;
        }
        case 'sever': {
          const fv = this.fighters.get(e.fighter);
          if (fv && e.crown) {
            const loose = e.intensity >= 1.12;
            fv.separateCrown(e.crown, e.dir, loose);
            if (this.hitMarks) {
              const anchor = fv.segs.get('head')!.group;
              if (this.detailed) this.wounds.fragments.burst(e.pos, e.dir, e.intensity, true, loose && this.organs, true);
              this.wounds.spray(anchor, new THREE.Vector3(0, e.crown.height, 0), e.crown.normal, e.dir, 1.1, true, e.fighter);
              this.transfer(e.by, 1, e.pos, e.dir, e.fighter);
            }
          } else if (this.hitMarks) {
            if (e.plane) fv?.cutAngle(e.seg, e.plane);
            const seg = fv?.fighter.rag.seg[e.seg];
            const id = e.mid ? e.seg : seg?.def.parent;
            const anchor = id && fv?.segs.get(id)?.group;
            if (seg && anchor) {
              const local = e.mid ? new THREE.Vector3(0, seg.cutY ?? 0, 0) : seg.anchorParent;
              const normal = e.mid ? new THREE.Vector3(0, -1, 0) : local.clone().normalize();
              const power = Math.min(1.25, 0.82 + e.intensity * 0.3);
              if (this.detailed && /[LR]$/.test(e.seg)) this.wounds.fragments.burst(e.pos, e.dir, power, true);

              if (e.mid) {
                const end = fv?.distalAnchor(e.seg);
                if (end) this.wounds.split(anchor, end.group, local.y, end.piece.offset);
                if (end) this.wounds.spray(end.group, local.clone().sub(end.piece.offset), new THREE.Vector3(0, 1, 0), e.dir, power * 0.85, true, e.fighter);
              } else {
                const end = fv?.segs.get(e.seg)?.group;
                if (this.organs && end && e.seg === 'lumbar') {
                  this.wounds.fragments.burst(e.pos, e.dir, power, true, power > 1.08);
                  const chains = this.wounds.viscera;
                  chains.forget(e.fighter);
                  chains.attach(e.fighter, anchor, new THREE.Vector3(0.035, 0.117, 0.049), normal, [anchor]);
                  chains.attach(e.fighter, end, new THREE.Vector3(-0.042, -0.105, 0.044), seg.anchorSelf.clone().normalize(), [end]);
                }
                if (end) this.wounds.spray(end, seg.anchorSelf, seg.anchorSelf.clone().normalize(), e.dir, power * 0.85, true, e.fighter);
              }
              this.wounds.spray(anchor, local, normal, e.dir, power, true, e.fighter);
              this.transfer(e.by, 1, e.pos, e.dir, e.fighter);
            }
          } else this.particles.burst(e.pos, 7, 0xe6dccb, 2.5, { size: 0.04, life: 0.26, gravity: 8, dir: e.dir });
          this.impacts.spawn(e.pos, this.screenAngle(e.pos, e.dir), 'hit', 0.85);
          if (e.by === this.heroId || e.fighter === this.heroId) this.shake(0.07);
          break;
        }
        case 'fall':
          if (this.hitMarks) this.wounds.landing(e.pos);
          this.particles.burst(e.pos, 10, 0xcdbfa6, 1.2, { size: 0.12, life: 0.7, gravity: 0.5, drag: 2.5, up: 0.2 });
          break;
        case 'armorBreak':
          this.particles.burst(e.pos, 16, 0xdfe5ec, 3, { size: 0.05, life: 0.5, gravity: 9 });
          break;
        case 'disarm':
          this.particles.burst(e.pos, 10, 0xffe0a0, 3, { size: 0.05, life: 0.35, gravity: 8, dir: e.dir });
          break;
        case 'itemFloor':
          if (this.hitMarks) this.wounds.landing(e.pos, this.items.get(e.item)?.group);
          this.particles.burst(e.pos, 6, 0xffe6b0, 1.6 + e.intensity, { size: 0.035, life: 0.25, gravity: 8, up: 0.8 });
          this.particles.burst(e.pos, 6, 0xcdbfa6, 0.8, { size: 0.1, life: 0.6, gravity: 0.4, drag: 3, up: 0.2 });
          break;
        default:
          break;
      }
    }
  }

  resize(): void {
    const c = this.renderer.domElement;
    const w = c.clientWidth || window.innerWidth;
    const h = c.clientHeight || window.innerHeight;
    if (this.renderer instanceof CanvasRenderer) this.renderer.setSize(w, h);
    else this.renderer.setSize(w, h, false);
    this.rig.setAspect(w / Math.max(h, 1));
    if (this.renderer instanceof THREE.WebGLRenderer) this.particles.setScale(h * this.renderer.getPixelRatio() * 0.9);
  }

  render(alpha: number, dt: number, simTime: number, localStep?: THREE.Vector3): void {
    this.time += dt;
    const sim = this.sim;
    if (sim) {
      this.syncViews();
      const cam = this.rig.camera;
      this.visible.setFromProjectionMatrix(this.vp.multiplyMatrices(cam.projectionMatrix,cam.matrixWorldInverse));
      for (const fv of this.fighters.values()) {
        const chest = fv.fighter.rag.seg.chest.cache.pos;
        fv.fine = this.visible.containsPoint(chest) && cam.position.distanceToSquared(chest) <
          (this.quality==='low' ? 16 : this.extreme ? 144 : 81);
        fv.sync(alpha, dt, fv.fighter.id === this.heroId ? localStep : undefined);
        const f = fv.fighter;
        if (this.hitMarks) {
          this.wounds.track(f.id, f.pelvisPos(), f.motor.mode === 'crawl');
          for (const [id, sv] of fv.segs) {
            if (!f.rag.seg[id].attached) this.wounds.contact(f.id, sv.group, 'part');
            else if (id === 'handL' || id === 'handR') this.wounds.contact(f.id, sv.group, 'palm', f.motor.heading);
            else if (id === 'shinL' || id === 'shinR') this.wounds.contact(f.id, sv.group, 'knee', f.motor.heading);
          }
          for (const pv of fv.pieceViews) this.wounds.contact(f.id, pv.group, 'part');
          const { footL, footR } = f.rag.seg;
          if (footL.attached && f.motor.feet.L.grounded) this.wounds.touchFloor(f.id * 2, f.motor.feet.L.contactPoint);
          if (footR.attached && f.motor.feet.R.grounded) this.wounds.touchFloor(f.id * 2 + 1, f.motor.feet.R.contactPoint);
        }
      }
      for (const iv of this.items.values()) {
        const show = iv.item.holder?.fighterId !== this.inspectWithoutItem;
        iv.group.visible = show;
        const c = iv.item.cache;
        _p.copy(c.prevPos).lerp(c.pos, alpha);
        if (localStep && iv.item.holder?.fighterId === this.heroId) _p.add(localStep);
        weaponRotation(iv.item, alpha, _q);
        iv.group.position.copy(_p);
        iv.group.quaternion.copy(_q);
        if (iv.trail) {
          const prof = iv.item.profile;
          _a.copy(prof.activeA).lerp(prof.activeB, prof.kind === 'hammer' ? 0.2 : 0.8).applyQuaternion(_q).add(_p);
          _b.copy(prof.activeB).applyQuaternion(_q).add(_p);
          // шлейф — только у подтверждённой активной дуги
          const active = show && iv.item.held && iv.item.activeArc && iv.item.tipSpeed > 3;
          iv.trail.push(_a, _b, this.time, active, iv.item.arcId);
          if (!show) iv.trail.mesh.visible=false;
        }
      }
    }
    if (this.poolBase > 0) {
      // пятно света следует за центром кадра, чуть со стороны камеры — освещённая сторона стоп видна
      const f = this.rig.focusPoint;
      this.pool.position.set(f.x, 7.2, f.z + 2.2);
      this.pool.target.position.set(f.x, 0, f.z - 0.2);
    }
    this.particles.update(dt);
    if (this.hitMarks) this.wounds.update(dt);
    this.impacts.update(dt);
    // У крупного плана снизу площадка не должна закрывать обратный торец.
    const underneath = this.rig.camera.position.y < 0;
    const light = this.hemi.intensity;
    if (this.arena) this.arena.visible = !underneath;
    if (underneath) this.hemi.intensity *= 2.4;
    this.renderer.render(this.scene, this.rig.camera);
    this.hemi.intensity = light;
  }

  dispose(): void {
    this.detach();
    this.wounds.dispose();
    if (this.renderer instanceof THREE.WebGLRenderer) this.renderer.dispose();
  }
}
