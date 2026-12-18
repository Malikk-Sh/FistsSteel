import protectedAudio from '../scripts/browser/protected-audio.json';
import { BreathCycle } from '../src/render/IdleMotion';
import { describe, expect, it, vi } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { clips, cues, AudioRandom, defaultMix, voices } from '../src/audio/AudioManifest';
import { AudioBank } from '../src/audio/AudioBank';
import { SpatialAudio } from '../src/audio/SpatialAudio';
import { defaultSave, validateSave } from '../src/save/Save';
import { FighterAudio } from '../src/audio/FighterAudio';
import { contacts } from '../src/audio/CombatAudio';
import { impactOf } from '../src/app/Impact';
import type { SimEvent } from '../src/sim/Simulation';
import type { Fighter } from '../src/sim/fighter/Fighter';
import type { AudioSys } from '../src/audio/AudioSys';

describe('Stage 9 — sound', () => {
  it('uses unique local clips and bounded pitches', () => {
    const all = cues.flatMap((k) => clips[k].files);
    expect(new Set(all).size).toBe(all.length);
    expect(all.length).toBeGreaterThan(0);
    for (const file of all) expect(file).toMatch(/^[a-z0-9/]+\.mp3$/);
    for (const k of voices) {
      expect(clips[k].rate[0]).toBeGreaterThan(0.97);
      expect(clips[k].rate[1]).toBeLessThan(1.03);
    }
  });
  it('migrates old mixer values independently, rejecting prototype and invalid entries', () => {
    const old = validateSave({ version: 1, settings: { sound: false, volume: 0.31 } });
    expect(old.settings.sound).toBe(false);
    expect(old.settings.volume).toBe(0.31);
    expect(old.settings.mix).toEqual(defaultMix);
    old.settings.mix.ambient = 0;
    expect(defaultSave().settings.mix.ambient).toBe(defaultMix.ambient);
    const s = validateSave({
      version: 1,
      settings: { recordings: false, preset: 'constructor', mix: { combat: -2, steps: 9, ui: NaN } },
    }).settings;
    expect([s.recordings, s.preset, s.mix.combat, s.mix.steps, s.mix.ui]).toEqual([
      false,
      'real',
      0,
      1,
      defaultMix.ui,
    ]);
  });
  it('has a repeat history per actor, including left and right groups', () => {
    const b = new AudioBank({} as AudioContext);
    expect(b.pick('sand', 1, 0)).toBeUndefined();
    for (const file of clips.sand.files) b.buffers.set(file, { file, buffer: {} as AudioBuffer });
    const first = b.pick('sand', 1, 0, [0, 3])!;
    expect(b.pick('sand', 2, 0, [0, 3])).toBe(first);
    expect(b.pick('sand', 1, 0, [0, 3])).not.toBe(first);
    expect(b.pick('sand', 1, 0, [3, 6])!.file).toMatch(/4.mp3/);
    const a = new AudioRandom(),
      c = new AudioRandom();
    for (let i = 0; i < 100; i++) expect(a.next()).toBe(c.next());
  });
  it('follows camera rotation, smooths zoom and attenuates distant sources', () => {
    const p = new Vector3(1, 0, 0),
      camera = new PerspectiveCamera(),
      sp = new SpatialAudio();
    camera.position.z = 6;
    sp.listen(camera, 0);
    expect(sp.pan(p, 'real')).toBeGreaterThan(0);
    expect(sp.level(p)).toBeGreaterThan(sp.level(new Vector3(1, 0, -12)));
    const g = sp.level(p);
    camera.position.z = -2;
    camera.rotation.y = Math.PI;
    sp.listen(camera, 1 / 60);
    expect(sp.pan(p, 'real')).toBeLessThan(0);
    expect(Math.abs(sp.level(p) - g)).toBeLessThan(0.1);
  });
  it('keeps simultaneous footsteps and suppresses wet overlays with arena blood off', () => {
    const audio = { play: vi.fn(), now: 0 } as unknown as AudioSys;
    const actors = new Map(
      [1, 2].map((id) => [id, new FighterAudio({ id, motor: { gait: 'walk', heading: 0 } } as Fighter)]),
    );
    const s = defaultSave().settings;
    s.arenaBlood = false;
    const events: SimEvent[] = [1, 2].map((fighter) => ({
      type: 'step',
      pos: new Vector3(),
      side: 'L',
      fighter,
      speed: 0.7,
      intensity: 0.4,
      surface: 'metal',
      yaw: 0,
    }));
    contacts(audio, actors, events, null, s, () => true, false);
    expect(vi.mocked(audio.play).mock.calls.map(([id, p]) => [id, p?.actor])).toEqual([
      ['iron', 1],
      ['iron', 2],
    ]);
    expect(actors.get(1)?.profile).not.toBe(actors.get(2)?.profile);
  });
  it('does not layer a second contact for hit + sever + status + disarm', () => {
    const play = vi.fn((_id: string) => true),
      audio = { play, accent: vi.fn(), recorded: true } as unknown as AudioSys;
    const s = defaultSave().settings;
    const e = {
      pos: new Vector3(),
      by: 1,
      fighter: 2,
      intensity: 1,
      seg: 'head',
      dir: new Vector3(),
    } as const;
    const events: SimEvent[] = [
      {
        ...e,
        type: 'hit',
        dmg: 'cut',
        cut: 'sever',
        armored: false,
        source: 'weapon',
        heavy: true,
        material: 'cloth',
        at: 0,
        normal: e.dir,
        pass: e.dir,
      },
      { ...e, type: 'sever', segs: ['head'] },
      { ...e, type: 'disarm', item: 2 },
      { type: 'status', fighter: 2, status: 'out', reason: 'test' },
    ];
    const { main } = impactOf(events, 1);
    contacts(audio, new Map(), events, main, s, () => false, false);
    expect(play.mock.calls.map((x) => x[0])).toEqual(['thud', 'meat', 'bone']);
    s.hitMarks = false;
    play.mockClear();
    contacts(audio, new Map(), events, main, s, () => false, false);
    expect(play.mock.calls.map((x) => x[0])).toEqual(['thud']);
  });
});

describe('Stage 10 · material and phase routing', () => {
  const pos = new Vector3();
  const deep = {
    type: 'hit',
    fighter: 2,
    by: 1,
    seg: 'chest',
    pos,
    intensity: 1,
    cut: 'deep',
    source: 'weapon',
    heavy: true,
    dmg: 'cut',
    material: 'cloth',
    armored: false,
    dir: pos,
    normal: pos,
    pass: pos,
    at: 0,
    attackKey: 's1',
  } as const;
  const sever = {
    type: 'sever',
    fighter: 2,
    by: 1,
    seg: 'chest',
    pos,
    intensity: 1,
    segs: [],
    dir: pos,
  } as const;
  const config = () => defaultSave().settings;
  function route(events: SimEvent[], s = config(), bones: SimEvent[] = [], accept = true) {
    const play = vi.fn((_id: string, _p: { gain: number; actor: number; pos: Vector3 }) => accept);
    const audio = {
      play,
      accent: vi.fn(),
      recorded: true,
      now: 1,
      mixer: { has: () => false, stopGroup: vi.fn(), spatial: { level: () => 1 } },
    } as unknown as AudioSys;
    const actors = new Map(
      [1, 2].map((id) => [
        id,
        new FighterAudio({ id, position: pos, motor: { heading: 0, mode: 'stand', gait: 'walk' } }),
      ]),
    );
    contacts(audio, actors, events, impactOf(events, 1).main, s, () => true, new Set(bones));
    return play.mock.calls;
  }
  it('coalesces overlapping cuts in the fracture demo without transferring bone to another wound', () => {
    const first = { ...deep, seg: 'foreArmL' as const, attackKey: undefined };
    const repeated = { ...first, pos: pos.clone() };
    const log = route([first, repeated], config(), [repeated]);
    expect(log.map(([cue]) => cue)).toEqual(['thud', 'meat', 'bone', 'voice2']);
    const other = { ...repeated, pos: new Vector3(0.1, 0, 0) };
    const distinct = route([first, other], config(), [other]);
    expect(distinct.filter(([cue]) => cue === 'bone').map(([, p]) => p.pos)).toEqual([other.pos]);
  });
  it('pins PR 24 protected metadata and compares manifest to all public files', () => {
    expect(defaultMix).toEqual(protectedAudio.defaultMix);
    for (const [id, clip] of Object.entries(protectedAudio.clips))
      expect(clips[id as keyof typeof clips]).toEqual(clip);
    for (const id of ['thud', 'meat', 'bone', 'fleshCut', 'puddle', 'breathIn', 'breathOut'] as const)
      expect(clips[id].files.length).toBeGreaterThanOrEqual(4);
    const actual = Object.keys(import.meta.glob('../public/audio/**/*.mp3')).map((x) =>
      x.slice('../public/audio/'.length),
    );
    expect(cues.flatMap((id) => clips[id].files).sort()).toEqual(actual.sort());
  });
  it.each([false, true])('preserves independent targets and local bone evidence, reverse %s', (reverse) => {
    const mark = {
      ...deep,
      cut: 'mark' as const,
      fighter: 1,
      by: 2,
      heavy: false,
      intensity: 0.4,
      pos: new Vector3(3, 0, 2),
    };
    const events = [deep, mark];
    if (reverse) events.reverse();
    const log = route(events, config(), [deep]);
    expect(log.filter(([k]) => k === 'thud').map(([, p]) => [p.actor, p.pos])).toEqual([
      [2, deep.pos],
      [1, mark.pos],
    ]);
    expect(log.filter(([k]) => k === 'bone').map(([, p]) => p.actor)).toEqual([2]);
    const second: SimEvent = { ...sever, segs: ['chest'], fighter: 1, by: 2 };
    const pair: SimEvent[] = [
      deep,
      { ...mark, cut: 'sever', seg: 'chest' },
      second,
      { type: 'status', fighter: 1, status: 'out', reason: 'test' },
    ];
    if (reverse) pair.reverse();
    const other = route(pair);
    expect(other.filter(([k]) => k === 'thud')).toHaveLength(2);
    expect(other.filter(([k]) => k === 'voice1')).toHaveLength(1);
    expect(other.filter(([k]) => k === 'bone').map(([, p]) => p.actor)).toEqual([1]);
  });
  it.each([0, 1, 2, 3] as const)(
    'gore %i leaves one neutral contact and respects individual switches',
    (gore) => {
      const s = { ...config(), gore };
      const ids = () => route([deep], s, [deep]).map(([k]) => k);
      expect(ids().filter((k) => k === 'thud')).toHaveLength(1);
      expect(ids().includes('bone')).toBe(gore >= 2);
      expect(ids().includes('meat')).toBe(gore >= 2);
      expect(ids().includes('fleshCut')).toBe(gore === 1);
      expect(route([deep], s).map(([k]) => k)).not.toContain('bone');
      s.organs = false;
      s.detailed = false;
      expect(ids()).not.toContain('bone');
      s.mix.injury = 0;
      expect(ids()).toEqual(['thud', 'voice2']);
    },
  );
  it.each([false, true])('matches a distal cut to its child joint without a key, reverse %s', (reverse) => {
    const pair: SimEvent[] = [
      { ...deep, seg: 'upperArmL', cut: 'sever', attackKey: undefined },
      { ...sever, seg: 'foreArmL', segs: ['foreArmL', 'handL'], pos: pos.clone() },
    ];
    if (reverse) pair.reverse();
    const log = route(pair);
    for (const cue of ['thud', 'meat', 'bone', 'voice2'])
      expect(log.filter(([k]) => k === cue)).toHaveLength(1);
  });
  it('links a slow wet release to lift-off and consumes each detached chain once', () => {
    const foot = { swing: false, grounded: true, contactPoint: pos };
    let ground = false;
    const f = {
      id: 1,
      status: 'active',
      legOk: () => true,
      motor: {
        mode: 'stand',
        gait: 'walk',
        heading: 0,
        moveVel: pos,
        pelvis: { pos, lin: pos },
        feet: { R: foot },
        idle: { active: true },
      },
      rag: {
        pw: { touchesGround: () => ground },
        seg: { foreArmR: { cache: { pos } }, handR: { cache: { pos } } },
      },
    } as unknown as Fighter;
    const fa = new FighterAudio(f),
      play = vi.fn((_id: string) => true);
    const a = { play, now: 1, extraDetails: true, wetSteps: true } as unknown as AudioSys;
    fa.step(
      a,
      { type: 'step', pos, side: 'R', fighter: 1, speed: 0.7, intensity: 0.25, surface: 'sand', yaw: 0 },
      true,
    );
    fa.track({ ...sever, seg: 'foreArmR', segs: ['foreArmR', 'handR'] });
    fa.motion(a);
    expect(play.mock.calls.map(([id]) => id)).toEqual(['sand', 'puddle']);
    foot.swing = true;
    foot.grounded = false;
    ground = true;
    fa.motion(a);
    fa.motion(a);
    expect(play.mock.calls.map(([id]) => id)).toEqual(['sand', 'puddle', 'thud', 'puddle']);
  });
  it('keeps shield, armor and parry distinct', () => {
    const shield = {
      type: 'clash',
      kind: 'block',
      attacker: 1,
      defender: 2,
      pos,
      dir: pos,
      parry: false,
      intensity: 1,
      heavy: true,
      material: 'shield',
    } as const;
    expect(route([shield]).map((x) => x[0])).toEqual(['wood', 'leather']);
    expect(route([{ ...shield, kind: 'parry', parry: true }]).map((x) => x[0])).toEqual(['parry']);
    expect(route([{ ...deep, armored: true }]).map((x) => x[0])).toEqual(['metal', 'block', 'voice2']);
  });
  it('requires a dry foundation and both channels for wet steps', () => {
    const e = {
      type: 'step',
      pos,
      side: 'R',
      fighter: 1,
      speed: 1.55,
      intensity: 0.45,
      surface: 'sand',
      yaw: 0,
    } as const;
    const s = config();
    const ids = () => route([e], s).map((x) => x[0]);
    expect(ids()).toEqual(['sand', 'puddle']);
    expect(route([e], s)[0][1].gain).toBeCloseTo(0.85 * (0.26 + (0.46 * 1.55) / 3.2 + 0.39 * 0.45), 8);
    expect(route([e], s, [], false).map((x) => x[0])).toEqual(['sand']);
    for (const k of ['arenaBlood', 'hitMarks'] as const) {
      s[k] = false;
      expect(ids()).toEqual(['sand']);
      s[k] = true;
    }
    s.gore = 0;
    expect(ids()).toEqual(['sand']);
    s.gore = 3;
    s.mix.injury = 0;
    expect(ids()).toEqual(['sand']);
    s.mix.steps = 0;
    expect(ids()).toEqual([]);
  });
  it('does not pick an exhale to fill a missing inhale', () => {
    const bank = new AudioBank({} as AudioContext),
      file = clips.breathOut.files[0];
    bank.buffers.set(file, { file, buffer: {} as AudioBuffer });
    expect(bank.pick('breathIn', 1, 0, [8, 12])).toBeUndefined();
  });
  it('crosses ribcage extrema once, with no phase burst on resumption', () => {
    const b = new BreathCycle(1.5 * Math.PI - 0.001);
    b.advance(0, 0.01);
    expect(b.inhale).toBe(true);
    b.advance(0, 0.01);
    expect(b.inhale).toBe(false);
    b.advance(0, b.halfCycle);
    expect(b.exhale).toBe(true);
    b.advance(1, 10);
    expect(b.inhale || b.exhale).toBe(false);
  });
});
