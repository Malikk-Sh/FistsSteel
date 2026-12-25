import { Quaternion, Vector3 } from 'three';
import { DT } from './constants';
import { ArenaGeom, PhysicsWorld } from './physics';
import { Fighter, SimContext } from './fighter/Fighter';
import { clearOneShots, type AttackDir } from './fighter/Intent';
import { FighterSpec } from './fighter/profiles';
import { Item } from './items/Item';
import { ITEM_PROFILES, ItemKind } from './items/profiles';
import { ARM_CHAIN, LimbSide, SegId } from './body/skeleton';
import { Combat, type CutKind } from './combat/Combat';
import { Rng } from './math';
import { PICKUP_HOLD, reachableItem } from './ai/AIBrain';

/**
 * События симуляции. Каждый яркий эффект (звук, искры, остановка, вибрация) следует за
 * подтверждённым событием с участниками, точкой, направлением, типом контакта и интенсивностью.
 */
export type SimEvent =
  | {
    type: 'clash'; pos: Vector3; dir: Vector3; intensity: number; parry: boolean; attacker: number; defender: number;
    material: 'metal' | 'shield' | 'wood'; kind: 'parry' | 'clash' | 'block'; heavy: boolean;
  }
  | {
    type: 'hit'; pos: Vector3; dir: Vector3; fighter: number; seg: SegId; intensity: number; dmg: 'cut' | 'blunt'; armored: boolean;
    by: number; source: 'weapon' | 'fist' | 'kick'; heavy: boolean; material: 'cloth' | 'armor';
    /** Общий ключ подтверждённого взмаха для всех затронутых им зон. */
    attackKey?: string;
    /** Результат контакта кромки: поверхностный след, глубокий проруб или отделение (для дробящих — нет). */
    cut?: CutKind;
    /** Акцент попадания мечом в корпус, 0..1. Только подтверждённая активная дуга. */
    torsoImpact?: number;
    /** Наружная нормаль поверхности в точке встречи и ход кромки относительно неё (мир). */
    normal: Vector3;
    pass: Vector3;
    /** Время встречи внутри шага. */
    at: number;
    /** След в системе звена: точка на оси, наружная нормаль, направление разреза и длина. */
    mark?: { lp: Vector3; ln: Vector3; lt: Vector3; len: number; depth: number };
  }
  /** Отделение: по стыку звена seg или (mid) по сечению внутри него — тогда seg остаётся культёй. */
  | { type: 'sever'; pos: Vector3; dir: Vector3; fighter: number; seg: SegId; segs: SegId[]; by: number; intensity: number; mid?: boolean; plane?: Vector3; crown?: { normal: Vector3; height: number } }
  | { type: 'disarm'; fighter: number; item: number; pos: Vector3; dir: Vector3; by: number }
  | { type: 'disable'; fighter: number; seg: SegId }
  | { type: 'armorBreak'; fighter: number; seg: SegId; pos: Vector3 }
  | { type: 'status'; fighter: number; status: string; reason: string }
  | { type: 'step'; fighter: number; pos: Vector3; side: LimbSide; speed: number; intensity: number; surface: import('./physics').Surface; yaw: number }
  | { type: 'hop'; fighter: number }
  /** Свист: подтверждённая дуга прошла максимум скорости. */
  | { type: 'swing'; fighter: number; item: number; heavy: boolean; pos: Vector3; speed: number }
  /** Начало активной дуги (для HUD и стенда). */
  | { type: 'arc'; fighter: number; item: number; dir: AttackDir }
  | { type: 'pickup'; fighter: number; item: number }
  /** Выпавший предмет впервые значимо ударился о пол. */
  | { type: 'itemFloor'; item: number; kind: ItemKind; pos: Vector3; intensity: number }
  | { type: 'fall'; fighter: number; pos: Vector3 };

export type BenchAction =
  | { kind: 'disarm'; hand: LimbSide }
  | { kind: 'mark' | 'deep' | 'sever' | 'crown' | 'partial'; seg: SegId; anatomy?: boolean };

export interface SimOptions {
  arena: ArenaGeom;
  seed?: number;
  friendlyFire?: boolean;
}

/**
 * Игровой мир: физика, бойцы, предметы и единые игровые часы.
 * Порядок тика (раздел 08): ввод и позы → цели приводов → шаг физики → контакты →
 * упорядочивание по времени → последствия → изменение связей → пересчёт функций → исход → события.
 */
export class Simulation implements SimContext {
  readonly pw: PhysicsWorld;
  readonly arena: ArenaGeom;
  readonly fighters: Fighter[] = [];
  readonly items: Item[] = [];
  arenaLoot = false;

  removeLooseItem(item: Item): void {
    const i = this.items.indexOf(item);
    if (i<0 || item.held || this.fighters.some(f=>f.arms.reachItem===item)) return;
    this.items.splice(i,1);
    item.dispose();
  }
  readonly combat: Combat;
  readonly rng: Rng;
  readonly friendlyFire: boolean;
  time = 0;
  partialCuts = false;
  phase: 'Combat' | 'PostCombat' = 'Combat';

  finishCombat(): void {
    this.phase = 'PostCombat';
    this.benchQueue.length = 0;
    for (const f of this.fighters) f.endCombat();
  }
  tickCount = 0;
  events: SimEvent[] = [];
  private readonly benchQueue: { fighter: Fighter; action: BenchAction }[] = [];

  /** Кнопки поступают между кадрами. Выполняем команды в следующем тике
   * после очистки событий, в том числе при пошаговом воспроизведении. */
  queueBench(fighter: Fighter, action: BenchAction): void {
    if (!this.disposed && this.phase === 'Combat' && this.fighters.includes(fighter)) this.benchQueue.push({ fighter, action });
  }
  /** Обработчики, вызываемые после каждого тика (например, логика встречи). */
  private nextFighterId = 1;
  private freeSlots: number[] = [0, 1, 2, 3, 4];
  private disposed = false;

  constructor(opts: SimOptions) {
    this.arena = opts.arena;
    this.pw = new PhysicsWorld(opts.arena);
    this.rng = new Rng(opts.seed ?? 1);
    this.friendlyFire = opts.friendlyFire ?? false;
    this.combat = new Combat(this);
  }

  addFighter(spec: FighterSpec, pos: Vector3, yaw: number, team: number, isHero = false): Fighter {
    const slot = this.freeSlots.shift();
    if (slot === undefined) throw new Error('нет свободных слотов для бойца');
    const f = new Fighter(this, this.pw, this.nextFighterId++, team, slot, spec, pos, yaw, isHero);
    this.fighters.push(f);
    // штатная экипировка
    for (const side of ['L', 'R'] as LimbSide[]) {
      const kind = side === 'L' ? spec.equipment.left : spec.equipment.right;
      if (kind) {
        const hand = f.rag.seg[ARM_CHAIN[side][2]].cache;
        const it = this.spawnItem(kind, hand.pos.clone(), hand.rot.clone().multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2)));
        f.equip(it, side, true);
      }
    }
    f.rag.readAll();
    f.refreshCaps(this.time);
    f.arms.alignHeldItems();
    return f;
  }

  removeFighter(f: Fighter): void {
    const i = this.fighters.indexOf(f);
    if (i < 0) return;
    for (const s of ['L', 'R'] as LimbSide[]) if (f.hands[s]) f.releaseItem(s, this.time);
    this.fighters.splice(i, 1);
    for (const other of this.fighters) {
      if (other.focus===f) other.focus=null;
      if (other.softAimTarget===f) other.softAimTarget=null;
    }
    f.dispose();
    this.freeSlots.push(f.slot);
    this.freeSlots.sort();
  }

  spawnItem(kind: ItemKind, pos: Vector3, rot: Quaternion): Item {
    const it = new Item(this.pw, ITEM_PROFILES[kind], pos, rot);
    this.items.push(it);
    return it;
  }

  fighterById(id: number): Fighter | undefined {
    return this.fighters.find((f) => f.id === id);
  }

  // --- SimContext ---
  emitStep(f: Fighter, side: LimbSide, pos: Vector3, intensity: number, speed: number, yaw: number): void {
    this.events.push({ type: 'step', fighter: f.id, pos: pos.clone(), side, speed, intensity, yaw, surface: this.arena.surface ?? 'sand' });
  }
  emitHop(f: Fighter): void {
    this.events.push({ type: 'hop', fighter: f.id });
  }
  newArc(f: Fighter): void {
    this.combat.newWeaponArc(f);
    const h = f.caps.weaponHand;
    const it = h ? f.hands[h] : null;
    if (it) this.events.push({ type: 'arc', fighter: f.id, item: it.id, dir: f.arms.attackDir });
  }
  newFistArc(f: Fighter, hand: LimbSide): void {
    this.combat.newLimbArc(f, 'fist', hand);
  }
  newKickArc(f: Fighter, leg: LimbSide): void {
    this.combat.newLimbArc(f, 'kick', leg);
  }
  completePickup(f: Fighter, item: Item, hand: LimbSide): void {
    if (item.held || f.hands[hand] || !f.armOk(hand)) return;
    f.equip(item, hand, false);
    f.refreshCaps(this.time);
    if (f.caps.weaponHand === hand) f.arms.onWeaponTaken();
    this.events.push({ type: 'pickup', fighter: f.id, item: item.id });
  }

  /** Ближайший противник для фокуса и мягкого наведения. */
  private updateFocus(): void {
    for (const f of this.fighters) {
      let best: Fighter | null = null;
      let bestD = Infinity;
      let aim: Fighter | null = null;
      let aimD = Infinity;
      const p = f.pelvisPos();
      const hy = f.motor.heading;
      for (const o of this.fighters) {
        if (o === f || o.team === f.team || o.status !== 'active') continue;
        const d = f.distTo(o);
        if (d < bestD) {
          bestD = d;
          best = o;
        }
        // мягкое наведение: сектор 75°, дистанция 2.3 H
        const op = o.pelvisPos();
        const ang = Math.atan2(op.x - p.x, op.z - p.z) - hy;
        const a = Math.abs(Math.atan2(Math.sin(ang), Math.cos(ang)));
        if (a < (75 * Math.PI) / 360 && d < 2.3 * 1.8) {
          // переключение цели требует преимущества 20%
          const cur = f.softAimTarget === o;
          const dd = cur ? d * 0.8 : d;
          if (dd < aimD) {
            aimD = dd;
            aim = o;
          }
        }
      }
      f.focus = best;
      f.softAimTarget = aim;
      if (best) {
        const hp = best.rag.seg.head.cache.pos;
        f.motor.lookAt = (f.motor.lookAt ?? new Vector3()).copy(hp);
      } else f.motor.lookAt = null;
    }
  }

  /** Один фиксированный тик 60 Гц. Ввод (intent) должен быть выставлен заранее. */
  tick(): void {
    if (this.disposed) return;
    this.events.length = 0;
    const dt = DT;
    // 1. Позы.
    for (const f of this.fighters) f.rag.readAll();
    for (const it of this.items) it.cache.read();
    for (const { fighter, action } of this.benchQueue) {
      if (!this.fighters.includes(fighter)) continue;
      if (action.kind === 'disarm') this.combat.forceDisarm(fighter, action.hand);
      else {
        const actor = action.anatomy ? this.fighters.find(f => f.team !== fighter.team && f.status === 'active') : undefined;
        if (action.kind === 'crown') {
          if (action.seg === 'head') this.combat.benchCrown(fighter, actor?.id);
        } else if (action.kind === 'sever') this.combat.forceSever(fighter, action.seg, actor?.id);
        else if (action.kind === 'partial') {
          if (action.anatomy && this.partialCuts) this.combat.benchCut(fighter, action.seg, 'deep', actor, true);
        } else this.combat.benchCut(fighter, action.seg, action.kind, actor);
      }
    }
    this.benchQueue.length = 0;
    if (this.phase === 'Combat') this.updateFocus();
    // Подбор и бросок по намерению.
    for (const f of this.fighters) {
      if (f.combatOver || f.status !== 'active') continue;
      if (f.intent.pickup && !f.arms.reachItem) {
        // команда «Взять» принимается, пока кнопка видна (до PICKUP_HOLD): тянущийся боец делает шаг к предмету
        const r = reachableItem(this, f, PICKUP_HOLD);
        if (r) f.arms.startPickup(r.item, r.hand);
      }
      if (f.intent.drop) {
        const hnd = f.caps.weaponHand ?? f.caps.shieldHand;
        if (hnd) {
          f.releaseItem(hnd, this.time);
          f.refreshCaps(this.time);
        }
      }
    }
    // 2. Цели приводов.
    for (const f of this.fighters) f.prePhysics(dt, this.time);
    // 3. Шаг физики.
    for (const f of this.fighters) f.rag.markStep();
    for (const it of this.items) {
      it.checkFollowThrough(this.time);
      it.cache.markStep();
      it.prevTip.copy(it.tip);
    }
    this.pw.step();
    for (const f of this.fighters) {
      f.rag.readAll();
      f.motor.confirmSteps(dt);
    }
    for (const it of this.items) {
      it.cache.read();
      it.updateTip();
    }
    this.time += dt;
    this.tickCount++;
    // 4–9. Контакты, последствия, пересчёт функций.
    if (this.phase === 'Combat') this.combat.process(dt, this.time);
    // Сброс одноразовых команд: каждая потребляется ровно в одном тике.
    for (const f of this.fighters) clearOneShots(f.intent);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.benchQueue.length = 0;
    this.pw.dispose();
  }
}
