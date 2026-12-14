import { MathUtils, Vector3 } from 'three';
import type { Battle } from '../app/Battle';
import type { GameRenderer } from '../render/GameRenderer';
import { SEG_IDS, SEG_NAMES_RU, type SegId } from '../sim/body/skeleton';
import { button, h } from './dom';

type Action = 'mark' | 'deep' | 'sever' | 'crown';
type Subject = 'opponent' | 'hero';

export class Anatomy {
  readonly root = h('div', { class: 'anatomy' });
  private readonly pad = h('div', { class: 'anatomy-pad' });
  private readonly target = h('select', { 'aria-label': 'Боец' });
  private readonly zone = h('select', { 'aria-label': 'Часть тела' });
  private readonly info = h('div', { class: 'anatomy-info', 'aria-live': 'polite' });
  private readonly center = new Vector3();
  private readonly touches = new Map<number, { x: number; y: number }>();
  private yaw = -1.32;
  private elevation = 0.21;
  private distance = 3.65;
  private overview = true;
  private blade = false;
  private end: 'parent' | 'self' | null = null;
  private separate = button('Отделить', 'separate', () => {});
  private top = button('Макушка', 'separate', () => {});
  private detail = button('Крупно', '', () => {
    const side = this.end === 'parent' ? 'self' : 'parent';
    this.view(false);
    if (this.part === 'head' && this.fighter.headOutcome === 'crown') {
      this.end = side;
      this.distance = 0.54;
      this.info.textContent = side === 'parent' ? 'Голова · срез' : 'Отдельная крышка';
    } else if (this.fighter.rag.seg[this.part].cutHere) {
      this.end = side;
      this.distance = this.part === 'head' ? 0.48 : this.part === 'lumbar' ? 0.80 : 0.69;
      this.info.textContent = side === 'parent' ? 'Срез у тела' : 'Срез на отделённой части';
      this.resetCenter = true;
    } else if (this.part === 'head' || this.part === 'lumbar' || this.part === 'chest') {
      // Взгляд на переднюю сторону выбранного звена после падения, в том числе на паузе.
      const front = new Vector3(0, 0, 1).applyQuaternion(this.fighter.rag.seg[this.part].cache.rot);
      this.yaw = Math.atan2(front.x, front.z) + 0.11;
      this.elevation = MathUtils.clamp(Math.asin(MathUtils.clamp(front.y, -1, 1)) + 0.15, -0.36, 1.48);
      this.distance = this.part === 'head' ? 0.59 : this.part === 'lumbar' ? 0.82 : 0.96;
    }
  });
  private resetCenter = true;
  private walking = false;
  private layer = 0;
  get soft() { return this.layer === 2; }

  inspecting(id: number) { return this.layer !== 0 && this.fighter.id === id; }

  constructor(private b: Battle, exit: () => void) {
    this.target.append(h('option', { value: 'opponent' }, 'Соперник'), h('option', { value: 'hero' }, 'Герой'));
    for (const id of SEG_IDS) {
      const n = SEG_NAMES_RU[id];
      this.zone.append(h('option', { value: id }, n[0].toUpperCase() + n.slice(1)));
    }
    this.zone.value = 'upperArmL';
    this.target.onchange = () => this.view(true);
    this.zone.onchange = () => this.view(false);
    const submit = (kind: Action) => {
      setLayer(0);
      const f = this.fighter;
      const seg = this.part;
      if ((seg === 'head' && f.headOutcome) || !f.rag.seg[seg].attached) {
        this.info.textContent = 'Участок уже отделён';
        return;
      }
      const plate = f.armor.get(seg);
      const chest = f.armor.get('chest');
      if ((kind === 'sever' || kind === 'crown') && ((plate && !plate.broken) ||
          ((seg === 'lumbar' || seg === 'pelvis') && chest && !chest.broken))) {
        this.info.textContent = 'Зона защищена бронёй';
        return;
      }
      if (this.b.paused) {
        this.b.setPaused(false);
        pause.textContent = 'Стоп';
      }
      this.b.sim.queueBench(f, { kind, seg, anatomy: true });
      this.info.textContent = SEG_NAMES_RU[seg] + ' · ' + (kind === 'crown' ? 'срез макушки' : kind === 'sever' ? 'отделение' : plate && !plate.broken ? 'броня' : kind === 'mark' ? 'порез' : 'глубокий проруб');
      this.blade = false;
    };
    this.separate.onclick = () => submit('sever');
    this.top.onclick = () => submit('crown');
    const walk = button('Идти', '', () => {});
    walk.onpointerdown = e => {
      walk.setPointerCapture(e.pointerId);
      this.walking = true;
    };
    walk.onlostpointercapture = walk.onpointercancel = walk.onpointerup = () => { this.walking = false; };
    const pause = button('Стоп', '', () => {
      this.walking = false;
      this.b.setPaused(!this.b.paused);
      pause.textContent = this.b.paused ? 'Пуск' : 'Стоп';
    });
    const setLayer = (n: number) => {
      this.layer = n;
      layer.textContent = ['Кости', 'Органы', 'Закрыть'][n];
      this.info.textContent = ['Внешний вид', 'Скелет · целые звенья', 'Органы и мозг'][n];
    };
    const layer = button('Кости', '', () => setLayer((this.layer + 1) % 3));
    this.root.append(this.pad,
      h('div', { class: 'anatomy-top' }, button('‹ Тренировка', '', exit),
        button('Сброс', '', () => {
          setLayer(0);
          this.walking = false;
          this.b.restart();
          this.b.hud.setVisible(false);
          pause.textContent = 'Стоп';
          this.view(true);
        }), pause),
      h('div', { class: 'anatomy-panel' },
        h('div', { class: 'anatomy-title' }, 'Анатомия', layer),
        this.target, this.zone,
        h('div', { class: 'anatomy-pair' }, button('Порезать', '', () => submit('mark')), button('Вскрыть', '', () => submit('deep'))),
        h('div', { class: 'anatomy-pair' }, this.separate, this.top),
        h('div', { class: 'anatomy-pair' }, this.detail, button('Обзор', '', () => this.view(true))),
        h('div', { class: 'anatomy-pair' }, button('Клинок', '', () => this.view(false, true)), walk),
        this.info),
      h('div', { class: 'anatomy-zoom' }, button('−', '', () => this.zoom(1.3)), button('+', '', () => this.zoom(1 / 1.3))),
    );
    this.bindCamera();
    this.view(true);
  }

  private get fighter() {
    return (this.target.value as Subject) === 'hero' ? this.b.hero : this.b.enc.enemies[0];
  }
  private get part() { return this.zone.value as SegId; }

  private view(overview: boolean, blade = false) {
    this.end = null;
    this.overview = overview;
    this.blade = blade;
    this.resetCenter = true;
    const side = this.part.endsWith('L') ? 0.65 : this.part.endsWith('R') ? -0.65 : 0.18;
    this.yaw = this.fighter.motor.heading + (blade ? 1.32 : overview ? 0.77 : side);
    this.elevation = overview ? 0.22 : 0.12;
    this.distance = overview ? 3.65 : blade ? 2.78 : this.part === 'head' ? 0.64 : this.part === 'chest' ? 1.11 : 1.08;
    this.info.textContent = 'Поворот пальцем · Зум двумя';
  }

  private zoom(k: number) {
    this.distance = MathUtils.clamp(this.distance * k, 0.48, 9);
  }

  private bindCamera() {
    const gap = () => {
      const [a, b] = this.touches.values();
      return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
    };
    this.pad.onpointerdown = e => {
      if (this.touches.size >= 2) return;
      this.pad.setPointerCapture(e.pointerId);
      this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    };
    this.pad.onpointermove = e => {
      const p = this.touches.get(e.pointerId);
      if (!p) return;
      const prev = gap();
      if (this.touches.size === 1) {
        this.yaw -= (e.clientX - p.x) * 0.011;
        this.elevation = MathUtils.clamp(this.elevation + (e.clientY - p.y) * 0.009, -0.46, 1.5);
      }
      p.x = e.clientX;
      p.y = e.clientY;
      if (prev > 5 && gap() > 5) this.zoom(prev / gap());
    };
    this.pad.onpointerup = this.pad.onlostpointercapture = this.pad.onpointercancel = e => { this.touches.delete(e.pointerId); };
    this.pad.onwheel = e => { e.preventDefault(); this.zoom(Math.exp(e.deltaY * 0.001)); };
  }

  beforeTick() {
    for (const f of [this.b.hero, ...this.b.enc.enemies]) {
      const i = f.intent;
      i.active = this.walking && f === this.fighter;
      i.mag = i.active ? 0.48 : 0;
      if (i.active) i.dir.set(Math.sin(f.motor.heading), 0, Math.cos(f.motor.heading));
    }
  }

  frame(renderer: GameRenderer, dt: number) {
    const rig = renderer.rig;
    const f = this.fighter, cam = rig.camera;
    this.root.classList.toggle('bones', this.layer !== 0);
    const target = this.overview ? f.pelvisPos() : f.rag.seg[this.part].cache.pos;
    const item = this.blade && f.caps.weaponHand ? f.hands[f.caps.weaponHand] : null;
    const point = rig.focusPoint.copy(target);
    const seg = f.rag.seg[this.part];
    const parent = seg.def.parent;
    const head = this.part === 'head';
    const lid = head && renderer.fighterView(f.id)?.crown?.lid;
    this.top.style.display = head ? '' : 'none';
    this.separate.style.gridColumn = head ? '' : '1 / -1';
    this.separate.textContent = head ? 'Шея' : 'Отделить';
    this.detail.textContent = lid ? this.end === 'parent' ? 'Крышка' : 'Срез' : seg.cutHere ? this.end === 'parent' ? 'На части' : 'У тела' : 'Крупно';
    if (lid && this.end) {
      const top = this.end === 'self';
      if (top) point.copy(lid.position);
      if (this.resetCenter) {
        const d = new Vector3(0, top ? -1 : 1, 0).applyQuaternion(top ? lid.quaternion : seg.cache.rot);
        this.yaw = Math.atan2(d.x, d.z) + 0.24;
        this.elevation = MathUtils.clamp(Math.asin(MathUtils.clamp(d.y, -1, 1)) + 0.14, -1.32, 1.42);
      }
    } else if (this.end && parent) {
      const near = this.end === 'parent';
      const c = near ? f.rag.seg[parent].cache : seg.cache;
      const anchor = near ? seg.anchorParent : seg.anchorSelf;
      point.copy(anchor).applyQuaternion(c.rot).add(c.pos);
      if (this.resetCenter) {
        const d = /^(upperArm|foreArm|thigh|shin)/.test(near ? parent : this.part)
          ? new Vector3(0, near ? -1 : 1, 0) : anchor.clone().normalize();
        d.applyQuaternion(c.rot);
        this.yaw = Math.atan2(d.x, d.z) + 0.4;
        this.elevation = MathUtils.clamp(Math.asin(MathUtils.clamp(d.y, -1, 1)) + 0.2, -1.34, 1.28);
      }
    }
    if (item) point.copy(item.cache.pos).lerp(item.tip, 0.56);
    else if (this.blade) this.info.textContent = 'Клинок выпущен';
    if (this.overview) point.y = Math.max(0.64, point.y);
    this.center.lerp(point, this.resetCenter ? 1 : 1 - Math.exp(-dt * 14));
    this.resetCenter = false;
    const d = this.distance, y = this.elevation;
    cam.position.set(Math.sin(this.yaw) * Math.cos(y), Math.sin(y), Math.cos(this.yaw) * Math.cos(y)).multiplyScalar(d).add(this.center);
    if (!this.end) cam.position.y = Math.max(0.08, cam.position.y);
    cam.up.set(0, 1, 0);
    if (head && !this.end && !this.blade && !this.overview) {
      const up = new Vector3(0, 1, 0).applyQuaternion(seg.cache.rot);
      if (Math.abs(up.dot(cam.position.clone().sub(this.center).normalize())) < 0.9) cam.up.copy(up);
    }
    cam.lookAt(this.center);
    // Центрируем объект в свободной части экрана слева от панели.
    cam.translateX(d * Math.tan(cam.fov * Math.PI / 360) * cam.aspect * MathUtils.clamp(210 / window.innerWidth, 0.19, 0.37));
    cam.updateMatrixWorld();
    // В режиме осмотра рука, закрывшая срез при падении, не мешает рассмотреть его.
    for (const actor of this.b.sim.fighters) {
      const fv = renderer.fighterView(actor.id);
      if (!fv) continue;
      const inspect = actor === f && head && this.end && !this.overview;
      for (const [id, part] of fv.segs) {
        if (/^(upperArm|foreArm|hand)/.test(id)) part.group.visible = !inspect;
        if (id === 'chest') part.group.visible = !(inspect && (lid || this.end === 'self'));
      }
    }
  }
}
