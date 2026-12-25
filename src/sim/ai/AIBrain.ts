import { Vector3 } from 'three';
import type { Simulation } from '../Simulation';
import type { Fighter } from '../fighter/Fighter';
import type { Item } from '../items/Item';
import type { AttackDir } from '../fighter/Intent';
import { ARM_CHAIN, LEG_CHAIN, LimbSide } from '../body/skeleton';
import { Rng, clamp, wrapAngle, yawOf } from '../math';

type AIState = 'approach' | 'hold' | 'windup' | 'attack' | 'open' | 'retreat' | 'pickup' | 'wait';

const REACTION: Record<number, number> = { 0: 0.36, 1: 0.28, 2: 0.22 };
const PARRY_CHANCE: Record<number, number> = { 0: 0.2, 1: 0.4, 2: 0.6 };

/**
 * ИИ ведёт бойца теми же командами, что и игрок: непрерывное движение джойстика,
 * явные одноразовые команды атаки и отбива. Перед атакой видна подготовка
 * (палец «в зоне атаки»: кисть и плечо уходят в замах), после промаха — открытость.
 * Решения 8–12 раз в секунду; реакция — на видимую позу и движение оружия соперника.
 */
export class AIBrain {
  readonly f: Fighter;
  readonly sim: Simulation;
  readonly rng: Rng;
  state: AIState = 'wait';
  stateT = 0;
  private nextThink = 0;
  private moveDir = new Vector3(0, 0, 1);
  private moveMag = 0;
  private pressed = false;
  private armed = false;
  private attackEnd = 0;
  private windupEnd = 0;
  private plannedDir: AttackDir = 'center';
  /** Добивание лежащего: следующий удар — рубящий до пола. */
  private groundChop = false;
  private pickupItem: Item | null = null;
  private pickupBestDist = Infinity;
  private pickupProgressAt = 0;
  private unreachable = new Set<number>();
  private strafeSign = 1;
  /** Отбив, запланированный на момент ожидаемой встречи клинков. */
  private parryAt = -1;
  /** Атака соперника, на которую уже принято решение (номер его замаха). */
  private judgedSwing = -1;
  private guardAgainAt = -1;
  private previousHit = { key: '', time: -10, height: 0 };
  private evadeAt = -1;
  private evadeCooldown = -1;
  private counterUntil = -1;
  private pendingAttack: AttackDir | null = null;
  /** Разрешение атаковать от координатора группы. */
  allowAttack = true;
  /** Начальная задержка (стойка до первого осмысленного движения). */
  startDelay = 0.6;
  attacksDone = 0;
  parriesTried = 0;
  sidesteps = 0;

  constructor(f: Fighter, sim: Simulation, seed: number) {
    this.f = f;
    this.sim = sim;
    this.rng = new Rng(seed);
    this.strafeSign = this.rng.chance(0.5) ? 1 : -1;
    // героем управляет ИИ (автоплей, стенды): шаблонные удары из общей стойки, под которую они рассчитаны
    if (f.isHero && !f.arms.templateStance) {
      f.arms.templateStance = true;
      f.arms.alignHeldItems();
    }
  }

  private setState(s: AIState): void {
    this.state = s;
    this.stateT = 0;
  }

  private style(): 'fists' | 'sword' | 'shield' | 'heavy' | 'veteran' {
    const st = this.f.info.aiStyle;
    if (st === 'none') return this.f.caps.weaponHand ? 'sword' : 'fists';
    return st;
  }

  /** Пауза в стойке перед замахом. */
  private holdTime(): number {
    const base = this.f.spec.prep ?? 1;
    const style = this.style();
    const k = style === 'heavy' ? 1.4 : style === 'fists' ? 0.55 : 1;
    return (0.45 + this.rng.next() * 0.35) * base * k;
  }

  /** Видимая подготовка (перенос веса, плечо назад) перед командой атаки. */
  private telegraphTime(): number {
    const base = this.f.spec.prep ?? 1;
    const style = this.style();
    const t = style === 'heavy' ? 0.55 : style === 'fists' ? 0.22 : style === 'veteran' ? 0.28 : 0.4;
    return t * Math.max(0.8, Math.min(base, 1.8));
  }

  /** Дистанция таз–таз, с которой атака достаёт корпус соперника. */
  private strikeRange(): number {
    const p = this.f.weaponProfile();
    if (p) return p.reach * 0.62 + 0.92;
    if (this.f.caps.kick === 'low') return 0.85;
    if (this.f.caps.kick !== 'none') return 1.05;
    return 0.95;
  }

  /** Вызывается каждый тик до физики. */
  update(dt: number, t: number): void {
    const f = this.f;
    const it = f.intent;
    this.stateT += dt;
    if (f.status !== 'active') {
      it.active = false;
      it.mag = 0;
      it.armed = false;
      return;
    }
    // Результаты завершившегося шага доступны до очередного sim.tick().
    if (f.spec.resilience > 0 && !f.isHero) this.noticeRhythm(t);
    if (t >= this.nextThink) {
      this.think(t);
      this.nextThink = t + 0.08 + this.rng.next() * 0.04;
    }
    // отбив в рассчитанный момент
    if (this.parryAt > 0 && t >= this.parryAt) {
      this.parryAt = -1;
      it.parry = true;
      this.parriesTried++;
    }
    // команда атаки после видимой подготовки
    if (this.state === 'windup' && t >= this.windupEnd && this.pendingAttack) {
      it.attack = this.pendingAttack;
      this.pendingAttack = null;
      this.armed = false;
      this.setState('attack');
      const prof = f.weaponProfile();
      this.attackEnd = t + (prof ? prof.prepTime + (this.plannedDir === 'left' || this.plannedDir === 'right' ? prof.sideTime : prof.strikeTime) + 0.05 : 0.45);
    }
    it.active = this.pressed;
    it.mag = this.pressed ? this.moveMag : 0;
    it.dir.copy(this.moveDir);
    it.armed = this.armed;
  }

  private target(): Fighter | null {
    return this.f.focus;
  }

  private press(dir: Vector3, mag: number): void {
    this.pressed = mag > 0;
    this.moveMag = clamp(mag, 0, 1);
    if (dir.lengthSq() > 1e-6) this.moveDir.copy(dir).setY(0).normalize();
  }

  private release(): void {
    this.pressed = false;
    this.moveMag = 0;
  }

  /** Выбор направления атаки по стилю и экипировке соперника. */
  private chooseDir(tgt: Fighter): AttackDir {
    const f = this.f;
    const style = this.style();
    if (f.spec.prep && f.spec.prep >= 2) return 'center'; // учебный мечник: один и тот же читаемый замах
    const r = this.rng.next();
    if (!f.caps.weaponHand) return r < 0.5 ? 'center' : r < 0.75 ? 'high' : 'low';
    // без очков здоровья бой решают оставшиеся конечности: клинок идёт поперёк того, что ещё держит атаку
    const aimed = this.limbTarget(tgt, r);
    if (aimed) return aimed;
    // щит соперника закрывает его сторону: удар с другой стороны
    const sh = tgt.caps.shieldHand;
    if (sh && this.rng.chance(0.6)) return sh === 'L' ? 'left' : 'right';
    switch (style) {
      case 'veteran':
        return r < 0.35 ? 'center' : r < 0.55 ? 'high' : r < 0.7 ? 'low' : r < 0.85 ? 'left' : 'right';
      case 'heavy':
        return r < 0.6 ? 'center' : r < 0.85 ? 'high' : 'right';
      default:
        return r < 0.65 ? 'center' : r < 0.82 ? 'high' : 'right';
    }
  }

  /** Оставшаяся конечность лежащего соперника: середина её среднего звена и горизонтальная ось. */
  private groundAim(tgt: Fighter): { pos: Vector3; axis: Vector3 } | null {
    const m = tgt.motor.mode;
    if (m !== 'crawl' && m !== 'fallen' && m !== 'down') return null;
    const order: ['arm' | 'leg', LimbSide][] = [];
    if (tgt.caps.weaponHand) order.push(['arm', tgt.caps.weaponHand]);
    order.push(['arm', 'L'], ['arm', 'R'], ['leg', 'L'], ['leg', 'R']);
    for (const [k, sd] of order) {
      if (!tgt.limbAttached(k, sd)) continue;
      const seg = tgt.rag.seg[(k === 'arm' ? ARM_CHAIN : LEG_CHAIN)[sd][1]];
      const axis = new Vector3().subVectors(seg.def.hitB, seg.def.hitA).applyQuaternion(seg.cache.rot).setY(0);
      if (axis.lengthSq() < 1e-6) axis.set(1, 0, 0);
      return { pos: seg.cache.pos.clone().setY(0), axis: axis.normalize() };
    }
    return null;
  }

  /**
   * Добивание лежащего: точка сбоку от оставшейся конечности (перпендикулярно её оси) на дистанции
   * рубящего до пола; на месте — рубящий удар. true — поведение взяло управление на этот тик.
   */
  private finishLow(t: number, tgt: Fighter, p: Vector3): boolean {
    const ga = this.groundAim(tgt);
    if (!ga) {
      this.groundChop = false;
      this.f.arms.aimPoint = null;
      return false;
    }
    const n = new Vector3(-ga.axis.z, 0, ga.axis.x);
    if (n.dot(new Vector3(p.x - ga.pos.x, 0, p.z - ga.pos.z)) < 0) n.negate();
    // рубящий до пола кладёт внешнюю часть клинка на пол примерно на этом удалении от таза
    const reach = this.f.weaponProfile()?.reach ?? 1;
    const spot = ga.pos.clone().addScaledVector(n, 0.55 + reach * 1.0);
    this.f.arms.aimPoint = ga.pos;
    const R = this.sim.arena.radius - 0.6;
    const sr = Math.hypot(spot.x, spot.z);
    if (sr > R) spot.multiplyScalar(R / sr);
    const dx = spot.x - p.x, dz = spot.z - p.z;
    const d = Math.hypot(dx, dz);
    // рубить можно, когда конечность в полосе досягаемости рубящего и лежит заметно поперёк линии удара
    const toAim = new Vector3(ga.pos.x - p.x, 0, ga.pos.z - p.z);
    const dAim = toAim.length();
    const crossing = dAim > 1e-3 ? Math.abs(toAim.multiplyScalar(1 / dAim).dot(ga.axis)) < 0.65 : false;
    const inBand = Math.abs(dAim - (0.55 + reach)) < 0.4 && crossing;
    if (!inBand && d > 0.3) {
      this.press(new Vector3(dx, 0, dz), d > 1 ? 0.75 : 0.45);
      if (this.state !== 'approach') this.setState('approach');
      return true;
    }
    this.release();
    if (this.state !== 'hold') this.setState('hold');
    if (this.allowAttack && t >= this.attackEnd && this.stateT > 0.2) {
      this.groundChop = true;
      this.startWindup(t, tgt, 0.6);
    }
    return true;
  }

  /**
   * Выбор дуги по оставшимся у соперника конечностям: ползущего и лежащего — рубящим сверху или низом,
   * безрукого — низом поперёк ног, однорукого — со стороны оставшейся руки. null — обычный выбор по стилю.
   * Сторона удара — сторона атакующего: правый боковой приходит в левую руку стоящего напротив соперника.
   */
  private limbTarget(tgt: Fighter, r: number): AttackDir | null {
    const low = tgt.motor.mode === 'crawl' || tgt.motor.mode === 'fallen' || tgt.motor.mode === 'down';
    if (low) return this.groundChop || r < 0.7 ? 'center' : 'low';
    const armL = tgt.limbAttached('arm', 'L'), armR = tgt.limbAttached('arm', 'R');
    const legs = (tgt.limbAttached('leg', 'L') ? 1 : 0) + (tgt.limbAttached('leg', 'R') ? 1 : 0);
    if (!armL && !armR && legs > 0) return r < 0.75 ? 'low' : 'center';
    // щит закрывает корпус, кулачник прячет руки у лица: ноги открыты — низом поперёк
    if (legs > 0 && (tgt.caps.shieldHand || !tgt.caps.weaponHand) && r < 0.55) return 'low';
    if (armL !== armR && r < 0.6) return armR ? 'left' : 'right';
    // вблизи центральный удар приходит в корпус: боковой ловит руки поперёк
    if (this.f.distTo(tgt) < 1.35 && (armL || armR) && r < 0.7) return r < 0.35 ? 'left' : 'right';
    if (r < 0.15 && legs > 0) return 'low';
    return null;
  }

  private startWindup(t: number, tgt: Fighter, telegraphK = 1): void {
    this.plannedDir = this.chooseDir(tgt);
    this.pendingAttack = this.plannedDir;
    this.windupEnd = t + this.telegraphTime() * telegraphK;
    this.armed = true;
    this.release();
    this.setState('windup');
  }

  /** Два разных чистых удара на схожей высоте открывают шанс сменить угол.
   * Реагируем с задержкой, только по уже случившимся контактам. */
  private noticeRhythm(t: number): void {
    const f = this.f, foe = f.focus;
    if (!foe?.arms.manualDrive || f.motor.mode !== 'stand' || f.caps.move !== 'walk') return;
    for (const e of this.sim.events) {
      if (e.type !== 'hit' || e.fighter !== f.id || e.by !== foe.id || !e.attackKey ||
          e.armored || e.cut === 'mark' || e.source !== 'weapon' || e.attackKey === this.previousHit.key) continue;
      const prev = this.previousHit;
      if (t >= this.evadeCooldown && t - prev.time < 1.4 && Math.abs(e.pos.y - prev.height) < 0.36) {
        this.evadeAt = t + REACTION[f.spec.resilience] * 0.65;
        this.evadeCooldown = t + 2.4;
      }
      prev.key = e.attackKey;
      prev.height = e.pos.y;
      prev.time = t;
    }
  }

  /** Реакция на подготовку и дугу соперника: отбив в рассчитанный момент или отступление. */
  private considerDefense(t: number, tgt: Fighter, dist: number): boolean {
    const f = this.f;
    const ta = tgt.arms;
    const prepping = ta.wState === 'prep' || ta.fState === 'prep' || ta.kState === 'prep';
    const active = ta.isAttacking();
    const reach = (tgt.weaponProfile()?.reach ?? 0.5) * 0.62 + 1.1;
    if (!(prepping || active) || dist > reach + 0.4) return false;
    // Игрок может быстро вести клинок туда и обратно. Не отменяем
    // каждую подготовку ИИ и не зацикливаем уход в ответ на каждый реверс.
    const manual = ta.manualDrive && ta.manualCut;
    if (manual && (t < this.guardAgainAt || this.state === 'windup' || (f.spec.prep ?? 1) >= 2)) return false;
    if (this.judgedSwing === ta.swingsStarted) return this.state === 'retreat';
    // реакция на видимую подготовку
    const seen = t - ta.strikeStartedAt;
    const reaction = REACTION[f.spec.resilience] ?? 0.3;
    if (seen < reaction * 0.5) return false;
    this.judgedSwing = ta.swingsStarted;
    if (manual) this.guardAgainAt = t + (f.spec.resilience === 2 ? 0.85 : 1.25);
    const prof = f.weaponProfile();
    const tp = tgt.weaponProfile();
    if (prof && prof.parry && tp && this.state !== 'attack' && this.rng.chance(PARRY_CHANCE[f.spec.resilience] ?? 0.3)) {
      // ожидаемая встреча: остаток подготовки + начало дуги
      const prepLeft = ta.wState === 'prep' ? Math.max(0, ta.wDur - ta.wT) : 0;
      const contact = t + prepLeft + (active ? 0.04 : tp.strikeTime * 0.35);
      const err = (this.rng.next() - 0.5) * 0.12;
      this.parryAt = Math.max(t, contact - 0.1 + err);
      return false;
    }
    if (f.caps.move !== 'none' && this.rng.chance(0.4)) {
      const p = f.pelvisPos(), q = tgt.pelvisPos();
      this.press(new Vector3(p.x - q.x, 0, p.z - q.z), 0.85);
      this.armed = false;
      this.pendingAttack = null;
      this.setState('retreat');
      return true;
    }
    return false;
  }

  private think(t: number): void {
    const f = this.f;
    const tgt = this.target();
    if (t < this.startDelay) {
      this.release();
      return;
    }
    if (!tgt) {
      this.release();
      this.armed = false;
      this.pendingAttack = null;
      this.setState('wait');
      return;
    }
    const p = f.pelvisPos();
    const tp = tgt.pelvisPos();
    const to = new Vector3(tp.x - p.x, 0, tp.z - p.z);
    const dist = to.length();
    const dirTo = to.clone().normalize();
    const style = this.style();
    const canMove = f.caps.move !== 'none';

    // добивание лежащего или ползущего: встать сбоку от оставшейся конечности и рубить до пола поперёк неё
    if (f.caps.weaponHand && canMove && f.motor.mode === 'stand' && this.state !== 'windup' && this.state !== 'attack' && this.finishLow(t, tgt, p)) return;

    // 1) лёжа: толчок ногой, если соперник рядом; иначе ждём подъёма
    if (f.motor.mode === 'fallen' || f.motor.mode === 'getup') {
      this.armed = false;
      this.pendingAttack = null;
      if (f.motor.mode === 'fallen' && f.caps.kick === 'low' && dist < 1.2 && this.allowAttack && t >= this.attackEnd) {
        f.intent.attack = 'center';
        this.attackEnd = t + 1.0;
      }
      this.release();
      if (this.state !== 'wait') this.setState('wait');
      return;
    }

    // 2) подбор оружия в безопасной паузе
    if (!f.caps.weaponHand && f.caps.freeHand && canMove && (f.spec.resilience >= 1 || style !== 'fists' || this.pickCandidate() !== null)) {
      const item = this.pickCandidate();
      const itemNear = item ? Math.hypot(item.cache.pos.x - p.x, item.cache.pos.z - p.z) < 1.6 : false;
      const threatBusy = tgt.arms.isAttacking() || tgt.arms.isPreparing();
      // безопасная пауза: соперник не готовит удар (или далеко) — можно идти за оружием
      const safe = dist > 2.2 || tgt.status !== 'active' || (!threatBusy && (dist > 0.8 || itemNear));
      if (item && safe) {
        if (this.pickupItem !== item) {
          this.pickupItem = item;
          this.pickupBestDist = Infinity;
          this.pickupProgressAt = t;
        }
        this.armed = false;
        this.pendingAttack = null;
        this.setState('pickup');
        const ip = item.cache.pos;
        const d = Math.hypot(ip.x - p.x, ip.z - p.z);
        // летящий или скользящий предмет не считается недостижимым: прогресс меряется, когда он лёг
        const moving = item.cache.lin.lengthSq() > 0.25;
        if (d < this.pickupBestDist - 0.05 || f.arms.reachItem || moving) {
          this.pickupBestDist = Math.min(d, this.pickupBestDist);
          this.pickupProgressAt = t;
        } else if (t - this.pickupProgressAt > 0.8) {
          // недостижимый предмет снимается с выбора
          this.unreachable.add(item.id);
          this.pickupItem = null;
          this.release();
          return;
        }
        if (d < 0.5) {
          this.release();
          if (!f.arms.reachItem) f.intent.pickup = true;
        } else {
          this.press(new Vector3(ip.x - p.x, 0, ip.z - p.z), clamp(d * 0.7, 0.3, 0.9));
        }
        return;
      }
    }
    // ветеран без свободной кисти сбрасывает щит ради меча
    if (!f.caps.weaponHand && !f.caps.freeHand && f.caps.canDropShield && this.pickCandidate()) {
      f.intent.drop = true;
    }

    // Если успели заметить повтор, уходим под углом от линии боя. У бортика
    // выбираем сторону к центру. Ответ проходит обычную видимую подготовку.
    if (this.evadeAt >= 0 && t >= this.evadeAt) {
      const recent = t - this.evadeAt < 0.26;
      this.evadeAt = -1;
      if (recent && f.caps.move === 'walk' && f.motor.mode === 'stand' && dist < 2.25 &&
          this.state !== 'attack' && this.state !== 'windup' && this.state !== 'pickup') {
        const step = new Vector3(-dirTo.z, 0, dirTo.x);
        const edge = Math.hypot(p.x, p.z) > this.sim.arena.radius - 1.15;
        step.multiplyScalar(edge ? (step.dot(p) > 0 ? -1 : 1) : this.strafeSign);
        this.strafeSign *= -1;
        this.press(step.addScaledVector(dirTo, edge ? 0.4 : -0.5), 0.9);
        this.sidesteps++;
        this.counterUntil = t + 0.78;
        this.guardAgainAt = this.counterUntil;
        this.setState('retreat');
        return;
      }
    }
    if (this.state === 'retreat' && this.counterUntil > t && this.stateT >= 0.23 &&
        this.allowAttack && dist <= this.strikeRange() + 0.12) {
      this.counterUntil = -1;
      this.startWindup(t, tgt, 0.7);
      return;
    }

    // 3) защита при замеченной подготовке соперника
    if (this.state !== 'attack' && this.considerDefense(t, tgt, dist)) return;

    const range = this.strikeRange();
    if (!canMove) {
      // обездвижен: бьём на месте, если соперник рядом
      if (this.state === 'windup' || this.state === 'attack') {
        if (this.state === 'attack' && t > this.attackEnd) this.setState('hold');
      } else if (dist < range + 0.15 && this.allowAttack && this.stateT > 0.3) {
        this.startWindup(t, tgt);
      } else {
        this.release();
        if (this.state !== 'hold') this.setState('hold');
      }
      return;
    }

    const prof = f.weaponProfile();
    const holdFar = range + (prof ? 0.5 : 0.35);
    const holdNear = range - (prof ? 0.75 : 0.4);
    switch (this.state) {
      case 'wait':
      case 'approach': {
        if (dist > holdFar) {
          // сближение (оружие в стойке)
          this.setState('approach');
          const lateral = new Vector3(-dirTo.z, 0, dirTo.x).multiplyScalar(this.strafeSign * 0.25);
          const spd = style === 'fists' || !prof ? 1 : style === 'heavy' ? 0.55 : 0.7;
          this.press(dirTo.clone().add(lateral), dist > holdFar + 1.5 ? spd : spd * 0.7);
        } else {
          this.release();
          this.setState('hold');
        }
        break;
      }
      case 'hold': {
        this.release();
        // учебный мечник (бой 1) первым начинает обмен: читаемый замах вскоре после выхода на дистанцию
        const firstEasy = this.attacksDone === 0 && (f.spec.prep ?? 1) >= 2;
        if (dist > holdFar + 0.6) {
          this.setState('approach');
        } else if (dist < holdNear && this.stateT > 0.2) {
          // вплотную: соперник готовит удар — разорвать дистанцию, иначе бить с короткой подготовкой.
          // С клинком выгоднее вернуть рабочую дистанцию: у рукояти кромка медленная и рубит лишь корпус
          const busy = tgt.arms.isPreparing() || tgt.arms.isAttacking();
          const cornered = Math.hypot(f.pelvisPos().x, f.pelvisPos().z) > this.sim.arena.radius - 1.0;
          const strikeChance = !prof || style === 'fists' ? 1 : cornered ? 0.7 : 0.3;
          if (this.allowAttack && !busy && this.rng.chance(strikeChance)) {
            this.startWindup(t, tgt, 0.5);
          } else {
            this.press(dirTo.clone().multiplyScalar(-1), 0.8);
            this.setState('retreat');
          }
        } else if (!this.allowAttack && dist < range + 0.4 && this.stateT > 0.3) {
          // в группе ждущий не лезет под удар: держит дистанцию
          this.press(dirTo.clone().multiplyScalar(-1), 0.5);
          this.setState('retreat');
        } else if (dist > range + 0.1) {
          // спокойно подшагнуть на дистанцию удара
          if (this.stateT > (firstEasy ? 0.15 : 0.35)) this.press(dirTo, 0.45);
        } else if (this.stateT > (firstEasy ? 0.3 : this.holdTime()) && this.allowAttack) {
          this.startWindup(t, tgt);
        }
        break;
      }
      case 'windup': {
        // видимая подготовка: стоим, плечо и кисть уходят назад; соперник ушёл — отменить
        this.release();
        if (dist > range + 0.9) {
          this.armed = false;
          this.pendingAttack = null;
          this.setState('approach');
        }
        break;
      }
      case 'attack': {
        // смена направления движения во время дуги влияет только на шаг
        if (t >= this.attackEnd) {
          this.attacksDone++;
          if (style === 'fists' || !prof) {
            this.release();
            if (dist < holdNear) {
              this.setState('retreat');
              this.press(dirTo.clone().multiplyScalar(-1), 0.7);
            } else this.setState('hold');
          } else {
            // после промаха открывается: клинок в восстановлении, медленный отход
            this.setState('open');
            this.press(dirTo.clone().multiplyScalar(-1), 0.2);
          }
        }
        break;
      }
      case 'open': {
        if (this.stateT > (style === 'heavy' ? 1.0 : (f.spec.prep ?? 1) >= 2 ? 1.1 : 0.65)) {
          if (dist < holdNear + 0.3) {
            this.press(dirTo.clone().multiplyScalar(-1), 0.8);
            this.setState('retreat');
          } else {
            this.release();
            this.setState('hold');
          }
        }
        break;
      }
      case 'retreat': {
        if (this.stateT > 0.55 || dist > range + 0.2) {
          this.release();
          this.setState('hold');
        }
        break;
      }
      case 'pickup': {
        this.pickupItem = null;
        this.setState('hold');
        break;
      }
    }
  }

  canReach(id: number) {
    return !this.unreachable.has(id);
  }

  /** Ближайший доступный предмет-оружие. */
  private pickCandidate(): Item | null {
    const f = this.f;
    const p = f.pelvisPos();
    let best: Item | null = null;
    // выбитое оружие отлетает и вращается — ищем по всей арене
    // A replacement blade can be on the opposite rim if only the AI has hands.
    let bd = this.sim.arenaLoot && !this.sim.fighters.some(o=>o.status==='active' && o.caps.weaponHand)
      ? 2 * this.sim.arena.radius + 0.2 : 6;
    for (const it of this.sim.items) {
      if (it.held || it.removed || it.profile.category !== 'weapon' || it.unreachable) continue;
      if (this.unreachable.has(it.id)) continue;
      if (this.sim.time - it.droppedAt < 0.6) continue;
      const ip = it.cache.pos;
      const r = Math.hypot(ip.x, ip.z);
      if (r > this.sim.arena.radius + 0.1) continue;
      const d = Math.hypot(ip.x - p.x, ip.z - p.z);
      if (d < bd) {
        bd = d;
        best = it;
      }
    }
    return best;
  }
}

/** Ближайший свободный предмет в досягаемости кисти (для кнопки «Взять» и ИИ). */
/** Досягаемость подбора, м: кнопка «Взять» появляется ближе PICKUP_SHOW и держится до PICKUP_HOLD (тянущийся боец сам
 * делает шаг к предмету), команда подбора принимается в пределах PICKUP_HOLD. */
export const PICKUP_SHOW = 1.25;
export const PICKUP_HOLD = 1.45;

export function reachableItem(sim: Simulation, f: Fighter, maxDist = PICKUP_SHOW): { item: Item; hand: LimbSide } | null {
  // In the arena the supporting hand may leave the hilt for a real shield.
  // Never pick a second blade, override an occupied hand or bypass armOk.
  const shieldOnly = sim.arenaLoot && f.isHero && !!f.caps.weaponHand;
  const hand = f.caps.freeHand ?? (shieldOnly ? f.arms.supportHand() : null);
  if (!hand) return null;
  const hp = f.rag.seg[ARM_CHAIN[hand][2]].cache.pos;
  const pp = f.pelvisPos();
  let best: Item | null = null;
  let bd = maxDist;
  for (const it of sim.items) {
    if (it.held || it.removed || it.unreachable) continue;
    if (shieldOnly && it.profile.kind !== 'round_shield') continue;
    if (sim.arenaLoot && it.profile.category === 'shield' && (!f.isHero || f.caps.shieldHand)) continue;
    if (sim.time - it.droppedAt < 0.6 && it.lastHolderId === f.id) continue;
    const ip = it.cache.pos;
    if (Math.hypot(ip.x, ip.z) > sim.arena.radius + 0.05) continue;
    const d = Math.min(Math.hypot(ip.x - pp.x, ip.z - pp.z), ip.distanceTo(hp));
    if (d < bd) {
      bd = d;
      best = it;
    }
  }
  return best ? { item: best, hand } : null;
}

export function angleTo(a: Vector3, b: Vector3): number {
  return Math.abs(wrapAngle(yawOf(a.x, a.z) - yawOf(b.x, b.z)));
}
