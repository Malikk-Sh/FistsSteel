import { button, h } from './dom';
import { icon } from './Insignia';
import { BEHAVIORS, type FighterSpec } from '../sim/fighter/profiles';
import { RULES, seriesCode, parseCode, planRound, type Kit } from '../sim/encounter/Endless';
import { ARENA_THEMES } from '../render/arenas';
import { type ArenaRecord, type Series, validScore } from '../app/Series';

export function roster(enemies: FighterSpec[], champion = false) {
  return enemies
    .map((f) => {
      const gear = Object.values(f.equipment);
      const blade = gear.includes('short_sword') ? 'короткий меч' : gear.includes('long_sword') ? 'длинный меч' : '';
      const name = BEHAVIORS[f.behavior].name;
      if (!champion) return name;
      return (
        name +
        ' · ' +
        blade +
        (gear.includes('round_shield') ? ' и щит' : '') +
        (f.armor?.length ? ' · броня' : '') +
        (f.dominantHand === 'left' ? ' · левша' : '')
      );
    })
    .join(' + ');
}

const action = (text: string, cb: () => void, main = false) => button(text, main ? 'btn accent' : 'btn', cb);
const line = (...children: HTMLElement[]) => h('div', { class: 'run-actions' }, ...children);
const note = (text: string) => h('p', {}, text);
const storage = (record: ArenaRecord) => (record.persistent ? null : note('Рекорд хранится до закрытия вкладки.'));
function sheet(title: string, label: string, ...content: (HTMLElement | null)[]) {
  return h(
    'div',
    { class: 'screen run' },
    h(
      'section',
      { class: 'run-sheet' },
      h('div', { class: 'run-tag' }, h('i', { class: 'notches', 'aria-hidden': true }), label),
      h('h2', {}, title),
      ...content,
    ),
  );
}
function stat(label: string, value: number) {
  return h('div', { class: 'run-stat' }, h('strong', {}, String(value)), label);
}

export function lobby(
  record: ArenaRecord,
  start: (seed?: number, target?: number) => void,
  back: () => void,
  code?: string,
  score?: string | null,
) {
  const rules = note(
    'Правила ' +
      RULES +
      ' · Длинный меч в правой руке. Аркадный финиш и замедление включены, частичные отсечения выключены.',
  );
  rules.className = 'run-rules';
  const actions = line(
    action('Начать', () => start(), true),
    action('Ввести код', () => edit()),
    action('Назад', back),
  );
  const content = h('div', { class: 'run-content' });
  const el = sheet('Бесконечная арена', 'Одиночная серия', content, rules, storage(record));
  function home() {
    content.replaceChildren(
      stat('Личный рекорд', record.best),
      note('Каждая пятая волна — чемпион. До победы над ним раны сохраняются.'),
      actions,
    );
  }
  function edit(value = '', message = '') {
    const field = h('input', {
      type: 'text',
      'aria-label': 'Код испытания',
      maxlength: 20,
      placeholder: 'FS' + RULES + '-XXXX-XXXX',
      autocapitalize: 'characters',
      autocomplete: 'off',
      spellcheck: 'false',
    });
    field.value = value.slice(0, 20);
    const warning = h('p', { role: 'alert' }, message);
    const submit = () => {
      const parsed = parseCode(field.value);
      if ('error' in parsed) warning.textContent = parsed.error;
      else challenge(parsed.seed);
    };
    field.onkeydown = (e) => {
      if (e.key === 'Enter') submit();
    };
    content.replaceChildren(
      h('label', {}, 'Код испытания', field),
      warning,
      line(action('Проверить', submit, true), action('Назад', home)),
    );
  }
  function challenge(seed: number, target?: number) {
    const plan = planRound(seed, 1);
    const row = h('div', { class: 'run-stats' }, stat('Ваш рекорд', record.best));
    if (target !== undefined) row.append(stat('Результат друга', target));
    content.replaceChildren(
      row,
      note(
        'Испытание ' +
          seriesCode(seed) +
          ' · ' +
          ARENA_THEMES[plan.arena].name +
          ' · ' +
          roster(plan.setup.waves[0].enemies),
      ),
      line(
        action('Начать', () => start(seed, target), true),
        action('Ввести код', () => edit()),
        action('Назад', back),
      ),
    );
  }
  if (code !== undefined) {
    const parsed = parseCode(code);
    const n = score && /^\d+$/.test(score) ? Number(score) : undefined;
    if ('error' in parsed) edit(code, parsed.error);
    else challenge(parsed.seed, validScore(n) ? n : undefined);
  } else home();
  return el;
}

export function rest(run: Series, next: (kit: Kit) => void, exit: () => void) {
  const plan = planRound(run.seed, run.champions + 1);
  const sword = action('Длинный меч', () => next('sword'), true);
  sword.prepend(icon('blade'));
  const shield = action('Короткий меч и щит', () => next('shield'));
  shield.prepend(icon('shield'));
  return sheet(
    'Чемпион побеждён',
    'Пройдено волн · ' + run.cleared,
    h('h3', {}, 'Круг ' + plan.round + ' · ' + ARENA_THEMES[plan.arena].name),
    note('Волна ' + (plan.offset + 1) + ' · ' + roster(plan.setup.waves[0].enemies)),
    note('Раны заживут, все конечности восстановятся. Выберите оружие на новый круг.'),
    line(sword, shield, action('Завершить серию', exit)),
  );
}

function plural(n: number, one: string, few: string, many: string) {
  if (n % 100 >= 11 && n % 100 <= 14) return many;
  return n % 10 === 1 ? one : [2, 3, 4].includes(n % 10) ? few : many;
}

function share(run: Series, box: HTMLElement) {
  const n = run.cleared;
  const ending = plural(n, 'волну', 'волны', 'волн');
  const text = 'FistsSteel · Я прошёл ' + n + ' ' + ending + '. Сможешь дойти до ' + (n + 1) + '-й? Код ' + run.code;
  const web = /^https?:$/.test(location.protocol);
  const url = web ? location.origin + location.pathname + '?challenge=' + run.code + '&score=' + n : undefined;
  const fallback = () => {
    if (!box.isConnected) return;
    const field = h('textarea', { readonly: true, 'aria-label': 'Текст вызова', rows: 3 });
    field.onfocus = () => field.select();
    field.value = text + (url ? '\n' + url : '');
    const copy = action('Скопировать', async () => {
      field.select();
      try {
        await navigator.clipboard.writeText(field.value);
        copy.textContent = 'Скопировано';
      } catch {
        field.focus();
        field.select();
        copy.textContent = 'Текст выделен';
      }
    });
    box.replaceChildren(field, copy);
    box.scrollIntoView({ block: 'nearest' });
  };
  if (!navigator.share) return fallback();
  try {
    void navigator.share({ title: 'FistsSteel', text, ...(url ? { url } : {}) }).catch(fallback);
  } catch {
    fallback();
  }
}

export function result(run: Series, reason: string, start: (same: boolean) => void, menu: () => void) {
  const box = h('div', { class: 'run-share' });
  const title =
    run.target === undefined
      ? 'Серия завершена'
      : run.cleared > run.target
        ? 'Вызов выигран'
        : run.cleared === run.target
          ? 'Счёт равный'
          : 'Друг впереди';
  return sheet(
    title,
    'Испытание · ' + run.code,
    h(
      'div',
      { class: 'run-stats' },
      stat('Пройдено волн', run.cleared),
      stat(plural(run.champions, 'Чемпион', 'Чемпиона', 'Чемпионов'), run.champions),
      stat('Рекорд', run.record.best),
    ),
    note(reason),
    storage(run.record),
    line(
      action('Новая серия', () => start(false), true),
      action('Те же волны', () => start(true)),
      action('Вызвать друга', () => share(run, box)),
      action('Меню', menu),
    ),
    box,
  );
}
