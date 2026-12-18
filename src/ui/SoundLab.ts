import { h, button } from './dom';
import { AudioProbe } from '../audio/AudioProbe';
import type { AudioSys } from '../audio/AudioSys';
import type { ArenaId } from '../render/arenas';

const options = [
  ['material', 'Материал'],
  ['wound', 'Ранение'],
  ['puddle', 'Лужа'],
  ['breath', 'Дыхание'],

  ['sand', 'Песок'],
  ['iron', 'Металл'],
  ['stone', 'Камень'],
  ['run', 'Бег'],
  ['rustle', 'Ткань'],
  ['armor', 'Экипировка'],
  ['clash', 'Лязг металла'],
  ['body', 'Глухой удар'],
  ['ground', 'Падение'],
  ['splash', 'Всплеск'],
  ['swing', 'Свист'],
  ['parry', 'Отбив'],
  ['slow', 'Замедление'],
  ['voice1', 'Голос 1'],
  ['voice2', 'Голос 2'],
  ['voice3', 'Голос 3'],
  ['voice4', 'Голос 4'],
  ['yard', 'Двор'],
  ['foundry', 'Литейная'],
  ['terrace', 'Терраса'],
  ['fleshCut', 'Надрез'],
  ['meat', 'Срез'],
  ['bone', 'Хруст'],
  ['breathIn', 'Вдох'],
  ['breathOut', 'Выдох'],
  ['demo', 'Полная демонстрация'],
] as const;
type Example = (typeof options)[number][0];

export class SoundLab {
  readonly root = h('div', { class: 'screen dim' });
  private readout = h('div', { class: 'audio-readout' });
  private file = h('div', { class: 'audio-file' });
  private interval: number;
  private frame = 0;
  private phase = h('div', { class: 'audio-phase' });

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
      const b = button(label, '', () => this.play(id));
      b.dataset.cue = id;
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
        this.phase,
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
      ? 'Звук отключён'
      : this.synth
        ? 'Синтез'
        : s.lastFile || 'Записи';
  }

  private play(id: Example) {
    this.stop();
    this.chosen = id;
    const a = this.audio;
    a.preview(this.synth);
    for (const b of this.root.querySelectorAll<HTMLButtonElement>('[data-cue]'))
      b.setAttribute('aria-pressed', String(b.dataset.cue === id));
    const probe = new AudioProbe(a);
    const sequence: { at: number; label: string; play: () => void }[] = [];
    const at = (time: number, label: string, play: () => void) => sequence.push({ at: time, label, play });
    const run = (start: number) => {
      for (let i = 0; i < 6; i++)
        at(start + i * 0.235, 'Бег', () => probe.step('stone', i % 2 === 1, false, true));
    };
    const contact = (start: number, kind: Parameters<AudioProbe['contact']>[0], label: string) => {
      at(start, label, () => probe.swing());
      at(start + 0.21, label, () => probe.contact(kind));
    };
    switch (id) {
      case 'material':
        contact(0, 'deep', 'Открытая цель');
        contact(1.55, 'shield', 'Щит');
        contact(3.1, 'armor', 'Броня');
        contact(4.65, 'parry', 'Парирование');
        break;
      case 'wound':
        at(0, 'Надрез', () => probe.contact('mark'));
        at(1.65, 'Глубокий срез', () => probe.contact('deep'));
        at(3.3, 'Отделение', () => probe.contact('sever'));
        break;
      case 'puddle':
        at(0, 'Сухой шаг', () => probe.step('sand'));
        at(1, 'Мокрый шаг', () => probe.step('sand', true, true));
        at(1.55, 'Остановка', () => {});
        at(2.9, 'Следующий шаг', () => probe.step('sand', false, true));
        at(4.2, 'Падение', () => probe.fall());
        break;
      case 'breath':
        break;
      case 'yard':
      case 'foundry':
      case 'terrace':
        this.preview = id;
        break;
      case 'sand':
      case 'stone':
      case 'iron':
        probe.step(id === 'iron' ? 'metal' : id);
        break;
      case 'run':
        run(0);
        break;
      case 'slow':
        a.slow();
        a.play('clash');
        at(0.175, 'Замедление', () => probe.contact('deep'));
        break;
      case 'demo':
        this.preview = 'yard';
        at(0.2, 'Песок', () => probe.step('sand'));
        at(0.7, 'Металл', () => probe.step('metal', true));
        run(1.2);
        contact(3, 'shield', 'Щит');
        contact(4.55, 'parry', 'Парирование');
        at(6, 'Замедление', () => a.slow());
        contact(6.1, 'deep', 'Глубокий срез');
        at(7.7, 'Падение', () => probe.fall());
        at(10, '', () => this.stop());
        break;
      default:
        a.play(id, { heavy: id === 'body', power: 0.83 });
    }
    const start = a.now;
    let previous = start;
    const tick = () => {
      const now = a.now,
        elapsed = now - start;
      if (!a.ready) {
        this.stop();
        return;
      }
      if (id === 'breath' && elapsed < 21) {
        const state = probe.breathe(Math.min(0.15, now - previous));
        this.phase.textContent = {
          Calm: 'Покой',
          Active: 'Бег',
          Heavy: 'Нагрузка',
          Recovering: 'Восстановление',
        }[state];
      }
      previous = now;
      while (sequence.length && sequence[0].at <= elapsed) {
        const entry = sequence.shift()!;
        this.phase.textContent = entry.label;
        entry.play();
      }
      if (sequence.length || (id === 'breath' && elapsed < 21)) this.frame = requestAnimationFrame(tick);
    };
    tick();
    this.update();
  }

  private stop() {
    this.preview = undefined;
    this.chosen = undefined;
    cancelAnimationFrame(this.frame);
    this.phase.textContent = '';
    for (const b of this.root.querySelectorAll('[data-cue]')) b.setAttribute('aria-pressed', 'false');
    this.audio.stopEffects();
  }
  dispose() {
    clearInterval(this.interval);
    document.removeEventListener('visibilitychange', this.background);
    this.stop();
    this.audio.enter('menu');
  }
}
