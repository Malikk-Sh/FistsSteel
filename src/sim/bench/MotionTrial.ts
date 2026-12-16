import { Vector3 } from 'three';
import type { Fighter } from '../fighter/Fighter';
import type { Encounter } from '../encounter/Encounter';

export const TRIALS = {
  walk: 'Медленная ходьба',
  run: 'Бег по прямой',
  back: 'Движение назад',
  side: 'Боковые шаги',
  circle: 'Движение по кругу',
  quarter: 'Разворот на 90°',
  turn: 'Разворот на 180°',
  stop: 'Резкая остановка',
  reverse: 'Смена направления',
  shove: 'Потеря равновесия',
  forward: 'Падение вперёд',
  rear: 'Падение назад',
  left: 'Падение влево',
  right: 'Падение вправо',
  wall: 'Подъём у стены',
  collision: 'Столкновение',
};
export type Trial = keyof typeof TRIALS;

// Leave both hands free to observe the protective reach in the floor drills.
export function freeHands(id: Trial) {
  return id === 'forward' || id === 'rear' || id === 'left' || id === 'right';
}

function move(f: Fighter, x: number, z: number, mag: number) {
  f.intent.dir.set(x, 0, z).normalize();
  f.intent.mag = mag;
  f.intent.active = mag > 0;
}

/** All trials drive the regular 60 Hz simulation. No render clock or pose playback. */
export class MotionTrial {
  private fired = false;
  private readonly impulse = new Vector3();
  constructor(readonly id: Trial) {}

  beforeTick(enc: Encounter) {
    const f = enc.hero,
      m = f.motor,
      other = enc.enemies[0];
    const n = enc.sim.tickCount - 78;
    move(f, 0, 0, 0);
    if (other) move(other, 0, 0, 0);
    m.facing = null;
    if (n < 0 || f.combatOver) return;
    switch (this.id) {
      case 'walk':
        if (n < 234) move(f, 1, 0, 0.25);
        break;
      case 'run':
        if (n < 110) move(f, 1, 0, 1);
        break;
      case 'stop':
        if (n < 52) move(f, 1, 0, 1);
        break;
      case 'reverse':
        if (n < 128) move(f, n < 64 ? 1 : -1, 0, 0.75);
        break;
      case 'quarter':
        m.facing = Math.PI;
        break;
      case 'turn':
        m.facing = -Math.PI / 2;
        break;
      case 'circle': {
        const a = (n * Math.PI) / 180;
        if (n < 360) move(f, Math.cos(a), Math.sin(a), 0.48);
        break;
      }
      case 'back':
      case 'side':
        m.facing = Math.PI / 2;
        if (n < 132) {
          if (this.id === 'back') move(f, -1, 0, 0.45);
          else move(f, 0, n < 66 ? 1 : -1, 0.58);
        }
        break;
      case 'collision':
        if (other && n < 48) {
          const a = f.pelvisPos(),
            b = other.pelvisPos();
          move(f, b.x - a.x, b.z - a.z, 0.9);
          move(other, a.x - b.x, a.z - b.z, 0.9);
        }
        break;
      case 'shove':
        if (!n) f.rag.seg.chest.cache.body.applyImpulse(this.impulse.set(0, 0, 98), true);
        break;
      default: {
        if (this.fired) break;
        if (this.id === 'wall' && f.pelvisPos().x < enc.sim.arena.radius - 1.05 && n < 260) {
          move(f, 1, 0, 0.8);
          break;
        }
        this.fired = true;
        const x = this.id === 'rear' ? -95 : this.id === 'forward' ? 120 : this.id === 'wall' ? 42 : 20;
        const z = this.id === 'left' ? -130 : this.id === 'right' ? 130 : 0;
        m.setMode('fallen');
        f.rag.seg.chest.cache.body.applyImpulse(this.impulse.set(x, 0, z), true);
      }
    }
  }
}
