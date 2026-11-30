import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { addDummy, attack, encounterVsDummy, heroSpec, newSim, ready, release, run, runEnc, setMove, spec } from './helpers';
import { Encounter } from '../src/sim/encounter/Encounter';
import { AIBrain } from '../src/sim/ai/AIBrain';
import { ATTACK_BUFFER } from '../src/sim/fighter/Arms';
import { DT } from '../src/sim/constants';
import type { SegId } from '../src/sim/body/skeleton';

beforeAll(async () => {
  await ready();
});

describe('Фазы атаки и условия попадания', () => {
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
    for (const dist of [1.7, 1.9, 2.1, 1.5]) {
      for (const dir of ['center', 'high', 'right', 'left'] as const) {
        if (free) break;
        const sim = newSim(3);
        const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
        run(sim, 0.6);
        const foe = sim.addFighter(spec('swordsman', 2, { right: 'long_sword' }), new Vector3(0, 0, dist), Math.PI / 2, 1);
        foe.immobile = true;
        foe.refreshCaps(sim.time);
        run(sim, 0.4);
        for (let k = 0; k < 3 && !free; k++) {
          attack(hero, dir);
          run(sim, 1);
          free = ['upperArmL', 'foreArmL', 'handL'].some((x) => !foe.rag.seg[x as SegId].attached) && foe.hands.R !== null;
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
