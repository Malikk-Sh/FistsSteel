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

describe('Два пальца: зоны, тап, свайп, отмена (жесты безоружного)', () => {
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
