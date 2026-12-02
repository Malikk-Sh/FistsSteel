import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { ready, newSim, spec, heroSpec, run, attack, setMove, release } from './helpers';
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

describe('Правый стик: кончик клинка по экрану, ручное ведение и правила контакта', () => {
  function stick(f: Fighter, x: number, y: number): void {
    f.intent.aimActive = true;
    f.intent.aimX = x;
    f.intent.aimY = y;
  }
  /** Экранные оси камеры игры (смотрит вдоль −Z, наклон 32°): вправо = +X, вверх = (0, cos, −sin). */
  const P = (32 * Math.PI) / 180;
  const screen = (d: Vector3) => ({ x: d.x, y: d.y * Math.cos(P) - d.z * Math.sin(P) });

  it('при любом развороте бойца: вправо — вправо, вверх — вверх, диагональ — косо по экрану', () => {
    for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      const sim = newSim(1);
      const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), yaw, 0, true);
      run(sim, 1);
      const tip = hero.hands.R!.tip;
      const move = (x: number, y: number, dur: number) => {
        const p0 = tip.clone();
        run(sim, dur, () => stick(hero, x, y));
        const d = screen(tip.clone().sub(p0));
        run(sim, 0.3, () => stick(hero, 0, 0));
        return d;
      };
      move(0, -0.6, 0.45);
      // по дуге предела руки ход может слегка изгибаться, но остаётся в основном в направлении команды
      const r = move(1, 0, 0.35);
      expect(r.x).toBeGreaterThan(0.6);
      expect(Math.abs(r.y)).toBeLessThan(r.x);
      const u = move(0, 1, 0.35);
      expect(u.y).toBeGreaterThan(0.2);
      expect(Math.abs(u.x)).toBeLessThan(u.y);
      const dg = move(0.7, -0.7, 0.35);
      expect(dg.x).toBeGreaterThan(0.3);
      expect(dg.y).toBeLessThan(-0.3);
      const l = move(-1, 0, 0.35);
      expect(l.x).toBeLessThan(-0.5);
      sim.dispose();
    }
  });

  it('две обратные дуги одним касанием — два эпизода, на месте и на ходу; малый наклон прицеливает без дуги', () => {
    for (const walk of [false, true]) {
      const sim = newSim(2);
      const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
      run(sim, 0.8);
      const each = (x: number, y: number) => () => {
        if (walk) setMove(hero, 0, -1, 0.6);
        stick(hero, x, y);
      };
      // прицеливание малым наклоном: кончик идёт, дуги нет
      const a0 = hero.arms.arcsStarted;
      run(sim, 0.5, each(0, -0.3));
      run(sim, 0.5, each(0.3, 0));
      expect(hero.arms.arcsStarted - a0).toBe(0);
      // одним касанием: вправо, сразу обратно влево
      const a1 = hero.arms.arcsStarted;
      run(sim, 0.3, each(1, 0));
      run(sim, 0.35, each(-1, -0.2));
      expect(hero.arms.arcsStarted - a1).toBe(2);
      sim.dispose();
    }
  });

  it('удар с первого движения: касание и сразу сильный наклон начинают дугу без ожидания', () => {
    const sim = newSim(2);
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
    run(sim, 0.8);
    const a0 = hero.arms.arcsStarted;
    let first = -1;
    const t0 = sim.time;
    run(sim, 0.3, () => {
      stick(hero, 1, -0.3);
      if (first < 0 && hero.arms.arcsStarted > a0) first = sim.time - t0;
    });
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(0.15);
    sim.dispose();
  });

  it('отпускание: цель кончика привязывается к текущей позе, остаточное движение гаснет, дуг нет', () => {
    const sim = newSim(2);
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
    run(sim, 0.6);
    stick(hero, 1, 0);
    run(sim, 0.25);
    hero.intent.aimActive = false;
    hero.intent.aimX = 0;
    run(sim, 1 / 60);
    const T = hero.arms.tipTargetWorld();
    // цель — у фактического кончика в момент отпускания, а не у далёкой командной точки
    expect(T.distanceTo(hero.hands.R!.tip)).toBeLessThan(0.45);
    const arcs0 = hero.arms.arcsStarted;
    run(sim, 0.8);
    expect(hero.hands.R!.tipSpeed).toBeLessThan(1.2);
    expect(hero.hands.R!.tip.distanceTo(T)).toBeLessThan(0.35);
    expect(hero.arms.arcsStarted).toBe(arcs0);
    sim.dispose();
  });

  it('ходьба в соперника с отпущенным или центрованным стиком не наносит повреждений', () => {
    const { sim, hero } = duel('long_sword', spec('swordsman', 0, { right: 'long_sword' }), 2.2);
    let hits = 0;
    run(sim, 2.5, (evs) => {
      setMove(hero, 0, 1, 1);
      if (sim.time % 1 < 0.5) stick(hero, 0, 0);
      else hero.intent.aimActive = false;
      for (const e of evs) if (e.type === 'hit' && e.by === hero.id) hits++;
    });
    release(hero);
    expect(hits).toBe(0);
    sim.dispose();
  });

  it('после отбива цель кончика привязывается к тому месту, куда клинок ушёл, и стик ведёт его дальше', () => {
    const sim = newSim(2);
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
    run(sim, 0.6);
    stick(hero, 0.6, -0.4);
    run(sim, 0.3);
    hero.arms.onParried(sim.time);
    hero.intent.aimActive = false;
    run(sim, 0.8);
    stick(hero, 0, 0);
    run(sim, 0.1);
    const tip = hero.hands.R!.tip;
    expect(hero.arms.tipTargetWorld().distanceTo(tip)).toBeLessThan(0.3);
    const x0 = tip.x;
    stick(hero, 1, 0);
    run(sim, 0.25);
    expect(hero.hands.R!.tip.x - x0).toBeGreaterThan(0.3);
    sim.dispose();
  });

  it('одна и та же запись стика: кончик молота разгоняется медленнее, чем у меча, кисть откликается рано', () => {
    const res: Record<string, { hand: number; peak: number; path: number }> = {};
    for (const w of ['long_sword', 'hammer'] as const) {
      const sim = newSim(1);
      const hero = sim.addFighter(heroSpec(w), new Vector3(), 0, 0, true);
      run(sim, 1);
      run(sim, 0.55, () => stick(hero, 0, -0.45));
      run(sim, 0.35, () => stick(hero, 0, 0));
      const it = hero.hands.R!;
      const hand = hero.rag.seg.handR.cache;
      const hand0 = hand.pos.clone();
      const x0 = it.tip.x;
      let tHand = -1, peak = 0;
      const win: number[] = [];
      const t0 = sim.time;
      run(sim, 0.45, () => {
        stick(hero, 1, 0);
        if (tHand < 0 && hand.pos.distanceTo(hand0) >= 0.03) tHand = sim.time - t0;
        win.push(it.tipSpeed);
        if (win.length > 3) win.shift();
        if (win.length === 3) peak = Math.max(peak, (win[0] + win[1] + win[2]) / 3);
      });
      res[w] = { hand: tHand, peak, path: it.tip.x - x0 };
      sim.dispose();
    }
    // та же команда «вправо»: оба кончика идут вправо по экрану, молот разгоняется заметно медленнее
    expect(res.long_sword.path).toBeGreaterThan(0.5);
    expect(res.hammer.path).toBeGreaterThan(0.3);
    expect(res.hammer.peak).toBeLessThan(res.long_sword.peak * 0.85);
    expect(res.hammer.hand).toBeGreaterThan(0);
    expect(res.hammer.hand).toBeLessThan(0.15);
    expect(res.long_sword.hand).toBeLessThan(0.15);
  });


});
