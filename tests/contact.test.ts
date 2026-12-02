import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { ready, newSim, spec, heroSpec, run, attack, setMove, release } from './helpers';
import { DT } from '../src/sim/constants';
import { CUT_RULES, classifyEdgeContact, EdgeContact } from '../src/sim/combat/Combat';
import { isCore, SegId } from '../src/sim/body/skeleton';
import type { Fighter } from '../src/sim/fighter/Fighter';
import type { Simulation } from '../src/sim/Simulation';

beforeAll(async () => {
  await ready();
});

/** Поперечный проход горизонтального клинка через вертикальное звено (плоскость реза ⟂ оси звена). */
function edge(over: Partial<EdgeContact> = {}): EdgeContact {
  return {
    I: 1.1, limb: true, idx: 1, childAttached: true, armored: false, invulnerable: false,
    bladeAxis: new Vector3(0, 0, 1), pass: new Vector3(1, 0, 0), normalIn: new Vector3(1, 0, 0), limbAxis: new Vector3(0, -1, 0),
    sParam: 0.5, bladeLen: 0.95, limbR: 0.052, tParam: 0.15,
    ...over,
  };
}

describe('Три результата контакта кромки: правила', () => {
  it('слабый подтверждённый ход — след, сильный — проруб, сильный поперечный у стыка — отделение', () => {
    expect(classifyEdgeContact(edge({ I: CUT_RULES.markMin + 0.05 })).cut).toBe('mark');
    expect(classifyEdgeContact(edge({ I: CUT_RULES.deepMin + 0.05 })).cut).toBe('deep');
    const s = classifyEdgeContact(edge());
    expect(s.cut).toBe('sever');
    expect(s.sever).toBe('self');
    // у дальнего стыка отделяется дочернее звено (кисть у запястья)
    const far = classifyEdgeContact(edge({ tParam: 0.85 }));
    expect(far.cut).toBe('sever');
    expect(far.sever).toBe('child');
  });

  it('сильный проход по середине длинного звена — разрез по сечению там же; у культи — проруб', () => {
    const r = classifyEdgeContact(edge({ tParam: 0.5 }));
    expect(r.cut).toBe('sever');
    expect(r.sever).toBe('mid');
    // за звеном уже нет дочерней ветви (культя): по середине — глубокий проруб
    const s = classifyEdgeContact(edge({ tParam: 0.5, childAttached: false, stump: true }));
    expect(s.cut).toBe('deep');
    expect(s.why).toMatch(/^zone/);
  });

  it('продольный проход, скольжение, острие и броня не отделяют', () => {
    // плоскость реза содержит ось звена: клинок идёт вдоль руки
    expect(classifyEdgeContact(edge({ bladeAxis: new Vector3(0, 1, 0), pass: new Vector3(1, 0, 0) })).cut).toBe('deep');
    // кромка скользит по поверхности, а не входит в сечение
    expect(classifyEdgeContact(edge({ normalIn: new Vector3(0, 0, 1) })).cut).toBe('deep');
    // встреча самым острием
    expect(classifyEdgeContact(edge({ sParam: 0.99 })).cut).toBe('deep');
    expect(classifyEdgeContact(edge({ armored: true })).cut).toBe('deep');
  });

  it('корпус и голова не разделяются ни при какой скорости', () => {
    const r = classifyEdgeContact(edge({ limb: false, I: 1.5 }));
    expect(r.cut).toBe('deep');
    expect(r.sever).toBeNull();
  });
});

/** Неподвижная пешка перед героем; герой бьёт шаблонными командами. */
function duel(weapon: 'long_sword' | 'hammer' = 'long_sword', foeSpec = spec('swordsman', 0, { right: 'long_sword' }), dist = 1.8, power?: number): { sim: Simulation; hero: Fighter; foe: Fighter } {
  const sim = newSim(4);
  const hs = heroSpec(weapon);
  if (power !== undefined) hs.power = power;
  const hero = sim.addFighter(hs, new Vector3(), 0, 0, true);
  run(sim, 0.6);
  const foe = sim.addFighter(foeSpec, new Vector3(0, 0, dist), Math.PI, 1);
  foe.immobile = true;
  foe.refreshCaps(sim.time);
  run(sim, 0.4);
  return { sim, hero, foe };
}

describe('Разрез внутри звена: обломок, культя и поверхности среза', () => {
  it('разрез середины бедра: дальняя часть с голенью и стопой отделяется, культя короче, нога потеряна', () => {
    const sim = newSim(1);
    const f = sim.addFighter(spec('swordsman', 0, { right: 'long_sword' }), new Vector3(), 0, 1);
    run(sim, 0.5);
    const thigh = f.rag.seg.thighL;
    const len0 = thigh.def.hitA.distanceTo(thigh.def.hitB);
    const list = f.rag.severMid('thighL', 0.5);
    expect(list).toEqual(['shinL', 'footL']);
    expect(thigh.attached).toBe(true);
    expect(thigh.cutY).not.toBeNull();
    expect(thigh.def.hitA.distanceTo(thigh.def.hitB)).toBeLessThan(len0 * 0.6);
    expect(f.rag.pieces.length).toBe(1);
    f.refreshCaps(sim.time);
    expect(f.limbAttached('leg', 'L')).toBe(false);
    expect(f.caps.move).toBe('hop');
    // обломок и голень летят вместе (шарнир обломка), а не остаются у бойца
    const piece = f.rag.pieces[0];
    run(sim, 1.0);
    expect(piece.cache.pos.distanceTo(f.rag.seg.shinL.cache.pos)).toBeLessThan(0.45);
    // повторный разрез культи по середине невозможен
    expect(f.rag.severMid('thighL', 0.5)).toBeNull();
    sim.dispose();
  });
});

describe('Три результата контакта: реальный контакт клинка', () => {
  it('серия слабых попаданий по одним и тем же звеньям не отделяет конечность (нет скрытого запаса урона)', () => {
    let marks = 0, severs = 0;
    const hitsBySeg = new Map<SegId, number>();
    for (const dist of [1.6, 1.8, 2.0]) {
      const { sim, hero, foe } = duel('long_sword', spec('swordsman', 0, { right: 'long_sword' }), dist, 0.32);
      for (let k = 0; k < 8; k++) {
        attack(hero, k % 2 ? 'left' : 'right');
        run(sim, 0.9, (evs) => {
          for (const e of evs) {
            if (e.type === 'hit' && e.fighter === foe.id && e.cut) {
              if (e.cut === 'mark') marks++;
              hitsBySeg.set(e.seg, (hitsBySeg.get(e.seg) ?? 0) + 1);
            }
            if (e.type === 'sever') severs++;
          }
        });
      }
      sim.dispose();
    }
    expect(marks).toBeGreaterThanOrEqual(4);
    expect(Math.max(...hitsBySeg.values())).toBeGreaterThanOrEqual(3);
    expect(severs).toBe(0);
  });

  it('след хранится в системе звена: точка следа лежит у места контакта, разные попадания — разные точки', () => {
    const marks: { seg: SegId; lp: Vector3; world: Vector3; local: Vector3 }[] = [];
    for (const dist of [1.6, 1.8, 2.0]) {
      for (const dir of ['right', 'left', 'center', 'low'] as const) {
        const { sim, hero, foe } = duel('long_sword', spec('swordsman', 0, { right: 'long_sword' }), dist, 0.45);
        attack(hero, dir);
        run(sim, 0.9, (evs) => {
          for (const e of evs) {
            if (e.type !== 'hit' || e.fighter !== foe.id || !e.mark) continue;
            const seg = foe.rag.seg[e.seg].cache;
            // перевод контакта в систему звена в позе контакта (конец шага)
            const local = e.pos.clone().sub(seg.pos).applyQuaternion(seg.rot.clone().invert());
            marks.push({ seg: e.seg, lp: e.mark.lp.clone(), world: e.pos.clone(), local });
          }
        });
        sim.dispose();
      }
    }
    expect(marks.length).toBeGreaterThanOrEqual(3);
    for (const m of marks) {
      // точка на оси следа и локальная точка контакта совпадают с точностью до толщины звена и шага
      expect(m.lp.distanceTo(m.local)).toBeLessThan(0.25);
    }
    // на одном звене есть следы в разных местах
    const bySeg = new Map<SegId, Vector3[]>();
    for (const m of marks) bySeg.set(m.seg, [...(bySeg.get(m.seg) ?? []), m.lp]);
    let spread = 0;
    for (const pts of bySeg.values()) for (const a of pts) for (const b of pts) spread = Math.max(spread, a.distanceTo(b));
    expect(spread).toBeGreaterThan(0.03);
  });

  it('удар, остановленный щитом, не оставляет следа на корпусе в той же дуге', () => {
    let blocks = 0, behind = 0;
    for (const dir of ['center', 'high', 'right', 'left'] as const) {
      for (const dist of [1.7, 1.9]) {
        const { sim, hero, foe } = duel('long_sword', spec('veteran', 2, { right: 'long_sword', left: 'round_shield' }), dist);
        for (let k = 0; k < 2; k++) {
          attack(hero, dir);
          let blocked = false;
          run(sim, 0.9, (evs) => {
            for (const e of evs) {
              if (e.type === 'clash' && e.kind === 'block' && e.attacker === hero.id) {
                blocked = true;
                blocks++;
              }
              if (blocked && e.type === 'hit' && e.by === hero.id && e.fighter === foe.id && isCore(e.seg)) behind++;
            }
          });
        }
        sim.dispose();
      }
    }
    expect(blocks).toBeGreaterThan(0);
    expect(behind).toBe(0);
  });

  it('корпус без здоровья: серия попаданий молотом и мечом по корпусу не выводит бойца из боя', () => {
    for (const w of ['hammer', 'long_sword'] as const) {
      const { sim, hero, foe } = duel(w, spec('swordsman', 0, {}), 1.6);
      let core = 0;
      for (let k = 0; k < 10; k++) {
        attack(hero, 'center');
        run(sim, 0.85, (evs) => {
          for (const e of evs) if (e.type === 'hit' && e.fighter === foe.id && isCore(e.seg)) core++;
        });
      }
      expect(core).toBeGreaterThan(0);
      expect(foe.status).toBe('active');
      sim.dispose();
    }
  });
});

describe('Правый стик: ход пальца ведёт цель кончика, удар — быстрым ходом', () => {
  /** Единица хода: доля меньшей стороны игровой области 844×390. */
  const U = 1 / 390;
  let seq = 1;
  /** Новое касание площадки: цель — фактический рабочий конец, палец стоит. */
  function touch(f: Fighter): void {
    seq++;
    f.intent.aimActive = true;
    f.intent.aimSeq = seq;
    f.intent.aimSpeed = 0;
  }
  /** Палец проводит (px вправо, px вверх) равномерно за n тиков; скорость — по времени хода. */
  function stroke(sim: Simulation, f: Fighter, px: number, py: number, n: number, each?: () => void): void {
    const sp = (Math.hypot(px, py) * U) / (n * DT);
    for (let i = 0; i < n; i++) {
      f.intent.aimActive = true;
      f.intent.aimDX = (px / n) * U;
      f.intent.aimDY = (py / n) * U;
      f.intent.aimSpan = DT;
      f.intent.aimSpeed = sp;
      sim.tick();
      each?.();
    }
    f.intent.aimSpeed = 0;
  }
  /** Палец лежит на площадке без движения. */
  function hold(sim: Simulation, f: Fighter, sec: number, each?: () => void): void {
    run(sim, sec, () => {
      f.intent.aimActive = true;
      f.intent.aimSpeed = 0;
      each?.();
    });
  }
  function lift(f: Fighter): void {
    f.intent.aimActive = false;
    f.intent.aimSpeed = 0;
  }
  /** Экранные оси камеры игры (смотрит вдоль −Z, наклон 32°): вправо = +X, вверх = (0, cos, −sin). */
  const P = (32 * Math.PI) / 180;
  const screen = (d: Vector3) => ({ x: d.x, y: d.y * Math.cos(P) - d.z * Math.sin(P) });
  const target = (f: Fighter) => f.arms.tipTargetWorld();
  /** Цель в осях корпуса: палец стоит — она стоит (мировая цель идёт вместе с корпусом). */
  const rel = (f: Fighter) => f.arms.tipRel.clone();

  it('при любом развороте бойца: ход вправо — кончик вправо, вверх — вверх, диагональ — косо по экрану', () => {
    for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      const sim = newSim(1);
      const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), yaw, 0, true);
      run(sim, 1);
      const tip = hero.hands.R!.tip;
      touch(hero);
      // медленно опустить кончик к середине досягаемости
      stroke(sim, hero, 0, -25, 30);
      hold(sim, hero, 0.3);
      const move = (px: number, py: number) => {
        const p0 = tip.clone();
        stroke(sim, hero, px, py, 5);
        hold(sim, hero, 0.35);
        return screen(tip.clone().sub(p0));
      };
      const r = move(30, 0);
      expect(r.x).toBeGreaterThan(0.45);
      expect(Math.abs(r.y)).toBeLessThan(r.x);
      const u = move(0, 30);
      expect(u.y).toBeGreaterThan(0.35);
      expect(Math.abs(u.x)).toBeLessThan(u.y);
      const dg = move(21, -21);
      expect(dg.x).toBeGreaterThan(0.25);
      expect(dg.y).toBeLessThan(-0.25);
      const l = move(-30, 0);
      expect(l.x).toBeLessThan(-0.4);
      sim.dispose();
    }
  });

  it('палец стоит — цель стоит: касание и удержание не двигают цель и не начинают дугу', () => {
    const sim = newSim(2);
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
    run(sim, 0.8);
    const a0 = hero.arms.arcsStarted;
    touch(hero);
    hold(sim, hero, 0.1);
    // цель — у фактического кончика в момент касания
    expect(target(hero).distanceTo(hero.hands.R!.tip)).toBeLessThan(0.12);
    const R0 = rel(hero);
    let drift = 0;
    hold(sim, hero, 1, () => (drift = Math.max(drift, rel(hero).distanceTo(R0))));
    expect(drift).toBeLessThan(0.02);
    expect(hero.hands.R!.tipSpeed).toBeLessThan(0.6);
    expect(hero.arms.arcsStarted).toBe(a0);
    sim.dispose();
  });

  it('медленный ход прицеливает без дуги, быстрый по той же линии бьёт', () => {
    for (const walk of [false, true]) {
      const sim = newSim(2);
      const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
      run(sim, 0.8);
      const mv = () => {
        if (walk) setMove(hero, 0, -1, 0.6);
      };
      touch(hero);
      const a0 = hero.arms.arcsStarted;
      // 35 px вниз за 0.67 с — прицеливание
      stroke(sim, hero, 0, -35, 40, mv);
      hold(sim, hero, 0.4, mv);
      expect(hero.arms.arcsStarted - a0).toBe(0);
      // вернуть медленно, затем та же линия быстро: 35 px за 5 тиков
      stroke(sim, hero, 0, 35, 40, mv);
      hold(sim, hero, 0.4, mv);
      expect(hero.arms.arcsStarted - a0).toBe(0);
      stroke(sim, hero, 0, -35, 5, mv);
      hold(sim, hero, 0.4, mv);
      expect(hero.arms.arcsStarted - a0).toBe(1);
      release(hero);
      sim.dispose();
    }
  });

  it('разворот одним касанием: цель идёт обратно в первом же тике, обратный ход — новая дуга', () => {
    const sim = newSim(2);
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
    run(sim, 0.8);
    touch(hero);
    const a0 = hero.arms.arcsStarted;
    // 45 px вниз быстро, 0.15 с удержания, 15 px вверх за 3 тика
    stroke(sim, hero, 0, -45, 5);
    hold(sim, hero, 0.15);
    const y0 = screen(target(hero)).y;
    stroke(sim, hero, 0, 5, 1);
    expect(screen(target(hero)).y).toBeGreaterThan(y0 + 0.02);
    stroke(sim, hero, 0, 10, 2);
    // палец стоит: цель не уезжает
    const R1 = rel(hero);
    let drift = 0;
    hold(sim, hero, 0.4, () => (drift = Math.max(drift, rel(hero).distanceTo(R1))));
    expect(drift).toBeLessThan(0.05);
    // вправо и сразу обратно влево одним касанием — две дуги
    const a1 = hero.arms.arcsStarted;
    stroke(sim, hero, 35, 0, 5);
    hold(sim, hero, 0.05);
    stroke(sim, hero, -40, -8, 5);
    hold(sim, hero, 0.35);
    expect(hero.arms.arcsStarted - a1).toBe(2);
    expect(a1 - a0).toBeGreaterThanOrEqual(1);
    sim.dispose();
  });

  it('удар с первого движения: касание и сразу быстрый ход начинают дугу без ожидания', () => {
    const sim = newSim(2);
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
    run(sim, 0.8);
    const a0 = hero.arms.arcsStarted;
    let first = -1;
    const t0 = sim.time;
    touch(hero);
    const watch = () => {
      if (first < 0 && hero.arms.arcsStarted > a0) first = sim.time - t0;
    };
    stroke(sim, hero, 25, -15, 5, watch);
    hold(sim, hero, 0.2, watch);
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(0.15);
    sim.dispose();
  });

  it('отрыв пальца посреди удара: ход доводится, цель не уезжает, новых дуг нет', () => {
    const sim = newSim(2);
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
    run(sim, 0.6);
    touch(hero);
    stroke(sim, hero, 30, -10, 4);
    lift(hero);
    run(sim, 0.3);
    const arcs0 = hero.arms.arcsStarted;
    const R0 = rel(hero);
    let drift = 0;
    run(sim, 0.8, () => (drift = Math.max(drift, rel(hero).distanceTo(R0))));
    expect(drift).toBeLessThan(0.05);
    expect(hero.hands.R!.tipSpeed).toBeLessThan(1.2);
    expect(hero.hands.R!.tip.distanceTo(target(hero))).toBeLessThan(0.3);
    expect(hero.arms.arcsStarted).toBe(arcs0);
    sim.dispose();
  });

  it('повторное касание и системная отмена не бьют: цель встаёт на фактический кончик', () => {
    const sim = newSim(2);
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
    run(sim, 0.6);
    touch(hero);
    stroke(sim, hero, 35, 0, 5);
    lift(hero);
    run(sim, 0.06);
    // касание снова, пока клинок ещё идёт: остаток хода сброшен, цель — у фактического конца
    const arcs0 = hero.arms.arcsStarted;
    const tipAt = hero.hands.R!.tip.clone();
    touch(hero);
    hold(sim, hero, 1 / 60);
    const T0 = target(hero).clone();
    expect(T0.distanceTo(tipAt)).toBeLessThan(0.15);
    hold(sim, hero, 0.6);
    // клинок гасит ход и встаёт у места касания
    expect(hero.hands.R!.tip.distanceTo(target(hero))).toBeLessThan(0.3);
    // отмена касания (новый номер без активного пальца) тоже ничего не начинает
    seq++;
    hero.intent.aimSeq = seq;
    lift(hero);
    run(sim, 0.6);
    expect(hero.arms.arcsStarted).toBe(arcs0);
    expect(hero.hands.R!.tipSpeed).toBeLessThan(1.0);
    sim.dispose();
  });

  it('пропущенный кадр: накопленный медленный ход в одном тике не становится ударом', () => {
    const sim = newSim(2);
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
    run(sim, 0.8);
    touch(hero);
    const a0 = hero.arms.arcsStarted;
    // 6 тиков медленного хода (12 px за 100 мс) пришли разом в одном тике
    for (let k = 0; k < 4; k++) {
      hero.intent.aimDX = 12 * U;
      hero.intent.aimDY = -4 * U;
      hero.intent.aimSpan = 0.1;
      hero.intent.aimSpeed = (Math.hypot(12, 4) * U) / 0.1;
      sim.tick();
      hold(sim, hero, 0.1);
    }
    hold(sim, hero, 0.3);
    expect(hero.arms.arcsStarted).toBe(a0);
    sim.dispose();
  });

  it('разворот корпуса и поворот камеры без хода пальца дуги не начинают и урона не дают', () => {
    const { sim, hero } = duel('long_sword', spec('swordsman', 0, { right: 'long_sword' }), 1.9);
    touch(hero);
    const a0 = hero.arms.arcsStarted;
    let hits = 0;
    run(sim, 2.4, (evs) => {
      hero.intent.aimActive = true;
      hero.intent.aimSpeed = 0;
      const k = Math.floor(sim.time * 2) % 4;
      setMove(hero, [1, 0, -1, 0][k], [0, 1, 0, -1][k], 0.5);
      // камера поворачивается: экранные оси меняются, ход пальца нулевой
      const a = sim.time * 1.5;
      hero.intent.aimRX = Math.cos(a);
      hero.intent.aimRZ = Math.sin(a);
      for (const e of evs) if (e.type === 'hit' && e.by === hero.id) hits++;
    });
    release(hero);
    expect(hero.arms.arcsStarted).toBe(a0);
    expect(hits).toBe(0);
    sim.dispose();
  });

  it('ходьба в соперника с лежащим или поднятым пальцем не наносит повреждений', () => {
    const { sim, hero } = duel('long_sword', spec('swordsman', 0, { right: 'long_sword' }), 2.2);
    let hits = 0;
    touch(hero);
    run(sim, 2.5, (evs) => {
      setMove(hero, 0, 1, 1);
      hero.intent.aimActive = sim.time % 1 < 0.5;
      hero.intent.aimSpeed = 0;
      for (const e of evs) if (e.type === 'hit' && e.by === hero.id) hits++;
    });
    release(hero);
    expect(hits).toBe(0);
    sim.dispose();
  });

  it('доводка по глубине: ход к сопернику в досягаемости подводит цель к глубине его корпуса плавно; прочь, вне досягаемости и после отрыва — нет', () => {
    const cp = Math.cos(P), sp = Math.sin(P);
    // глубина вдоль луча камеры (правая ось экрана +X): V = (0, −sin, −cos)
    const depth = (v: Vector3) => -v.y * sp - v.z * cp;
    const run1 = (foeAt: Vector3, px: number) => {
      const sim = newSim(3);
      const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), Math.PI / 2, 0, true);
      run(sim, 0.8);
      const foe = sim.addFighter(spec('swordsman', 0, {}), foeAt, -Math.PI / 2, 1);
      foe.immobile = true;
      foe.refreshCaps(sim.time);
      run(sim, 0.4);
      touch(hero);
      // медленно отвести кончик назад-вниз: соперник впереди по ходу
      stroke(sim, hero, -30, -14, 30);
      hold(sim, hero, 0.3);
      const C = () => foe.rag.seg.chest.cache.pos.clone().add(foe.rag.seg.pelvis.cache.pos).multiplyScalar(0.5);
      let maxStep = 0, any = 0, toward = 0, against = 0;
      stroke(sim, hero, px, 0, 6, () => {
        const da = (hero.arms as unknown as { depthAssist: number }).depthAssist;
        maxStep = Math.max(maxStep, Math.abs(da));
        if (da === 0) return;
        any++;
        // шаг доводки направлен к глубине корпуса соперника
        const need = depth(C()) - depth(target(hero));
        if (Math.sign(da) === Math.sign(need)) toward += Math.abs(da);
        else against += Math.abs(da);
      });
      // после отрыва пальца доводки нет
      lift(hero);
      let after = 0;
      run(sim, 0.3, () => {
        if ((hero.arms as unknown as { depthAssist: number }).depthAssist !== 0) after++;
      });
      sim.dispose();
      return { maxStep, any, toward, against, after };
    };
    // соперник впереди по ходу и на другой глубине, чем линия кончика
    const near = run1(new Vector3(1.9, 0, 0.55), 40);
    expect(near.any).toBeGreaterThan(0);
    expect(near.toward).toBeGreaterThan(0.08);
    expect(near.against).toBe(0);
    // мягко: за тик не больше предела скорости доводки — без скачка цели
    expect(near.maxStep).toBeLessThanOrEqual(3.5 * DT + 1e-6);
    expect(near.after).toBe(0);
    // ход прочь от соперника доводки не даёт
    expect(run1(new Vector3(1.9, 0, 0.55), -40).any).toBe(0);
    // соперник вне досягаемости
    expect(run1(new Vector3(4.6, 0, 0.55), 40).any).toBe(0);
  });

  it('одно непрерывное касание — одно последствие: клинок, прижатый к телу стоящим пальцем, не бьёт повторно', () => {
    const { sim, hero, foe } = duel('long_sword', spec('swordsman', 0, {}), 1.3);
    touch(hero);
    stroke(sim, hero, 30, -18, 25);
    hold(sim, hero, 0.3);
    const hits: number[] = [];
    // быстрый ход поперёк соперника, затем палец стоит: клинок остаётся у тела
    stroke(sim, hero, -45, -6, 6, () => {
      for (const e of sim.events) if (e.type === 'hit' && e.fighter === foe.id && e.by === hero.id) hits.push(sim.time);
    });
    hold(sim, hero, 1.2, () => {
      for (const e of sim.events) if (e.type === 'hit' && e.fighter === foe.id && e.by === hero.id) hits.push(sim.time);
    });
    // контакт был, и за время прижатия новых последствий нет
    expect(hits.length).toBeGreaterThan(0);
    const first = hits[0];
    expect(hits.filter((t) => t > first + 0.25).length).toBe(0);
    sim.dispose();
  });

  it('реакция тела — в тике первого контакта: событие попадания и толчок звена приходят вместе', () => {
    const { sim, hero, foe } = duel('long_sword', spec('swordsman', 0, {}), 1.3);
    touch(hero);
    stroke(sim, hero, 30, -18, 25);
    hold(sim, hero, 0.3);
    let before = new Vector3();
    let checked = false, dv = 0;
    // без отклика в тике контакта звено сохраняло бы свою скорость
    // живая скорость тела сразу после тика: импульс контакта уже в ней (кэш шага обновится на следующем шаге)
    const segVel = (id: SegId) => { const v = foe.rag.seg[id].cache.body.linvel(); return new Vector3(v.x, v.y, v.z); };
    const prev = new Map<SegId, Vector3>();
    const snap = () => { for (const id of ['chest', 'pelvis', 'thighL', 'thighR', 'upperArmL', 'upperArmR', 'foreArmL', 'foreArmR', 'head', 'shinL', 'shinR'] as SegId[]) prev.set(id, segVel(id)); };
    snap();
    stroke(sim, hero, -45, -6, 6, () => {
      for (const e of sim.events) {
        if (checked || e.type !== 'hit' || e.fighter !== foe.id || e.by !== hero.id) continue;
        before = prev.get(e.seg) ?? new Vector3();
        dv = segVel(e.seg).sub(before).length();
        checked = true;
      }
      snap();
    });
    expect(checked).toBe(true);
    // звено получило отклик в том же тике, в котором вышло событие (звук и эффект — от этого события)
    expect(dv).toBeGreaterThan(0.3);
    sim.dispose();
  });

  it('упор в пол: недостижимая часть хода не копится, ход обратно действует сразу', () => {
    const sim = newSim(2);
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
    run(sim, 0.8);
    touch(hero);
    // далеко вниз: цель упирается в пол
    for (let k = 0; k < 4; k++) {
      stroke(sim, hero, 0, -60, 10);
      hold(sim, hero, 0.15);
    }
    hold(sim, hero, 0.4);
    expect(target(hero).y).toBeLessThan(0.3);
    const y0 = target(hero).y;
    stroke(sim, hero, 0, 6, 1);
    expect(target(hero).y).toBeGreaterThan(y0 + 0.02);
    sim.dispose();
  });

  it('после отбива новое касание ведёт клинок оттуда, куда он ушёл', () => {
    const sim = newSim(2);
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
    run(sim, 0.6);
    touch(hero);
    stroke(sim, hero, 25, -15, 5);
    hero.arms.onParried(sim.time);
    lift(hero);
    run(sim, 0.8);
    touch(hero);
    hold(sim, hero, 0.1);
    const tip = hero.hands.R!.tip;
    expect(target(hero).distanceTo(tip)).toBeLessThan(0.2);
    const x0 = tip.x;
    stroke(sim, hero, 30, 0, 5);
    hold(sim, hero, 0.25);
    expect(tip.x - x0).toBeGreaterThan(0.3);
    sim.dispose();
  });

  it('один и тот же ход: молот разгоняется медленнее меча, кисть откликается рано', () => {
    const res: Record<string, { hand: number; peak: number; path: number }> = {};
    for (const w of ['long_sword', 'hammer'] as const) {
      const sim = newSim(1);
      const hero = sim.addFighter(heroSpec(w), new Vector3(), 0, 0, true);
      run(sim, 1);
      touch(hero);
      stroke(sim, hero, 0, -20, 30);
      hold(sim, hero, 0.4);
      const it = hero.hands.R!;
      const hand = hero.rag.seg.handR.cache;
      const hand0 = hand.pos.clone();
      const x0 = it.tip.x;
      let tHand = -1, peak = 0;
      const win: number[] = [];
      const t0 = sim.time;
      const each = () => {
        if (tHand < 0 && hand.pos.distanceTo(hand0) >= 0.03) tHand = sim.time - t0;
        win.push(it.tipSpeed);
        if (win.length > 3) win.shift();
        if (win.length === 3) peak = Math.max(peak, (win[0] + win[1] + win[2]) / 3);
      };
      stroke(sim, hero, 30, 0, 5, each);
      hold(sim, hero, 0.4, each);
      res[w] = { hand: tHand, peak, path: it.tip.x - x0 };
      sim.dispose();
    }
    expect(res.long_sword.path).toBeGreaterThan(0.5);
    expect(res.hammer.path).toBeGreaterThan(0.3);
    expect(res.hammer.peak).toBeLessThan(res.long_sword.peak * 0.85);
    expect(res.hammer.hand).toBeGreaterThan(0);
    expect(res.hammer.hand).toBeLessThan(0.15);
    expect(res.long_sword.hand).toBeLessThan(0.15);
  });

  it('клавиши I/J/K/L (скоростной канал прежних записей): кончик идёт в сторону клавиши', () => {
    const sim = newSim(1);
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
    run(sim, 1);
    const tip = hero.hands.R!.tip;
    const key = (x: number, y: number, dur: number) => {
      const p0 = tip.clone();
      run(sim, dur, () => {
        hero.intent.aimActive = true;
        hero.intent.aimX = x;
        hero.intent.aimY = y;
      });
      hero.intent.aimActive = false;
      hero.intent.aimX = 0;
      hero.intent.aimY = 0;
      run(sim, 0.3);
      return screen(tip.clone().sub(p0));
    };
    key(0, -0.6, 0.45);
    const r = key(1, 0, 0.35);
    expect(r.x).toBeGreaterThan(0.4);
    const l = key(-1, 0, 0.35);
    expect(l.x).toBeLessThan(-0.3);
    sim.dispose();
  });
});
