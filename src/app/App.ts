import { FriendDuel } from './FriendDuel';
import { duelSetup } from '../duel/Round';
import { ArenaRecord, Series } from './Series';
import { planRound, type Kit } from '../sim/encounter/Endless';
import { lobby, rest, result } from '../ui/Endless';
import { GameRenderer } from '../render/GameRenderer';
import { SoundLab } from '../ui/SoundLab';
import { presets, channelIds, channels, type Preset } from '../audio/AudioManifest';
import { AudioSys } from '../audio/AudioSys';
import { TouchControls } from '../input/TouchControls';
import { SaveStore } from '../save/Save';
import { Battle, BattleConfig } from './Battle';
import { MISSIONS, missionById } from '../sim/encounter/missions';
import { ARENA_THEMES, ArenaId } from '../render/arenas';
import { PhysicsDebug } from '../ui/PhysicsDebug';
import { Movement } from '../ui/Movement';
import { Anatomy } from '../ui/Anatomy';
import { icon, menuButton } from '../ui/Insignia';
import { button, h } from '../ui/dom';
import { ITEM_PROFILES, ItemKind } from '../sim/items/profiles';
import { Behavior, BEHAVIORS, FighterSpec, Resilience } from '../sim/fighter/profiles';
import { LimbSide, SegId } from '../sim/body/skeleton';

type Screen = 'duel' | 'endless' | 'menu' | 'missions' | 'weapons' | 'training' | 'settings' | 'battle';

export interface TrainingConfig {
  behavior: Behavior;
  resilience: Resilience;
  left: ItemKind | '';
  right: ItemKind | '';
  armorChest: boolean;
  armorPauldronL: boolean;
  armorPauldronR: boolean;
  dominant: 'left' | 'right';
  heroDominant: 'left' | 'right';
  passive: boolean;
  arena: ArenaId;
  /** Пустая тренировка: без соперника, проверка управления. */
  empty: boolean;
}

export class App {
  readonly canvas: HTMLCanvasElement;
  readonly surface: HTMLElement;
  readonly ui: HTMLElement;
  readonly renderer: GameRenderer;
  private lab?: SoundLab;
  private duel?: FriendDuel;
  readonly audio = new AudioSys();
  readonly input: TouchControls;
  private rotateEl: HTMLElement | null = null;
  /** Бой поставлен на паузу поворотом в портрет (не игроком). */
  private rotatePaused = false;
  readonly record = new ArenaRecord();
  private series?: Series;
  readonly save = new SaveStore();
  battle: Battle | null = null;
  screen: Screen = 'menu';
  private screenEl: HTMLElement | null = null;
  private overlayEl: HTMLElement | null = null;
  private last = performance.now();
  private trainingCfg: TrainingConfig = {
    behavior: 'swordsman', resilience: 0, left: '', right: 'long_sword', armorChest: false, armorPauldronL: false,
    armorPauldronR: false, dominant: 'right', heroDominant: 'right', passive: false, arena: 'yard', empty: false,
  };
  private physics?: PhysicsDebug;
  private benchEl: HTMLElement | null = null;
  /** Неудачи подряд по боям в текущей сессии. */
  private readonly failStreak = new Map<number, number>();
  /** Бой, к которому вернуться из тренировки. */
  private returnMission = 0;
  private perfEl: HTMLElement | null = null;
  readonly params = new URLSearchParams(location.search);

  constructor(root: HTMLElement) {
    this.canvas = h('canvas', { id: 'game' });
    this.surface = h('div', { id: 'surface' });
    this.ui = h('div', { id: 'ui' });
    root.append(this.canvas, this.surface, this.ui);
    this.renderer = new GameRenderer(this.canvas);
    this.input = new TouchControls(this.surface);
    // покадровая съёмка: время касаний идёт по ровному шагу кадров, а не по часам браузера
    if (this.manual) this.input.clock = () => this.captureMs;
    this.input.onPauseKey = () => {
      if (this.duel) return this.duel.surrender();
      if (this.battle && !this.battle.paused && !this.battle.enc.outcome) this.openPause();
    };
    this.applySettings();
    const onResize = () => {
      this.renderer.resize();
      this.input.resize();
      this.checkOrientation();
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', () => setTimeout(onResize, 150));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.audio.suspend();
        if (!this.duel && this.battle && !this.battle.paused && !this.battle.enc.outcome) this.openPause();
      } else this.audio.resume();
    });
    let fsTried = false;
    const unlock = () => {
      this.audio.unlock();
      // полноэкранный режим включается только по жесту пользователя — один раз после загрузки
      if (!fsTried && this.save.data.settings.fullscreen && !document.fullscreenElement) this.enterFullscreen();
      fsTried = true;
    };
    window.addEventListener('pointerdown', unlock, { capture: true });
    window.addEventListener('keydown', unlock, { capture: true });
    window.addEventListener('click', e => {
      if (!this.battle && !this.lab && (e.target as Element)?.closest?.('button')) this.audio.play('ui');
    }, {capture:true});
    if (this.params.has('perf')) {
      this.perfEl = h('div', { class: 'perf' });
      document.body.append(this.perfEl);
    }
    const m = this.params.get('mission');
    const tr = this.params.get('training');
    if (this.params.has('duel')) this.showDuel(this.params.get('duel')!);
    else if (this.params.has('challenge')) this.showEndless(this.params.get('challenge')!,this.params.get('score'));
    else if (m) this.startMission(Number(m));
    else if (tr !== null) {
      // ?training[=боец|none]&arena=…&passive=1 — сразу тренировочная дуэль или пустая тренировка
      const c = this.trainingCfg;
      c.empty = tr === 'none';
      if (tr && tr in BEHAVIORS && tr !== 'hero') c.behavior = tr as Behavior;
      const ar = this.params.get('arena');
      if (ar === 'yard' || ar === 'foundry' || ar === 'terrace') c.arena = ar;
      c.passive = this.params.get('passive') === '1';
      const foeW = this.params.get('foe');
      if (foeW !== null) c.right = foeW === 'long_sword' || foeW === 'round_shield' ? foeW : '';
      c.heroDominant = this.urlHeroHand();
      this.startTraining(tr === 'anatomy', tr === 'movement');
    } else this.showMenu();
    this.checkOrientation();
    requestAnimationFrame((t) => this.loop(t));
  }

  /** Узкий портрет на телефоне: просьба повернуть, бой на паузе, ввод отменён. */
  private isNarrowPortrait(): boolean {
    const w = window.innerWidth, hh = window.innerHeight;
    const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    return hh > w && (coarse || w < 600);
  }

  checkOrientation(): void {
    const portrait = this.isNarrowPortrait();
    if (portrait && !this.rotateEl) {
      this.rotateEl = h('div', { class: 'rotate' }, h('div', { class: 'phone' }), h('div', { class: 'rt' }, 'Альбомный режим'));
      document.body.append(this.rotateEl);
      this.input.cancelAll();
      if (this.duel) return this.duel.orientation(true);
      if (this.battle && !this.battle.paused && !this.battle.enc.outcome) {
        this.battle.setPaused(true);
        this.rotatePaused = true;
      }
    } else if (!portrait && this.rotateEl) {
      this.rotateEl.remove();
      this.rotateEl = null;
      this.duel?.orientation(false);
      // возвращение к тому же бою с новыми касаниями
      this.input.cancelAll();
      if (this.battle && this.rotatePaused && !this.overlayEl) this.battle.setPaused(false);
      this.rotatePaused = false;
    }
  }

  /** Полный экран; где API недоступен (iOS Safari для страниц), тихо ничего не делает. */
  enterFullscreen(): void {
    const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
    try {
      if (el.requestFullscreen) {
        void el.requestFullscreen({ navigationUI: 'hide' }).then(() => {
          // фиксация альбомной ориентации; при отказе API игра идёт в обычном альбомном окне
          const o = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
          o?.lock?.('landscape').catch(() => undefined);
        }).catch(() => undefined);
      } else el.webkitRequestFullscreen?.();
    } catch {
      /* не поддерживается */
    }
  }

  exitFullscreen(): void {
    try {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    } catch {
      /* ignore */
    }
  }

  applySettings(): void {
    const s = this.save.data.settings;
    this.audio.configure(s);
    this.battle?.syncEffects();
    this.input.sensitivity = s.sensitivity;
    this.input.swipeThreshold = s.swipe;
    this.input.leftHanded = s.mirrorHud;
    this.renderer.rig.shakeScale = s.shake;
    this.renderer.configureGore(s.hitMarks ? s.gore : 0,s.detailed,s.organs,s.arenaBlood);
    if (!this.battle || this.renderer.quality !== s.quality) this.renderer.setQuality(s.quality);
    this.battle?.hud.setMirror(s.mirrorHud);
  }

  /** Покадровая съёмка (?capture): внутренний цикл не двигает время, кадры идут через stepFrame. */
  readonly manual = this.params.has('capture');

  /** Игровые часы покадровой съёмки, мс: касания получают время по ровному шагу кадров. */
  private captureMs = 0;

  /** Один кадр игры с заданным шагом (для записи ролика с ровной частотой). */
  stepFrame(dt: number): void {
    if (this.duel) return;
    this.captureMs += dt * 1000;
    this.tickFrame(dt);
  }

  private loop(now: number): void {
    const dt = Math.min(0.5, (now - this.last) / 1000);
    this.last = now;
    if (!this.manual || this.duel) this.tickFrame(dt);
    requestAnimationFrame((t) => this.loop(t));
  }

  private tickFrame(dt: number): void {
    // частота кадров для оценки скорости пальца: события касания приходят раз в кадр
    this.input.rec.noteFrame(dt * 1000);
    if (this.battle) {
      if (document.hidden && !this.manual) return;
      this.battle.frame(dt);
      this.duel?.frame();
      this.physics?.draw();
      if (this.perfEl && this.battle) {
        const st = this.battle.frameStats();
        const bodies = this.battle.sim.pw.world.bodies.len();
        this.perfEl.textContent = `кадр p50 ${st.p50.toFixed(1)} мс  p95 ${st.p95.toFixed(1)} мс\nтел ${bodies}  t ${this.battle.sim.time.toFixed(1)} c`
          + (this.duel?.diagnostics() ?? '');
      }
    }
  }

  /** Ведущая рука героя из адреса (?hero=left) — для проверки стойки обеими руками. */
  private urlHeroHand(): 'left' | 'right' {
    return this.params.get('hero') === 'left' ? 'left' : 'right';
  }

  heroSpec(dominant: 'left' | 'right' = 'right'): FighterSpec {
    const w = this.save.data.weapon;
    return {
      id: 'hero', behavior: 'hero', resilience: 2, dominantHand: dominant,
      equipment: dominant === 'right' ? { right: w } : { left: w }, name: 'Герой',
    };
  }

  // ---------- экраны ----------
  private setScreen(s: Screen, el: HTMLElement | null): void {
    this.lab?.dispose();
    this.lab = undefined;
    this.screen = s;
    if (s !== 'battle') this.input.enabled = false;
    this.canvas.hidden = s !== 'battle';
    this.screenEl?.remove();
    this.screenEl = el;
    if (el) this.ui.append(el);
    this.closeOverlay();
  }

  private closeOverlay(): void {
    this.overlayEl?.remove();
    this.overlayEl = null;
  }

  private showDuel(code?:string) {
    this.setScreen('duel',null);
    this.input.clock=null;
    this.duel = new FriendDuel(this.input,this.ui,(s,seat)=>{
      this.endBattle();
      this.setScreen('battle',null);
      this.battle=new Battle({
        arena:'yard',label:'Дуэль',setup:duelSetup(s.hands),duel:{seat,reverse:s.reverse},
      },this.renderer,this.audio,this.input,this.ui,{
        onPause:()=>this.duel?.surrender(),onOutcome:()=>{},
      },{...this.save.data.settings,swordControl:'analog',slowMotion:false,cinematic:false,partialCuts:false,momentReplay:false});
      return this.battle;
    },()=>this.showMenu());
    this.duel.start(code);
  }

  showMenu(): void {
    this.duel?.dispose();
    this.duel=undefined;
    if(this.manual)this.input.clock=()=>this.captureMs;
    this.endBattle();
    this.series = undefined;
    const d = this.save.data;
    const next = Math.min(d.unlocked, 12);
    const started = d.completed.length > 0;
    const action = started ? 'Продолжить' : 'Начать';
    const play = menuButton(action, 'duel', () => this.startMission(next));
    play.classList.add('primary');
    if (started) play.append(h('small',{},'Бой ' + String(next).padStart(2,'0')));
    else play.append(icon('arrow'));
    const el = h('div', { class: 'screen menu' },
      h('div',{ class:'title-page' },
        h('h1', { class: 'wordmark' }, 'FistsSteel'),
        h('nav', { class: 'menu-buttons' }, play,
          menuButton('Бесконечная арена', 'endless', () => this.showEndless()),
          menuButton('Дуэль с другом', 'friends', () => this.showDuel()),
          menuButton('Бои', 'arena', () => this.showMissions()),
          menuButton('Тренировка', 'target', () => this.showTraining()),
          menuButton('Оружие', 'blade', () => this.showWeapons()),
          menuButton('Настройки', 'gear', () => this.showSettings('menu')),
        )),
      h('div', {class:'embers', 'aria-hidden':true}, h('i'), h('i'), h('i')),
    );
    this.setScreen('menu', el);
  }

  private showEndless(code?: string, score?: string | null) {
    this.setScreen(
      'endless',
      lobby(
        this.record,
        (seed, target) => this.newSeries(seed, target),
        () => this.showMenu(),
        code,
        score,
      ),
    );
  }

  private newSeries(seed = Math.floor(Math.random() * 0x100000000), target?: number) {
    this.series = new Series(seed, this.record, target);
    this.startRound('sword');
  }

  private startRound(kit: Kit) {
    const run = this.series!;
    const plan = planRound(run.seed, run.champions + 1, kit);
    this.beginBattle({
      arena: plan.arena,
      setup: plan.setup,
      label: 'Бесконечная арена',
      series: run,
      offset: plan.offset,
    });
  }

  private finishSeries(reason: string) {
    const run = this.series!;
    this.endBattle();
    this.setScreen(
      'endless',
      result(
        run,
        reason,
        (same) => (same ? this.newSeries(run.seed, run.target) : this.newSeries()),
        () => this.showMenu(),
      ),
    );
  }

  showMissions(): void {
    const d = this.save.data;
    const grid = h('div', { class: 'chapters' });
    for (const id of ['yard','foundry','terrace'] as const) {
      const chapter = h('section', {class:'chapter '+id},h('h3',{},ARENA_THEMES[id].name));
      for (const m of MISSIONS.filter(m=>m.arena===id)) {
        const locked = m.id > d.unlocked;
        const done = d.completed.includes(m.id);
        const card = button('', 'mcard' + (locked ? ' locked' : done ? ' done' : ' current'), () => {
          if (!locked) this.startMission(m.id);
        });
        card.disabled = locked;
        card.setAttribute('aria-label',m.title + (locked ? ', закрыто' : done ? ', пройдено' : ''));
        card.append(h('span', { class: 'num' }, String(m.id).padStart(2,'0')),
          h('span',{},m.title),icon(locked ? 'lock' : done ? 'check' : 'arrow'));
        chapter.append(card);
      }
      grid.append(chapter);
    }
    const el = h('div', { class:'screen dim' },
      h('div', { class:'panel campaign' },
        h('header',{},h('h2',{},'Бои'),h('span',{},'Пройдено  ' + d.completed.length + ' / ' + MISSIONS.length),
          button('Назад','btn secondary back',()=>this.showMenu())),
        grid));
    this.setScreen('missions', el);
  }

  showWeapons(): void {
    this.endBattle();
    const practice = button('Испытать на манекене', 'btn accent', () => {
      this.trainingCfg.behavior = 'dummy';
      this.trainingCfg.passive = true;
      this.trainingCfg.empty = false;
      this.trainingCfg.right = '';
      this.trainingCfg.left = '';
      this.startTraining();
    });
    const panel = h('div', { class:'panel armory' },
      h('header',{},h('h2',{},'Оружие'),button('Назад','btn secondary back',()=>this.showMenu())),
      h('div',{class:'exhibit'},h('div',{class:'sword-art','aria-hidden':true})),
      h('div',{class:'row between'},h('h2',{},ITEM_PROFILES.long_sword.name),practice));
    this.setScreen('weapons', h('div', { class: 'screen dim' }, panel));
  }

  showSettings(from: 'menu' | 'pause'): void {
    const panel = h('div', {class:'panel settings'},
      h('header',{},h('h2',{},'Настройки'),
      button('Готово','btn accent',()=>{
        this.save.save();
        if (from === 'menu') this.showMenu();
        else this.openPause();
      })),
      h('div',{class:'cols'},...this.settingsControls()),
      !this.save.persistent ? h('div',{class:'small'},'Сохранение недоступно — прогресс хранится до закрытия вкладки.') : null);
    if (from === 'menu') this.setScreen('settings', h('div', { class: 'screen dim' }, panel));
    else this.showOverlay(h('div', { class: 'screen dim' }, panel));
  }

  private settingsControls(): HTMLElement[] {
    const s = this.save.data.settings;
    const chk = (label: string, get: () => boolean, set: (v: boolean) => void) => {
      const i = h('input', { type: 'checkbox' }) as HTMLInputElement;
      i.checked = get();
      i.addEventListener('change', () => {
        set(i.checked);
        this.applySettings();
        this.save.save();
      });
      i.addEventListener('pointerdown', (e) => e.stopPropagation());
      return h('label', { class: 'toggle' }, label, i);
    };
    const rng = (label: string, min: number, max: number, step: number, get: () => number, set: (v: number) => void) => {
      const i = h('input', { type: 'range', min, max, step }) as HTMLInputElement;
      i.value = String(get());
      i.addEventListener('input', () => {
        set(Number(i.value));
        this.applySettings();
      });
      i.addEventListener('change', () => this.save.save());
      i.addEventListener('pointerdown', (e) => e.stopPropagation());
      return h('label', { class: 'toggle' }, label, i);
    };
    const preset = h('select',{'aria-label':'Режим звука'});
    for (const [id,name] of Object.entries(presets)) preset.append(h('option',{value:id},name));
    preset.value=s.preset;
    preset.onchange=()=>{
      s.preset=preset.value as Preset;
      this.applySettings();
      this.save.save();
    };
    const levels = h('select',{'aria-label':'Жестокость'});
    ['Выключено','Умеренно','Жестоко','Экстремально'].forEach((label,i)=>{
      levels.append(h('option',{value:String(i)},label));
    });
    levels.value=String(s.gore);
    levels.onchange=()=>{
      s.gore=Number(levels.value) as typeof s.gore;
      s.hitMarks=s.gore>0;
      this.applySettings();
      this.save.save();
    };
    const sword = h('select');
    for (const [value, label] of [['analog', 'Свободный стик'], ['relative', 'Только кисть'], ['gestures', 'Удары по жестам']]) {
      sword.append(h('option', { value }, label));
    }
    sword.value = s.swordControl;
    sword.addEventListener('change', () => {
      s.swordControl = sword.value as typeof s.swordControl;
      this.applySettings();
      this.save.save();
    });
    const q = h('div', { class: 'seg' });
    for (const [k, l] of [['high', 'Высокое'], ['low', 'Низкое']] as const) {
      const b = button(l, s.quality === k ? 'on' : '', () => {
        s.quality = k;
        this.applySettings();
        this.save.save();
        for (const c of Array.from(q.children)) c.classList.toggle('on', c === b);
      });
      q.append(b);
    }
    return [
      chk('Полноэкранный режим', () => s.fullscreen, (v) => {
        s.fullscreen = v;
        if (v) this.enterFullscreen();
        else this.exitFullscreen();
      }),
      chk('Звук', () => s.sound, (v) => (s.sound = v)),
      rng('Громкость', 0, 1, 0.05, () => s.volume, v => s.volume = v),
      chk('Вибрация', () => s.vibration, (v) => (s.vibration = v)),
      chk('Аркадный финиш в кампании', () => s.arcadeFinish, (v) => (s.arcadeFinish = v)),
      rng('Тряска', 0, 1.5, 0.1, () => s.shake, (v) => (s.shake = v)),
      chk('Режим для левшей', () => s.mirrorHud, (v) => (s.mirrorHud = v)),
      rng('Чувствительность ходьбы', 0.75, 1.4, 0.05, () => s.sensitivity, (v) => (s.sensitivity = v)),
      h('label', { class: 'toggle' }, 'Управление мечом', sword),
      rng('Чувствительность кисти', 0.5, 1.8, 0.05, () => s.bladeSens, (v) => (s.bladeSens = v)),
      rng('Порог свайпа', 20, 28, 1, () => s.swipe, (v) => (s.swipe = v)),
      h('div', { class: 'toggle' }, 'Качество', q),
      h('section',{class:'gore-settings audio-settings'},
        h('label',{class:'toggle'},h('b',{},'Режим звука'),preset),
        chk('Записи вместо синтеза',()=>s.recordings,v=>s.recordings=v),
        ...channelIds.map(id=>rng(channels[id],0,1,.05,()=>s.mix[id],v=>s.mix[id]=v)),
        h('small',{},h('a',{href:'./AUDIO_CREDITS.md',target:'_blank',rel:'noopener'},'Авторы и лицензии аудиозаписей'))),
      h('section',{class:'gore-settings'},
        h('label',{class:'toggle'},h('b',{},'Жестокость'),levels),
        chk('Кровь на экране',()=>s.screenBlood,v=>s.screenBlood=v),
        chk('Внутренние органы',()=>s.organs,v=>s.organs=v),
        chk('Детализированные повреждения',()=>s.detailed,v=>s.detailed=v),
        chk('Кровь на арене',()=>s.arenaBlood,v=>s.arenaBlood=v),
        chk('Кинематографическая камера',()=>s.cinematic,v=>s.cinematic=v),
        this.battle?.cfg.series ? h('small',{},'В арене замедление всегда включено.') : chk('Замедление при ударе',()=>s.slowMotion,v=>s.slowMotion=v),
        chk('Повтор последнего момента',()=>s.momentReplay,v=>s.momentReplay=v),
        this.battle?.cfg.series ? h('small',{},'В арене частичные отсечения выключены.') : chk('Экспериментальные частичные отсечения',()=>s.partialCuts,v=>s.partialCuts=v),
        !this.battle?.cfg.series && h('small',{},'Частичные отсечения временно ослабляют сустав и могут изменить ход боя.')),
    ];
  }

  showTraining(): void {
    const c = this.trainingCfg;
    const sel = <T extends string>(opts: [T, string][], get: () => T, set: (v: T) => void) => {
      const s = h('select') as HTMLSelectElement;
      for (const [v, l] of opts) s.append(h('option', { value: v }, l));
      s.value = get();
      s.addEventListener('change', () => set(s.value as T));
      s.addEventListener('pointerdown', (e) => e.stopPropagation());
      return s;
    };
    const items: [ItemKind | '', string][] = [['', 'пусто'], ['long_sword', 'длинный меч'], ['round_shield', 'щит']];
    const behaviors = (Object.keys(BEHAVIORS) as Behavior[]).filter((b) => b !== 'hero').map((b) => [b, BEHAVIORS[b].name] as [Behavior, string]);
    const chk = (label: string, get: () => boolean, set: (v: boolean) => void) => {
      const i = h('input', { type: 'checkbox' }) as HTMLInputElement;
      i.checked = get();
      i.addEventListener('change', () => set(i.checked));
      i.addEventListener('pointerdown', (e) => e.stopPropagation());
      return h('label', { class: 'toggle' }, label, i);
    };
    const panel = h('div', { class: 'panel training' },
      h('header',{},h('h2', {}, 'Тренировка'), button('Назад', 'btn secondary back', () => this.showMenu())),
      h('div', { class: 'cols' },
        h('div', {},
          h('h3', {}, 'Соперник'),
          h('div', { class: 'row between' }, 'Боец', sel(behaviors, () => c.behavior, (v) => (c.behavior = v))),
          h('div', { class: 'row between' }, 'Стойкость', sel([['0', '0 · обычный'], ['1', 'I · упорный'], ['2', 'II · ветеран']] as [string, string][], () => String(c.resilience), (v) => (c.resilience = Number(v) as Resilience))),
          h('div', { class: 'row between' }, 'Левая рука', sel(items, () => c.left, (v) => (c.left = v))),
          h('div', { class: 'row between' }, 'Правая рука', sel(items, () => c.right, (v) => (c.right = v))),
          h('div', { class: 'row between' }, 'Ведущая рука', sel([['right', 'правая'], ['left', 'левая']] as ['left' | 'right', string][], () => c.dominant, (v) => (c.dominant = v))),
          chk('Пассивный (без ИИ)', () => c.passive, (v) => (c.passive = v)),
          chk('Пустая тренировка (без соперника)', () => c.empty, (v) => (c.empty = v)),
        ),
        h('div', {},
          h('h3', {}, 'Броня по зонам'),
          chk('Нагрудник', () => c.armorChest, (v) => (c.armorChest = v)),
          chk('Наплечник левый', () => c.armorPauldronL, (v) => (c.armorPauldronL = v)),
          chk('Наплечник правый', () => c.armorPauldronR, (v) => (c.armorPauldronR = v)),
          h('h3', {}, 'Герой и арена'),
          h('div', { class: 'row between' }, 'Ведущая рука героя', sel([['right', 'правая'], ['left', 'левая']] as ['left' | 'right', string][], () => c.heroDominant, (v) => (c.heroDominant = v))),
          h('div', { class: 'row between' }, 'Арена', sel([['yard', 'Двор'], ['foundry', 'Литейный зал'], ['terrace', 'Терраса']] as [ArenaId, string][], () => c.arena, (v) => (c.arena = v))),
        ),
      ),
      h('div', { class: 'row', style: 'margin-top:12px' },
        button('Начать', 'btn accent', () => this.startTraining()),
        button('Анатомия', 'btn', () => this.startTraining(true)),
        button('Движение', 'btn', () => this.startTraining(false,true)),
        button('Звук', 'btn', () => {
          const lab = new SoundLab(this.audio,()=>this.showTraining());
          this.setScreen('training',lab.root);
          this.lab=lab;
        }),
      ),
    );
    this.setScreen('training', h('div', { class: 'screen dim' }, panel));
  }

  private trainingSpec(): FighterSpec {
    const c = this.trainingCfg;
    const armor: { segment: string; item: 'chest_plate' | 'pauldron' }[] = [];
    if (c.armorChest) armor.push({ segment: 'chest', item: 'chest_plate' });
    if (c.armorPauldronL) armor.push({ segment: 'upperArm.left', item: 'pauldron' });
    if (c.armorPauldronR) armor.push({ segment: 'upperArm.right', item: 'pauldron' });
    return {
      id: 'opponent', behavior: c.behavior, resilience: c.resilience, dominantHand: c.dominant,
      equipment: { left: c.left || null, right: c.right || null }, armor,
    };
  }

  startTraining(anatomy = false, movement = false): void {
    const c = this.trainingCfg;
    const specimen = this.trainingSpec();
    const hero = this.heroSpec(c.heroDominant);
    if (anatomy) {
      specimen.behavior = 'swordsman';
      specimen.resilience = 2;
      specimen.equipment = { [c.dominant]: 'long_sword' };
      hero.equipment = { [c.heroDominant]: 'long_sword' };
    }
    const cfg: BattleConfig = {
      arena: c.arena, label: 'Тренировка', training: true,
      setup: {
        hero, waves: [{ enemies: movement || (c.empty && !anatomy) ? [] : [specimen] }], maxAttackers: 1, seed: 7,
        passiveEnemies: movement || anatomy || c.passive, practice: movement || anatomy || c.empty,
      },
    };
    this.beginBattle(cfg);
    const b = this.battle;
    if (movement && b) {
      this.input.enabled = false;
      const exit = () => { this.endBattle(); this.showTraining(); };
      b.movement = new Movement(b, specimen, exit);
      this.physics = new PhysicsDebug(b, exit);
      this.benchEl = b.movement.root;
      this.ui.append(this.physics.root, this.benchEl);
    } else if (anatomy && b) {
      this.input.enabled = false;
      b.hud.setVisible(false);
      b.anatomy = new Anatomy(b, () => { this.endBattle(); this.showTraining(); });
      this.benchEl = b.anatomy.root;
      this.ui.append(this.benchEl);
    } else this.buildBench();
  }

  startMission(id: number): void {
    const m = missionById(id);
    this.save.data.lastMission = m.id;
    this.save.save();
    const cfg: BattleConfig = {
      arena: m.arena, label: `Бой ${String(m.id).padStart(2, '0')}`, missionId: m.id,
      setup: { hero: this.heroSpec(this.urlHeroHand()), waves: m.waves, maxAttackers: m.maxAttackers, seed: 100 + m.id,
        objective: m.objective, arcadeFinish: !m.objective && this.save.data.settings.arcadeFinish },
    };
    this.beginBattle(cfg);
  }

  private beginBattle(cfg: BattleConfig): void {
    this.endBattle();
    this.setScreen('battle', null);
    this.battle = new Battle(cfg, this.renderer, this.audio, this.input, this.ui, {
      onOutcome: (b) => this.showResult(b),
      onPause: () => this.openPause(),
      onResetExchange: (b) => {
        this.closeOverlay();
        b.restart();
        this.input.enabled = true;
      },
    }, this.save.data.settings);
    this.input.enabled = true;
    if (this.rotateEl) {
      this.rotatePaused = true;
      this.battle.setPaused(true);
    }
  }

  private endBattle(): void {
    this.physics?.root.remove();
    this.physics = undefined;
    this.benchEl?.remove();
    this.benchEl = null;
    if (this.battle) {
      this.battle.dispose();
      this.battle = null;
    }
    this.input.cancelAll();
    this.rotatePaused = false;
  }

  private showOverlay(el: HTMLElement): void {
    this.closeOverlay();
    this.overlayEl = el;
    this.ui.append(el);
  }

  private replayButton(b: Battle) {
    return button('Смотреть повтор','btn secondary',()=>{
      if (!b.moment.available || !this.overlayEl) return;
      const canvas = h('canvas');
      const movie = h('div',{class:'moment'},canvas,
        button('Закрыть повтор','btn',()=>{ b.moment.stop(); movie.remove(); }));
      this.overlayEl.append(movie);
      this.audio.stopEffects();
      b.moment.play(canvas);
    });
  }

  openPause(): void {
    const b = this.battle;
    if (!b || b.enc.outcome) return;
    b.setPaused(true);
    this.input.enabled = false;
    const resume = () => {
      this.closeOverlay();
      b.setPaused(false);
      this.input.enabled = true;
    };
    const el = h('div', { class: 'screen paused' },
      h('div', { class: 'panel pause-menu' },
        h('h2', {}, 'Пауза'),
        h('div', { class: 'row' },
          button('Продолжить', 'btn accent', resume),
          b.moment.available ? this.replayButton(b) : null,
          !b.cfg.series && button('Повторить', 'btn secondary', () => {
            this.closeOverlay();
            b.restart();
            this.input.enabled = true;
          }),
          b.cfg.training && this.returnMission
            ? button(`К бою ${String(this.returnMission).padStart(2, '0')}`, 'btn secondary', () => {
                const id = this.returnMission;
                this.returnMission = 0;
                this.startMission(id);
              })
            : null,
          button('Настройки','btn secondary',()=>this.showSettings('pause')),
          b.cfg.series ? button('Завершить серию','btn secondary',()=>this.finishSeries('Вы вышли из боя.')) :
            button('Выйти', 'btn secondary', () => this.showMenu()),
        ),
      ),
    );
    this.showOverlay(el);
  }

  private showResult(b: Battle): void {
    if (b !== this.battle) return;
    const o = b.enc.outcome!;
    if (b.cfg.series) {
      if (o === 'victory') {
        this.endBattle();
        this.setScreen(
          'endless',
          rest(
            b.cfg.series,
            (kit) => this.startRound(kit),
            () => this.finishSeries('Вы завершили серию на отдыхе.'),
          ),
        );
      } else {
        this.finishSeries((o === 'draw' ? 'Ничья. ' : 'Поражение. ') + b.enc.decisive);
      }
      return;
    }
    b.hud.setVisible(false);
    const title = o === 'victory' ? 'Победа' : o === 'defeat' ? 'Поражение' : 'Ничья';
    const mid = b.cfg.missionId;
    if (o === 'victory' && mid) {
      this.save.completeMission(mid);
      this.failStreak.delete(mid);
    } else if (mid) {
      this.failStreak.set(mid, (this.failStreak.get(mid) ?? 0) + 1);
    }
    this.input.enabled = false;
    const again = () => {
      this.closeOverlay();
      b.restart();
      b.hud.setVisible(true);
      this.input.enabled = true;
    };
    const buttons: HTMLElement[] = [];
    if (o === 'victory' && mid && mid < 12) {
      buttons.push(button('Дальше', 'btn accent', () => this.startMission(mid + 1)));
      buttons.push(button('Повторить', 'btn secondary', again));
    } else {
      buttons.push(button('Ещё раз', 'btn accent', again));
    }
    // после двух неудач подряд — добровольно повторить сцену в тренировке и вернуться к бою
    if (mid && o !== 'victory' && (this.failStreak.get(mid) ?? 0) >= 2) {
      buttons.push(button('Потренироваться', 'btn secondary', () => this.practiceMission(mid)));
    }
    if (b.moment.available) buttons.push(this.replayButton(b));
    buttons.push(button('Оружие', 'btn secondary', () => this.showWeapons()));
    buttons.push(button('Меню', 'btn secondary', () => this.showMenu()));
    const el = h('div', { class: 'screen result' },
      h('div', { class: 'result-title' }, title),
      o === 'victory' && mid === 12 ? h('div', { class: 'result-line' }, 'Кампания пройдена!') : null,
      h('div', { style: 'flex:1' }),
      h('div', { class: 'menu-buttons' }, ...buttons),
    );
    this.showOverlay(el);
  }

  /** Тренировка против первого соперника боя; из паузы можно вернуться к самому бою. */
  private practiceMission(mid: number): void {
    const m = missionById(mid);
    const foe = m.waves[m.waves.length - 1].enemies[0];
    const c = this.trainingCfg;
    c.behavior = foe.behavior;
    c.resilience = foe.resilience;
    c.left = foe.equipment.left ?? '';
    c.right = foe.equipment.right ?? '';
    c.dominant = foe.dominantHand;
    c.armorChest = (foe.armor ?? []).some((a) => a.segment === 'chest');
    c.armorPauldronL = (foe.armor ?? []).some((a) => a.segment === 'upperArm.left');
    c.armorPauldronR = (foe.armor ?? []).some((a) => a.segment === 'upperArm.right');
    c.passive = false;
    c.arena = m.arena;
    this.returnMission = mid;
    this.startTraining();
  }

  /** Панель стенда в тренировке: события на сегментах, шаг, запись ввода. */
  private buildBench(): void {
    const b = this.battle;
    if (!b) return;
    const foe = () => b.enc.enemies[0];
    const hero = () => b.hero;
    const sev = (who: () => import('../sim/fighter/Fighter').Fighter, seg: SegId) => () => {
      const f = who();
      if (f) b.sim.queueBench(f, { kind: 'sever', seg });
    };
    const dis = (who: () => import('../sim/fighter/Fighter').Fighter, hand: LimbSide) => () => {
      const f = who();
      if (f) b.sim.queueBench(f, { kind: 'disarm', hand });
    };
    const toggle = button('Стенд ▸', 'bench-toggle', () => {
      el.classList.toggle('collapsed');
      toggle.textContent = el.classList.contains('collapsed') ? 'Стенд ▸' : 'Стенд ▾';
    });
    const debug = () => {
      if (this.physics) {
        this.physics.root.remove();
        this.physics = undefined;
      } else {
        this.physics = new PhysicsDebug(b, debug);
        this.ui.append(this.physics.root);
        el.classList.add('collapsed');
        toggle.textContent = 'Стенд ▸';
      }
    };
    const stepBtn = button('Шаг: выкл', '', () => {
      b.stepMode = !b.stepMode;
      stepBtn.textContent = b.stepMode ? 'Шаг: вкл' : 'Шаг: выкл';
    });
    const recBtn = button('Запись', '', () => {
      if (b.recording) {
        b.replay = null;
        recBtn.textContent = `Записано ${b.recording.length}`;
        try {
          localStorage.setItem('ik.rec2', JSON.stringify(b.recording));
        } catch {
          /* запись в память недоступна */
        }
        b.recording = null;
      } else {
        b.restart();
        b.recording = [];
        recBtn.textContent = 'Стоп записи';
      }
    });
    const immob = (who: () => import('../sim/fighter/Fighter').Fighter) => () => {
      const f = who();
      if (!f) return;
      f.immobile = !f.immobile;
      f.refreshCaps(b.sim.time);
    };
    const el = h('div', { class: 'bench collapsed' },
      toggle,
      button('Сброс', '', () => {
        b.restart();
        this.input.enabled = true;
      }),
      button('Physics Debug', '', debug),
      stepBtn,
      button('+1 тик', '', () => b.requestStep()),
      recBtn,
      button('Повтор', '', () => {
        try {
          const raw = JSON.parse(localStorage.getItem('ik.rec2') ?? '[]') as import('../sim/fighter/Intent').IntentFrame[];
          b.restart();
          b.replay = raw;
        } catch {
          /* нет записи */
        }
      }),
      h('div', { class: 'small', style: 'text-align:right;font-weight:800' }, 'Соперник'),
      button('Отсечь лев. руку', '', sev(foe, 'upperArmL')),
      button('Отсечь пр. руку', '', sev(foe, 'upperArmR')),
      button('Отсечь лев. ногу', '', sev(foe, 'thighL')),
      button('Отсечь пр. ногу', '', sev(foe, 'thighR')),
      button('Выбить пр.', '', dis(foe, 'R')),
      button('Выбить лев.', '', dis(foe, 'L')),
      button('Обездвижить', '', immob(foe)),
      h('div', { class: 'small', style: 'text-align:right;font-weight:800' }, 'Герой'),
      button('Отсечь лев. руку', '', sev(hero, 'upperArmL')),
      button('Отсечь пр. руку', '', sev(hero, 'upperArmR')),
      button('Отсечь лев. ногу', '', sev(hero, 'thighL')),
      button('Отсечь пр. ногу', '', sev(hero, 'thighR')),
      button('Выбить оружие', '', dis(hero, hero().dominant)),
      button('Обездвижить', '', immob(hero)),
    );
    this.benchEl = el;
    this.ui.append(el);
    if (new URLSearchParams(location.search).has('physics')) debug();
  }
}
