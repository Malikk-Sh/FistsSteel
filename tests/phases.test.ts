import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { addDummy, attack, encounterVsDummy, heroSpec, newSim, ready, release, run, runEnc, setMove, spec } from './helpers';
import { Encounter } from '../src/sim/encounter/Encounter';
import { AIBrain } from '../src/sim/ai/AIBrain';
import { ATTACK_BUFFER } from '../src/sim/fighter/Arms';
import { DT } from '../src/sim/constants';
import { layDown } from '../src/sim/bench/layDown';
import type { SegId } from '../src/sim/body/skeleton';

beforeAll(async () => {
  await ready();
});

describe('Фазы атаки и условия попадания', () => {
  it.each([['long_sword', 'right'], ['short_sword', 'left']] as const)(
    '%s: кисть остаётся впереди, физический клинок рубит вниз и проходит в обе стороны поперёк', (weapon, dominant) => {
      const sim = newSim();
      const hero = sim.addFighter(heroSpec(weapon, dominant), new Vector3(), 0, 0, true);
      const hand = hero.caps.weaponHand!;
      const item = hero.hands[hand]!;
      hero.intent.guidedSword = true;
      run(sim, 0.7);
      hero.intent.armed = true;
      run(sim, 0.5);
      expect(hero.arms.arcsStarted).toBe(0);
      hero.intent.armed = false;
      for (const dir of ['center', 'left', 'right'] as const) {
        const tip: Vector3[] = [];
        attack(hero, dir);
        run(sim, 1.25, () => {
          const a = hero.arms;
          const chest = hero.rag.seg.chest.cache;
          const wrist = hero.rag.seg[hand === 'R' ? 'handR' : 'handL'].cache.pos;
          expect(wrist.clone().sub(chest.pos).applyQuaternion(chest.rot.clone().invert()).z).toBeGreaterThan(0);
          if (a.wState === 'strike' || a.wState === 'side') tip.push(a.ctrlWorld(item).sub(a.frameOrigin));
        });
        expect(tip.length).toBeGreaterThan(8);
        const stroke = tip[tip.length - 1].clone().sub(tip[0]);
        if (dir === 'center') {
          expect(stroke.y).toBeLessThan(-item.profile.reach);
          expect(Math.abs(stroke.x)).toBeLessThan(-stroke.y * 0.3);
        } else {
          expect(stroke.x * (dir === 'left' ? -1 : 1)).toBeGreaterThan(item.profile.reach);
          const heights = tip.map(p => p.y);
          expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(Math.abs(stroke.x) * 0.35);
        }
      }
      expect(hero.arms.arcsStarted).toBe(3);
      sim.dispose();
    },
  );

  it('обратный жест в активной фазе завершает текущий боковой и даёт ровно один обратный', () => {
    const sim = newSim();
    const hero = sim.addFighter(heroSpec(), new Vector3(), 0, 0, true);
    hero.intent.guidedSword = true;
    run(sim, 0.7);
    attack(hero, 'left');
    let reversed = false;
    const starts: string[] = [];
    run(sim, 2, () => {
      const a = hero.arms;
      if (a.swingsStarted > starts.length) starts.push(a.attackDir);
      if (!reversed && a.wState === 'side' && a.wT >= 0.17) {
        attack(hero, 'right');
        reversed = true;
      }
    });
    expect(starts).toEqual(['left', 'right']);
    expect(hero.arms.cmdStats.buffered).toBe(1);
    expect(hero.arms.arcsStarted).toBe(2);
    sim.dispose();
  });

  it.each([['long_sword', 'right'], ['short_sword', 'left']] as const)(
    '%s свободно следует за стиком, касание центра сохраняет верхнюю стойку, отпускание без дуги', (kind, side) => {
      const sim = newSim();
      const f = sim.addFighter(heroSpec(kind, side), new Vector3(), 0, 0, true);
      const hand = f.caps.weaponHand!, item = f.hands[hand]!;
      const w = f.arms;
      const tip = () => w.ctrlWorld(item).sub(f.rag.seg.chest.cache.pos);
      f.intent.swordStick = true;
      run(sim, 0.7);
      const idle = tip().y;
      f.intent.aimActive = true;
      f.intent.aimSeq++;
      run(sim, 0.5);
      const readyHeight = tip().y;
      expect(readyHeight).toBeGreaterThan(item.profile.reach * 0.5);
      expect(Math.abs(idle - readyHeight)).toBeLessThan(item.profile.reach * 0.2);
      expect(w.arcsStarted).toBe(0);
      for (const x of [-1, 1, -1]) {
        f.intent.aimX = x;
        run(sim, 0.6);
        expect(-tip().x * x).toBeGreaterThan(item.profile.reach * 0.45);
      }
      const swings = w.arcsStarted;
      expect(swings).toBeGreaterThanOrEqual(2);
      run(sim, 0.55);
      f.intent.aimActive = false;
      f.intent.aimX = 0;
      run(sim, 0.65);
      expect(w.arcsStarted).toBe(swings);
      expect(tip().y).toBeCloseTo(idle, 0);
      expect(w.cmdStats.accepted).toBe(0);
      expect(f.motor.fallCount).toBe(0);
      sim.dispose();
    },
  );

  it('удар сверху вниз быстро пересекает горизонталь, диагональный проходит кромкой', () => {
    const sim = newSim();
    const f = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
    const item = f.hands[f.caps.weaponHand!]!;
    const stick = f.intent;
    stick.swordStick = true;
    run(sim, 0.7);
    stick.aimActive = true;
    stick.aimSeq++;
    run(sim, 0.5);

    const axis = () => new Vector3(0, 1, 0).applyQuaternion(item.cache.rot);
    const tip = () => f.arms.ctrlWorld(item).sub(f.pelvisPos());
    const swipe = (x: number, y: number, ticks: number) => {
      const x0 = stick.aimX, y0 = stick.aimY;
      let prev = tip(), horizontal = Infinity, total = 0, aligned = 0;
      for (let i = 1; i <= ticks + 18; i++) {
        const progress = Math.min(1, i / ticks);
        stick.aimX = x0 + (x - x0) * progress;
        stick.aimY = y0 + (y - y0) * progress;
        sim.tick();
        if (axis().y <= 0) horizontal = Math.min(horizontal, i * DT);
        const next = tip(), travel = next.clone().sub(prev);
        prev = next;
        const blade = axis();
        travel.addScaledVector(blade, -travel.dot(blade));
        if (travel.length() < 1.8 * DT) continue;
        const edge = new Vector3(0, 0, 1).applyQuaternion(item.cache.rot);
        total += travel.length();
        aligned += Math.abs(edge.dot(travel));
      }
      return { horizontal, alignment: aligned / total };
    };
    swipe(0, 1, 9);
    expect(axis().y).toBeGreaterThan(0.85);
    expect(swipe(0, -1, 6).horizontal).toBeLessThanOrEqual(0.15);
    swipe(-1, 0, 8);
    expect(swipe(0.65, 0.7, 9).alignment).toBeGreaterThan(0.78);
    expect(swipe(-0.65, -0.7, 9).alignment).toBeGreaterThan(0.78);
    expect(f.motor.fallCount).toBe(0);
    sim.dispose();
  });

  it.each([['back', 1.7], ['side', 1.3], ['back', 3.8]] as const)(
    'рубящий проходит по низкой линии в позе %s на дистанции %s', (pose, distance) => {
      const sim = newSim(7);
      const hero = sim.addFighter(heroSpec(), new Vector3(), 0, 0, true);
      const sword = hero.hands[hero.caps.weaponHand!]!;
      const stick = hero.intent;
      stick.swordStick = true;
      run(sim, 1.08);
      const pos = new Vector3(0, 0, distance);
      const foe = addDummy(sim, pos);
      layDown(foe, pose, pos, Math.PI / 2, sim.arena.radius);
      foe.motor.noGetup = true;
      stick.aimActive = true;
      stick.aimSeq++;
      run(sim, 0.53);
      for (let i = 1; i <= 9; i++) {
        stick.aimY = 0.9 * i / 9;
        sim.tick();
      }
      run(sim, 0.47);
      const arcs = hero.arms.arcsStarted;
      let reachedLow = false, cutBeforeFloor = false, touchedGround = false;
      for (let i = 1; i <= 27; i++) {
        if (i <= 6) {
          stick.aimY = 0.9 - 1.8 * i / 6;
          stick.aimX = i % 2 ? 0.1 : -0.09;
        }
        sim.tick();
        if (sword.tip.y < 0.4) {
          const axis = new Vector3(0, 1, 0).applyQuaternion(sword.cache.rot);
          reachedLow ||= axis.y < -0.68 && hero.arms.manualCut;
        }
        if (!touchedGround) {
          cutBeforeFloor ||= sim.events.some(e => e.type === 'hit' && e.by === hero.id && e.fighter === foe.id && !!e.cut);
        }
        touchedGround ||= sword.colliders.some(c => sim.pw.touchesGround(c));
      }
      expect(hero.arms.arcsStarted).toBe(arcs + 1);
      expect(reachedLow).toBe(true);
      expect(cutBeforeFloor).toBe(distance < 2);
      sim.dispose();
    },
  );

  it('при взмахах с места стопы остаются на опоре, во время взмаха можно пойти и остановиться', () => {
    const sim = newSim();
    const f = sim.addFighter(heroSpec('long_sword'), new Vector3(), Math.PI / 2, 0, true);
    f.intent.swordStick = true;
    run(sim, 0.7);
    f.intent.aimActive = true;
    f.intent.aimSeq++;
    run(sim, 0.5);
    const feet = f.motor.feet;
    const left = feet.L.plant.clone(), right = feet.R.plant.clone();
    for (const x of [-0.9, 0.9, -0.9, 0.9]) {
      f.intent.aimX = x;
      run(sim, 0.45);
      expect(feet.L.plant.distanceTo(left)).toBeLessThan(0.03);
      expect(feet.R.plant.distanceTo(right)).toBeLessThan(0.03);
    }
    const start = f.pelvisPos().clone();
    setMove(f, 1, 0);
    run(sim, 0.7);
    expect(f.pelvisPos().x - start.x).toBeGreaterThan(0.8);
    release(f);
    run(sim, 0.7);
    const stopped = f.pelvisPos().clone();
    f.intent.aimX = -0.9;
    run(sim, 0.8);
    expect(f.pelvisPos().distanceTo(stopped)).toBeLessThan(0.22);
    sim.dispose();
  });

  it.each([Math.PI / 2, -Math.PI / 2])('взмах в глубину кадра даёт одну дугу, курс %s', (yaw) => {
    const sim = newSim(7);
    const f = sim.addFighter(heroSpec(), new Vector3(-1.4, 0, 0.3), yaw, 0, true);
    const stick = f.intent;
    stick.swordStick = true;
    run(sim, 0.8);
    stick.aimActive = true;
    stick.aimSeq++;
    stick.aimCam = true;
    stick.aimCX = -0.6;
    stick.aimCY = 4.5;
    stick.aimCZ = 5.8;
    run(sim, 0.5);
    // Полный взмах сверху, уход в сторону и короткие обратные ходы поперёк курса.
    for (const [x, y, ticks] of [[0, 0.88, 8], [0, -0.88, 6], [-0.88, 0, 8], [0.88, 0, 8],
      [-0.88, 0, 8], [0, 0, 8], [0.45, 0, 5], [-0.45, 0, 5], [0.45, 0, 5]]) {
      const before = f.arms.arcsStarted;
      const x0 = stick.aimX, y0 = stick.aimY;
      for (let i = 1; i <= ticks; i++) {
        stick.aimX = x0 + (x - x0) * i / ticks;
        stick.aimY = y0 + (y - y0) * i / ticks;
        sim.tick();
      }
      run(sim, 0.5);
      expect(f.arms.arcsStarted).toBe(before + 1);
    }
    const beforeWalk = f.arms.arcsStarted;
    setMove(f, 0, -1, 0.77);
    run(sim, 0.55);
    release(f);
    run(sim, 0.8);
    expect(f.arms.arcsStarted).toBe(beforeWalk);
    const feet = f.motor.feet;
    const left = feet.L.plant.clone(), right = feet.R.plant.clone();
    for (const y of [0.9, -0.9, 0]) {
      stick.aimY = y;
      run(sim, 0.5);
      expect(feet.L.plant.distanceTo(left)).toBeLessThan(0.01);
      expect(feet.R.plant.distanceTo(right)).toBeLessThan(0.01);
    }
    sim.dispose();
  });

  it('удержание сбоку сохраняет сторону кисти при развороте относительно камеры', () => {
    const sim = newSim();
    const f = sim.addFighter(heroSpec(), new Vector3(), 0, 0, true);
    const stick = f.intent;
    stick.swordStick = true;
    run(sim, 0.7);
    stick.aimActive = true;
    stick.aimSeq++;
    run(sim, 0.4);
    stick.aimX = 0.8;
    run(sim, 0.5);
    const item = f.hands[f.caps.weaponHand!]!;
    const sideways = () => -f.arms.ctrlWorld(item).sub(f.pelvisPos()).x;
    expect(sideways()).toBeGreaterThan(0.5);
    const swings = f.arms.arcsStarted;
    // Ось экрана оказывается с другой стороны корпуса при неизменном наклоне пальца.
    stick.aimRX = -1;
    run(sim, 0.7);
    expect(sideways()).toBeGreaterThan(0.5);
    expect(f.arms.arcsStarted).toBe(swings);
    stick.aimX = 0;
    run(sim, 0.3);
    stick.aimX = 0.8;
    run(sim, 0.5);
    expect(sideways()).toBeGreaterThan(0.5);
    stick.aimX = -0.8;
    run(sim, 0.5);
    expect(sideways()).toBeLessThan(-0.5);
    sim.dispose();
  });

  it('промах: дуга вне досягаемости — свист на пике скорости, без попаданий', () => {
    const sim = newSim(1);
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
    run(sim, 0.6);
    addDummy(sim, new Vector3(0, 0, 3.6));
    run(sim, 0.4);
    let hits = 0, swings = 0;
    attack(hero, 'center');
    run(sim, 1, (evs) => {
      hits += evs.filter((e) => e.type === 'hit').length;
      swings += evs.filter((e) => e.type === 'swing').length;
    });
    expect(hits).toBe(0);
    expect(swings).toBe(1);
    sim.dispose();
  });

  it('тихое касание: ходьба с клинком в стойке вплотную к манекену не наносит урона', () => {
    const sim = newSim(1);
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
    run(sim, 0.6);
    const d = addDummy(sim, new Vector3(0, 0, 1.6));
    run(sim, 0.3);
    let hits = 0;
    run(sim, 2.5, (evs) => {
      setMove(hero, 0, 1, 0.6);
      hits += evs.filter((e) => e.type === 'hit').length;
    });
    release(hero);
    expect(hits).toBe(0);
    // мягкое расхождение: тазы не сходятся вплотную
    expect(hero.distTo(d)).toBeGreaterThan(0.55);
    sim.dispose();
  });

  it('активная дуга в досягаемости попадает; каждое оружейное попадание — только в активной фазе', () => {
    const sim = newSim(1);
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
    run(sim, 0.6);
    const d = addDummy(sim, new Vector3(0, 0, 1.9));
    d.invulnerable = true;
    run(sim, 0.4);
    let hits = 0, wrongPhase = 0;
    for (const dir of ['center', 'high', 'low', 'left', 'right'] as const) {
      attack(hero, dir);
      run(sim, 1.1, (evs) => {
        for (const e of evs) {
          if (e.type !== 'hit') continue;
          hits++;
          const st = hero.arms.wState;
          if (st !== 'strike' && st !== 'side') wrongPhase++;
        }
      });
    }
    expect(hits).toBeGreaterThan(2);
    expect(wrongPhase).toBe(0);
    sim.dispose();
  });

  it('в долгом бою ИИ против ИИ нет урона оружием вне активной дуги (подъём, восстановление, стойка)', () => {
    const sim = newSim(4);
    const enc = new Encounter(sim, {
      hero: { ...spec('swordsman', 2, { right: 'long_sword' }), behavior: 'veteran' },
      waves: [{ enemies: [spec('swordsman', 2, { right: 'long_sword' })] }], maxAttackers: 1, seed: 4,
    });
    enc.start();
    // героем управляет тот же ИИ, что и соперником
    const brain = new AIBrain(enc.hero, sim, 77);
    let weaponHits = 0, wrongPhase = 0, clashes = 0;
    for (let i = 0; i < Math.round(20 / DT) && !enc.outcome; i++) {
      brain.update(DT, sim.time);
      enc.preTick(DT);
      sim.tick();
      enc.postTick(DT);
      for (const e of sim.events) {
        if (e.type === 'clash') clashes++;
        if (e.type !== 'hit' || e.source !== 'weapon') continue;
        weaponHits++;
        const by = sim.fighterById(e.by);
        if (!by || (by.arms.wState !== 'strike' && by.arms.wState !== 'side')) wrongPhase++;
      }
    }
    expect(weaponHits + clashes).toBeGreaterThan(0);
    expect(wrongPhase).toBe(0);
    sim.dispose();
  });

  it('столкновение вне окна: две встречные дуги звенят без точного отбива', () => {
    let clashes = 0, parries = 0;
    for (const dist of [2.0, 2.2, 2.4]) {
      const sim = newSim(2);
      const a = sim.addFighter(heroSpec('long_sword'), new Vector3(0, 0, 0), 0, 0, true);
      run(sim, 0.6);
      const b = sim.addFighter(spec('swordsman', 0, { right: 'long_sword' }), new Vector3(0, 0, dist), Math.PI, 1);
      run(sim, 0.6);
      attack(a, 'center');
      attack(b, 'center');
      run(sim, 1, (evs) => {
        for (const e of evs) if (e.type === 'clash') {
          clashes++;
          if (e.parry) parries++;
        }
      });
      sim.dispose();
    }
    expect(clashes).toBeGreaterThan(0);
    expect(parries).toBe(0);
  });
});

describe('Буфер атаки и одноразовые команды', () => {
  it('команда за ~100 мс до конца восстановления выполняется один раз в разрешённой фазе', () => {
    const sim = newSim(1);
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
    run(sim, 1);
    const a = hero.arms;
    attack(hero, 'center');
    // дождаться восстановления, затем подать команду за 100 мс до его конца
    let sent = false;
    for (let i = 0; i < 120; i++) {
      if (!sent && a.wState === 'recover' && a.wDur - a.wT <= 0.1 && a.wDur - a.wT > 0.08) {
        attack(hero, 'high');
        sent = true;
      }
      sim.tick();
    }
    expect(sent).toBe(true);
    expect(a.arcsStarted).toBe(2);
    expect(a.cmdStats.buffered).toBe(1);
    sim.dispose();
  });

  it('команда раньше окна буфера отбрасывается, повторные команды не копятся', () => {
    const sim = newSim(1);
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
    run(sim, 1);
    const a = hero.arms;
    attack(hero, 'center');
    run(sim, 0.25); // активная дуга: до готовности заметно больше 140 мс
    for (let k = 0; k < 3; k++) {
      attack(hero, 'center');
      sim.tick();
    }
    run(sim, 1.5);
    expect(a.arcsStarted).toBe(1);
    expect(a.cmdStats.dropped).toBe(3);
    expect(ATTACK_BUFFER).toBeGreaterThanOrEqual(0.1);
    expect(ATTACK_BUFFER).toBeLessThanOrEqual(0.14);
    sim.dispose();
  });

  it('буфер очищается при падении: отложенная атака не срабатывает после подъёма', () => {
    const sim = newSim(1);
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
    run(sim, 1);
    const a = hero.arms;
    attack(hero, 'center');
    for (let i = 0; i < 120; i++) {
      if (a.wState === 'recover' && a.wDur - a.wT < 0.12) break;
      sim.tick();
    }
    attack(hero, 'center');
    sim.tick();
    expect(a.buffered).not.toBeNull();
    hero.motor.setMode('fallen');
    sim.tick();
    expect(a.buffered).toBeNull();
    run(sim, 3);
    expect(a.arcsStarted).toBe(1);
    sim.dispose();
  });

  it('смена направления ходьбы во время дуги не меняет курс удара', () => {
    const sim = newSim(1);
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
    run(sim, 1);
    attack(hero, 'center');
    sim.tick();
    const yaw0 = hero.arms.attackYaw;
    let maxDev = 0;
    run(sim, 0.4, () => {
      setMove(hero, 1, -0.3, 1);
      maxDev = Math.max(maxDev, Math.abs(hero.arms.frameYaw() - yaw0));
    });
    expect(maxDev).toBeLessThan(0.05);
    sim.dispose();
  });
});

describe('Реальным контактом: отделение, кулаки, адаптация стойкого', () => {
  function sweep(target: ReturnType<typeof spec>, dirs: ('center' | 'high' | 'low' | 'left' | 'right')[], dists: number[], each: (enc: Encounter, foeId: number) => boolean): boolean {
    for (const dist of dists) {
      for (const dir of dirs) {
        const sim = newSim(3);
        const enc = new Encounter(sim, { hero: heroSpec('long_sword'), waves: [{ enemies: [target] }], maxAttackers: 1, seed: 3, passiveEnemies: true });
        enc.start();
        // соперник перед героем на нужной дистанции
        runEnc(enc, 0.5);
        const foe = enc.enemies[0];
        const hp = enc.hero.pelvisPos();
        const fp = foe.pelvisPos();
        const dirTo = new Vector3(fp.x - hp.x, 0, fp.z - hp.z).normalize();
        // подойти на дистанцию удара
        let guard = 0;
        while (enc.hero.distTo(foe) > dist && guard++ < 180) {
          setMove(enc.hero, dirTo.x, dirTo.z, 0.5);
          runEnc(enc, DT);
        }
        release(enc.hero);
        runEnc(enc, 0.3);
        let ok = false;
        for (let k = 0; k < 3 && !ok; k++) {
          attack(enc.hero, dir);
          runEnc(enc, 1.0);
          ok = each(enc, foe.id);
        }
        sim.dispose();
        if (ok) return true;
      }
    }
    return false;
  }

  it('рука с оружием, свободная рука и нога отделяются от фактического контакта клинка', () => {
    const severed = (enc: Encounter, id: number, segs: SegId[]) => {
      const f = enc.sim.fighterById(id)!;
      return segs.some((s) => !f.rag.seg[s].attached);
    };
    const armed = sweep(spec('swordsman', 0, { right: 'long_sword' }), ['right', 'center', 'high', 'left'], [1.9, 1.7, 2.1], (enc, id) => severed(enc, id, ['upperArmR', 'foreArmR', 'handR']));
    expect(armed).toBe(true);
    // свободная рука: соперник обездвижен и стоит к герою левым боком
    let free = false;
    // Строго в профиль первый сильный контакт с головой теперь роняет цель.
    // Проверяем также три четверти поворота, где свободная рука ближе к дуге.
    for (const angle of [Math.PI * 0.18, Math.PI / 2, Math.PI * 3 / 8]) for (const dist of [1.6, 1.7, 1.9, 2.1, 1.5]) {
      for (const dir of ['center', 'high', 'right', 'left'] as const) {
        if (free) break;
        const sim = newSim(3);
        const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
        run(sim, 0.6);
        const foe = sim.addFighter(spec('swordsman', 2, { right: 'long_sword' }), new Vector3(0, 0, dist), angle, 1);
        foe.immobile = true;
        foe.refreshCaps(sim.time);
        run(sim, 0.4);
        for (let k = 0; k < 3 && !free; k++) {
          attack(hero, dir);
          run(sim, 1);
          free = foe.status === 'active' && ['upperArmL', 'foreArmL', 'handL'].some((x) => !foe.rag.seg[x as SegId].attached) && foe.hands.R !== null;
        }
        sim.dispose();
      }
    }
    expect(free).toBe(true);
    const leg = sweep(spec('swordsman', 2, { right: 'long_sword' }), ['low'], [1.5, 1.7, 1.9, 2.1], (enc, id) => severed(enc, id, ['thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR']));
    expect(leg).toBe(true);
  });

  it('стойкий (I) после потери ноги переходит на прыжки; выбитый меч — кулаки', () => {
    // адаптация стойкого: отсечённая нога → прыжки (реальный контакт низкой дугой)
    const hop = sweep(spec('swordsman', 1, { right: 'long_sword' }), ['low'], [1.5, 1.7, 1.9, 2.1], (enc, id) => {
      const f = enc.sim.fighterById(id)!;
      return f.legCount() === 1 && f.status === 'active' && f.caps.move === 'hop';
    });
    expect(hop).toBe(true);
    // выбитое оружие — кулачная стойка
    const { enc, sim, foe } = encounterVsDummy(spec('swordsman', 0, { right: 'long_sword' }));
    runEnc(enc, 0.7);
    sim.combat.forceDisarm(foe, 'R');
    expect(foe.caps.fistHands.length).toBe(2);
    expect(foe.status).toBe('active');
    sim.dispose();
  });
});
