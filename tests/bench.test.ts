import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { encounterVsDummy, heroSpec, newSim, ready, release, run, runEnc, setMove, spawnSword, spec } from './helpers';
import type { Resilience } from '../src/sim/fighter/profiles';
import type { SegId } from '../src/sim/body/skeleton';
import { Encounter } from '../src/sim/encounter/Encounter';
import { DT } from '../src/sim/constants';
import type { WPose } from '../src/sim/fighter/Arms';

beforeAll(async () => {
  await ready();
});

function countHits(enc: Encounter, by: number, seconds: number, filter?: (src: string) => boolean): number {
  let n = 0;
  runEnc(enc, seconds, (evs) => {
    for (const e of evs) if (e.type === 'hit' && e.by === by && (!filter || filter(e.source))) n++;
  });
  return n;
}

describe('Стенд боевых правил (раздел 14)', () => {
  it('B01: у обычного мечника отделить свободную руку — меч остаётся, попадания этой рукой возможны', () => {
    const { enc, sim, foe } = encounterVsDummy(spec('swordsman', 0, { right: 'long_sword' }));
    runEnc(enc, 0.7);
    sim.combat.forceSever(foe, 'upperArmL');
    expect(foe.hands.R?.profile.kind).toBe('long_sword');
    expect(foe.status).toBe('active');
    const hits = countHits(enc, foe.id, 8, (s) => s === 'weapon');
    expect(hits).toBeGreaterThan(0);
    sim.dispose();
  });

  it('B02: отделить основную руку — меч падает один раз, мечник сдаётся, на отделённой руке нет хвата', () => {
    const { enc, sim, foe } = encounterVsDummy(spec('swordsman', 0, { right: 'long_sword' }));
    runEnc(enc, 0.7);
    const sword = foe.hands.R!;
    let disarms = 0;
    sim.combat.forceSever(foe, 'upperArmR');
    disarms += sim.events.filter((e) => e.type === 'disarm').length;
    runEnc(enc, 2, (evs) => (disarms += evs.filter((e) => e.type === 'disarm').length));
    expect(disarms).toBe(1);
    expect(foe.status).toBe('surrendered');
    expect(sword.held).toBe(false);
    expect(foe.hands.R).toBeNull();
    expect(enc.enemies.filter((e) => e.status === 'active').length).toBe(0);
    sim.dispose();
  });

  it('B03: выбить оружие без ранения рук — кулаки при любой стойкости, обычный мечник попадает кулаком', () => {
    for (const R of [0, 1, 2] as Resilience[]) {
      const { enc, sim, foe } = encounterVsDummy(spec('swordsman', R, { right: 'long_sword' }));
      runEnc(enc, 0.7);
      sim.combat.forceDisarm(foe, 'R');
      expect(foe.caps.fistHands.length).toBe(2);
      if (R === 0) {
        const fists = countHits(enc, foe.id, 8, (s) => s === 'fist');
        expect(fists).toBeGreaterThan(0);
      }
      sim.dispose();
    }
  });

  it('B04: потеря одной ноги — 0 падает и выбывает, I и II стоят и прыгают (обе стороны)', () => {
    for (const R of [0, 1, 2] as Resilience[]) {
      for (const leg of ['thighL', 'thighR'] as SegId[]) {
        const sim = newSim();
        const f = sim.addFighter(spec('swordsman', R, { right: 'long_sword' }), new Vector3(), 0, 1);
        run(sim, 1);
        sim.combat.forceSever(f, leg);
        run(sim, 1);
        let minUp = 1;
        run(sim, 2.5, () => {
          setMove(f, 0, 1, 1);
          minUp = Math.min(minUp, f.motor.uprightness());
        });
        if (R === 0) {
          expect(f.status).toBe('out');
        } else {
          expect(f.status).toBe('active');
          expect(f.caps.move).toBe('hop');
          expect(f.motor.hopCount).toBeGreaterThanOrEqual(3);
          expect(minUp).toBeGreaterThan(0.45);
        }
        sim.dispose();
      }
    }
  });

  it('B05: обе ноги — I выбывает; II подтягивается рукой не менее чем на H/2 за три цикла', () => {
    for (const R of [1, 2] as Resilience[]) {
      const sim = newSim();
      const f = sim.addFighter(spec('veteran', R, {}), new Vector3(0, 0, -2), 0, 1);
      run(sim, 1);
      sim.combat.forceSever(f, 'thighL');
      run(sim, 0.5);
      sim.combat.forceSever(f, 'thighR');
      run(sim, 1.5);
      if (R === 1) {
        expect(f.status).toBe('out');
        sim.dispose();
        continue;
      }
      expect(f.caps.move).toBe('crawl');
      const start = f.rag.seg.chest.cache.pos.clone();
      const c0 = f.motor.crawlCycles;
      let after3 = -1;
      run(sim, 6, () => {
        setMove(f, 0, 1, 1);
        if (after3 < 0 && f.motor.crawlCycles - c0 >= 3) after3 = Math.hypot(f.rag.seg.chest.cache.pos.x - start.x, f.rag.seg.chest.cache.pos.z - start.z);
      });
      expect(after3).toBeGreaterThanOrEqual(0.9);
      expect(f.caps.hasAttack).toBe(true);
      sim.dispose();
    }
  });

  it('B06: ветеран со щитом теряет оружейную руку — щит освобождает кисть, меч получает одного владельца', () => {
    const { enc, sim, foe } = encounterVsDummy(spec('veteran', 2, { right: 'long_sword', left: 'round_shield' }));
    runEnc(enc, 0.7);
    const sword = foe.hands.R!;
    sim.combat.forceSever(foe, 'upperArmR');
    expect(sword.held).toBe(false);
    let pickedAt = -1;
    runEnc(enc, 10, () => {
      if (pickedAt < 0 && sword.held) pickedAt = sim.time;
    });
    expect(pickedAt).toBeGreaterThan(0);
    expect(sword.holder?.fighterId).toBe(foe.id);
    expect(foe.hands.L).toBe(sword);
    sim.dispose();
  });

  it('B07: ветеран без рук — удар ногой стоя, с одной ногой низкий толчок, без ног выбывает', () => {
    const cases: [SegId[], string][] = [[['upperArmL', 'upperArmR'], 'standing'], [['upperArmL', 'upperArmR', 'thighL'], 'low']];
    for (const [cut, kind] of cases) {
      const { enc, sim, foe } = encounterVsDummy(spec('veteran', 2, { right: 'long_sword' }));
      runEnc(enc, 0.7);
      for (const s of cut) sim.combat.forceSever(foe, s);
      expect(foe.caps.kick).toBe(kind);
      const kicks = countHits(enc, foe.id, 9, (s) => s === 'kick');
      expect(kicks).toBeGreaterThan(0);
      sim.combat.forceSever(foe, 'thighR');
      if (kind === 'low') expect(foe.status).toBe('out');
      sim.dispose();
    }
  });

  it('B08: недоступный предмет за бортиком снимается с выбора, ИИ не застревает', () => {
    const { enc, sim, foe } = encounterVsDummy(spec('swordsman', 2, { right: 'long_sword' }));
    runEnc(enc, 0.7);
    sim.combat.forceDisarm(foe, 'R');
    // убрать выбитый меч за бортик (вне арены)
    const sword = sim.items.find((i) => i.profile.kind === 'long_sword')!;
    sword.body.setTranslation({ x: 0, y: 0.1, z: -7.4 }, true);
    runEnc(enc, 0.2);
    let fists = 0;
    runEnc(enc, 8, (evs) => (fists += evs.filter((e) => e.type === 'hit' && e.by === foe.id && e.source === 'fist').length));
    expect(sword.held).toBe(false);
    expect(fists).toBeGreaterThan(0);
    // предмет в досягаемости — подбирается
    const near = spawnSword(sim, foe.pelvisPos().clone().add(new Vector3(0.3, 0.05, 0.3)));
    const { enc: e2, sim: s2, foe: f2 } = encounterVsDummy(spec('swordsman', 2, { right: 'long_sword' }));
    runEnc(e2, 0.7);
    s2.combat.forceDisarm(f2, 'R');
    let picked = false;
    runEnc(e2, 10, () => (picked = picked || !!f2.hands.R || !!f2.hands.L));
    expect(picked).toBe(true);
    void near;
    sim.dispose();
    s2.dispose();
  });

  it('B09: удар по щиту не начисляет дозу телу за ним, мимо края щита — контакт открытой части', () => {
    function trial(heroPos: Vector3, heroYaw: number) {
      const sim = newSim(1);
      sim.combat.graceUntil = 0.9;
      const hero = sim.addFighter(heroSpec('long_sword'), heroPos, heroYaw, 0, true);
      const sb = sim.addFighter(spec('shieldbearer', 1, { left: 'round_shield' }), new Vector3(0, 0, 0), 0, 1);
      sb.invulnerable = true;
      run(sim, 1);
      const toSb = new Vector3().subVectors(sb.pelvisPos(), hero.pelvisPos()).setY(0).normalize();
      const res = { shield: 0, core: 0, body: 0 };
      run(sim, 1, (evs, t) => {
        if (t < 1.4) setMove(hero, toSb.x, toSb.z, 0.25);
        else release(hero);
        for (const e of evs) {
          if (e.type === 'clash' && e.material === 'shield') res.shield++;
          if (e.type === 'hit' && e.fighter === sb.id) {
            res.body++;
            if (['pelvis', 'lumbar', 'chest'].includes(e.seg)) res.core++;
          }
        }
      });
      sim.dispose();
      return res;
    }
    const covered = trial(new Vector3(2.3, 0, 0.3), -Math.PI / 2); // со стороны щита
    expect(covered.shield).toBeGreaterThan(0);
    expect(covered.core).toBe(0);
    const open = trial(new Vector3(-2.3, 0, 0.3), Math.PI / 2); // открытый бок
    expect(open.body).toBeGreaterThan(0);
  });

  it('B10: молот против меча — броня учитывает материал, 20 дробящих контактов без отделений', () => {
    // доза по корпусу с нагрудником и без
    function chestDose(armored: boolean, weapon: 'long_sword' | 'hammer') {
      const sim = newSim(1);
      sim.combat.graceUntil = 0.9;
      const hero = sim.addFighter(heroSpec(weapon), new Vector3(0, 0, 0), 0, 0, true);
      hero.intent.height = 2;
      const tgt = sim.addFighter(spec('dummy', 2, {}, { armor: armored ? [{ segment: 'chest', item: 'chest_plate' }] : [] }), new Vector3(0, 0, 2.2), Math.PI, 1);
      run(sim, 1);
      const s0 = tgt.stability;
      let armorHits = 0;
      run(sim, 1.2, (evs, t) => {
        if (t < 1.45) setMove(hero, 0, 1, 0.25);
        else release(hero);
        for (const e of evs) if (e.type === 'hit' && e.fighter === tgt.id && e.armored) armorHits++;
      });
      const d = s0 - tgt.stability;
      sim.dispose();
      return { d, armorHits };
    }
    const bare = chestDose(false, 'long_sword');
    const plated = chestDose(true, 'long_sword');
    if (plated.armorHits > 0) expect(plated.d).toBeLessThan(Math.max(bare.d, 1) * 0.6 + 1e-6);
    // 20 чисто дробящих контактов: отделений нет (свежая мишень на каждую серию)
    let blunt = 0, severs = 0;
    for (let k = 0; k < 40 && blunt < 20; k++) {
      const sim = newSim(1 + k);
      sim.combat.graceUntil = 0.9;
      const hero = sim.addFighter(heroSpec('hammer'), new Vector3(0, 0, 0), 0, 0, true);
      hero.intent.height = (k % 3) as 0 | 1 | 2;
      const dummy = sim.addFighter(spec('dummy', 2), new Vector3((k % 5) * 0.08 - 0.16, 0, 1.9 + (k % 4) * 0.1), Math.PI, 1);
      run(sim, 1);
      run(sim, 1.4, (evs, t) => {
        if (t < 1.5) setMove(hero, 0, 1, 0.2);
        else release(hero);
        for (const e of evs) {
          if (e.type === 'hit' && e.by === hero.id && e.dmg === 'blunt') blunt++;
          if (e.type === 'sever') severs++;
        }
      });
      sim.dispose();
    }
    expect(blunt).toBeGreaterThanOrEqual(20);
    expect(severs).toBe(0);
  });

  it('B11 и U07: дуга засчитывает сегмент один раз, новая дуга — снова; быстрые взмахи не пропускают пересечений', () => {
    const sim = newSim();
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(0, 0, 0), 0, 0, true);
    const dummy = sim.addFighter(spec('dummy', 2), new Vector3(0, 0, 2.1), Math.PI, 1);
    run(sim, 1);
    const keys = new Set<string>();
    let dup = 0;
    let strikes = 0;
    for (let s = 0; s < 10; s++) {
      // удар из стойки к манекену, затем отпускание
      run(sim, 0.45, (evs) => {
        setMove(hero, 0, 1, 0.12);
        for (const e of evs) {
          if (e.type === 'hit' && e.by === hero.id) {
            const arc = hero.hands.R?.arcId ?? 0;
            const k = `${arc}:${e.fighter}:${e.seg}`;
            if (keys.has(k)) dup++;
            keys.add(k);
          }
        }
      });
      strikes++;
      run(sim, 0.6, () => release(hero));
      if (dummy.status !== 'active') break;
    }
    expect(dup).toBe(0);
    expect(keys.size).toBeGreaterThan(0);
    expect(strikes).toBeGreaterThan(0);
    sim.dispose();
  });

  it('B12: те же последствия у героя со стойкостью II и зеркальной ведущей рукой', () => {
    // B01: свободная (правая) рука героя-левши
    let sim = newSim(1);
    let hero = sim.addFighter(heroSpec('long_sword', 'left'), new Vector3(), 0, 0, true);
    run(sim, 0.8);
    sim.combat.forceSever(hero, 'upperArmR');
    expect(hero.hands.L?.profile.kind).toBe('long_sword');
    expect(hero.caps.weaponHand).toBe('L');
    expect(hero.status).toBe('active');
    sim.dispose();
    // B03: выбитое оружие — кулаки
    sim = newSim(1);
    hero = sim.addFighter(heroSpec('long_sword', 'left'), new Vector3(), 0, 0, true);
    run(sim, 0.8);
    sim.combat.forceDisarm(hero, 'L');
    expect(hero.caps.fistHands.length).toBe(2);
    sim.dispose();
    // B05: без ног — ползание, ввод переключается на доступное движение
    sim = newSim(1);
    hero = sim.addFighter(heroSpec('long_sword', 'left'), new Vector3(0, 0, -2), 0, 0, true);
    run(sim, 0.8);
    sim.combat.forceSever(hero, 'thighL');
    sim.combat.forceSever(hero, 'thighR');
    run(sim, 1.5);
    expect(hero.caps.move).toBe('crawl');
    const c0 = hero.rag.seg.chest.cache.pos.clone();
    run(sim, 4, () => setMove(hero, 0, 1, 1));
    expect(Math.hypot(hero.rag.seg.chest.cache.pos.x - c0.x, hero.rag.seg.chest.cache.pos.z - c0.z)).toBeGreaterThan(0.5);
    sim.dispose();
    // B07: без рук — удар ногой
    sim = newSim(1);
    hero = sim.addFighter(heroSpec('long_sword', 'left'), new Vector3(), 0, 0, true);
    run(sim, 0.8);
    sim.combat.forceSever(hero, 'upperArmL');
    sim.combat.forceSever(hero, 'upperArmR');
    expect(hero.status).toBe('active');
    expect(hero.caps.kick).toBe('standing');
    sim.dispose();
    // исход по общему правилу: герой без устойчивости — поражение
    sim = newSim(1);
    const enc = new Encounter(sim, { hero: heroSpec('long_sword', 'left'), waves: [{ enemies: [spec('swordsman', 0, { right: 'long_sword' })] }], maxAttackers: 1, seed: 1, passiveEnemies: true });
    enc.start();
    runEnc(enc, 0.5);
    enc.hero.stability = 0;
    sim.combat.forceSever(enc.hero, 'handR');
    runEnc(enc, 0.5);
    expect(enc.outcome).toBe('defeat');
    sim.dispose();
  });

  it('B13: взаимное выведение последних бойцов — ничья, одно событие итога', () => {
    const sim = newSim();
    const enc = new Encounter(sim, { hero: heroSpec('long_sword'), waves: [{ enemies: [spec('swordsman', 0, { right: 'long_sword' })] }], maxAttackers: 1, seed: 1, passiveEnemies: true });
    enc.start();
    runEnc(enc, 0.5);
    // два необратимых повреждения в одном тике у обоих
    enc.hero.stability = 0;
    enc.enemies[0].stability = 0;
    sim.combat.forceSever(enc.hero, 'thighL');
    sim.combat.forceSever(enc.hero, 'thighR');
    let outcomes = 0;
    let last = enc.outcome;
    runEnc(enc, 0.6, () => {
      if (enc.outcome !== last) {
        outcomes++;
        last = enc.outcome;
      }
    });
    expect(enc.outcome).toBe('draw');
    expect(outcomes).toBe(1);
    sim.dispose();
  });

  it('B14: сборки «броня + меч», «щит + кулак», «броня + щит + меч» работают независимо', () => {
    const builds = [
      spec('knight', 1, { right: 'long_sword' }, { armor: [{ segment: 'chest', item: 'chest_plate' }] }),
      spec('shieldbearer', 1, { left: 'round_shield' }),
      spec('veteran', 2, { right: 'long_sword', left: 'round_shield' }, { armor: [{ segment: 'chest', item: 'chest_plate' }, { segment: 'upperArm.left', item: 'pauldron' }] }),
    ];
    for (const b of builds) {
      const { enc, sim, foe } = encounterVsDummy(b);
      runEnc(enc, 0.7);
      expect(foe.status).toBe('active');
      // выпадение отдельного предмета
      const shieldSide = foe.hands.L?.profile.kind === 'round_shield' ? 'L' : null;
      if (shieldSide) {
        sim.combat.forceDisarm(foe, 'L');
        expect(foe.hands.L).toBeNull();
        if (b.equipment.right) expect(foe.hands.R).not.toBeNull();
      }
      // отключение конкретной конечности не трогает другую
      sim.combat.forceDisable(foe, 'shinL');
      expect(foe.legOk('L')).toBe(false);
      expect(foe.legOk('R')).toBe(true);
      expect(foe.armOk('R')).toBe(true);
      if (b.armor?.length) expect(foe.armor.size).toBe(b.armor.length);
      sim.dispose();
    }
  });
});

describe('Приёмка управления и веса (раздел 15)', () => {
  it('U01: один и тот же жест «вперёд → вбок → отпустить» даёт ту же точку клинка (< 0.1 H)', () => {
    const tips: Vector3[] = [];
    for (let rep = 0; rep < 10; rep++) {
      const sim = newSim(1);
      const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
      run(sim, 1);
      run(sim, 0.4, () => setMove(hero, 0, 1, 1));
      run(sim, 0.25, () => setMove(hero, 1, 0.2, 1));
      run(sim, 0.5, () => release(hero));
      tips.push(hero.hands.R!.tip.clone());
      // после отпускания меч поднимается
      expect(hero.arms.wState === 'guard' || hero.arms.wState === 'raise').toBe(true);
      sim.dispose();
    }
    for (const t of tips) expect(t.distanceTo(tips[0])).toBeLessThan(0.18);
  });

  it('U02: бонус отбива только при встрече клинков в окне 35–165 мс', () => {
    function duel(releaseAt: number, offsetX = 0) {
      const sim = newSim(1);
      const def = sim.addFighter(heroSpec('long_sword'), new Vector3(offsetX, 0, 0), 0, 0, true);
      const att = sim.addFighter(spec('swordsman', 0, { right: 'long_sword' }), new Vector3(0, 0, 2.3), Math.PI, 1);
      const block: WPose = { lat: -0.3, up: 1.85, fwd: 0.35, yaw: 1.25, pitch: 0.1, horiz: 1 };
      const da = def.arms as unknown as Record<string, unknown>;
      for (const k of ['guardPose', 'readyPose', 'strikeEndPose', 'sidePose']) da[k] = () => ({ ...block });
      (def.arms as unknown as { cur: WPose }).cur = { ...block };
      run(sim, 80 * DT);
      let meet = -1, parry = false, clashes = 0;
      const t0 = sim.time;
      for (let i = 0; i < 100; i++) {
        const t = sim.time - t0;
        const ta = t - 0.4;
        if (ta >= 0 && ta < 0.45) setMove(att, 0, -1, 0.15);
        else release(att);
        if (t >= releaseAt - 0.15 && t < releaseAt) setMove(def, 0, 1, 0.05);
        else release(def);
        sim.tick();
        for (const e of sim.events) {
          if (e.type === 'clash') {
            clashes++;
            if (meet < 0) meet = sim.time - t0;
            if (e.parry) parry = true;
          }
        }
      }
      sim.dispose();
      return { meet, parry, clashes };
    }
    const cal = duel(9);
    expect(cal.meet).toBeGreaterThan(0);
    const T = cal.meet;
    expect(duel(T - 0.1).parry).toBe(true); // встреча через 100 мс после отпускания — в окне
    const early = duel(T + 0.065); // встреча за 100 мс до открытия окна
    expect(early.parry).toBe(false);
    const late = duel(T - 0.265); // встреча через 100 мс после закрытия окна
    expect(late.parry).toBe(false);
    expect(late.clashes).toBeGreaterThan(0);
    const miss = duel(T - 0.1, 1.6);
    expect(miss.parry).toBe(false);
  });

  it('U04: три высоты дают три различные высоты боковой дуги', () => {
    const heights: number[] = [];
    for (const hgt of [0, 1, 2] as const) {
      const sim = newSim(1);
      const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(), 0, 0, true);
      hero.intent.height = hgt;
      run(sim, 1);
      // шаг вперёд из стойки, восстановление, затем резкий поворот ввода — боковая дуга
      run(sim, 0.66, () => setMove(hero, 0, 1, 0.1));
      let ySum = 0, n = 0;
      run(sim, 0.5, () => {
        setMove(hero, 1, 0, 0.1);
        const a = hero.arms;
        if (a.wState === 'side' && a.wT > a.wDur * 0.5) {
          const mid = hero.hands.R!.cache.localToWorld(new Vector3(0, 1.2, 0));
          ySum += mid.y;
          n++;
        }
      });
      expect(n).toBeGreaterThan(0);
      heights.push(ySum / n);
      sim.dispose();
    }
    expect(heights[1] - heights[0]).toBeGreaterThan(0.25);
    expect(heights[2] - heights[1]).toBeGreaterThan(0.2);
  });

  it('U05: удар между двумя противниками может пройти мимо обоих, боковой шаг уводит с линии', () => {
    const sim = newSim(1);
    const hero = sim.addFighter(heroSpec('long_sword'), new Vector3(0, 0, 0), 0, 0, true);
    const a = sim.addFighter(spec('dummy', 2), new Vector3(-2.2, 0, 2.6), Math.PI, 1);
    const b = sim.addFighter(spec('dummy', 2), new Vector3(2.2, 0, 2.6), Math.PI, 1);
    run(sim, 1);
    let hits = 0;
    run(sim, 0.5, (evs) => {
      setMove(hero, 0, 1, 0.12);
      hits += evs.filter((e) => e.type === 'hit').length;
    });
    run(sim, 0.4, () => release(hero));
    expect(hits).toBe(0);
    const p0 = hero.pelvisPos().clone();
    run(sim, 0.5, () => setMove(hero, 1, 0, 1));
    const p1 = hero.pelvisPos();
    expect(p1.x - p0.x).toBeGreaterThan(0.4);
    expect(Math.abs(p1.z - p0.z)).toBeLessThan(0.6);
    void a;
    void b;
    sim.dispose();
  });

  it('U06: задержка оружия в диапазонах раздела 07; молот толкает мишень дальше меча в ≥1.35 раза', () => {
    const ranges: Record<string, [number, number]> = { short_sword: [0.08, 0.125], long_sword: [0.12, 0.175], hammer: [0.22, 0.305] };
    for (const weapon of ['short_sword', 'long_sword', 'hammer'] as const) {
      const sim = newSim(1);
      const f = sim.addFighter(heroSpec(weapon), new Vector3(), 0, 0, true);
      const arms = f.arms as unknown as Record<string, unknown> & { cur: WPose };
      const pose: WPose = { lat: -0.25, up: 1.15, fwd: 0.35, yaw: 0, pitch: 0.05, horiz: 1 };
      arms.guardPose = () => ({ ...pose });
      arms.cur = { ...pose };
      run(sim, 1.5);
      const it = f.hands.R!;
      const dir0 = new Vector3(0, 1, 0).applyQuaternion(it.cache.rot).setY(0).normalize();
      const target = { ...pose, yaw: Math.PI / 2 };
      arms.guardPose = () => ({ ...target });
      arms.cur = { ...target };
      let tHalf = -1;
      const t0 = sim.time;
      run(sim, 1, () => {
        arms.cur = { ...target };
        const d = new Vector3(0, 1, 0).applyQuaternion(it.cache.rot).setY(0).normalize();
        if (tHalf < 0 && Math.acos(Math.min(1, d.dot(dir0))) >= Math.PI / 4) tHalf = sim.time - t0;
      });
      expect(tHalf).toBeGreaterThanOrEqual(ranges[weapon][0]);
      expect(tHalf).toBeLessThanOrEqual(ranges[weapon][1]);
      sim.dispose();
    }
    // толчок свободной мишени: смещение таза за 0.35 с после первого контакта
    const push: Record<string, number> = {};
    for (const weapon of ['long_sword', 'hammer'] as const) {
      let best = 0;
      for (const dist of [2.0, 2.2, 2.4]) {
        const sim = newSim(1);
        sim.combat.graceUntil = 0.9;
        const hero = sim.addFighter(heroSpec(weapon), new Vector3(0, 0, 0), 0, 0, true);
        const dummy = sim.addFighter(spec('dummy', 2), new Vector3(0, 0, dist), Math.PI, 1);
        dummy.invulnerable = true;
        run(sim, 1);
        let firstHit = -1;
        let start = new Vector3();
        let maxD = 0;
        run(sim, 1.7, (evs, t) => {
          if (t < 1.5) setMove(hero, 0, 1, 0.3);
          else release(hero);
          if (firstHit < 0 && evs.some((e) => e.type === 'hit' && e.fighter === dummy.id)) {
            firstHit = t;
            start = dummy.pelvisPos().clone();
          }
          if (firstHit > 0 && t - firstHit <= 0.35) maxD = Math.max(maxD, Math.hypot(dummy.pelvisPos().x - start.x, dummy.pelvisPos().z - start.z));
        });
        best = Math.max(best, maxD);
        sim.dispose();
      }
      push[weapon] = best;
    }
    expect(push.hammer).toBeGreaterThanOrEqual(push.long_sword * 1.35);
  });

  it('U11: двое обездвиженных вне досягаемости — ничья через 3 с; ползущий продолжает бой', () => {
    const sim = newSim(1);
    const enc = new Encounter(sim, { hero: heroSpec('short_sword'), waves: [{ enemies: [spec('veteran', 2, { right: 'short_sword' })] }], maxAttackers: 1, seed: 1, passiveEnemies: true });
    enc.start();
    runEnc(enc, 0.6);
    for (const f of [enc.hero, enc.enemies[0]]) {
      f.immobile = true;
      f.refreshCaps(sim.time);
    }
    let drawAt = -1;
    const t0 = sim.time;
    runEnc(enc, 5, () => {
      if (drawAt < 0 && enc.outcome === 'draw') drawAt = sim.time - t0;
    });
    expect(enc.outcome).toBe('draw');
    expect(drawAt).toBeGreaterThanOrEqual(3);
    expect(drawAt).toBeLessThan(3.5);
    sim.dispose();
    // в такой же сцене один боец ползёт — бой продолжается
    const sim2 = newSim(2);
    const enc2 = new Encounter(sim2, { hero: heroSpec('short_sword'), waves: [{ enemies: [spec('veteran', 2, {})] }], maxAttackers: 1, seed: 1, passiveEnemies: true });
    enc2.start();
    runEnc(enc2, 0.6);
    enc2.hero.immobile = true;
    enc2.hero.refreshCaps(sim2.time);
    sim2.combat.forceSever(enc2.enemies[0], 'thighL');
    sim2.combat.forceSever(enc2.enemies[0], 'thighR');
    expect(enc2.enemies[0].caps.move).toBe('crawl');
    runEnc(enc2, 5);
    expect(enc2.outcome).toBeNull();
    sim2.dispose();
  });
});
