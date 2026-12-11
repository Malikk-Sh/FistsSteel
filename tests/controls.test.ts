import { describe, expect, it } from 'vitest';
import { TwoThumb, InputCommand } from '../src/input/TwoThumb';
import { frameToIntent, intentToFrame, makeIntent } from '../src/sim/fighter/Intent';
import { MANUAL } from '../src/sim/fighter/Arms';

/** Ввод двумя большими пальцами: распознавание без DOM. Жесты правой зоны — режим безоружного бойца. */
function rec(): TwoThumb {
  const r = new TwoThumb();
  r.setViewport(844, 390);
  r.rightMode = 'gesture';
  return r;
}

/** Правая зона — аналоговый стик оружия (режим по умолчанию у вооружённого бойца). */
function recStick(): TwoThumb {
  const r = new TwoThumb();
  r.setViewport(844, 390);
  return r;
}
const attacks = (cmds: InputCommand[]) => cmds.filter((c) => c.kind === 'attack').map((c) => (c as { dir: string }).dir);

describe('Свободный стик меча', () => {
  it('центр фиксирован при касании, отклонении и возвращении пальца', () => {
    const r = rec();
    r.rightMode = 'analog';
    const x = r.fixedAimX, y = r.fixedAimY;
    expect(r.down({ id: 2, x: x + 120, y, t: 0 })).toBe(null);
    r.down({ id: 2, x, y, t: 10 });
    expect(r.aim.active).toBe(true);
    r.move({ id: 2, x: x + 2, y: y + 1, t: 20 });
    expect(r.aim.mag).toBe(0);
    r.move({ id: 2, x: x + 35, y: y - 35, t: 80 });
    const mag = r.aim.mag;
    expect(mag).toBeGreaterThan(0.5);
    expect(r.aim.dx).toBeCloseTo(-r.aim.dy);
    r.consumeAim(1200);
    expect(r.aim.mag).toBe(mag);
    r.move({ id: 2, x: x + 150, y, t: 1210 });
    expect([r.aim.cx, r.aim.cy, r.aim.mag]).toEqual([x, y, 1]);
    r.move({ id: 2, x, y, t: 1230 });
    expect(r.aim.mag).toBe(0);
    r.up({ id: 2, x, y, t: 1250 });
    expect(r.aim.active).toBe(false);
    expect(r.drain()).toEqual([]);
  });

  it('зеркальный стик сохраняет сторону за краем, отмена сохраняет независимый стик ног', () => {
    const r = rec();
    r.rightMode = 'analog';
    r.leftHanded = true;
    const x = r.fixedAimX, y = r.fixedAimY;
    r.down({ id: 1, x: 700, y: 180, t: 0 });
    r.down({ id: 2, x: x + 36, y, t: 30 });
    expect(r.aimSpeedAt(30)).toBe(0);
    r.move({ id: 2, x: x + 160, y, t: 90 });
    expect([r.aim.dx, r.aim.mag]).toEqual([1, 1]);
    r.move({ id: 2, x: x + 85, y, t: 110 });
    expect(r.aim.dx).toBe(1);
    expect(r.aim.mag).toBeLessThan(0.6); // обратный ход действует ещё за краем круга
    r.move({ id: 2, x: x + 40, y, t: 120 });
    expect(r.aim.mag).toBeLessThan(0.9);
    r.setViewport(900, 420);
    expect(r.aim.active).toBe(false);
    expect(r.stick.active).toBe(true);
    expect(r.drain()).toEqual([]);
  });

  it('записывает положение, режим ног и нейтральное удержание для повтора', () => {
    const i = makeIntent();
    i.swordStick = i.aimActive = true;
    i.aimX = -0.61;
    i.aimY = 0.37;
    const frame = intentToFrame(i);
    expect(frame.fs).toBe(4);
    const dest = frameToIntent(frame, makeIntent());
    expect([dest.swordStick, dest.legacyStickMode, dest.aimX, dest.aimY]).toEqual([true, null, -0.61, 0.37]);
    for (const [fs, mode] of [[2, 'screenArc'], [3, 'bodyArc']] as const) {
      const previous = { ...frame, fs };
      expect(frameToIntent(previous, dest).legacyStickMode).toBe(mode);
      expect(intentToFrame(dest)).toEqual(previous);
    }
    for (const ls of [undefined, 1] as const) {
      const legacy = { ...frame, fs: 1 as const, ls };
      expect(frameToIntent(legacy, dest).legacyStickMode).toBe(ls ? 'planted' : 'walk');
      expect(intentToFrame(dest)).toEqual(legacy);
    }
    i.aimX = i.aimY = 0;
    expect(frameToIntent(intentToFrame(i), dest).aimActive).toBe(true);
    expect(frameToIntent({ x: 0, z: 1, m: 0 }, dest).swordStick).toBe(false);
  });
});

describe('Заданные удары мечом', () => {
  const point = (x: number, y: number, t = 0) => ({ id: 2, x, y, t });

  it('замах, рубящий и оба боковых одним касанием, с сохранением ходьбы', () => {
    const r = rec();
    r.rightMode = 'sword';
    r.down({ id: 1, x: 100, y: 220, t: 0 });
    r.move({ id: 1, x: 150, y: 220, t: 1 });
    r.down(point(650, 200));
    r.move(point(647, 147, 50));
    expect(r.armed).toBe(true);
    expect(r.drain()).toEqual([]);
    r.move(point(648, 111, 80));
    r.move(point(649, 138, 210));
    expect(attacks(r.drain())).toEqual(['center']);
    expect(r.armed).toBe(false);
    r.move(point(647, 161, 310));
    r.move(point(593, 158, 620));
    expect(attacks(r.drain())).toEqual(['left']);
    r.move(point(583, 159, 660));
    r.move(point(591, 160, 680));
    expect(r.drain()).toEqual([]);
    r.move(point(612, 157, 910));
    r.up(point(615, 157, 950));
    expect(attacks(r.drain())).toEqual(['right']);
    expect(r.stick.mag).toBeGreaterThan(0.5);
    expect(r.consumeAim(1000).active).toBe(false);
  });

  it('скорость не меняет тип удара, последний ход на отпускании учитывается', () => {
    const r = rec();
    r.rightMode = 'sword';
    for (const t of [12, 600]) {
      r.down(point(703, 120));
      r.up(point(700, 155, t));
      expect(attacks(r.drain())).toEqual(['center']);
    }
    r.flipSwordSides = true;
    r.leftHanded = true;
    r.down(point(160, 200));
    r.up(point(112, 201, 70));
    expect(attacks(r.drain())).toEqual(['right']);
  });

  it('тап, удержание, дрожание и спорная диагональ не выбирают удар', () => {
    const r = rec();
    r.rightMode = 'sword';
    for (const t of [15, 800]) {
      r.down(point(650, 180));
      r.move(point(656, 175, 8));
      r.up(point(651, 200, t));
    }
    r.down(point(650, 180));
    r.move(point(690, 220, 100));
    expect(r.drain()).toEqual([]);
    r.cancelAll();
    r.up(point(690, 270, 120));
    expect(r.drain()).toEqual([]);
    r.down(point(650, 180));
    r.move(point(690, 220, 100));
    r.move(point(693, 253, 150));
    expect(attacks(r.drain())).toEqual(['center']);
  });

  it('смена оружия сбрасывает жест и сохраняет независимые команды', () => {
    const r = rec();
    r.rightMode = 'sword';
    r.down(point(650, 180));
    r.move(point(650, 220, 30));
    r.push({ kind: 'parry', t: 35 });
    r.rightMode = 'gesture';
    r.up(point(650, 220, 40));
    expect(r.drain()).toEqual([{ kind: 'parry', t: 35 }]);
    r.push({ kind: 'attack', dir: 'high', t: 50 });
    r.rightMode = 'sword';
    expect(attacks(r.drain())).toEqual(['high']);
  });

  it('повтор сохраняет режим удара, прежние записи используют исходные позы', () => {
    const i = makeIntent();
    i.guidedSword = true;
    i.attack = 'left';
    const fr = intentToFrame(i);
    expect(frameToIntent(fr, makeIntent()).guidedSword).toBe(true);
    expect(frameToIntent({ x: 0, z: 1, m: 0 }, i).guidedSword).toBe(false);
  });
});

describe('Два пальца: зоны, тап, свайп, отмена (жесты безоружного)', () => {
  it('у края плавающего джойстика обратный ход сразу замедляет шаг', () => {
    const r = recStick();
    r.down({ id: 1, x: 100, y: 200, t: 0 });
    r.move({ id: 1, x: 240, y: 200, t: 16 });
    expect(r.stick.mag).toBe(1);
    r.move({ id: 1, x: 230, y: 200, t: 33 });
    expect(r.stick.mag).toBeGreaterThan(0);
    expect(r.stick.mag).toBeLessThan(1);
    r.move({ id: 1, x: 240 - r.stickRadius(), y: 200, t: 50 });
    expect(r.stick.mag).toBe(0);
  });

  it('сначала ходьба, затем удар: движение не сбрасывается при отпускании атаки, касание зоны атаки не уводит джойстик', () => {
    const r = rec();
    r.down({ id: 1, x: 120, y: 300, t: 0 });
    r.move({ id: 1, x: 170, y: 300, t: 16 });
    expect(r.stick.active).toBe(true);
    expect(r.stick.mag).toBeGreaterThan(0.5);
    const cx = r.stick.cx;
    r.down({ id: 2, x: 700, y: 220, t: 40 });
    expect(r.armed).toBe(true);
    r.up({ id: 2, x: 702, y: 221, t: 150 });
    expect(attacks(r.drain())).toEqual(['center']);
    expect(r.stick.active).toBe(true);
    expect(r.stick.mag).toBeGreaterThan(0.5);
    expect(r.stick.cx).toBe(cx);
  });

  it('сначала палец атаки, затем ходьба: оба работают одновременно, свайп вверх — один высокий удар', () => {
    const r = rec();
    r.down({ id: 7, x: 650, y: 250, t: 0 });
    r.down({ id: 3, x: 140, y: 300, t: 20 });
    r.move({ id: 3, x: 140, y: 250, t: 40 });
    r.move({ id: 7, x: 652, y: 238, t: 50 });
    expect(r.drain().length).toBe(0); // 12 px — ниже порога
    r.move({ id: 7, x: 653, y: 222, t: 70 });
    r.move({ id: 7, x: 655, y: 190, t: 90 });
    r.up({ id: 7, x: 655, y: 190, t: 140 });
    expect(attacks(r.drain())).toEqual(['high']);
    expect(r.stick.active).toBe(true);
    expect(r.stick.dy).toBeLessThan(-0.9);
  });

  it('палец ходьбы, пересёкший границу зон, остаётся ходьбой и не атакует', () => {
    const r = rec();
    r.down({ id: 1, x: 200, y: 300, t: 0 });
    for (let x = 220; x <= 640; x += 40) r.move({ id: 1, x, y: 290, t: x });
    expect(r.moveId).toBe(1);
    expect(r.attackTouch).toBeNull();
    r.up({ id: 1, x: 640, y: 290, t: 700 });
    expect(r.drain().length).toBe(0);
    expect(r.stick.active).toBe(false);
  });

  it('четыре свайпа дают высокий, низкий, левый и правый удар; отпускание после подтверждения не дублирует', () => {
    const r = rec();
    const cases: [number, number, string][] = [[0, -40, 'high'], [0, 40, 'low'], [-40, 0, 'left'], [40, 0, 'right']];
    let t = 0;
    for (const [dx, dy, want] of cases) {
      r.down({ id: 9, x: 600, y: 200, t });
      r.move({ id: 9, x: 600 + dx * 0.4, y: 200 + dy * 0.4, t: t + 16 });
      r.move({ id: 9, x: 600 + dx, y: 200 + dy, t: t + 32 });
      r.move({ id: 9, x: 600 + dx * 1.5, y: 200 + dy * 1.5, t: t + 48 });
      r.up({ id: 9, x: 600 + dx * 1.5, y: 200 + dy * 1.5, t: t + 80 });
      expect(attacks(r.drain())).toEqual([want]);
      t += 500;
    }
  });

  it('первый уверенный вектор фиксируется на дугу: поворот пальца после порога не меняет удар', () => {
    const r = rec();
    r.down({ id: 4, x: 600, y: 200, t: 0 });
    r.move({ id: 4, x: 600, y: 170, t: 30 });
    r.move({ id: 4, x: 650, y: 170, t: 60 });
    r.move({ id: 4, x: 700, y: 230, t: 90 });
    r.up({ id: 4, x: 700, y: 230, t: 120 });
    expect(attacks(r.drain())).toEqual(['high']);
  });

  it('отмена до порога не запускает удар, отмена после подтверждения — второго удара', () => {
    const r = rec();
    r.down({ id: 5, x: 600, y: 200, t: 0 });
    r.move({ id: 5, x: 610, y: 205, t: 20 });
    r.cancel(5);
    expect(r.drain().length).toBe(0);
    r.down({ id: 6, x: 600, y: 200, t: 100 });
    r.move({ id: 6, x: 600, y: 240, t: 130 });
    r.cancel(6);
    r.up({ id: 6, x: 600, y: 240, t: 160 });
    expect(attacks(r.drain())).toEqual(['low']);
  });

  it('быстрый тап целиком между двумя тиками сохраняется в очереди до тика', () => {
    const r = rec();
    r.down({ id: 11, x: 700, y: 200, t: 1000 });
    r.up({ id: 11, x: 701, y: 200, t: 1009 });
    // тик симуляции наступает позже — команда не потеряна
    expect(attacks(r.drain())).toEqual(['center']);
    expect(r.drain().length).toBe(0);
  });

  it('долгое удержание без свайпа — отмена, без удара', () => {
    const r = rec();
    r.down({ id: 12, x: 700, y: 200, t: 0 });
    r.up({ id: 12, x: 703, y: 202, t: 900 });
    expect(r.drain().length).toBe(0);
  });

  it('десять случайных действий не создают ни одного взмаха или окна отбива', () => {
    const r = rec();
    let t = 0;
    const out: InputCommand[] = [];
    const drain = () => out.push(...r.drain());
    // 1–3: мелкие поправки джойстика и возвраты в центр
    r.down({ id: 1, x: 150, y: 300, t: (t += 10) });
    for (let k = 0; k < 3; k++) {
      r.move({ id: 1, x: 158, y: 296, t: (t += 16) });
      r.move({ id: 1, x: 150, y: 300, t: (t += 16) });
      drain();
    }
    // 4: отпускание левого пальца
    r.up({ id: 1, x: 150, y: 300, t: (t += 10) });
    drain();
    // 5: ходьба и резкий разворот джойстика
    r.down({ id: 2, x: 150, y: 300, t: (t += 10) });
    r.move({ id: 2, x: 200, y: 300, t: (t += 16) });
    r.move({ id: 2, x: 100, y: 300, t: (t += 16) });
    drain();
    // 6: системная отмена ходьбы
    r.cancel(2);
    drain();
    // 7: касание зоны атаки и отмена
    r.down({ id: 3, x: 650, y: 200, t: (t += 10) });
    r.cancel(3);
    drain();
    // 8: пауза посреди касания зоны атаки
    r.down({ id: 4, x: 650, y: 200, t: (t += 10) });
    r.cancelAll();
    r.up({ id: 4, x: 650, y: 200, t: (t += 50) });
    drain();
    // 9: поворот экрана посреди свайпа
    r.down({ id: 5, x: 650, y: 200, t: (t += 10) });
    r.move({ id: 5, x: 650, y: 190, t: (t += 16) });
    r.cancelAll();
    r.move({ id: 5, x: 650, y: 150, t: (t += 16) });
    r.up({ id: 5, x: 650, y: 150, t: (t += 16) });
    drain();
    // 10: долгое удержание зоны атаки
    r.down({ id: 6, x: 650, y: 200, t: (t += 10) });
    r.up({ id: 6, x: 652, y: 201, t: (t += 1200) });
    drain();
    expect(out.filter((c) => c.kind === 'attack' || c.kind === 'parry').length).toBe(0);
  });

  it('пауза и поворот очищают оба указателя и ожидающие команды без синтетической атаки', () => {
    const r = rec();
    r.down({ id: 1, x: 150, y: 300, t: 0 });
    r.move({ id: 1, x: 190, y: 300, t: 16 });
    r.down({ id: 2, x: 650, y: 200, t: 20 });
    r.push({ kind: 'parry', t: 25 });
    r.cancelAll();
    expect(r.stick.active).toBe(false);
    expect(r.attackTouch).toBeNull();
    r.up({ id: 2, x: 650, y: 200, t: 60 });
    r.up({ id: 1, x: 190, y: 300, t: 60 });
    expect(r.drain().length).toBe(0);
  });

  it('режим для левшей меняет зоны местами, направления свайпов остаются экранными', () => {
    const r = rec();
    r.leftHanded = true;
    expect(r.zoneAt(100)).toBe('attack');
    expect(r.zoneAt(700)).toBe('move');
    r.down({ id: 1, x: 700, y: 300, t: 0 });
    r.move({ id: 1, x: 740, y: 300, t: 16 });
    expect(r.stick.dx).toBeGreaterThan(0.9);
    r.down({ id: 2, x: 150, y: 200, t: 20 });
    r.move({ id: 2, x: 110, y: 200, t: 40 });
    r.up({ id: 2, x: 110, y: 200, t: 60 });
    expect(attacks(r.drain())).toEqual(['left']);
  });

  it('порог свайпа настраивается (20–28 px)', () => {
    const r = rec();
    r.swipeThreshold = 28;
    r.down({ id: 1, x: 600, y: 200, t: 0 });
    r.move({ id: 1, x: 600, y: 176, t: 20 }); // 24 px < 28
    expect(r.drain().length).toBe(0);
    r.move({ id: 1, x: 600, y: 170, t: 40 }); // 30 px
    expect(attacks(r.drain())).toEqual(['high']);
    r.up({ id: 1, x: 600, y: 170, t: 60 });
    r.swipeThreshold = 20;
    r.down({ id: 2, x: 600, y: 200, t: 100 });
    r.move({ id: 2, x: 622, y: 200, t: 120 });
    expect(attacks(r.drain())).toEqual(['right']);
  });

  it('кнопка отбива: одна ожидающая команда за раз, отбив не связан с ходьбой', () => {
    const r = rec();
    r.down({ id: 1, x: 150, y: 300, t: 0 });
    r.move({ id: 1, x: 200, y: 300, t: 16 });
    r.push({ kind: 'parry', t: 20 });
    r.push({ kind: 'parry', t: 22 });
    const c = r.drain();
    expect(c.filter((x) => x.kind === 'parry').length).toBe(1);
    expect(r.stick.mag).toBeGreaterThan(0.5);
  });
});

describe('Правый стик оружия: непрерывный вектор вместо жестов', () => {
  it('новое касание само по себе не бьёт: площадка встаёт под палец, ход копится до тика и забирается один раз', () => {
    const r = recStick();
    expect(r.rightMode).toBe('stick');
    r.down({ id: 5, x: 650, y: 220, t: 0 });
    expect(r.aim.active).toBe(true);
    const seq0 = r.track.seq;
    let a = r.consumeAim(0);
    expect(a.active).toBe(true);
    expect(a.dx).toBe(0);
    expect(a.dy).toBe(0);
    // ход между двумя тиками суммируется в экранных осях и забирается ровно один раз
    r.move({ id: 5, x: 680, y: 220, t: 16 });
    r.move({ id: 5, x: 700, y: 210, t: 32 });
    a = r.consumeAim(33);
    expect(a.dx).toBe(50);
    expect(a.dy).toBe(-10);
    expect(a.span).toBeGreaterThan(0.025);
    expect(a.speed).toBeGreaterThan(0);
    expect(a.seq).toBe(seq0);
    a = r.consumeAim(34);
    expect(a.dx).toBe(0);
    expect(a.dy).toBe(0);
    // смена направления сколько угодно раз одним касанием: ход — алгебраическая сумма
    for (let k = 0; k < 6; k++) r.move({ id: 5, x: 700 + (k % 2 ? -40 : 0), y: 210, t: 50 + k * 16 });
    a = r.consumeAim(150);
    expect(a.dx).toBe(-40);
    // последний ход приходит вместе с отпусканием и не теряется; новое касание — новый номер
    r.up({ id: 5, x: 672, y: 210, t: 200 });
    expect(r.aim.active).toBe(false);
    a = r.consumeAim(201);
    expect(a.active).toBe(false);
    expect(a.dx).toBe(12);
    expect(a.speed).toBe(0);
    r.down({ id: 6, x: 600, y: 200, t: 300 });
    expect(r.consumeAim(301).seq).toBe(seq0 + 1);
    expect(r.drain().filter((c) => c.kind === 'attack' || c.kind === 'parry').length).toBe(0);
  });

  it('скорость руки — по времени движения: один ход быстро и медленно; стоящий палец быстро даёт ноль', () => {
    const speedOf = (n: number) => {
      const r = recStick();
      r.down({ id: 5, x: 650, y: 220, t: 0 });
      let peak = 0;
      for (let k = 1; k <= n; k++) {
        r.move({ id: 5, x: 650 + (30 * k) / n, y: 220, t: k * 16 });
        peak = Math.max(peak, r.aimSpeedAt(k * 16));
      }
      return { r, peak, end: n * 16 };
    };
    const fast = speedOf(5);
    const slow = speedOf(30);
    // 30 px за 80 мс против 30 px за 0.5 с
    expect(fast.peak).toBeGreaterThan(220);
    expect(slow.peak).toBeLessThan(80);
    expect(fast.peak).toBeGreaterThan(slow.peak * 4);
    // палец остановился: через 100 мс скорость почти ноль, ход не прибавляется
    expect(fast.r.aimSpeedAt(fast.end + 100)).toBeLessThan(fast.peak * 0.1);
    // склеенные события с одной меткой времени не дают бесконечной скорости
    const r = recStick();
    r.down({ id: 5, x: 650, y: 220, t: 0 });
    r.move({ id: 5, x: 660, y: 220, t: 16 });
    r.move({ id: 5, x: 670, y: 220, t: 16 });
    expect(Number.isFinite(r.aimSpeedAt(16))).toBe(true);
    expect(r.aimSpeedAt(16)).toBeLessThan(3000);
  });

  it('скорость руки не зависит от частоты кадров: один и тот же ход при 30 и 60 кадрах/с', () => {
    const at = (fps: number) => {
      const r = recStick();
      const fr = 1000 / fps;
      for (let i = 0; i < 30; i++) r.noteFrame(fr);
      r.down({ id: 5, x: 650, y: 220, t: 0 });
      // 30 px за 100 мс: событие раз в кадр, тик забирает ход в следующем кадре (как в игре)
      const n = Math.round(100 / fr);
      let peak = 0;
      for (let k = 1; k <= n; k++) {
        r.move({ id: 5, x: 650 + (30 * k) / n, y: 220, t: k * fr });
        peak = Math.max(peak, r.consumeAim(k * fr + fr).speed);
      }
      return { peak, still: r.aimSpeedAt(n * fr + 150) };
    };
    const a60 = at(60), a30 = at(30);
    expect(a30.peak).toBeGreaterThan(a60.peak * 0.85);
    expect(a30.peak).toBeLessThan(a60.peak * 1.2);
    // 30 px за 100 мс — удар при обеих частотах (единица — меньшая сторона области, 390 px)
    expect(a30.peak / 390).toBeGreaterThan(MANUAL.strikeHand);
    expect(a60.peak / 390).toBeGreaterThan(MANUAL.strikeHand);
    // стоящий палец гаснет при обеих частотах
    expect(a30.still).toBeLessThan(a30.peak * 0.1);
    expect(a60.still).toBeLessThan(a60.peak * 0.1);
  });

  it('кадр с двумя тиками отдаёт события касания по времени: при 30 кадрах/с тики получают то же, что при 60, на тик позже', () => {
    // запись событий 120 Гц (метки не совпадают с границами кадров): левый палец ведёт джойстик, правый — клинок
    // (медленный ход вверх, быстрый вправо и сразу обратно, короткий ход с остановкой посреди кадра, быстрый вниз),
    // посреди кадра — кнопка отбива
    type Ev = { t: number; kind: 'down' | 'move' | 'up' | 'parry'; id: number; x: number; y: number };
    const tl: Ev[] = [];
    const pos: Record<number, { x: number; y: number }> = {};
    const at = (t: number, kind: Ev['kind'], id: number, x = 0, y = 0) => {
      tl.push({ t, kind, id, x, y });
      if (kind !== 'parry') pos[id] = { x, y };
    };
    const stroke = (t0: number, ms: number, id: number, dx: number, dy: number) => {
      const n = Math.max(1, Math.round(ms / (1000 / 120)));
      const p0 = { ...pos[id] };
      for (let k = 1; k <= n; k++) at(t0 + (ms * k) / n, 'move', id, p0.x + (dx * k) / n, p0.y + (dy * k) / n);
    };
    at(3, 'down', 5, 650, 220);
    at(41, 'down', 4, 120, 300);
    stroke(47, 90, 4, 50, -10);
    at(613, 'up', 4, 170, 290);
    stroke(105, 400, 5, 0, -40);
    stroke(812, 70, 5, 37, 0);
    stroke(882, 70, 5, -37, 0);
    at(1107, 'parry', 0);
    stroke(1230, 45, 5, 0, 10);
    stroke(1508, 70, 5, 0, 36);
    tl.sort((a, b) => a.t - b.t);
    // по кадрам: события до кадра, тики кадра читают часы его конца (как покадровая съёмка игры)
    const run = (fps: number, events: Ev[]) => {
      const r = recStick();
      const fr = 1000 / fps;
      for (let i = 0; i < 200; i++) r.noteFrame(fr);
      const ticks: { dx: number; dy: number; speed: number; mag: number; sx: number; parry: number }[] = [];
      let k = 0;
      const n = Math.round(fr / (1000 / 60));
      for (let f = 0; f * fr < 1800; f++) {
        const ms = f * fr;
        while (k < events.length && events[k].t <= ms + 1e-6) {
          const e = events[k++];
          if (e.kind === 'parry') r.postCommand({ kind: 'parry', t: e.t });
          else r.post(e.kind, { id: e.id, x: e.x, y: e.y, t: e.t });
        }
        for (let i = 0; i < n; i++) {
          const after = n - 1 - i;
          r.advance(ms + fr, after);
          const a = r.consumeAim(ms + fr - after * (1000 / 60));
          const parry = r.drain().filter((c) => c.kind === 'parry').length;
          ticks.push({ dx: a.dx, dy: a.dy, speed: a.speed, mag: r.stick.mag, sx: r.stick.x, parry });
        }
      }
      return ticks;
    };
    const a60 = run(60, tl), a30 = run(30, tl);
    let moving = 0, secondHalf = 0, walk = 0;
    for (let i = 0; i + 1 < a30.length && i < a60.length; i++) {
      const p = a30[i + 1], q = a60[i];
      expect(p.dx).toBeCloseTo(q.dx, 9);
      expect(p.dy).toBeCloseTo(q.dy, 9);
      expect(p.mag).toBeCloseTo(q.mag, 9);
      expect(p.sx).toBeCloseTo(q.sx, 9);
      expect(p.parry).toBe(q.parry);
      if (q.mag > 0) walk++;
      if (q.dx !== 0 || q.dy !== 0) {
        moving++;
        // в непрерывном ходе скорость близка (первое событие после остановки оценивается по порогу остановки, а он
        // зависит от частоты кадров — так задумано)
        if (i > 0 && (a60[i - 1].dx !== 0 || a60[i - 1].dy !== 0) && q.speed > 50) expect(Math.abs(p.speed / q.speed - 1)).toBeLessThan(0.35);
      }
      // ход начался во второй половине кадра 30 кадров/с: первый тик кадра его не получает (поровну дал бы половину)
      if (i % 2 === 1 && a30[i].dx === 0 && a30[i].dy === 0 && (p.dx !== 0 || p.dy !== 0)) secondHalf++;
    }
    expect(moving).toBeGreaterThan(40);
    expect(walk).toBeGreaterThan(20);
    expect(secondHalf).toBeGreaterThan(0);
    expect(a60.filter((q) => q.parry).length).toBe(1);
    const sumY = (t: { dy: number }[]) => t.reduce((s, q) => s + q.dy, 0);
    expect(sumY(a30)).toBeCloseTo(sumY(a60), 6);
    expect(sumY(a60)).toBeCloseTo(6, 6);
    // одно событие на кадр (склеенные события, как отдаёт браузер): ход кадра делится между тиками поровну
    const F = 1000 / 30;
    const right = tl.filter((e) => e.id === 5 && e.kind === 'move');
    const perFrame = right.filter((e, i) => i === right.length - 1 || Math.ceil(right[i + 1].t / F - 1e-9) !== Math.ceil(e.t / F - 1e-9));
    const glued: Ev[] = [{ t: 0, kind: 'down', id: 5, x: 650, y: 220 }, ...perFrame.map((e) => ({ ...e, t: Math.ceil(e.t / F - 1e-9) * F }))];
    const g30 = run(30, glued);
    let halves = 0;
    for (let i = 0; i + 1 < g30.length; i += 2) {
      expect(g30[i].dx).toBeCloseTo(g30[i + 1].dx, 9);
      expect(g30[i].dy).toBeCloseTo(g30[i + 1].dy, 9);
      if (g30[i].dx !== 0 || g30[i].dy !== 0) halves++;
    }
    expect(halves).toBeGreaterThan(10);
    expect(sumY(g30)).toBeCloseTo(6, 6);
  });

  it('очередь касаний: прямые вызовы и очередь дают одно и то же, отмена очищает очередь', () => {
    const a = recStick(), b = recStick();
    const evs: ['down' | 'move' | 'up', number, number, number][] = [['down', 650, 220, 0], ['move', 680, 220, 16], ['move', 700, 210, 32], ['up', 700, 210, 48]];
    for (const [k, x, y, t] of evs) {
      a[k]({ id: 5, x, y, t });
      b.post(k, { id: 5, x, y, t });
    }
    b.advance(50);
    const sa = a.consumeAim(50), sb = b.consumeAim(50);
    expect(sb.dx).toBe(sa.dx);
    expect(sb.dy).toBe(sa.dy);
    expect(sb.seq).toBe(sa.seq);
    // пауза: события в очереди не доходят до распознавателя
    b.post('down', { id: 6, x: 650, y: 220, t: 60 });
    b.post('move', { id: 6, x: 700, y: 220, t: 76 });
    b.postCommand({ kind: 'parry', t: 70 });
    b.cancelAll();
    b.advance(80);
    expect(b.aim.active).toBe(false);
    expect(b.consumeAim(80).dx).toBe(0);
    expect(b.drain().length).toBe(0);
  });

  it('центр команды под пальцем и у края экрана: касание вектора не даёт', () => {
    const r = recStick();
    // правый стик у самого края
    r.down({ id: 5, x: 840, y: 386, t: 0 });
    expect(r.aim.cx).toBe(840);
    expect(r.aim.cy).toBe(386);
    expect(r.aim.mag).toBe(0);
    r.move({ id: 5, x: 840, y: 386, t: 16 });
    expect(r.aim.mag).toBe(0);
    r.move({ id: 5, x: 830, y: 386, t: 32 });
    expect(r.aim.dx).toBeLessThan(-0.99);
    // левый стик у края — тоже без мгновенного хода
    r.down({ id: 6, x: 3, y: 388, t: 40 });
    expect(r.stick.cx).toBe(3);
    expect(r.stick.mag).toBe(0);
  });

  it('основание площадки плывёт за далёким пальцем, ход при этом не теряется', () => {
    const r = recStick();
    r.down({ id: 5, x: 650, y: 220, t: 0 });
    const cx = r.aim.cx;
    r.move({ id: 5, x: 650 + 160, y: 220, t: 32 });
    expect(r.aim.cx).toBeGreaterThan(cx);
    expect(r.consumeAim(33).dx).toBe(160);
  });

  it('два указателя в любом порядке: стик и ходьба работают одновременно и независимо', () => {
    // сначала стик, затем ходьба
    const a = recStick();
    a.down({ id: 1, x: 650, y: 220, t: 0 });
    a.down({ id: 2, x: 150, y: 300, t: 10 });
    a.move({ id: 2, x: 150, y: 250, t: 20 });
    a.move({ id: 1, x: 610, y: 220, t: 30 });
    expect(a.stick.active && a.stick.mag > 0.5).toBe(true);
    expect(a.aim.dx).toBeLessThan(-0.99);
    a.up({ id: 2, x: 150, y: 250, t: 40 });
    expect(a.stick.active).toBe(false);
    expect(a.aim.active).toBe(true);
    // сначала ходьба, затем стик; отпускание стика не трогает ходьбу
    const b = recStick();
    b.down({ id: 3, x: 150, y: 300, t: 0 });
    b.move({ id: 3, x: 200, y: 300, t: 10 });
    b.down({ id: 4, x: 650, y: 220, t: 20 });
    b.move({ id: 4, x: 650, y: 260, t: 30 });
    expect(b.aim.dy).toBeGreaterThan(0.99);
    b.up({ id: 4, x: 650, y: 260, t: 40 });
    expect(b.aim.active).toBe(false);
    expect(b.stick.active && b.stick.mag > 0.5).toBe(true);
    expect(b.drain().length).toBe(0);
  });

  it('пауза, системная отмена и поворот очищают команду стика', () => {
    const r = recStick();
    r.down({ id: 6, x: 650, y: 220, t: 0 });
    r.move({ id: 6, x: 700, y: 220, t: 16 });
    const seq = r.track.seq;
    r.cancel(6);
    expect(r.aim.active).toBe(false);
    expect(r.aim.mag).toBe(0);
    // проведённый, но не забранный ход отмена сбрасывает; номер касания меняется — клинок встаёт на месте
    const a = r.consumeAim(20);
    expect(a.dx).toBe(0);
    expect(a.seq).toBe(seq + 1);
    r.down({ id: 7, x: 650, y: 220, t: 30 });
    r.move({ id: 7, x: 650, y: 170, t: 46 });
    r.cancelAll();
    expect(r.aim.active).toBe(false);
    expect(r.aim.mag).toBe(0);
    // поздние события отменённого указателя игнорируются
    r.move({ id: 7, x: 650, y: 120, t: 60 });
    expect(r.aim.mag).toBe(0);
  });

  it('зеркальная раскладка: стик слева, экранные направления сохраняются', () => {
    const r = recStick();
    r.leftHanded = true;
    r.down({ id: 1, x: 150, y: 220, t: 0 });
    r.move({ id: 1, x: 200, y: 220, t: 16 });
    expect(r.aim.active).toBe(true);
    expect(r.aim.dx).toBeGreaterThan(0.99);
    r.down({ id: 2, x: 700, y: 300, t: 20 });
    r.move({ id: 2, x: 700, y: 250, t: 36 });
    expect(r.stick.active).toBe(true);
    expect(r.stick.dy).toBeLessThan(-0.99);
  });

  it('вектор стика попадает в кадр записи ввода и воспроизводится тем же намерением', () => {
    const i = makeIntent();
    i.aimActive = true;
    i.aimX = 0.7071;
    i.aimY = -0.3;
    const fr = intentToFrame(i);
    expect(fr.ax).toBeCloseTo(0.707, 3);
    expect(fr.ay).toBeCloseTo(-0.3, 3);
    const back = frameToIntent(JSON.parse(JSON.stringify(fr)), makeIntent());
    expect(back.aimActive).toBe(true);
    expect(back.aimX).toBeCloseTo(0.707, 3);
    expect(back.aimY).toBeCloseTo(-0.3, 3);
    // отпущенный стик — пустая команда
    i.aimActive = false;
    const fr2 = intentToFrame(i);
    expect(fr2.ax).toBeUndefined();
    const back2 = frameToIntent(fr2, makeIntent());
    expect(back2.aimActive).toBe(false);
    expect(back2.aimX).toBe(0);
  });
});
