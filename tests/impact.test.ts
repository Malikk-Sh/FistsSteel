import { beforeAll, expect, it, vi } from 'vitest';
import { Vector3 as V } from 'three';
import { BattleClock, impactOf, Landings } from '../src/app/Impact';
import { CameraRig } from '../src/render/CameraRig';
import { validateSave } from '../src/save/Save';
import type { SimEvent } from '../src/sim/Simulation';
import { encounterVsDummy, heroSpec, ready, spec } from './helpers';

beforeAll(ready);
const pos = new V(0.9, 1.5, 0), dir = new V(1, 0, 0);
const hit: Extract<SimEvent, { type: 'hit' }> = {
  type: 'hit', pos, dir, fighter: 2, by: 1, seg: 'chest', intensity: 1.1, dmg: 'cut', armored: false,
  source: 'weapon', heavy: true, material: 'cloth', cut: 'deep', normal: dir, pass: dir, at: 0,
};
const sever: Extract<SimEvent, { type: 'sever' }> = {
  type: 'sever', pos, dir, fighter: 2, by: 1, seg: 'head', segs: [], intensity: 1.1,
  crown: { normal: new V(0, 1, 0), height: 0.06 },
};
const status: SimEvent = { type: 'status', fighter: 2, status: 'out', reason: '' };
const drop: SimEvent = { type: 'disarm', pos, dir, fighter: 2, by: 1, item: 1 };
const fatal = { contact: sever, fatal: true };

it('Из всего тика выбирается один решающий контакт, также при пустом списке звеньев', () => {
  const events = [hit, { ...sever, fighter: 1 }, sever, status, drop, sever];
  for (const order of [events, [...events].reverse()]) {
    expect(impactOf(order, 1)).toEqual({ main: fatal, wound: 1 });
  }
  expect(impactOf([hit, status], 1).main).toEqual({ contact: hit, fatal: true });
  expect(impactOf([hit, { ...status, fighter: 3 }], 1).main?.fatal).toBe(false);
});

it('Броня, молот, обезоруживание, падение и одиночный статус не запускают акцент или брызги', () => {
  const events: SimEvent[] = [drop, { type: 'fall', pos, fighter: 2 }, { ...hit, armored: true },
    { ...hit, dmg: 'blunt', cut: undefined }, status];
  expect(impactOf(events, 2)).toEqual({ main: null, wound: 0 });
  expect(impactOf([{ ...hit, cut: 'mark' }], 2)).toMatchObject({ main: null, wound: 0.32 });
  const clock = new BattleClock();
  expect(clock.start(impactOf([hit], 1).main!, true)).toBe(false);
  const limb = impactOf([{ ...sever, seg: 'handL', crown: undefined }], 2).main!;
  expect(limb.fatal).toBe(false);
  expect(clock.start(limb, true)).toBe(true);
});

it('Окно 0,9 с, интервал 6 с, настройка, сброс и пауза', () => {
  const c = new BattleClock();
  const advance = (n: number) => {
    let elapsed = 0;
    for (let i = 0; i < n; i++) elapsed += c.advance(1 / 60, () => {});
    return elapsed;
  };
  expect(c.start(fatal, false)).toBe(false);
  expect(c.start(fatal, true)).toBe(true);
  expect(advance(12)).toBeCloseTo(0.05);
  c.advance(0, () => { throw Error('Тик на паузе'); });
  expect(c.age).toBeCloseTo(0.2);
  expect(c.start(fatal, true)).toBe(false);
  expect(advance(42)).toBeCloseTo(0.175);
  expect(c.slow).toBe(false);
  expect(advance(305)).toBeCloseTo(305 / 60);
  expect(c.start(fatal, true)).toBe(false);
  advance(1);
  expect(c.start(fatal, true)).toBe(true);
  c.cancel();
  expect(c.slow).toBe(false);
  c.hold = 0.05;
  c.reset();
  expect([c.now, c.hold, c.acc]).toEqual([0, 0, 0]);
  expect(c.start(fatal, true)).toBe(true);
});

it('Реальный бой с потерей головы, стоп-кадр и показ результата совпадают при 30, 60 и 120 Гц', () => {
  function play(fps: number, slow: boolean) {
    const { sim, enc, foe } = encounterVsDummy(spec('swordsman', 1, { right: 'long_sword' }), 3, heroSpec());
    const clock = new BattleClock();
    let tick = 0, time = -1;
    const contacts: string[] = [];
    for (let i = 0; i < 4 * fps && !enc.outcomeReady; i++) {
      clock.advance(1 / fps, () => {
        if (enc.outcomeReady) return;
        if (++tick === 31) sim.queueBench(foe, { kind: 'crown', seg: 'head', anatomy: true });
        enc.preTick(1 / 60);
        sim.tick();
        enc.postTick(1 / 60);
        const { main } = impactOf(sim.events, enc.hero.id);
        if (main) {
          clock.start(main, slow);
          contacts.push(main.contact.seg);
        }
        clock.hold = sim.combat.hitstopRequest;
        sim.combat.hitstopRequest = 0;
        if (enc.outcomeReady) time = clock.now;
      });
    }
    const result = { status: foe.status, outcome: enc.outcome, contacts, tick, head: foe.rag.seg.head.cache.pos.toArray() };
    sim.dispose();
    return { result, time };
  }
  const base = play(60, false);
  expect(base.result).toMatchObject({ status: 'out', outcome: 'victory', contacts: ['head'] });
  for (const hz of [30, 60, 120]) {
    const { result, time } = play(hz, true);
    expect(result).toEqual(base.result);
    expect(time - base.time).toBeCloseTo(0.75 * (0.9 - 0.035), 5);
  }
});

it('Фокус камеры не сдвигает базовый кадр и не накапливается', () => {
  const rig = new CameraRig(844 / 390);
  rig.frame(0, [pos], new V(), true);
  const before = rig.camera.position.clone(), center = rig.focusPoint.clone();
  rig.accent(pos, 1);
  const zoom = rig.camera.position.clone();
  expect(rig.project(pos).x).toBeCloseTo(0.5);
  expect(rig.project(pos).y).toBeCloseTo(0.5);
  rig.accent(pos, 1);
  expect(rig.camera.position).toEqual(zoom);
  expect(rig.inputPosition).toEqual(before);
  expect(rig.focusPoint).toEqual(center);
  rig.accent(pos, 0);
  expect(rig.camera.position).toEqual(before);
});

it('Падение в лужу звучит один раз, лужа под уже лежащим бойцом молчит', () => {
  const landing = new Landings(), wet = vi.fn(() => true);
  const { sim, foe } = encounterVsDummy(spec('swordsman', 1));
  foe.motor.mode = 'fallen';
  expect(landing.touch(foe, wet)).toBe(false);
  expect(wet).not.toHaveBeenCalled();
  foe.rag.seg.pelvis.cache.pos.y = 0.13;
  expect(landing.touch(foe, wet)).toBe(true);
  expect(landing.touch(foe, wet)).toBe(false);
  foe.motor.mode = 'stand';
  landing.touch(foe, wet);
  foe.motor.mode = 'fallen';
  expect(landing.touch(foe, () => false)).toBe(false);
  expect(landing.touch(foe, wet)).toBe(false);
  sim.dispose();
});

it('Настройки старого сохранения, нулевая громкость и отключение замедления', () => {
  const old = { version: 1, unlocked: 7, settings: { sound: false, hitMarks: false } };
  expect(validateSave(old)).toMatchObject({ unlocked: 7, settings: { ...old.settings, slowMotion: true, volume: 0.8 } });
  const settings = { ...old.settings, slowMotion: false, volume: 0 };
  expect(validateSave({ ...old, settings }).settings).toMatchObject(settings);
});
