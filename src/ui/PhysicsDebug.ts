import { Quaternion, Vector3 } from 'three';
import type { Battle } from '../app/Battle';
import { JOINTS, JointAngles, coneRadius } from '../sim/body/JointLimits';
import { SEG_IDS, SEG_NAMES_RU, type SegId } from '../sim/body/skeleton';
import { button, h } from './dom';

const phases = { support:'опора', transfer:'перенос веса', heel:'отрыв пятки', toe:'толчок', swing:'перенос ноги',
  approach:'снижение', touch:'касание', load:'нагрузка' };
const gaits = { idle:'Стойка', slow:'Медленно', walk:'Шаг', fast:'Быстро', run:'Бег', back:'Назад', side:'Боком',
  diagonal:'Диагональ', turn:'Поворот', catch:'Подшаг', brake:'Торможение' };
const poses = { back:'спина', belly:'живот', left:'левый бок', right:'правый бок', knees:'колени', wall:'бортик' };
const stages = { brace:'упор', tuck:'группировка', roll:'перекат', seek:'поиск опоры', push:'толчок рукой',
  knee:'колено', load:'перенос веса', rise:'подъём', settle:'стойка' };
const DEG = 180 / Math.PI;
const physical = '#33ecff', visual = '#ffe078', red = '#ff364c', green = '#77ffae';
const axes = [new Vector3(1,0,0), new Vector3(0,1,0), new Vector3(0,0,1)];
const probe = new JointAngles(), rendered = new JointAngles();
const point = new Vector3(), pivot = new Vector3(), next = new Vector3(), prev = new Vector3();
const axis = new Vector3(), com = new Vector3(), q = new Quaternion();

/** Inspector owns only a 2D overlay. Sampling never changes inputs, wake flags or the simulation clock. */
export class PhysicsDebug {
  readonly canvas = h('canvas', { 'aria-label': 'Физический и визуальный скелеты' });
  private readonly ctx = this.canvas.getContext('2d')!;
  private readonly data = h('pre');
  private readonly who = h('select', { 'aria-label': 'Боец для физики' });
  private readonly joint = h('select', { 'aria-label': 'Сустав' });
  readonly root = h('div', { class: 'physics-debug' }, this.canvas,
    h('div', { class: 'physics-readout' }, this.who, this.joint,
      button('×', '', () => this.close()), this.data,
      h('div', {class:'physics-key'}, h('span', {}, 'Физика'), h('span', {}, 'Модель'), h('span', {}, 'Выход'))));
  private width = 0;
  private height = 0;

  constructor(private readonly battle: Battle, private readonly close: () => void) {
    for (const id of SEG_IDS) if (id !== 'pelvis') this.joint.append(h('option', { value: id }, SEG_NAMES_RU[id]));
    this.joint.value = battle.movement ? 'footL' : 'head';
    this.root.classList.toggle('motion-debug', !!battle.movement);
    this.root.addEventListener('pointerdown', e => e.stopPropagation());
  }

  private project(p: Vector3) {
    point.copy(p).project(this.battle.renderer.rig.camera);
    point.x = (1 + point.x) * this.width / 2;
    point.y = (1 - point.y) * this.height / 2;
    return point;
  }

  private dot(p: Vector3, color: string, radius: number) {
    const c = this.ctx, v = this.project(p);
    c.beginPath(); c.arc(v.x, v.y, radius, 0, 2 * Math.PI);
    c.fillStyle = color; c.fill();
  }

  private line(a: Vector3, b: Vector3, color: string, width = 1.5) {
    const c = this.ctx;
    this.project(a);
    c.beginPath(); c.moveTo(point.x, point.y);
    this.project(b);
    c.lineTo(point.x, point.y);
    c.lineWidth = width; c.strokeStyle = color; c.stroke();
  }

  draw() {
    const b = this.battle;
    this.root.hidden = b.moment.playing;
    if (this.root.hidden) return;
    this.canvas.style.visibility = b.movement?.overlay === false ? 'hidden' : 'visible';
    const c = this.ctx, fighters = b.sim.fighters;
    if (this.who.options.length !== fighters.length) {
      this.who.replaceChildren();
      fighters.forEach((f,i) => this.who.append(h('option', {value:i}, f.isHero ? 'Герой' : 'ИИ ' + i)));
    }
    const f = fighters[this.who.selectedIndex] ?? b.hero;
    const view = b.renderer.fighterView(f.id);
    this.width = this.canvas.clientWidth;
    this.height = this.canvas.clientHeight;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(this.width * ratio), hgt = Math.round(this.height * ratio);
    if (w !== this.canvas.width || hgt !== this.canvas.height) {
      this.canvas.width = w; this.canvas.height = hgt;
      c.setTransform(ratio,0,0,ratio,0,0);
    }
    c.clearRect(0,0,this.width,this.height);
    if (!view) return;
    let mass = 0, sleeping = 0, violations = 0;
    com.setScalar(0);
    let status = 'Стык разорван';
    const chosen = this.joint.value as Exclude<SegId, 'pelvis'>;
    const selected = f.rag.seg[chosen].cache;
    for (const id of SEG_IDS) {
      const s = f.rag.seg[id], body = s.cache;
      if (s.attached) { com.addScaledVector(body.com, body.mass); mass += body.mass; }
      if (body.body.isSleeping()) sleeping++;
      if (id === 'pelvis' || !s.joint || !s.def.parent) continue;
      const parent = s.pieceParent ?? f.rag.seg[s.def.parent].cache;
      const p = JOINTS[id];
      probe.measure(p, parent.rot, body.rot);
      const over = probe.excess > 1e-4;
      if (over) violations++;
      const color = over ? red : physical;
      f.rag.jointWorld(id, pivot);
      const model = view.segs.get(id)!.group;
      next.copy(s.anchorSelf).applyQuaternion(model.quaternion).add(model.position);
      const base = s.pieceParent ? parent.com : view.segs.get(s.def.parent)!.group.position;
      this.line(base, next, visual, 3.5);
      this.line(model.position, next, visual, 3.5);
      this.line(parent.com, pivot, color);
      this.line(pivot, body.com, color, 2);
      this.dot(pivot, color, over ? 4 : 2);
      if (id !== chosen) continue;
      const parentQ = s.pieceParent ? parent.rot : view.segs.get(s.def.parent)!.group.quaternion;
      rendered.measure(p, parentQ, model.quaternion);
      const deg = (angle: number) => Math.round(angle * DEG) + '°';
      status = (p.axis === 'X' ? 'Шарнир X' : 'Наклон ' + deg(probe.swing) + ' / ' + deg(probe.radius))
        + '\n' + p.axis + ' ' + deg(probe.twist) + ' [' + deg(p.twist[0]) + '…' + deg(p.twist[1]) + ']'
        + '\nВыход физ. ' + deg(probe.excess) + ' · вид. ' + deg(rendered.excess) + ' · ' + (body.body.isSleeping() ? 'сон' : 'активен');
      const orientation = parent.rot;
      axes.forEach((v,i) => this.line(pivot, next.copy(v).applyQuaternion(orientation).multiplyScalar(0.23).add(pivot),
        ['#ff8366',green,'#708fff'][i], 2.5));
      for (let i=0; i<=48; i++) {
        const u = i/48;
        if (p.axis === 'Y') {
          axis.set(Math.cos(2*Math.PI*u), 0, Math.sin(2*Math.PI*u));
          q.setFromAxisAngle(axis, coneRadius(p,axis.x,axis.z));
          next.set(0, s.anchorSelf.y > 0 ? -0.24 : 0.24, 0).applyQuaternion(q).applyQuaternion(orientation).add(pivot);
          if (i) this.line(prev,next,over ? red : green);
          if (i%12 === 0) this.line(pivot,next,green,0.8);
          prev.copy(next);
        }
      }
      for (let i=0; i<=32; i++) {
        const a = p.twist[0] + (p.twist[1] - p.twist[0]) * i/32;
        q.setFromAxisAngle(axes[p.axis === 'X' ? 0 : 1], a);
        next.set(0,0,0.17).applyQuaternion(q).applyQuaternion(orientation).add(pivot);
        if (i) this.line(prev,next,visual,2);
        prev.copy(next);
      }
    }
    const m = f.motor;
    const left = m.footContact('L'), right = m.footContact('R');
    const contacts: Vector3[] = [];
    if (b.movement) {
      this.line(m.balance.projected,m.balance.capture,'#e74396',2);
      this.dot(m.balance.capture,'#e74396',5);
      for (const side of ['L','R'] as const) {
        const ft = m.feet[side];
        if (!ft.swing) continue;
        ft.path(0,m.heading,prev);
        for (let j=1; j<=18; j++) {
          ft.path(j/18,m.heading,next);
          this.line(prev,next,'#0e5887',2);
          prev.copy(next);
        }
        this.dot(ft.to,'#0e5887',4);
        this.dot(ft.target,'#ffe078',3);
      }
    }
    for (const side of ['L','R'] as const) {
      if (!(side === 'L' ? left : right)) continue;
      const foot = f.rag.seg[side === 'L' ? 'footL' : 'footR'].cache;
      const ft = m.feet[side];
      const spot = pivot.copy(ft.grounded ? ft.contactPoint : foot.com).setY(0);
      this.dot(spot,green,4);
      if (m.idle.active) this.dot(side === 'L' ? m.idle.left : m.idle.right,visual,2);
      for (const sign of [-1,1]) {
        const v = this.project(next.set(0,0,0.085*sign).applyQuaternion(foot.rot).add(spot).setY(0));
        contacts.push(v.clone());
      }
    }
    if (contacts.length) {
      const center = contacts.reduce((s,v)=>s.add(v), new Vector3()).multiplyScalar(1/contacts.length);
      contacts.sort((a,b)=>Math.atan2(a.y-center.y,a.x-center.x)-Math.atan2(b.y-center.y,b.x-center.x));
      c.beginPath(); contacts.forEach(v=>c.lineTo(v.x,v.y)); c.closePath();
      c.lineJoin = 'round'; c.lineCap = 'round'; c.lineWidth = 9;
      c.fillStyle = c.strokeStyle = '#42f49855'; c.fill(); c.stroke();
    }
    if (b.movement) com.copy(m.balance.com);
    else com.multiplyScalar(1 / Math.max(mass,0.001));
    this.line(com,next.copy(com).setY(0),'white');
    this.dot(com,'white',4);
    this.line(selected.com,next.copy(selected.com).addScaledVector(selected.lin,0.12),'#d0a4ff',2);
    if (b.movement) {
      const slip = Math.max(left && !m.feet.L.swing ? m.feet.L.slip : 0, right && !m.feet.R.swing ? m.feet.R.slip : 0);
      const support = left && right ? 'обе' : left ? 'левая' : right ? 'правая' : 'нет';
      this.data.textContent = [
        (m.mode === 'stand' ? gaits[m.gait] : poses[m.recovery.pose] + ' · ' + stages[m.recovery.stage]) + '  ' + b.sim.time.toFixed(2) + ' с',
        m.balance.state, 'Опора  ' + support,
        'Л  ' + phases[m.feet.L.phase] + (left ? ' ●' : ''),
        'П  ' + phases[m.feet.R.phase] + (right ? ' ●' : ''),
        'Таз  ' + Math.hypot(m.pelvis.lin.x,m.pelvis.lin.z).toFixed(2) + ' м/с',
        'Сдвиг  ' + (slip*1000).toFixed(1) + ' мм/тик',
        '● ЦМ   ● прогноз   ∩ шаг', '',status,
      ].join('\n');
      return;
    }
    this.data.textContent = [
      m.mode + ' · ' + b.sim.phase,
      'IdleStance ' + (m.idle.active ? 'да' : 'нет') + ' · ' + (left ? 'Л' : '–') + (right ? 'П' : '–'),
      'Сон ' + sleeping + '/' + SEG_IDS.length + ' · выходов ' + violations,
      status,
      'v ' + selected.lin.length().toFixed(2) + ' м/с',
      'ω ' + selected.ang.length().toFixed(2) + ' рад/с',
      '● ЦМ   • опора   → v',
    ].join('\n');
  }
}
