import { NormalBlending, ShaderMaterial, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { Trail } from '../src/render/Effects';
import { CameraRig } from '../src/render/CameraRig';
import { GameRenderer } from '../src/render/GameRenderer';
import type { SimEvent } from '../src/sim/Simulation';

describe('Видимый след острия', () => {
  const a = new Vector3(0, 0.8, 0);
  const b = new Vector3(0, 1, 0);
  const c = new Vector3(1, 1, 0);

  it('не соединяет два быстрых взмаха или повторный старт через остановку', () => {
    const trail = new Trail(0xffffff);
    expect((trail.mesh.material as ShaderMaterial).blending).toBe(NormalBlending);
    trail.push(a, b, 0, true, 1);
    trail.push(a, c, 0.016, true, 1);
    expect(trail.mesh.visible).toBe(true);
    trail.push(a, b, 0.032, true, 2);
    expect(trail.mesh.visible).toBe(false);
    trail.push(a, c, 0.048, true, 2);
    expect(trail.mesh.geometry.drawRange.count).toBe(6);
    trail.push(a, c, 0.05, false, 2);
    trail.push(a, b, 0.06, true, 2);
    expect(trail.mesh.visible).toBe(false);
  });

  it.each([30, 60, 120])('при %i кадрах/с остановка удара гасит след без дублирования точек', (fps) => {
    const trail = new Trail(0xffffff);
    trail.push(a, b, 0, true, 1);
    trail.push(a, c, 1 / fps, true, 1);
    const alpha = trail.mesh.geometry.getAttribute('alpha');
    const initial = alpha.getX(3);
    expect(trail.mesh.visible).toBe(true);
    trail.push(a, c, 2 / fps, true, 1);
    expect(trail.mesh.geometry.drawRange.count).toBe(6);
    expect(alpha.getX(3)).toBeLessThan(initial);
    trail.push(a, c, 0.12, true, 1);
    expect(trail.mesh.visible).toBe(false);
  });
});

describe('Отклик на контакт', () => {
  // События идут через настоящий обработчик и камеру. Рисование без WebGL заменено счётчиками.
  function stand() {
    const rig = new CameraRig(844 / 390);
    const shake = vi.spyOn(rig, 'shake');
    const spawn = vi.fn();
    const renderer: GameRenderer = Object.assign(Object.create(GameRenderer.prototype), {
      rig, time: 1, heroId: 1, peakShake: 0, shakeAt: -1, fighters: new Map(),
      impacts: { spawn }, particles: { burst: vi.fn() }, hitMarks: false,
    });
    return { renderer, shake, spawn };
  }
  const pos = new Vector3(0, 0, -5);
  const dir = new Vector3(1, 1, 0).normalize();
  const hit: Extract<SimEvent, { type: 'hit' }> = {
    type: 'hit', pos, dir, fighter: 2, seg: 'chest', intensity: 1, dmg: 'cut', armored: false,
    by: 1, source: 'weapon', heavy: true, material: 'cloth', cut: 'deep', torsoImpact: 1,
    normal: dir, pass: dir, at: 0,
  };

  it('промах и касание не трясут кадр. Угол попадания учитывает формат экрана', () => {
    const { renderer, shake, spawn } = stand();
    renderer.handleEvents([
      { type: 'swing', fighter: 1, item: 1, heavy: false, pos, speed: 12 },
      { ...hit, cut: 'mark', torsoImpact: 0 },
    ]);
    expect(shake).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    renderer.handleEvents([hit, hit]);
    expect(shake).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0][1]).toBeCloseTo(Math.PI / 4);
    expect(spawn.mock.calls[0][2]).toBe('hit');
  });

  it('щит, встреча клинков и точный отбив дают разные сигналы', () => {
    const { renderer, spawn } = stand();
    for (const kind of ['block', 'clash', 'parry'] as const) {
      renderer.handleEvents([{
        type: 'clash', pos, dir, intensity: 1, parry: kind === 'parry', attacker: 1, defender: 2,
        material: kind === 'block' ? 'shield' : 'metal', kind, heavy: false,
      }]);
    }
    expect(spawn.mock.calls.map((c) => c[2])).toEqual(['block', 'clash', 'parry']);
  });
});
