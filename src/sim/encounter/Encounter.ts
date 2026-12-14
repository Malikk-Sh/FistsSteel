import { Quaternion, Vector3 } from 'three';
import { Simulation } from '../Simulation';
import { Fighter } from '../fighter/Fighter';
import { FighterSpec } from '../fighter/profiles';
import { AIBrain, reachableItem } from '../ai/AIBrain';
import { MissionDef } from './missions';
import { yawOf } from '../math';

export type Outcome = 'victory' | 'defeat' | 'draw';

export interface EncounterSetup {
  hero: FighterSpec;
  waves: { enemies: FighterSpec[] }[];
  maxAttackers: number;
  seed: number;
  /** Стенд: без ИИ у противников. */
  passiveEnemies?: boolean;
  /** Пустая тренировка: без соперника и без исхода боя. */
  practice?: boolean;
  /** Учебная цель: «обезоружить» — победа, когда соперник выронил оружие от действия героя (обычная победа остаётся). */
  objective?: 'disarm';
  /** Кампания после обучения. Предыдущее ранение и новый удар открывают ранний исход. */
  arcadeFinish?: boolean;
}

/**
 * Состав боя, волны и исход (раздел 02): победа, поражение, ничья, патовая проверка.
 */
export class Encounter {
  readonly sim: Simulation;
  readonly setup: EncounterSetup;
  hero!: Fighter;
  enemies: Fighter[] = [];
  readonly brains = new Map<number, AIBrain>();
  waveIndex = 0;
  outcome: Outcome | null = null;
  outcomeAt = 0;
  /** Готовность показать экран исхода: сцена остаётся видимой ~1.3 с после решающего контакта. */
  outcomeReady = false;
  decisive = '';
  /** Учебная цель выполнена (победа по цели, а не по выводу из боя). */
  objectiveDone = false;
  /** Сколько секунд сцена остаётся без итогового экрана после решающего события. */
  outcomeDelay = 1.3;
  private readonly openedBy = new Map<number, string>();
  private waveClearedAt = -1;
  private stalemateT = 0;
  private lastAliveSnapshot = { hero: true, enemies: 0 };
  private seedCounter = 1;

  constructor(sim: Simulation, setup: EncounterSetup) {
    this.sim = sim;
    this.setup = setup;
  }

  static fromMission(sim: Simulation, m: MissionDef, hero: FighterSpec, seed = 1): Encounter {
    return new Encounter(sim, { hero, waves: m.waves, maxAttackers: m.maxAttackers, seed, objective: m.objective, arcadeFinish: !m.objective });
  }

  start(): void {
    // альбомная композиция: герой слева, соперник справа, лицом друг к другу
    this.hero = this.sim.addFighter(this.setup.hero, new Vector3(-1.4, 0, 0.3), Math.PI / 2, 0, true);
    this.spawnWave(0, true);
    this.lastAliveSnapshot.enemies = this.enemies.length;
    this.ensureSpareBlade();
  }

  get totalWaves(): number {
    return this.setup.waves.length;
  }

  private spawnWave(i: number, initial: boolean): void {
    this.waveIndex = i;
    this.openedBy.clear();
    // убрать бойцов прошлой волны
    for (const e of this.enemies) {
      this.brains.delete(e.id);
      this.sim.removeFighter(e);
    }
    this.enemies = [];
    const wave = this.setup.waves[i];
    const n = wave.enemies.length;
    const hp = this.hero.pelvisPos();
    for (let k = 0; k < n; k++) {
      const spec = wave.enemies[k];
      let pos: Vector3;
      // один соперник — чуть дальше обычной досягаемости длинного меча
      if (initial && n === 1) pos = new Vector3(1.3, 0, -0.2);
      else if (initial) pos = new Vector3(1.7 + (k % 2) * 0.5, 0, -1.3 + k * 2.4);
      else {
        // вход с края арены напротив героя
        const a = Math.atan2(-hp.x, -hp.z) + (k - (n - 1) / 2) * 0.7;
        const r = this.sim.arena.radius - 1.0;
        pos = new Vector3(Math.sin(a) * r, 0, Math.cos(a) * r);
      }
      const yaw = yawOf(hp.x - pos.x, hp.z - pos.z);
      const f = this.sim.addFighter(spec, pos, yaw, 1, false);
      this.enemies.push(f);
      if (!this.setup.passiveEnemies) {
        const b = new AIBrain(f, this.sim, this.setup.seed * 31 + this.seedCounter++);
        b.startDelay = this.sim.time + (initial ? 0.9 + k * 0.35 : 0.8 + k * 0.4);
        this.brains.set(f.id, b);
      }
    }
  }

  /** Перед физическим шагом: ИИ и координация группы. */
  preTick(dt: number): void {
    const t = this.sim.time;
    if (this.outcome) {
      for (const f of this.sim.fighters) {
        f.intent.active = false;
        f.intent.mag = 0;
        f.intent.armed = false;
      }
      return;
    }
    // не более N одновременно подготовленных атак: разрешаем ближайшим
    const active = this.enemies.filter((e) => e.status === 'active');
    active.sort((a, b) => a.distTo(this.hero) - b.distTo(this.hero));
    let slots = this.setup.maxAttackers;
    for (const e of active) {
      const br = this.brains.get(e.id);
      if (!br) continue;
      const busy = br.state === 'attack' || e.arms.isAttacking() || e.arms.isPreparing();
      br.allowAttack = slots > 0;
      if (busy || br.allowAttack) slots--;
    }
    for (const b of this.brains.values()) b.update(dt, t);
  }

  /** После тика: исход боя и волны. */
  postTick(dt: number): void {
    const t = this.sim.time;
    if (this.outcome) {
      if (!this.outcomeReady && t - this.outcomeAt >= this.outcomeDelay) this.outcomeReady = true;
      return;
    }
    // пустая тренировка: исхода нет
    if (this.setup.practice) return;
    // учебная цель: соперник выронил оружие от удара, столкновения или отбива героя (стендовое выбивание не в счёт)
    if (this.setup.objective === 'disarm' && this.hero.status === 'active') {
      for (const e of this.sim.events) {
        if (e.type !== 'disarm' || e.by !== this.hero.id) continue;
        const foe = this.enemies.find((f) => f.id === e.fighter);
        if (!foe || foe.headOutcome) continue;
        this.objectiveDone = true;
        this.finish('victory', `${foe.name} обезоружен`);
        return;
      }
    }
    if (this.setup.arcadeFinish && !this.setup.objective) this.resolveFinish();
    const heroAlive = this.hero.status === 'active';
    let enemiesAlive = this.enemies.filter((e) => e.status === 'active').length;
    const lastWave = this.waveIndex >= this.setup.waves.length - 1;
    // одновременный исход: итоги после всех контактов тика
    if (!heroAlive && enemiesAlive === 0 && lastWave && this.lastAliveSnapshot.enemies > 0) {
      this.finish('draw', 'Оба бойца выведены из боя одновременно');
      return;
    }
    if (!heroAlive) {
      this.finish('defeat', this.hero.lastEvent || `${this.hero.name} выведен из боя`);
      return;
    }
    if (enemiesAlive === 0) {
      if (lastWave) {
        const last = this.enemies.map((e) => e.lastEvent).filter(Boolean).pop();
        this.finish('victory', last || 'Противник выведен из боя');
        return;
      }
      if (this.waveClearedAt < 0) this.waveClearedAt = t;
      else if (t - this.waveClearedAt > 1.2) {
        this.waveClearedAt = -1;
        this.spawnWave(this.waveIndex + 1, false);
        enemiesAlive = this.enemies.length;
      }
    }
    this.checkStalemate(dt);
    this.lastAliveSnapshot = { hero: heroAlive, enemies: enemiesAlive };
  }

  /** Сначала меняются физические возможности, затем нужна отдельная
   * подтверждённая атака. Ни время, ни количество попаданий не учитываются. */
  private resolveFinish(): void {
    for (const e of this.sim.events) {
      if (e.type !== 'hit' || e.by !== this.hero.id || !e.attackKey || e.source !== 'weapon' || e.armored) continue;
      const foe = this.enemies.find(f => f.id === e.fighter);
      if (!foe || foe.invulnerable || foe.status !== 'active') continue;
      if (e.cut === 'sever') {
        if (this.openedBy.has(foe.id)) continue;
        const lost = Number(!foe.limbAttached('arm', 'R')) + Number(!foe.limbAttached('arm', 'L'))
          + Number(!foe.limbAttached('leg', 'R')) + Number(!foe.limbAttached('leg', 'L'));
        if (lost >= (foe.spec.resilience === 2 ? 2 : 1)) this.openedBy.set(foe.id, e.attackKey);
        continue;
      }
      const opening = this.openedBy.get(foe.id);
      if (!opening || opening === e.attackKey || !e.heavy || e.cut !== 'deep' || !e.torsoImpact) continue;
      if (foe.leaveFight('out', 'выведен из боя сильным ударом', this.sim.time)) {
        foe.lastEvent = foe.name + ' ' + foe.statusReason;
        this.sim.events.push({ type: 'status', fighter: foe.id, status: foe.status, reason: foe.statusReason });
      }
    }
  }

  /** Режущее оружие в руке (только клинок отделяет конечности и может завершить бой). */
  static hasBlade(f: Fighter): boolean {
    return (['L', 'R'] as const).some((s) => {
      const it = f.hands[s];
      return !!it && it.profile.damage === 'cut' && f.armOk(s);
    });
  }

  /** Свободный клинок на арене, до которого боец может добраться и взять его. */
  private reachableBlade(f: Fighter): boolean {
    if (f.caps.move === 'none' && !reachableItem(this.sim, f, 1.0)) return false;
    if (!f.caps.freeHand && !f.caps.canDropShield) return false;
    return this.sim.items.some((it) => !it.held && !it.removed && !it.unreachable && it.profile.damage === 'cut' &&
      Math.hypot(it.cache.pos.x, it.cache.pos.z) <= this.sim.arena.radius + 0.05);
  }

  /**
   * Пат: ни у кого нет пути к завершению боя. Путь — клинок (в руке или достижимый подбор) и
   * возможность сблизиться с соперником (своим ходом, его ходом или уже в досягаемости).
   * Молот и кулаки сами по себе пат не прерывают: ими можно обмениваться без конца.
   * Если путь появился (подбор, восстановление опоры) — ожидание ничьей сбрасывается.
   */
  private checkStalemate(dt: number): void {
    const alive = [this.hero, ...this.enemies].filter((f) => f.status === 'active');
    if (alive.length < 2) {
      this.stalemateT = 0;
      return;
    }
    let path = false;
    for (const f of alive) {
      const canCut = Encounter.hasBlade(f) || this.reachableBlade(f);
      if (!canCut) continue;
      for (const o of alive) {
        if (o.team === f.team) continue;
        const reach = (f.weaponProfile()?.reach ?? 0.6) + 0.7;
        if (f.caps.move !== 'none' || o.caps.move !== 'none' || f.distTo(o) <= reach) {
          path = true;
          break;
        }
      }
      if (path) break;
    }
    if (path) {
      this.stalemateT = 0;
      return;
    }
    this.stalemateT += dt;
    if (this.stalemateT >= 3) this.finish('draw', 'Ни у кого нет пути к завершению боя');
  }

  /** Состав без режущего оружия: на арене лежит запасной клинок, иначе бой зайдёт в тупик. */
  private ensureSpareBlade(): void {
    if (this.setup.practice) return;
    const specs = [this.setup.hero, ...this.setup.waves.flatMap((w) => w.enemies)];
    const blade = (k: unknown) => k === 'long_sword' || k === 'short_sword';
    if (specs.some((sp) => blade(sp.equipment.left) || blade(sp.equipment.right))) return;
    this.sim.spawnItem('long_sword', new Vector3(-0.2, 0.05, -2.2), new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2));
  }

  private finish(o: Outcome, line: string): void {
    this.outcome = o;
    this.outcomeAt = this.sim.time;
    this.decisive = line;
    // фаза завершения: боевые намерения выключены, упавшие больше не тянутся в стойку
    for (const f of this.sim.fighters) {
      f.combatOver = true;
      if (f.motor.mode !== 'stand') f.motor.noGetup = true;
    }
  }

  remainingWaves(): number {
    return this.setup.waves.length - this.waveIndex - 1;
  }
}
