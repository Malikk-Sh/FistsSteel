import { h, button } from './dom';
import { validCode, type State } from '../duel/Protocol';
import type { Hand, Seat } from '../duel/Round';

const btn = (label: string, action: () => void, main = false) => button(label, main ? 'btn accent' : 'btn', action);
const row = (...children: HTMLElement[]) => h('div', { class: 'run-actions' }, ...children);
const text = (value: string) => h('p', {}, value);
function sheet(title: string, ...children: HTMLElement[]) {
  return h(
    'div',
    { class: 'screen run private-duel' },
    h(
      'section',
      { class: 'run-sheet' },
      h('div', { class: 'run-tag' }, h('i', { class: 'notches' }), 'Дуэль с другом'),
      h('h2', {}, title),
      ...children,
    ),
  );
}

export function invite(code: string) {
  const u = new URL(location.href);
  u.search = '';
  u.hash = '';
  if (code) u.searchParams.set('duel', code);
  return u.href;
}

export function entry(join: (code: string) => void, back: () => void, enabled: boolean, prefill?: string) {
  const content = h('div');
  const view = sheet('Один на один', content);
  const exit = btn('Назад', back);
  function edit(code = '') {
    const field = h('input', {
      'aria-label': 'Код комнаты',
      maxlength: 10,
      autocomplete: 'off',
      spellcheck: 'false',
      autocapitalize: 'characters',
    });
    field.value = code.slice(0, 10);
    const warning = h('p', { role: 'alert' });
    const submit = () => {
      const v = field.value.trim().toUpperCase().replace(/[- ]/g, '');
      if (!validCode(v)) warning.textContent = 'Проверьте код из шести знаков';
      else join(v);
    };
    field.onkeydown = (e) => {
      if (e.key === 'Enter') submit();
    };
    content.replaceChildren(
      h('label', {}, 'Код комнаты', field),
      warning,
      row(btn('Войти', submit, true), btn('Назад', home)),
    );
    if (!code) field.focus();
  }
  function home() {
    content.replaceChildren(
      text('Закрытая комната · До двух побед · 90 секунд на раунд'),
      row(
        btn('Создать комнату', () => join(''), true),
        btn('Ввести код', () => edit()),
        exit,
      ),
    );
  }
  if (!enabled)
    content.replaceChildren(text('К этой сборке не подключён сервер дуэлей. Одиночные режимы доступны.'), row(exit));
  else if (prefill !== undefined) edit(prefill);
  else home();
  return view;
}
const color = (seat: Seat) => (seat ? 'Красный' : 'Синий');
const player = (seat: Seat, mine: boolean, status: string) =>
  h('div', { class: 'duelist side-' + seat }, h('b', {}, color(seat) + (mine ? ' · Вы' : '')), h('span', {}, status));
export type Choice = 'loaded' | 'surrender' | 'rematch' | 'draw' | 'continue';

export class DuelUI {
  readonly root = h('div', { class: 'duel-ui' });
  readonly tag = h('b', { class: 'duel-tag' }, 'Вы');
  private hand: Hand = 'right';
  constructor(
    private exit: () => void,
    private choose: (action: Choice) => void,
    private ready: (hand: Hand) => void,
  ) {}
  private leave() {
    return btn('Выйти', this.exit);
  }
  status(msg: string) {
    this.root.replaceChildren(sheet(msg, row(this.leave())));
  }
  lobby(s: State, me: Seat, code: string) {
    const url = invite(code);
    const feedback = h('div', { class: 'duel-copy', 'aria-live': 'polite' });
    const copy = async () => {
      try {
        await navigator.clipboard.writeText(url);
        feedback.textContent = 'Ссылка скопирована';
      } catch {
        const box = h('input', { readonly: true, 'aria-label': 'Ссылка на дуэль' });
        box.value = url;
        feedback.replaceChildren(box);
        box.select();
      }
    };
    const share = async () => {
      if (!navigator.share) return copy();
      try {
        await navigator.share({ title: 'FistsSteel', text: 'Дуэль с другом · ' + code, url });
      } catch (e) {
        if ((e as Error).name !== 'AbortError') await copy();
      }
    };
    const participants = h(
      'div',
      { class: 'duel-seats' },
      ...([0, 1] as const).map((i) =>
        player(
          i,
          i === me,
          s.votes[i]
            ? 'Готов · ' + (s.hands[i] === 'left' ? 'левша' : 'правша')
            : s.online[i]
              ? 'Подключён'
              : 'Ждём друга',
        ),
      ),
    );
    const hand = h(
      'select',
      { 'aria-label': 'Ведущая рука' },
      h('option', { value: 'right' }, 'Правая'),
      h('option', { value: 'left' }, 'Левая'),
    );
    if (s.votes[me]) this.hand = s.hands[me];
    hand.value = this.hand;
    hand.disabled = s.votes[me];
    hand.onchange = () => {
      this.hand = hand.value === 'left' ? 'left' : 'right';
    };
    const ready = btn(
      s.votes[me] ? 'Вы готовы' : 'Готов',
      () => {
        ready.disabled = true;
        this.ready(this.hand);
      },
      true,
    );
    ready.disabled = s.votes[me];
    const actions = row(ready, this.leave());
    const codeEl = h('strong', { class: 'room-code' }, code);
    this.root.replaceChildren(
      sheet(
        'Комната',
        h('div', { class: 'duel-invite' }, codeEl, btn('Поделиться', share), btn('Скопировать ссылку', copy)),
        feedback,
        participants,
        h(
          'div',
          { class: 'duel-rules' },
          h('label', {}, 'Ведущая рука', hand),
          h('span', {}, 'Аналоговый стик · Длинный меч · До двух побед'),
        ),
        actions,
      ),
    );
  }
  private overlay(title: string, sub: string, ...buttons: HTMLElement[]) {
    this.root.replaceChildren(
      h(
        'div',
        { class: 'screen duel-result' },
        h(
          'section',
          {},
          h('div', { class: 'run-tag' }, sub),
          h('h2', {}, title),
          buttons.length ? row(...buttons) : null,
        ),
      ),
    );
  }
  confirm(cancel: () => void) {
    this.overlay(
      'Сдаться?',
      'Бой продолжается',
      btn('Вернуться', cancel, true),
      btn('Подтвердить сдачу', () => this.choose('surrender')),
    );
  }
  show(s: State, i: Seat, code: string) {
    const other = i === 0 ? 1 : 0;
    const scores = s.scores[i] + ' : ' + s.scores[other];
    const result = s.winner === 'draw' ? 'Ничья' : s.winner === i ? 'Победа' : 'Поражение';
    const round = 'Раунд ' + s.round + ' · ' + scores;
    this.tag.className = 'duel-tag side-' + i;
    switch (s.phase) {
      case 'lobby':
        this.lobby(s, i, code);
        break;
      case 'lost':
        this.overlay('Связь потеряна', 'Ждём возвращения · ' + s.seconds + ' с', this.leave());
        break;
      case 'loading':
        this.overlay('Загрузка арены', round);
        break;
      case 'countdown':
        this.root.replaceChildren(this.tag, h('div', { class: 'count-in' }, String(s.seconds)));
        break;
      case 'fight':
        this.root.replaceChildren(this.tag);
        break;
      case 'break':
        this.overlay(result, round + (s.reason === 'time' ? ' · Время вышло' : '') + ' · Следующий через ' + s.seconds);
        break;
      case 'drawOffer':
        this.overlay(
          'Три ничьи подряд',
          round,
          ...(s.votes[i] ? [] : [btn('Продолжить', () => this.choose('continue'))]),
          btn('Завершить вничью', () => this.choose('draw'), true),
        );
        break;
      case 'final': {
        const again = btn(s.votes[i] ? 'Ждём друга' : 'Реванш', () => this.choose('rematch'), true);
        again.disabled = s.votes[i];
        this.overlay(
          result + ' · ' + scores,
          (s.reason === 'surrender' ? 'Сдача' : 'Итог матча') + (s.votes[other] ? ' · Друг за реванш' : ''),
          again,
          this.leave(),
        );
        break;
      }
      case 'closed':
        this.overlay(
          s.reason === 'leave' ? 'Друг вышел' : s.reason === 'expiry' ? 'Время комнаты истекло' : 'Связь потеряна',
          'Комната закрыта',
          this.leave(),
        );
        break;
    }
  }
}
