import * as THREE from 'three';
import { DT, MAX_CATCHUP_STEPS } from '../sim/constants';
import { Simulation, SimEvent } from '../sim/Simulation';
import { Encounter, EncounterSetup } from '../sim/encounter/Encounter';
import { PICKUP_HOLD, PICKUP_SHOW, reachableItem } from '../sim/ai/AIBrain';
import { Fighter } from '../sim/fighter/Fighter';
import { IntentFrame, frameToIntent, intentToFrame } from '../sim/fighter/Intent';
import { GameRenderer } from '../render/GameRenderer';
import { ArenaId } from '../render/arenas';
import { AudioSys } from '../audio/AudioSys';
import { TouchControls } from '../input/TouchControls';
import type { InputCommand } from '../input/TwoThumb';
import { Hud } from '../ui/Hud';
import type { Settings } from '../save/Save';
import type { SegId } from '../sim/body/skeleton';

export interface BattleConfig {
  arena: ArenaId;
  label: string;
  setup: EncounterSetup;
  missionId?: number;
  training?: boolean;
  tutorial?: 'm1' | 'm3' | 'm5' | null;
}

export interface BattleHooks {
  onOutcome(b: Battle): void;
  onPause(b: Battle): void;
  onResetExchange?(b: Battle): void;
}

const ARENA_RADIUS = 6.5;
const _v = new THREE.Vector3();
const ATTACK_HINTS = {
  analog: ['Проведи вбок через центр круга и обратно', 'Для удара сверху проведи вниз из центра'],
  stick: ['Веди кисть пальцем. Медленно — прицел, быстро — удар', 'Не отрывая палец, веди обратно — новый удар'],
  sword: ['Свайп вниз — рубящий удар', 'Свайп влево или вправо — боковой удар'],
  gesture: ['Тап в зоне удара — удар', 'Свайп вверх / вниз — высокий / низкий удар'],
};


/**
 * Игровая сессия одного боя: фиксированный шаг 60 Гц с накопителем и интерполяцией,
 * не более четырёх догоняющих шагов, сброс накопителя после фонового перерыва.
 * Ввод героя — непрерывное движение джойстика и одноразовые команды из очереди касаний.
 */
export class Battle {
  readonly cfg: BattleConfig;
  sim!: Simulation;
  enc!: Encounter;
  private acc = 0;
  /** Сколько тиков, включая текущий, ещё пройдёт в этом кадре (по нему ход пальца кадра делится между тиками). */
  private ticksLeft = 1;
  paused = false;
  hitstop = 0;
  private outcomeNotified = false;
  readonly hud: Hud;
  /** Запись тиков ввода героя для воспроизведения. */
  recording: IntentFrame[] | null = null;
  replay: IntentFrame[] | null = null;
  private replayIndex = 0;
  stepMode = false;
  private stepRequests = 0;
  private tutorialStage = 0;
  private tutorialT = 0;
  private parrySeen = false;
  private readonly tmp = new THREE.Vector3();
  private readonly cmdBuf: InputCommand[] = [];
  /** Объединение остановок в одном обмене: уже применённый уровень и время. */
  private exchange = { at: -10, level: 0 };
  /** Применённые остановки (для стенда и проверок). */
  readonly hitstopLog: { t: number; s: number }[] = [];
  frameTimes: number[] = [];
  /** Последнее контекстное действие на кнопке (для гистерезиса «Взять»). */
  private hudPickup: 'take' | 'drop' | null = null;
  private readonly framePts: THREE.Vector3[] = [];

  constructor(
    cfg: BattleConfig,
    private renderer: GameRenderer,
    private audio: AudioSys,
    private input: TouchControls,
    hudParent: HTMLElement,
    private hooks: BattleHooks,
    private settings: Settings,
  ) {
    this.cfg = cfg;
    for (let i = 0; i < 20; i++) this.framePts.push(new THREE.Vector3());
    this.hud = new Hud(hudParent, {
      onPause: () => this.hooks.onPause(this),
      onParry: (t) => this.input.pushTouch({ kind: 'parry', t }),
      onPickup: (t) => this.input.pushTouch({ kind: 'pickup', t }),
      onDrop: (t) => this.input.pushTouch({ kind: 'drop', t }),
      onReset: cfg.training ? () => (this.hooks.onResetExchange ? this.hooks.onResetExchange(this) : this.restart()) : null,
    });
    this.hud.setMirror(settings.mirrorHud);
    this.build();
  }

  private build(): void {
    this.sim = new Simulation({ arena: { radius: ARENA_RADIUS, curbHeight: 0.5 }, seed: this.cfg.setup.seed });
    this.enc = new Encounter(this.sim, this.cfg.setup);
    this.enc.start();
    this.syncAttackMode();
    this.renderer.setArena(this.cfg.arena, ARENA_RADIUS);
    this.renderer.attach(this.sim);
    this.renderer.heroId = this.enc.hero.id;
    this.renderer.rig.snap(this.enc.hero.pelvisPos());
    this.updateCamera(0, true);
    this.hud.setLevel(this.cfg.label);
    this.hud.setWaves(this.enc.totalWaves, 0);
    this.hud.setGoal(this.cfg.setup.objective === 'disarm' ? 'Цель: обезоружить мечника' : '');
    this.hud.setVisible(true);
    this.acc = 0;
    this.hitstop = 0;
    this.exchange = { at: -10, level: 0 };
    this.outcomeNotified = false;
    this.tutorialStage = 0;
    this.tutorialT = 0;
  }

  get hero(): Fighter {
    return this.enc.hero;
  }

  /** «Повторить» / сброс обмена: полностью пересоздать мир, без накопления тел и слушателей. */
  restart(): void {
    this.input.cancelAll();
    this.renderer.detach();
    this.sim.dispose();
    this.paused = false;
    this.hitstop = 0;
    this.replayIndex = 0;
    this.contactHold = null;
    this.build();
  }

  setPaused(p: boolean): void {
    this.paused = p;
    if (p) {
      // пауза: оба указателя, ожидающие команды и буфер атаки очищаются без синтетической атаки
      this.input.cancelAll();
      this.enc.hero.arms.clearBuffer();
    }
  }

  requestStep(): void {
    this.stepRequests++;
  }

  private syncAttackMode(): void {
    const weapon = this.hero.weaponProfile();
    const sword = weapon?.kind === 'long_sword' || weapon?.kind === 'short_sword';
    const rec = this.input.rec;
    const mode = this.settings.swordControl;
    rec.rightMode = !weapon ? 'gesture' : !sword || mode === 'relative' ? 'stick' : mode === 'gestures' ? 'sword' : 'analog';
    rec.aimRadius = rec.rightMode === 'analog' ? 60 / this.settings.bladeSens : 60;
    if (rec.rightMode === 'sword') {
      const yaw = this.hero.motor.heading;
      const m = this.renderer.rig.camera.matrixWorld.elements;
      const lateral = Math.cos(yaw) * m[0] - Math.sin(yaw) * m[2];
      // Строго сбоку взмах виден в глубину. Не меняем сторону из-за покачивания на границе.
      if (Math.abs(lateral) > 0.2) rec.flipSwordSides = lateral < 0;
    }
  }

  private heroIntent(): void {
    const it = this.enc.hero.intent;
    if (this.replay) {
      frameToIntent(this.replay[this.replayIndex], it);
      this.replayIndex++;
      return;
    }
    // события касания и кнопок до отсечки этого тика (кадр с несколькими тиками делит их по времени событий)
    const after = Math.max(0, this.ticksLeft - 1);
    this.syncAttackMode();
    this.input.beginTick(after, DT * 1000);
    if (this.enc.outcome) {
      // после исхода ввод героя не управляет боем
      this.input.drain(this.cmdBuf);
      it.active = false;
      it.mag = 0;
      it.armed = false;
      it.aimActive = false;
      it.aimX = 0;
      it.aimY = 0;
      it.aimDX = 0;
      it.aimDY = 0;
      it.aimSpan = 0;
      it.aimSpeed = 0;
      this.input.consumeAim();
      return;
    }
    const s = this.input.state;
    it.active = s.active;
    it.mag = s.active ? s.mag : 0;
    if (s.active && s.mag > 0) it.dir.set(s.dx, 0, s.dy).normalize();
    const armed = !!this.enc.hero.caps.weaponHand;
    it.guidedSword = this.input.rec.rightMode === 'sword';
    it.swordStick = this.input.rec.rightMode === 'analog';
    it.legacyStickMode = null;
    // ход пальца за этот тик потребляется один раз; клавиши I/J/K/L — скоростной канал
    const a = this.input.consumeAim(after, DT * 1000);
    const k = armed ? this.input.aimUnit() * (this.settings.bladeSens ?? 1) : 0;
    it.aimActive = armed && (a.active || a.keyX !== 0 || a.keyY !== 0 || this.input.aimKeysHeld);
    it.aimDX = a.dx * k;
    it.aimDY = -a.dy * k;
    it.aimSpan = a.span;
    it.aimSpeed = armed && a.active ? a.speed * k : 0;
    it.aimSeq = a.seq;
    it.aimX = armed ? a.keyX : 0;
    it.aimY = armed ? -a.keyY : 0;
    // экранное «вправо» — правая ось камеры на полу: кисть идёт вправо по экрану при любом развороте бойца
    const cm = this.renderer.rig.camera.matrixWorld.elements;
    const crl = Math.hypot(cm[0], cm[2]);
    it.aimRX = crl > 1e-6 ? cm[0] / crl : 1;
    it.aimRZ = crl > 1e-6 ? cm[2] / crl : 0;
    if (it.swordStick && a.active) {
      const pad = this.input.rec.aim;
      it.aimX = pad.dx * pad.mag;
      it.aimY = -pad.dy * pad.mag;
    }
    // положение камеры: экранный ход цели и движение рабочей точки — в перспективе кадра
    const cpos = this.renderer.rig.camera.position;
    it.aimCam = true;
    it.aimCX = cpos.x;
    it.aimCY = cpos.y;
    it.aimCZ = cpos.z;
    it.armed = !this.input.rec.hasAimPad && this.input.armed;
    // одноразовые команды: по одной каждого вида за тик, быстрый тап между тиками не теряется
    for (const c of this.input.drain(this.cmdBuf)) {
      if (c.kind === 'attack') it.attack = c.dir;
      else if (c.kind === 'parry') it.parry = true;
      else if (c.kind === 'pickup') it.pickup = true;
      else if (c.kind === 'drop') it.drop = true;
    }
    if (this.recording) this.recording.push(intentToFrame(it));
  }

  /** Один фиксированный тик игровых часов. */
  private tick(): void {
    this.heroIntent();
    this.enc.preTick(DT);
    this.sim.tick();
    this.enc.postTick(DT);
    this.handleEvents(this.sim.events);
    const req = this.sim.combat.hitstopRequest;
    this.sim.combat.hitstopRequest = 0;
    if (req > 0) this.applyHitstop(req);
  }

  /**
   * Остановка времени по уровням; близкие сигналы одного обмена объединяются по важности:
   * в пределах 0.3 с добавляется только превышение над уже применённым уровнем.
   */
  private applyHitstop(req: number): void {
    const t = this.sim.time;
    const same = t - this.exchange.at < 0.3;
    const add = same ? req - this.exchange.level : req;
    if (add > 0.004) {
      this.hitstop = Math.max(this.hitstop, add);
      this.hitstopLog.push({ t, s: add });
      if (this.hitstopLog.length > 50) this.hitstopLog.shift();
    }
    this.exchange = { at: t, level: same ? Math.max(this.exchange.level, req) : req };
  }

  private handleEvents(events: SimEvent[]): void {
    this.renderer.handleEvents(events);
    const heroId = this.enc.hero.id;
    for (const e of events) {
      // кадр удерживает область сильного контакта: проруб, тяжёлое попадание, отделение
      if (e.type === 'hit' && (e.cut === 'deep' || e.heavy)) this.contactHold = { fighter: e.fighter, pos: e.pos.clone(), until: this.sim.time + 1.3, piece: null };
      if (e.type === 'sever') this.contactHold = { fighter: e.fighter, pos: e.pos.clone(), until: this.sim.time + 2.2, piece: e.segs[0] ?? null };
      switch (e.type) {
        case 'clash': {
          const mine = e.attacker === heroId || e.defender === heroId;
          if (e.kind === 'parry') {
            this.audio.parry(e.intensity);
            if (e.defender === heroId) this.parrySeen = true;
            if (mine) this.vibrate(28);
          } else if (e.kind === 'block') {
            this.audio.shield(e.intensity, e.heavy);
            if (mine) this.vibrate(14);
          } else {
            this.audio.clang(e.intensity, e.heavy);
            if (mine && e.intensity > 0.5) this.vibrate(12);
          }
          break;
        }
        case 'hit': {
          const solidCut = e.by === heroId && e.source === 'weapon' && e.cut === 'deep' && e.intensity >= 0.75
            && this.hero.intent.swordStick && !this.hero.intent.legacyStickMode
            && this.hero.weaponProfile()?.kind === 'long_sword';
          if (solidCut) this.sim.combat.hitstopRequest = Math.max(this.sim.combat.hitstopRequest, 0.036);
          // звук по результату контакта кромки: след — короткий шорох, проруб — тяжёлый рубящий;
          // отделение звучит своим событием
          if (e.cut === 'sever') {
            if (e.fighter === heroId) this.hud.injure(e.seg, this.sim.time);
            break;
          }
          if (e.torsoImpact) this.audio.torsoImpact(e.torsoImpact);
          if (e.cut) {
            if (e.armored) this.audio.armorHit(e.intensity * (e.cut === 'mark' ? 0.55 : 1), e.cut === 'deep');
            else if (e.cut === 'mark') this.audio.slice(e.intensity);
            else this.audio.chop(e.intensity, solidCut || !!e.torsoImpact);
          } else if (e.source === 'weapon') this.audio.hammer(e.intensity, e.armored);
          else this.audio.punch(e.intensity);
          if (e.fighter === heroId) {
            this.hud.injure(e.seg, this.sim.time);
            this.vibrate(e.cut === 'mark' ? 10 : e.heavy ? 45 : 25);
          } else if (e.by === heroId && e.torsoImpact) this.vibrate(Math.round(15 + 13 * e.torsoImpact));
          else if (e.by === heroId && (e.heavy || e.cut === 'deep')) this.vibrate(solidCut ? 24 : 15);
          break;
        }
        case 'sever':
          this.audio.sever();
          if (e.fighter === heroId) {
            this.hud.injure(e.seg, this.sim.time);
            this.vibrate(70);
          } else if (e.by === heroId) this.vibrate(30);
          break;
        case 'disarm':
          this.audio.gripLoss();
          break;
        case 'itemFloor':
          this.audio.itemFloor(e.intensity, e.kind === 'hammer' || e.kind === 'round_shield');
          break;
        case 'swing':
          this.audio.whoosh(e.heavy, e.speed);
          break;
        case 'step':
          if (e.fighter === heroId) this.audio.step();
          break;
        case 'pickup':
          this.audio.pickup();
          break;
        case 'status':
          if (e.status !== 'active') this.audio.fall();
          break;
        default:
          break;
      }
    }
  }

  private vibrate(ms: number): void {
    if (!this.settings.vibration) return;
    try {
      navigator.vibrate?.(ms);
    } catch {
      /* ignore */
    }
  }

  /**
   * Точки кадра: головы, стопы и рабочая зона оружия героя и ближайших соперников.
   * Оружие учитывается устойчивой «оболочкой» досягаемости вокруг груди, а не мгновенным
   * положением конца — так кадр не прыгает на каждом взмахе, а концы клинков остаются видны.
   */
  /** Удержание области сильного контакта в кадре. */
  private contactHold: { fighter: number; pos: THREE.Vector3; until: number; piece: SegId | null } | null = null;

  private collectFramePoints(): THREE.Vector3[] {
    const hero = this.enc.hero;
    const out: THREE.Vector3[] = [];
    const add = (f: Fighter) => {
      const r = f.rag.seg;
      if (out.length + 5 > this.framePts.length) return;
      const pel = r.pelvis.cache.pos;
      if (r.head.attached) out.push(this.framePts[out.length].copy(r.head.cache.pos).setY(r.head.cache.pos.y + 0.18));
      else out.push(this.framePts[out.length].copy(pel).setY(pel.y + 0.6));
      out.push(this.framePts[out.length].copy(pel).setY(0));
      const prof = f.weaponProfile();
      const reach = prof ? prof.reach : 0.45;
      const c = r.chest.attached ? r.chest.cache.pos : pel;
      const w = 0.25 + reach * 0.5;
      out.push(this.framePts[out.length].set(c.x - w, Math.max(c.y, 0.4) + reach * 0.3, c.z));
      out.push(this.framePts[out.length].set(c.x + w, Math.max(c.y, 0.4) + reach * 0.3, c.z));
      // Рубящий начинается над головой. Оставляем место под весь замах ещё до свайпа.
      const guided = f === hero && (this.input.rec.rightMode === 'sword' || this.input.rec.rightMode === 'analog');
      if (guided && f.motor.mode === 'stand') {
        out.push(this.framePts[out.length].set(c.x, c.y + 0.45 + reach, c.z));
      }
      const it = f.caps.weaponHand ? f.hands[f.caps.weaponHand] : null;
      if (it && out.length < this.framePts.length) {
        const p = this.framePts[out.length].copy(it.profile.activeB).multiplyScalar(guided ? 1 : 0.65);
        out.push(it.cache.localToWorld(p, p));
      }
    };
    add(hero);
    const foes = this.enc.enemies.filter((e) => e.status === 'active').sort((a, b) => a.distTo(hero) - b.distTo(hero));
    for (const f of foes.slice(0, 2)) add(f);
    // только что выведенный соперник остаётся в кадре до итогов
    if (foes.length === 0) {
      const last = this.enc.enemies.slice().sort((a, b) => a.distTo(hero) - b.distTo(hero))[0];
      if (last) add(last);
    }
    // после сильного попадания: точка контакта, стопы поражённого и отделённая часть остаются в кадре
    const hold = this.contactHold;
    if (hold && this.sim.time < hold.until) {
      const f = this.sim.fighterById(hold.fighter);
      if (out.length < this.framePts.length) out.push(this.framePts[out.length].copy(hold.pos));
      if (f) {
        for (const id of ['footL', 'footR'] as const) {
          const s = f.rag.seg[id];
          if (s.attached && out.length < this.framePts.length) out.push(this.framePts[out.length].copy(s.cache.pos).setY(0));
        }
      }
      if (hold.piece && out.length < this.framePts.length) {
        const s = f?.rag.seg[hold.piece];
        // отделённая часть — пока лежит недалеко от схватки
        if (s && s.cache.pos.distanceTo(f!.pelvisPos()) < 3.5) out.push(this.framePts[out.length].copy(s.cache.pos));
      }
    }
    return out;
  }

  private updateCamera(dt: number, instant = false): void {
    const hero = this.enc.hero;
    this.renderer.rig.frame(dt, this.collectFramePoints(), _v.copy(hero.pelvisPos()), instant);
  }

  /** Кадр: realDt — реальное время кадра. */
  frame(realDt: number): void {
    const t0 = performance.now();
    // после длинного фонового перерыва — сброс накопителя
    if (realDt > 0.25) {
      realDt = DT;
      this.acc = 0;
    }
    if (!this.paused) {
      if (this.hitstop > 0) {
        // короткая остановка: ввод копится в очереди, окна отбива в игровых часах не удлиняются
        this.hitstop -= realDt;
      } else if (this.stepMode) {
        while (this.stepRequests > 0) {
          this.stepRequests--;
          this.tick();
        }
        this.acc = 0;
      } else {
        this.acc += realDt;
        let steps = 0;
        const planned = Math.min(MAX_CATCHUP_STEPS, Math.floor(this.acc / DT + 1e-6));
        while (this.acc >= DT && steps < MAX_CATCHUP_STEPS) {
          this.ticksLeft = Math.max(1, planned - steps);
          this.tick();
          this.acc -= DT;
          steps++;
          if (this.hitstop > 0) break;
        }
        if (steps >= MAX_CATCHUP_STEPS) this.acc = Math.min(this.acc, DT);
        this.ticksLeft = 1;
      }
    }
    // события, не доставшиеся тикам (кадр без тиков), — в распознаватель: HUD показывает пальцы сразу
    this.syncAttackMode();
    this.input.flushAll();
    const alpha = this.paused || this.stepMode || this.hitstop > 0 ? 1 : Math.min(1, this.acc / DT);
    this.updateCamera(realDt);
    this.renderer.render(alpha, realDt, this.sim.time);
    this.updateHud();
    this.updateTutorial(realDt);
    if (this.enc.outcomeReady && !this.outcomeNotified) {
      this.outcomeNotified = true;
      this.input.cancelAll();
      if (this.enc.outcome === 'victory') this.audio.victory();
      else this.audio.defeat();
      this.hooks.onOutcome(this);
    }
    this.frameTimes.push(performance.now() - t0);
    if (this.frameTimes.length > 600) this.frameTimes.shift();
  }

  private updateHud(): void {
    const hero = this.enc.hero;
    const enemy = this.enc.enemies.filter((e) => e.status === 'active').sort((a, b) => a.distTo(hero) - b.distTo(hero))[0] ?? null;
    this.hud.setWaves(this.enc.totalWaves, this.enc.waveIndex);
    const round = this.enc.round;
    if (round) {
      const clock = round.overtime ? 'Ещё ' + round.remaining + ' с' : round.remaining + ' с';
      const msg = this.enc.previousScore && round.remaining >= round.seconds - 1
        ? 'Волна выиграна  ' + this.enc.previousScore
        : 'Вы ' + round.hero + '  ·  ' + clock + '  ·  ' + (this.enc.enemies.length > 1 ? 'Враги ' : 'Враг ') + round.opponents;
      this.hud.setGoal(msg, round.overtime);
    } else if (this.enc.objectiveDone) this.hud.setGoal('Мечник обезоружен', true);
    else if (this.cfg.setup.objective === 'disarm') {
      const hand = enemy?.caps.weaponHand;
      const loose = hand && enemy.grip[hand] < 0.5 * enemy.gripMax;
      this.hud.setGoal(loose ? 'Хват ослаб · выбей меч' : 'Цель — обезоружить мечника', !!loose);
    }
    // контекстное действие: «Взять» при доступной рукояти, «Бросить» — удержанием
    let mode: 'take' | 'drop' | null = null;
    if (hero.status === 'active' && !this.enc.outcome) {
      // «Взять» появляется в досягаемости и держится чуть дальше: кнопка не мигает на краю, пока палец к ней идёт
      // (тянущийся боец сам делает шаг к предмету)
      if (!hero.caps.weaponHand && hero.caps.freeHand && reachableItem(this.sim, hero, this.hudPickup === 'take' ? PICKUP_HOLD : PICKUP_SHOW)) mode = 'take';
      else if (hero.caps.weaponHand || hero.caps.shieldHand) mode = 'drop';
    }
    this.hudPickup = mode;
    this.hud.setPickup(mode);
    this.hud.setParryKind(hero.caps.weaponHand ? (hero.weaponProfile()?.parry ? 'parry' : 'block') : hero.caps.shieldHand ? 'shield' : 'block');
    // индикаторы внекадровой угрозы
    const edges: { x: number; y: number; ang: number }[] = [];
    const W = window.innerWidth, Hh = window.innerHeight;
    for (const e of this.enc.enemies) {
      if (e.status !== 'active') continue;
      const p = this.renderer.rig.project(this.tmp.copy(e.pelvisPos()).setY(1));
      if (p.z > 1 || p.x < 0.02 || p.x > 0.98 || p.y < 0.05 || p.y > 0.95) {
        const cx = 0.5, cy = 0.5;
        let dx = p.x - cx, dy = p.y - cy;
        if (p.z > 1) { dx = -dx; dy = -dy; }
        const k = 0.44 / Math.max(Math.abs(dx), Math.abs(dy), 1e-3);
        const ex = cx + dx * k, ey = cy + dy * k;
        edges.push({ x: ex * W, y: ey * Hh, ang: Math.atan2(dy, dx) + Math.PI / 2 });
      }
    }
    this.hud.update(this.sim.time, this.input.state, this.input.rec, hero, enemy, edges);
  }

  /** Обучение: короткие подсказки по очереди, исчезают при действии. */
  private updateTutorial(dt: number): void {
    const tut = this.cfg.tutorial;
    const hero = this.enc.hero;
    if (this.cfg.missionId === 2 && this.enc.round && this.sim.time < 3.5 && !this.enc.outcome) {
      this.hud.showHint('Чистый удар или точный отбив даёт одно очко');
      return;
    }
    if (!tut || this.enc.outcome) {
      this.hud.showHint('');
      return;
    }
    this.tutorialT += dt;
    if (tut === 'm1') {
      if (this.tutorialStage === 0) {
        const analog = this.input.rec.rightMode === 'analog';
        const walk = this.settings.mirrorHud ? 'Правый палец — ходьба' : 'Левый палец — ходьба';
        this.hud.showHint(analog ? 'Для бокового удара коснись края круга меча' : walk);
        if (analog ? this.input.rec.aim.active : hero.motor.distance > 1.0) {
          this.tutorialStage = 1;
          this.tutorialT = 0;
        }
      } else if (this.tutorialStage === 1) {
        this.hud.showHint(ATTACK_HINTS[this.input.rec.rightMode][0]);
        if (hero.arms.arcsStarted > 0) {
          this.tutorialStage = 2;
          this.tutorialT = 0;
        }
      } else if (this.tutorialStage === 2) {
        this.hud.showHint(ATTACK_HINTS[this.input.rec.rightMode][1]);
        if (this.tutorialT > 6 || hero.arms.arcsStarted > 1) {
          this.tutorialStage = 3;
          this.tutorialT = 0;
        }
      } else if (this.tutorialStage === 3 && this.cfg.setup.objective === 'disarm' && hero.caps.weaponHand) {
        // учебная цель: бить по руке и мечу соперника
        this.hud.showHint(this.tutorialT < 5 ? 'Бей по руке и мечу мечника — выбей меч' : '');
      } else {
        this.hud.showHint('');
      }
    } else if (tut === 'm3') {
      const foe = this.enc.enemies[0];
      const show = foe && foe.status === 'active' && (foe.arms.isPreparing() || foe.arms.isAttacking()) && !this.parrySeen;
      this.hud.showHint(show ? 'Жми «Отбив» перед встречей клинков' : '');
      this.hud.highlightParry(!!show);
    } else if (tut === 'm5') {
      this.hud.showHint(this.tutorialT < 5 ? 'Попробуй боковой удар в обход щита' : '');
    }
  }

  frameStats(): { p50: number; p95: number } {
    const a = [...this.frameTimes].sort((x, y) => x - y);
    if (a.length === 0) return { p50: 0, p95: 0 };
    return { p50: a[Math.floor(a.length * 0.5)], p95: a[Math.floor(a.length * 0.95)] };
  }

  dispose(): void {
    this.renderer.detach();
    this.sim.dispose();
    this.hud.dispose();
  }
}
