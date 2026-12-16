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
    expect(new Set(all).size).toBe(217);
    expect(all.length).toBe(217);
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
    const play = vi.fn(),
      audio = { play, accent: vi.fn(), recorded: true } as unknown as AudioSys;
    const s = defaultSave().settings;
    const e = { pos: new Vector3(), by: 1, fighter: 2, intensity: 1, seg: 'head', dir: new Vector3() } as const;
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
    expect(play.mock.calls.map((x) => x[0])).toEqual(['contact', 'body', 'wet', 'crack']);
    s.hitMarks = false;
    play.mockClear();
    contacts(audio, new Map(), events, main, s, () => false, false);
    expect(play.mock.calls.map((x) => x[0])).toEqual(['contact', 'body']);
  });
});
