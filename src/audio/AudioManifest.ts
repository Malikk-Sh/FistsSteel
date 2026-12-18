import type { ArenaId } from '../render/arenas';

export const channels = {
  combat: 'Боевые эффекты',
  steps: 'Шаги и движение',
  voices: 'Голоса',
  breathing: 'Дыхание',
  ambient: 'Окружение',
  injury: 'Эффекты ранений',
  ui: 'Интерфейс',
};
export type Channel = keyof typeof channels;
export const channelIds = Object.keys(channels) as Channel[];
export const presets = {
  real: 'Реалистичный',
  cinema: 'Кинематографический',
  night: 'Ночной',
  headphones: 'Наушники',
  eco: 'Экономичный',
};
export type Preset = keyof typeof presets;
export const defaultMix: Record<Channel, number> = {
  combat: 1,
  steps: 0.9,
  voices: 0.85,
  breathing: 0.7,
  ambient: 0.65,
  injury: 0.8,
  ui: 0.7,
};
export interface Clip {
  channel: Channel;
  files: string[];
  gain: number;
  priority: number;
  gap: number;
  rate: readonly [number, number];
  arena?: ArenaId;
  loop?: boolean;
}
function clip(
  channel: Channel,
  dir: string,
  count: number,
  gain: number,
  priority: number,
  gap: number,
  spread = 0.06,
  arena?: ArenaId,
  loop = false,
): Clip {
  const files = Array.from({ length: count }, (_, i) => dir + '/' + (i + 1) + '.mp3');
  return { channel, files, gain, priority, gap, rate: [1 - spread, 1 + spread], arena, loop };
}
const voice = (id: number, count: number) =>
  clip('voices', 'voices/voice0' + id, count, 0.76, 4, 0.58, 0.024);
const bed = (id: ArenaId) => clip('ambient', 'ambient/' + id, 1, 0.095, 1, 0, 0, id, true);
const distant = (id: ArenaId, count: number) =>
  clip('ambient', 'ambient/' + id + '/distant', count, 0.09, 1, 2, 0.09, id);

// Priorities increase with importance. Voice files are ordered from short effort to long distress.
export const clips = {
  ui: clip('ui', 'ui', 2, 0.32, 3, 0.04),
  swing: clip('combat', 'combat/swing', 3, 0.67, 3, 0.09, 0.11),
  clash: clip('combat', 'combat/clash', 10, 1, 5, 0.06),
  thud: clip('combat', 'impacts/thud', 6, 0.94, 5, 0.055),
  parry: clip('combat', 'combat/parry', 4, 1, 5, 0.07),
  block: clip('combat', 'combat/block', 3, 0.6, 3, 0.1),
  grip: clip('combat', 'combat/grip', 3, 0.55, 3, 0.09),
  metal: clip('combat', 'impacts/metal', 6, 0.96, 5, 0.06),
  wood: clip('combat', 'impacts/wood', 3, 1, 5, 0.06),
  body: clip('combat', 'impacts/body', 8, 1, 5, 0.055),
  item: clip('combat', 'impacts/item', 5, 0.78, 3, 0.11),
  broken: clip('combat', 'movement/break', 4, 0.78, 4, 0.13),
  ground: clip('steps', 'impacts/ground', 5, 0.96, 3, 0.2),
  sand: clip('steps', 'footsteps/sand', 6, 0.64, 3, 0.075, 0.05, 'yard'),
  stone: clip('steps', 'footsteps/stone', 6, 0.6, 3, 0.075, 0.05, 'terrace'),
  iron: clip('steps', 'footsteps/metal', 7, 0.6, 3, 0.075, 0.05, 'foundry'),
  puddle: clip('injury', 'footsteps/wet', 6, 1, 2, 0.09),
  cloth: clip('steps', 'movement/cloth', 4, 0.25, 2, 0.16),
  leather: clip('steps', 'movement/leather', 4, 0.28, 2, 0.18),
  armor: clip('steps', 'movement/armor', 4, 0.31, 2, 0.19),
  rustle: clip('steps', 'movement/rustle', 6, 0.24, 2, 0.37),
  slide: clip('steps', 'movement/slide', 5, 0.23, 2, 0.4),
  meat: clip('injury', 'injury/meat', 4, 0.82, 3, 0.075),
  fleshCut: clip('injury', 'injury/cut', 4, 0.71, 2, 0.06),
  bone: clip('injury', 'injury/bone', 6, 0.75, 3, 0.09),
  chips: clip('injury', 'injury/chips', 9, 0.18, 1, 0.16),
  drop: clip('injury', 'liquid/drop', 8, 0.16, 1, 0.32),
  flow: clip('injury', 'liquid/flow', 4, 0.23, 1, 0.37),
  splash: clip('injury', 'liquid/splash', 4, 0.63, 2, 0.23),
  voice1: voice(1, 12),
  voice2: voice(2, 11),
  voice3: voice(3, 12),
  voice4: voice(4, 12),
  breathIn: clip('breathing', 'breathing/in', 12, 0.38, 2, 0.48, 0.023),
  breathOut: clip('breathing', 'breathing/out', 12, 0.37, 2, 0.48, 0.023),
  yard: bed('yard'),
  foundry: bed('foundry'),
  terrace: bed('terrace'),
  insects: distant('yard', 2),
  steel: distant('foundry', 4),
  gust: distant('terrace', 2),
};
export type Cue = keyof typeof clips;
export const cues = Object.keys(clips) as Cue[];
export const voices = ['voice1', 'voice2', 'voice3', 'voice4'] as const;
export type Voice = (typeof voices)[number];

export class AudioRandom {
  private state = 0x33a0f519;
  next() {
    let n = this.state;
    n ^= n << 13;
    n ^= n >>> 17;
    n ^= n << 5;
    this.state = n;
    return (n >>> 0) / 4294967296;
  }
}
