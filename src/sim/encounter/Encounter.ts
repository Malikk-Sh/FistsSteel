import { Quaternion, Vector3 } from 'three';
import { Simulation } from '../Simulation';
import { Fighter } from '../fighter/Fighter';
import { FighterSpec } from '../fighter/profiles';
import { AIBrain, reachableItem } from '../ai/AIBrain';
import { MissionDef } from './missions';
import { BREAK_SECONDS } from './Endless';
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
  endless?: boolean;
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
  /** Confirmed waves within this world. Only postTick can advance this. */
  cleared = 0;
  private waveClearedAt = -1;
  private skipRequested = false;
  readonly entrances: Vector3[] = [];
  private gateAngle = 0;

  get betweenWaves() {
    return !!this.setup.endless && this.waveClearedAt >= 0 && !this.outcome;
  }

  get countdown() {
    return this.betweenWaves ? Math.max(0, BREAK_SECONDS - (this.sim.time - this.waveClearedAt)) : 0;
  }

  skipBreak() {
    // Defer to the next post-contact check, including a possible death on this tick.
    if (this.betweenWaves) this.skipRequested = true;
  }

  private planEntrances(first: boolean) {
    const hp = this.hero.pelvisPos();
    const n = this.setup.waves[this.waveIndex + 1].enemies.length;
    const r = this.sim.arena.radius - 1.15;
    if (first) {
      this.gateAngle = Math.atan2(-hp.x, -hp.z);
      for (let k = 0; k < n; k++) this.entrances.push(new Vector3());
    }
    // Keep the advertised gates fixed. If the hero approaches one, slide the
    // formation around the rim just far enough to retain a 3.2 m clearance.
    const d = Math.hypot(hp.x, hp.z);
    const spread = n === 2 ? 1.95 : 1.12;
    if (d > r - 3.2) {
      const away = Math.atan2(-hp.x, -hp.z);
      const arc = Math.acos(Math.min(1, (r * r + d * d - 3.2 * 3.2) / (2 * r * d)));
      const limit = Math.PI - ((n - 1) * spread) / 2 - arc;
      const delta = this.gateAngle - away;
      this.gateAngle = away + Math.max(-limit, Math.min(limit, Math.atan2(Math.sin(delta), Math.cos(delta))));
    }
    for (let k = 0; k < n; k++) {
      const a = this.gateAngle + (k - (n - 1) / 2) * spread;
      this.entrances[k].set(r * Math.sin(a), 0, r * Math.cos(a));
    }
  }
  private stalemateT = 0;
  private lastAliveSnapshot = { hero: true, enemies: 0 };
  private seedCounter = 1;

  constructor(sim: Simulation, setup: EncounterSetup) {
    this.sim = sim;
    this.setup = setup;
  }

  static fromMission(sim: Simulation, m: MissionDef, hero: FighterSpec, seed = 1): Encounter {
    return new Encounter(sim, {
      hero,
      waves: m.waves,
      maxAttackers: m.maxAttackers,
      seed,
      objective: m.objective,
      arcadeFinish: !m.objective,
    });
  }

  /** Both seats have the same manual controls. The actor order stays fixed when spawns swap. */
  startDuel(reverse: boolean): void {
    const sign = reverse ? -1 : 1;
    const add = (spec: FighterSpec, team: number, dir: number) => {
      const f = this.sim.addFighter(spec, new Vector3(-1.35 * dir, 0, 0), dir * Math.PI / 2, team, true);
      f.followNearest = true;
      return f;
    };
    this.hero = add(this.setup.hero, 0, sign);
    this.enemies = [add(this.setup.waves[0].enemies[0], 1, -sign)];
    this.lastAliveSnapshot.enemies = 1;
  }

  start(): void {
    // альбомная композиция: герой слева, соперник справа, лицом друг к другу
    this.sim.arenaLoot = !!this.setup.endless;
    this.hero = this.sim.addFighter(this.setup.hero, new Vector3(-1.4, 0, 0.3), Math.PI / 2, 0, true);
    this.spawnWave(0, true);
    this.lastAliveSnapshot.enemies = this.enemies.length;
    if (!this.setup.endless) this.ensureSpareBlade();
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
    if (this.setup.endless && !initial) {
      this.sim.combat.clearWave();
      this.trimLoot();
      // Keep any simultaneous hero pickup/step, discard signals from retired bodies.
      const events = this.sim.events;
      for (let j = events.length - 1; j >= 0; j--) {
        const event = events[j];
        if (
          event.type === 'clash' ||
          ('fighter' in event && event.fighter !== this.hero.id) ||
          ('item' in event && !this.sim.items.some((it) => it.id === event.item))
        )
          events.splice(j, 1);
      }
    }
    const wave = this.setup.waves[i];
    const n = wave.enemies.length;
    const hp = this.hero.pelvisPos();
    for (let k = 0; k < n; k++) {
      const spec = wave.enemies[k];
      let pos: Vector3;
      // один соперник — чуть дальше обычной досягаемости длинного меча
      if (this.setup.endless && !initial) pos = this.entrances[k];
      else if (initial && n === 1) pos = new Vector3(1.3, 0, -0.2);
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
    this.entrances.length = 0;
    if (this.setup.endless) this.ensureSpareBlade();
  }

  /** Keep a usable blade and shield through the next wave. Never evict a pickup in progress. */
  private trimLoot() {
    const hp = this.hero.pelvisPos();
    const available = this.sim.items
      .filter(
        (it) =>
          !it.held && !it.unreachable && Math.hypot(it.cache.pos.x, it.cache.pos.z) <= this.sim.arena.radius + 0.05,
      )
      .sort((a, b) => a.cache.pos.distanceToSquared(hp) - b.cache.pos.distanceToSquared(hp));
    const blade = available.find((it) => it.profile.damage === 'cut');
    const shield = available.find((it) => it.profile.kind === 'round_shield');
    for (let i = this.sim.items.length - 1; i >= 0; i--) {
      const it = this.sim.items[i];
      if (it !== blade && it !== shield) this.sim.removeLooseItem(it);
    }
  }

  /** Перед физическим шагом: ИИ и координация группы. */
  preTick(dt: number): void {
    const t = this.sim.time;
    if (this.outcome) return;
    // не более N одновременно подготовленных атак: разрешаем ближайшим
    const active = this.enemies.filter((e) => e.status === 'active');
    active.sort((a, b) => a.distTo(this.hero) - b.distTo(this.hero));
    // Уже начатый замах занимает слот даже при смене ближайшей цели.
    if (this.setup.endless && active.length > 1) {
      const engaged = (f: Fighter) => {
        const state = this.brains.get(f.id)?.state;
        return state === 'windup' || state === 'attack' || f.arms.isAttacking() || f.arms.isPreparing();
      };
      active.sort((a, b) => Number(engaged(b)) - Number(engaged(a)));
    }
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
    if (!heroAlive && enemiesAlive === 0 && (lastWave || this.setup.endless) && this.lastAliveSnapshot.enemies > 0) {
      this.finish('draw', 'Оба бойца выведены из боя одновременно');
      return;
    }
    if (!heroAlive) {
      this.finish('defeat', this.hero.lastEvent || `${this.hero.name} выведен из боя`);
      return;
    }
    if (enemiesAlive === 0) {
      this.cleared = this.waveIndex + 1;
      if (lastWave) {
        const last = this.enemies
          .map((e) => e.lastEvent)
          .filter(Boolean)
          .pop();
        this.finish('victory', last || 'Противник выведен из боя');
        return;
      }
      const first = this.waveClearedAt < 0;
      if (first) this.waveClearedAt = t;
      if (this.setup.endless) this.planEntrances(first);
      if (this.setup.endless ? this.skipRequested || this.countdown <= 0 : t - this.waveClearedAt > 1.2) {
        this.skipRequested = false;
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
      const foe = this.enemies.find((f) => f.id === e.fighter);
      if (!foe || foe.invulnerable || foe.status !== 'active') continue;
      if (e.cut === 'sever') {
        if (this.openedBy.has(foe.id)) continue;
        const lost =
          Number(!foe.limbAttached('arm', 'R')) +
          Number(!foe.limbAttached('arm', 'L')) +
          Number(!foe.limbAttached('leg', 'R')) +
          Number(!foe.limbAttached('leg', 'L'));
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
    const brain = this.setup.endless ? this.brains.get(f.id) : undefined;
    return this.sim.items.some(
      (it) =>
        (!brain || brain.canReach(it.id)) &&
        !it.held &&
        !it.removed &&
        !it.unreachable &&
        it.profile.damage === 'cut' &&
        Math.hypot(it.cache.pos.x, it.cache.pos.z) <= this.sim.arena.radius + 0.05,
    );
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
    if (this.setup.endless) {
      const alive = this.sim.fighters.filter((f) => f.status === 'active');
      if (alive.some((f) => Encounter.hasBlade(f) || this.reachableBlade(f))) return;
      const picker = alive.find((f) => f.caps.move !== 'none' && (f.caps.freeHand || f.caps.canDropShield));
      if (!picker) return; // true stalemate
      const p = picker.pelvisPos();
      const a = Math.atan2(-p.x, -p.z);
      this.sim.spawnItem(
        'long_sword',
        new Vector3(p.x + Math.sin(a), 0.08, p.z + Math.cos(a)),
        new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2),
      );
      return;
    }
    const specs = [this.setup.hero, ...this.setup.waves.flatMap((w) => w.enemies)];
    const blade = (k: unknown) => k === 'long_sword' || k === 'short_sword';
    if (specs.some((sp) => blade(sp.equipment.left) || blade(sp.equipment.right))) return;
    this.sim.spawnItem(
      'long_sword',
      new Vector3(-0.2, 0.05, -2.2),
      new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2),
    );
  }

  private finish(o: Outcome, line: string): void {
    this.outcome = o;
    this.outcomeAt = this.sim.time;
    this.decisive = line;
    // фаза завершения: боевые намерения выключены, упавшие больше не тянутся в стойку
    this.sim.finishCombat();
  }

  remainingWaves(): number {
    return this.setup.waves.length - this.waveIndex - 1;
  }
}
