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

describe('Правый стик: ручное ведение и правила контакта', () => {
  function stick(f: Fighter, x: number, y: number): void {
    f.intent.aimActive = true;
    f.intent.aimX = x;
    f.intent.aimY = y;
  }

  it('центр стика: поза держится, инерция гасится, касание без наклона не запускает дугу', () => {
    const sim = newSim(2);
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
    run(sim, 0.6);
    stick(hero, 0, -0.8);
    run(sim, 0.3);
    stick(hero, 0, 0);
    const u0 = hero.arms.manualU, v0 = hero.arms.manualV;
    const arcs0 = hero.arms.arcsStarted;
    run(sim, 1.0);
    expect(hero.arms.manualU).toBeCloseTo(u0, 5);
    expect(hero.arms.manualV).toBeCloseTo(v0, 5);
    expect(hero.hands.R!.tipSpeed).toBeLessThan(1.2);
    expect(hero.arms.arcsStarted).toBe(arcs0);
    sim.dispose();
  });

  it('при ходьбе: медленное подведение кромки без дуги, затем две сильные дуги одним касанием — два эпизода', () => {
    const sim = newSim(2);
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
    run(sim, 0.6);
    const arcs0 = hero.arms.arcsStarted;
    const seq: [number, number, number][] = [[0, -0.3, 0.8], [0.3, 0, 0.6], [0, 0, 0.3], [1, 0, 0.4], [0, 0, 0.25], [-1, -0.4, 0.4], [0, 0, 0.3]];
    const after: number[] = [];
    for (const [x, y, dur] of seq) {
      run(sim, dur, () => {
        setMove(hero, 0, -1, 0.6);
        stick(hero, x, y);
      });
      after.push(hero.arms.arcsStarted - arcs0);
    }
    // подведение малым наклоном дуг не создаёт
    expect(after[1]).toBe(0);
    expect(hero.arms.arcsStarted - arcs0).toBe(2);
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

  it('после отбива ручное управление продолжается из фактической позы клинка', () => {
    const sim = newSim(2);
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
    run(sim, 0.6);
    stick(hero, 0.6, -0.4);
    run(sim, 0.3);
    hero.arms.onParried(sim.time);
    hero.intent.aimActive = false;
    run(sim, 0.8);
    // снова касание: точка управления привязывается к фактическому клинку, а не к старой цели
    stick(hero, 0, 0);
    run(sim, 0.1);
    const it = hero.hands.R!;
    const actual = new Vector3(0, 1, 0).applyQuaternion(it.cache.rot);
    const want = (hero.arms as unknown as { poseBladeDir(p: unknown, o: Vector3): Vector3 }).poseBladeDir(hero.arms.manualPose(hero.arms.manualU, hero.arms.manualV, 1), new Vector3());
    expect(Math.acos(Math.max(-1, Math.min(1, actual.dot(want))))).toBeLessThan(0.6);
    // и стик продолжает вести клинок
    const u0 = hero.arms.manualU;
    stick(hero, -1, 0);
    run(sim, 0.2);
    expect(Math.abs(hero.arms.manualU - u0)).toBeGreaterThan(0.2);
    sim.dispose();
  });

  it('одна и та же запись стика: молот заметно медленнее меча, кисть откликается рано', () => {
    const res: Record<string, { hand: number; half: number }> = {};
    for (const w of ['long_sword', 'hammer'] as const) {
      const sim = newSim(1);
      const hero = sim.addFighter(heroSpec(w), new Vector3(), 0, 0, true);
      run(sim, 1);
      run(sim, 0.55, () => stick(hero, 0, -0.45));
      run(sim, 0.35, () => stick(hero, 0, 0));
      const it = hero.hands.R!;
      const hand = hero.rag.seg.handR.cache;
      const hand0 = hand.pos.clone();
      const dir0 = new Vector3(0, 1, 0).applyQuaternion(it.cache.rot);
      let tHand = -1, tHalf = -1;
      const t0 = sim.time;
      run(sim, 0.6, () => {
        stick(hero, -1, 0);
        if (tHand < 0 && hand.pos.distanceTo(hand0) >= 0.03) tHand = sim.time - t0;
        const d = new Vector3(0, 1, 0).applyQuaternion(it.cache.rot);
        if (tHalf < 0 && Math.acos(Math.max(-1, Math.min(1, d.dot(dir0)))) >= Math.PI / 4) tHalf = sim.time - t0;
      });
      res[w] = { hand: tHand, half: tHalf };
      sim.dispose();
    }
    expect(res.long_sword.half).toBeGreaterThan(0);
    expect(res.hammer.half).toBeGreaterThan(res.long_sword.half * 1.25);
    expect(res.hammer.hand).toBeGreaterThan(0);
    expect(res.hammer.hand).toBeLessThan(0.15);
    expect(res.long_sword.hand).toBeLessThan(0.15);
  });
});
