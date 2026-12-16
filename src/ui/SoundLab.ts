import { h, button } from './dom';
import { type Cue } from '../audio/AudioManifest';
import type { AudioSys } from '../audio/AudioSys';
import type { ArenaId } from '../render/arenas';

const options = [
  ['sand', 'Песок'],
  ['iron', 'Металл'],
  ['stone', 'Камень'],
  ['run', 'Бег'],
  ['puddle', 'Лужа'],
  ['rustle', 'Ткань'],
  ['armor', 'Экипировка'],
  ['clash', 'Лязг металла'],
  ['body', 'Глухой удар'],
  ['ground', 'Падение'],
  ['splash', 'Всплеск'],
  ['breath', 'Дыхание'],
  ['swing', 'Свист'],
  ['parry', 'Отбив'],
  ['slow', 'Замедление'],
  ['voice1', 'Голос 1'],
  ['voice2', 'Голос 2'],
  ['voice3', 'Голос 3'],
  ['voice4', 'Голос 4'],
  ['wet', 'Ранение'],
  ['yard', 'Двор'],
  ['foundry', 'Литейная'],
  ['terrace', 'Терраса'],
  ['demo', 'Полная демонстрация'],
] as const;
type Example = (typeof options)[number][0];

export class SoundLab {
  readonly root = h('div', { class: 'screen dim' });
  private readout = h('div', { class: 'audio-readout' });
  private file = h('div', { class: 'audio-file' });
  private interval: number;
  private timers: number[] = [];
  private preview?: ArenaId;
  private chosen?: Example;
  private synth: boolean;
  private background = () => {
    if (document.hidden) this.stop();
  };

  constructor(
    private audio: AudioSys,
    exit: () => void,
  ) {
    audio.enter('lab');
    this.synth = !audio.recorded;
    const grid = h('div', { class: 'sound-grid' });
    const modes = h('div', { class: 'seg' });
    for (const [mode, title] of [
      [false, 'Записи'],
      [true, 'Синтез'],
    ] as const) {
      const b = button(title, this.synth === mode ? 'on' : '', () => {
        this.synth = mode;
        for (const child of modes.children) child.classList.toggle('on', child === b);
        if (this.chosen) this.play(this.chosen);
      });
      modes.append(b);
    }
    for (const [id, label] of options) {
      const b = button(label, '', () => {
        for (const c of grid.children) c.setAttribute('aria-pressed', String(c === b));
        this.play(id);
      });
      grid.append(b);
    }
    this.root.append(
      h(
        'section',
        { class: 'panel sound-lab' },
        h(
          'div',
          { class: 'row between' },
          h('h2', {}, 'Звук'),
          modes,
          button('Стоп', 'seg', () => this.stop()),
          button('Назад', 'seg', exit),
        ),
        grid,
        this.readout,
        this.file,
      ),
    );
    this.interval = window.setInterval(() => this.update(), 150);
    document.addEventListener('visibilitychange', this.background);
    this.update();
  }

  private update() {
    if (this.preview) this.audio.environment(this.preview, 0.15, this.synth);
    const s = this.audio.stats;
    this.readout.textContent =
      'Загружено ' +
      (s.loaded ?? 0) +
      ' / ' +
      (s.total ?? 0) +
      '   ·   Ошибки ' +
      (s.missing ?? 0) +
      '   ·   PCM ' +
      ((s.bytes ?? 0) / 1048576).toFixed(1) +
      ' МиБ   ·   Источники ' +
      s.sources +
      ' / ' +
      s.limit +
      '   ·   Пик ' +
      s.peak +
      '   ·   Резерв ' +
      s.fallbacks;
    this.file.textContent = !this.audio.ready
      ? 'Проверьте звук и громкость в настройках'
      : this.synth
        ? 'Синтез · переключитесь на записи для сравнения'
        : s.lastFile || 'Выберите звук. Переключатель повторит его в другом режиме.';
  }

  private play(id: Example) {
    this.stop();
    this.chosen = id;
    const cue = (k: Cue, delay = 0, pan = 0, gain = 1) => {
      const play = () => this.audio.play(k, { synth: this.synth, pan, gain, heavy: k === 'body', power: 0.83 });
      if (delay) this.timers.push(window.setTimeout(play, delay));
      else play();
    };
    const run = (start: number) => {
      for (let i = 0; i < 6; i++) {
        cue('stone', start + i * 235, (i - 2.5) * 0.24, 0.84);
        cue(i % 2 ? 'cloth' : 'armor', start + i * 235, (i - 2.5) * 0.24);
      }
    };
    switch (id) {
      case 'yard':
      case 'foundry':
      case 'terrace':
        this.preview = id;
        break;
      case 'run':
        run(0);
        break;
      case 'slow':
        this.audio.slow();
        cue('clash');
        cue('body', 175);
        break;
      case 'demo':
        this.preview = 'yard';
        cue('sand', 220, -0.6);
        cue('sand', 680, -0.35);
        cue('iron', 1100, 0.55);
        cue('iron', 1520, 0.4);
        run(2000);
        cue('swing', 3650, -0.2);
        cue('clash', 3790, 0.1);
        cue('voice1', 3890, 0.25, 0.68);
        cue('rustle', 5180);
        cue('swing', 5600, 0.24);
        this.timers.push(window.setTimeout(() => this.audio.slow(), 5740));
        cue('body', 5750, -0.17);
        cue('wet', 5770, -0.17);
        cue('voice3', 5830, -0.25, 0.78);
        cue('ground', 6720, -0.4);
        cue('splash', 6740, -0.4);
        cue('breath', 7710, 0.23);
        cue('drop', 8650, -0.4);
        this.timers.push(window.setTimeout(() => this.stop(), 9800));
        break;
      default:
        cue(id);
    }
    this.update();
  }

  private stop() {
    this.preview = undefined;
    for (const t of this.timers) clearTimeout(t);
    this.timers.length = 0;
    this.audio.stopEffects();
  }
  dispose() {
    clearInterval(this.interval);
    document.removeEventListener('visibilitychange', this.background);
    this.stop();
    this.audio.enter('menu');
  }
}
