import * as THREE from 'three';
import { DT, MAX_CATCHUP_STEPS } from '../sim/constants';
import { Simulation, SimEvent } from '../sim/Simulation';
import { Encounter, EncounterSetup } from '../sim/encounter/Encounter';
import { reachableItem } from '../sim/ai/AIBrain';
import { Fighter } from '../sim/fighter/Fighter';
import { Intent, copyIntent, makeIntent } from '../sim/fighter/Intent';
import { GameRenderer } from '../render/GameRenderer';
import { ArenaId } from '../render/arenas';
import { AudioSys } from '../audio/AudioSys';
import { PointerInput } from '../input/PointerInput';
import { Hud } from '../ui/Hud';
import type { Settings } from '../save/Save';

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
}

const ARENA_RADIUS = 6.5;

/**
 * Игровая сессия одного боя: фиксированный шаг 60 Гц с накопителем и интерполяцией,
 * не более четырёх догоняющих шагов, сброс накопителя после фонового перерыва.
 */
export class Battle {
  readonly cfg: BattleConfig;
  sim!: Simulation;
  enc!: Encounter;
  private acc = 0;
  paused = false;
  hitstop = 0;
  private outcomeNotified = false;
  readonly hud: Hud;
  /** Запись тиков ввода героя для воспроизведения. */
  recording: Intent[] | null = null;
  replay: Intent[] | null = null;
  private replayIndex = 0;
  stepMode = false;
  private stepRequests = 0;
  private pendingPickup = false;
  private pendingDrop = false;
  private tutorialStage = 0;
  private tutorialT = 0;
  private parrySeen = false;
  private readonly tmp = new THREE.Vector3();
  frameTimes: number[] = [];

  constructor(
    cfg: BattleConfig,
    private renderer: GameRenderer,
    private audio: AudioSys,
    private input: PointerInput,
    hudParent: HTMLElement,
    private hooks: BattleHooks,
    private settings: Settings,
  ) {
    this.cfg = cfg;
    this.hud = new Hud(hudParent, {
      onPause: () => this.hooks.onPause(this),
      onHeight: () => this.audio.ui(),
      onPickup: () => {
        this.pendingPickup = true;
      },
      onDrop: () => {
        this.pendingDrop = true;
      },
    });
    this.hud.setMirror(settings.mirrorHud);
    this.build();
  }

  private build(): void {
    this.sim = new Simulation({ arena: { radius: ARENA_RADIUS, curbHeight: 0.5 }, seed: this.cfg.setup.seed });
    this.enc = new Encounter(this.sim, this.cfg.setup);
    this.enc.start();
    this.renderer.setArena(this.cfg.arena, ARENA_RADIUS);
    this.renderer.attach(this.sim);
    this.renderer.heroId = this.enc.hero.id;
    this.renderer.rig.snap(this.enc.hero.pelvisPos());
    this.updateCamera(0, true);
    this.hud.setLevel(this.cfg.label);
    this.hud.setWaves(this.enc.totalWaves, 0);
    this.acc = 0;
    this.outcomeNotified = false;
    this.tutorialStage = 0;
    this.tutorialT = 0;
    if (this.cfg.tutorial === 'm5') this.hud.highlightHeight(0);
  }

  get hero(): Fighter {
    return this.enc.hero;
  }

  /** «Повторить»: полностью пересоздать мир, без накопления тел и слушателей. */
  restart(): void {
    this.renderer.detach();
    this.sim.dispose();
    this.paused = false;
    this.hitstop = 0;
    this.replayIndex = 0;
    this.build();
  }

  setPaused(p: boolean): void {
    this.paused = p;
    if (p) this.input.cancel();
  }

  requestStep(): void {
    this.stepRequests++;
  }

  private heroIntent(): void {
    const it = this.enc.hero.intent;
    if (this.replay) {
      const src = this.replay[this.replayIndex];
      if (src) copyIntent(it, src);
      else {
        it.active = false;
        it.mag = 0;
      }
      this.replayIndex++;
      return;
    }
    const s = this.input.state;
    it.active = s.active;
    it.mag = s.active ? s.mag : 0;
    if (s.active && s.mag > 0) it.dir.set(s.dx, 0, s.dy).normalize();
    it.height = this.hud.height;
    it.cancelled = !s.active && s.cancelled;
    if (this.pendingPickup) {
      it.pickup = true;
      this.pendingPickup = false;
    }
    if (this.pendingDrop) {
      it.drop = true;
      this.pendingDrop = false;
    }
    if (this.recording) {
      const c = makeIntent();
      copyIntent(c, it);
      this.recording.push(c);
    }
  }

  /** Один фиксированный тик игровых часов. */
  private tick(): void {
    this.heroIntent();
    // подбор/бросок по намерению
    for (const f of this.sim.fighters) {
      if (f.status !== 'active') continue;
      if (f.intent.pickup && !f.arms.reachItem) {
        const r = reachableItem(this.sim, f);
        if (r) f.arms.startPickup(r.item, r.hand);
      }
      if (f.intent.drop) {
        const hnd = f.caps.weaponHand ?? f.caps.shieldHand;
        if (hnd) {
          f.releaseItem(hnd, this.sim.time);
          f.refreshCaps(this.sim.time);
        }
      }
    }
    this.enc.preTick(DT);
    this.sim.tick();
    this.enc.postTick(DT);
    this.handleEvents(this.sim.events);
    if (this.sim.combat.hitstopRequest > 0) {
      // на точном парировании придержать визуальную отдачу 35–50 мс (единые игровые часы)
      this.hitstop = Math.max(this.hitstop, this.sim.combat.hitstopRequest);
      this.sim.combat.hitstopRequest = 0;
    }
  }

  private handleEvents(events: SimEvent[]): void {
    this.renderer.handleEvents(events);
    const heroId = this.enc.hero.id;
    for (const e of events) {
      switch (e.type) {
        case 'clash':
          if (e.material === 'shield') this.audio.shield(e.intensity);
          else this.audio.clang(e.intensity, e.parry);
          if (e.parry && (e.defender === heroId)) {
            this.parrySeen = true;
            this.vibrate(25);
          }
          break;
        case 'hit':
          if (e.source === 'weapon' && e.dmg === 'cut') this.audio.cut(e.intensity);
          else if (e.source === 'weapon') this.audio.hammer(e.intensity);
          else this.audio.punch(e.intensity);
          if (e.fighter === heroId) {
            this.hud.injure(e.seg, this.sim.time);
            this.vibrate(30);
          }
          break;
        case 'sever':
          this.audio.sever();
          if (e.fighter === heroId) {
            this.hud.injure(e.seg, this.sim.time);
            this.vibrate(60);
          }
          break;
        case 'swing':
          this.audio.whoosh(e.heavy);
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

  private updateCamera(dt: number, instant = false): void {
    const hero = this.enc.hero;
    const hp = this.tmp.copy(hero.rag.seg.pelvis.cache.pos);
    const threats = this.enc.enemies
      .filter((e) => e.status === 'active')
      .sort((a, b) => a.distTo(hero) - b.distTo(hero))
      .map((e) => e.pelvisPos().clone());
    this.renderer.rig.update(dt, hp.clone(), threats, instant);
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
        while (this.acc >= DT && steps < MAX_CATCHUP_STEPS) {
          this.tick();
          this.acc -= DT;
          steps++;
          if (this.hitstop > 0) break;
        }
        if (steps >= MAX_CATCHUP_STEPS) this.acc = Math.min(this.acc, DT);
      }
    }
    const alpha = this.paused || this.stepMode ? 1 : Math.min(1, this.acc / DT);
    this.updateCamera(realDt);
    this.renderer.render(alpha, realDt, this.sim.time);
    this.updateHud();
    this.updateTutorial(realDt);
    if (this.enc.outcomeReady && !this.outcomeNotified) {
      this.outcomeNotified = true;
      this.input.cancel();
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
    // подбор
    let mode: 'take' | 'drop' | null = null;
    if (hero.status === 'active') {
      if (!hero.caps.weaponHand && hero.caps.freeHand && reachableItem(this.sim, hero)) mode = 'take';
      else if (hero.caps.weaponHand) mode = 'drop';
    }
    this.hud.setPickup(mode);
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
    this.hud.update(this.sim.time, this.input.state, hero, enemy, edges);
  }

  /** Обучение: короткие подсказки по очереди, исчезают при действии. */
  private updateTutorial(dt: number): void {
    const tut = this.cfg.tutorial;
    const hero = this.enc.hero;
    if (!tut || this.enc.outcome) {
      this.hud.showHint('');
      return;
    }
    this.tutorialT += dt;
    if (tut === 'm1') {
      if (this.tutorialStage === 0) {
        this.hud.showHint('Веди пальцем, чтобы двигаться');
        if (hero.motor.distance > 1.2) {
          this.tutorialStage = 1;
          this.tutorialT = 0;
        }
      } else if (this.tutorialStage === 1) {
        this.hud.showHint('Отпусти, чтобы поднять меч');
        if (hero.arms.wState === 'raise' || (hero.arms.wState === 'guard' && this.tutorialT > 0.5 && !hero.intent.active)) {
          this.tutorialStage = 2;
          this.tutorialT = 0;
        }
      } else {
        this.hud.showHint('');
      }
    } else if (tut === 'm3') {
      const foe = this.enc.enemies[0];
      const show = foe && foe.status === 'active' && (foe.arms.wState === 'strike' || foe.arms.wState === 'side') && !this.parrySeen;
      this.hud.showHint(show ? 'Отпусти перед встречей клинков' : '');
    } else if (tut === 'm5') {
      this.hud.showHint(this.tutorialT < 4 ? 'Выбери высоту удара: «Н» — низ' : '');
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
