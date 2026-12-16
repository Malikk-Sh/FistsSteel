import { defaultMix, presets, channelIds, type Preset } from '../audio/AudioManifest';
import type { ItemKind } from '../sim/items/profiles';

export interface Settings {
  sound: boolean;
  recordings: boolean;
  preset: Preset;
  mix: typeof defaultMix;
  volume: number;
  slowMotion: boolean;
  vibration: boolean;
  gore: 0|1|2|3;
  screenBlood: boolean;
  organs: boolean;
  detailed: boolean;
  arenaBlood: boolean;
  cinematic: boolean;
  momentReplay: boolean;
  partialCuts: boolean;
  hitMarks: boolean;
  arcadeFinish: boolean;
  shake: number;
  mirrorHud: boolean;
  /** Чувствительность ходьбы (радиус левого джойстика). */
  sensitivity: number;
  /** Чувствительность клинка: ход оружия на ход пальца по площадке (к размеру игровой области). */
  bladeSens: number;
  swordControl: 'analog' | 'relative' | 'gestures';
  quality: 'high' | 'low';
  /** Открывать игру во весь экран (по первому касанию). */
  fullscreen: boolean;
  /** Порог свайпа в зоне удара, CSS px (20–28). */
  swipe: number;
}

export interface SaveData {
  version: 1;
  /** Наибольший открытый бой (1..12). */
  unlocked: number;
  /** Пройденные бои. */
  completed: number[];
  weapon: ItemKind;
  weapons: ItemKind[];
  settings: Settings;
  lastMission: number;
  tutorialSeen: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  gore: 2, screenBlood: true, organs: true, detailed: true, arenaBlood: true,
  recordings: true, preset: 'real', mix: { ...defaultMix },
  sound: true, volume: 0.8, slowMotion: true, vibration: true, cinematic: true, momentReplay: false, partialCuts: false, hitMarks: true, arcadeFinish: true, shake: 1, mirrorHud: false, sensitivity: 1, bladeSens: 1, swordControl: 'analog', quality: 'high', fullscreen: false, swipe: 24,
};

export function defaultSave(): SaveData {
  return {
    version: 1, unlocked: 1, completed: [], weapon: 'long_sword', weapons: ['long_sword'],
    settings: { ...DEFAULT_SETTINGS, mix: { ...defaultMix } }, lastMission: 1, tutorialSeen: false,
  };
}

const KEY = 'inertsiya-klinka.save.v1';

/** Проверка значений и восстановление заводских настроек при повреждении. */
export function validateSave(raw: unknown): SaveData {
  const d = defaultSave();
  if (!raw || typeof raw !== 'object') return d;
  const r = raw as Record<string, unknown>;
  if (r.version !== 1) return d;
  const num = (x: unknown, lo: number, hi: number, def: number) =>
    typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : def;
  d.unlocked = Math.round(num(r.unlocked, 1, 12, 1));
  d.completed = Array.isArray(r.completed) ? (r.completed.filter((x) => typeof x === 'number' && x >= 1 && x <= 12) as number[]) : [];
  // Выбор оружия из старых сохранений переносится на длинный меч.
  d.lastMission = Math.round(num(r.lastMission, 1, 12, 1));
  d.tutorialSeen = r.tutorialSeen === true;
  const s = (r.settings ?? {}) as Record<string, unknown>;
  const gore = s.hitMarks === false ? 0 : (Math.round(num(s.gore,0,3,2)) as Settings['gore']);
  const mix = d.settings.mix;
  const levels = (s.mix ?? {}) as Record<string, unknown>;
  for (const id of channelIds) mix[id] = num(levels[id],0,1,defaultMix[id]);
  d.settings = {
    mix,
    recordings: s.recordings !== false,
    preset: typeof s.preset === 'string' && Object.hasOwn(presets,s.preset) ? s.preset as Preset : 'real',
    gore,
    screenBlood: s.screenBlood !== false,
    organs: s.organs !== false,
    detailed: s.detailed !== false,
    arenaBlood: s.arenaBlood !== false,
    sound: typeof s.sound === 'boolean' ? s.sound : true,
    volume: num(s.volume, 0, 1, DEFAULT_SETTINGS.volume),
    slowMotion: s.slowMotion !== false,
    vibration: typeof s.vibration === 'boolean' ? s.vibration : true,
    cinematic: s.cinematic !== false,
    momentReplay: s.momentReplay === true,
    partialCuts: s.partialCuts === true,
    hitMarks: gore > 0,
    arcadeFinish: s.arcadeFinish !== false,
    shake: num(s.shake, 0, 1.5, 1),
    mirrorHud: typeof s.mirrorHud === 'boolean' ? s.mirrorHud : false,
    sensitivity: num(s.sensitivity, 0.75, 1.4, 1),
    bladeSens: num(s.bladeSens, 0.5, 1.8, 1),
    swordControl: s.swordControl === 'relative' || s.swordControl === 'gestures' ? s.swordControl : 'analog',
    quality: s.quality === 'low' ? 'low' : 'high',
    fullscreen: s.fullscreen === true,
    swipe: Math.round(num(s.swipe, 20, 28, 24)),
  };
  return d;
}

/** Хранилище: при запрете записи или повреждённых данных игра работает в памяти. */
export class SaveStore {
  data: SaveData;
  persistent = true;

  constructor() {
    this.data = this.load();
  }

  private load(): SaveData {
    try {
      const s = window.localStorage.getItem(KEY);
      if (!s) return defaultSave();
      return validateSave(JSON.parse(s));
    } catch {
      this.persistent = false;
      return defaultSave();
    }
  }

  save(): void {
    if (!this.persistent) return;
    try {
      window.localStorage.setItem(KEY, JSON.stringify(this.data));
    } catch {
      this.persistent = false;
    }
  }

  completeMission(id: number): void {
    if (!this.data.completed.includes(id)) this.data.completed.push(id);
    this.data.unlocked = Math.max(this.data.unlocked, Math.min(12, id + 1));
    this.save();
  }
}
