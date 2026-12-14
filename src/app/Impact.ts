import type { Vector3 } from 'three';
import type { SimEvent } from '../sim/Simulation';
import type { Fighter } from '../sim/fighter/Fighter';
import { DT, MAX_CATCHUP_STEPS } from '../sim/constants';

type Contact = Extract<SimEvent, { type: 'hit' | 'sever' }>;
export interface Impact {
  contact: Contact;
  fatal: boolean;
}

/** Статус уточняет исход контакта. Сам по себе он не задаёт точку удара. */
export function impactOf(events: SimEvent[], hero: number) {
  let main: Impact | null = null, wound = 0, best = 0;
  for (const e of events) {
    if (e.type !== 'hit' && e.type !== 'sever') continue;
    if (e.type === 'hit' && (e.source !== 'weapon' || e.dmg !== 'cut' || e.armored || !e.cut)) continue;
    const sever = e.type === 'sever';
    if (e.fighter === hero) wound = Math.max(wound, sever ? 1 : e.cut === 'mark' ? 0.32 : 0.76);
    if (!sever && e.cut !== 'deep') continue;
    const fatal = events.some(s => s.type === 'status' && s.status === 'out' && s.fighter === e.fighter);
    const rank = (fatal ? 16 : 0) + (sever ? 8 : 0) + (e.fighter === hero ? 4 : 0)
      + (e.seg === 'head' || e.seg === 'lumbar' ? 2 : 0) + Math.min(e.intensity, 1.99);
    if (rank > best) {
      main = { contact: e, fatal };
      best = rank;
    }
  }
  return { main, wound };
}

/** Ограниченный вынос центра кадра вдоль движения, без поправок в игровой мир. */
export function frameImpact(at: Vector3, direction: Vector3, victim: Vector3, attacker: Vector3, hero: Vector3) {
  at.lerp(victim,0.22).lerp(attacker,0.29).addScaledVector(direction,0.13);
  at.y = Math.max(0.52,at.y);
  const reach = Math.max(at.distanceTo(attacker),at.distanceTo(victim),at.distanceTo(hero));
  return Math.min(1.95,reach*0.71+0.33);
}

export const IMPACT = { seconds: 0.9, scale: 0.25, interval: 6, lens: 3 } as const;
const EPS = 1e-9;

/** Реальные секунды активного боя. Делим кадр на границах тика, стоп-кадра и замедления.
 * Так второй тик кадра при 30 Гц не проскочит после решающего первого контакта. */
export class BattleClock {
  now = 0;
  acc = 0;
  hold = 0;
  private since = -Infinity;
  private until = 0;
  private frozenPose = false;

  get slow() { return this.until - this.now > EPS; }
  get age() { return this.slow ? this.now - this.since : IMPACT.seconds; }
  get alpha() { return this.frozenPose || this.hold > 0 ? 1 : this.acc / DT; }

  start(impact: Impact, enabled: boolean) {
    if (!enabled || (!impact.fatal && impact.contact.type !== 'sever') || this.now - this.since < IMPACT.interval - EPS) return false;
    this.since = this.now;
    this.until = this.now + IMPACT.seconds;
    return true;
  }

  cancel() { this.until = 0; }

  reset() {
    this.cancel();
    this.now = this.acc = this.hold = 0;
    this.since = -Infinity;
    this.frozenPose = false;
  }

  advance(dt: number, tick: (left: number) => void) {
    let elapsed = 0, steps = 0;
    while (dt > EPS) {
      if (this.hold > EPS) {
        const part = Math.min(dt, this.hold);
        this.hold -= part;
        this.now += part;
        dt -= part;
        this.frozenPose = true;
        continue;
      }
      this.hold = 0;
      const rate = this.slow ? IMPACT.scale : 1;
      const part = Math.min(dt, this.slow ? this.until - this.now : dt, (DT - this.acc) / rate);
      this.now += part;
      elapsed += part * rate;
      this.acc += part * rate;
      dt -= part;
      if (this.acc < DT - EPS) continue;
      this.acc = 0;
      this.frozenPose = false;
      tick(Math.min(MAX_CATCHUP_STEPS - steps, 1 + Math.floor((dt * rate + EPS) / DT)));
      if (++steps >= MAX_CATCHUP_STEPS) {
        this.now += dt;
        break;
      }
    }
    return elapsed;
  }
}

/** Проверяем первое приземление корпуса, пока боец падает. Позже под ним может вырасти новая лужа. */
export class Landings {
  private landed = new Set<number>();
  point?: Vector3;

  touch(f: Fighter, wet: (p: Vector3) => boolean) {
    if (f.motor.mode !== 'fallen' && f.motor.mode !== 'down') {
      this.landed.delete(f.id);
      return false;
    }
    if (this.landed.has(f.id)) return false;
    let grounded = false;
    for (const seg of [f.rag.seg.pelvis, f.rag.seg.chest]) {
      const p = seg.cache.pos;
      if (p.y > seg.def.hitR + 0.055) continue;
      grounded = true;
      if (wet(p)) {
        this.point = p;
        this.landed.add(f.id);
        return true;
      }
    }
    if (grounded) this.landed.add(f.id);
    return false;
  }

  reset() { this.point=undefined; this.landed.clear(); }
}
