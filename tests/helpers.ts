import { Quaternion, Vector3 } from 'three';
import { initPhysics } from '../src/sim/physics';
import { Simulation, SimEvent } from '../src/sim/Simulation';
import { Encounter } from '../src/sim/encounter/Encounter';
import { DT } from '../src/sim/constants';
import type { FighterSpec, Resilience } from '../src/sim/fighter/profiles';
import type { Fighter } from '../src/sim/fighter/Fighter';
import type { ItemKind } from '../src/sim/items/profiles';
import type { AttackDir } from '../src/sim/fighter/Intent';

export async function ready(): Promise<void> {
  await initPhysics();
}

export function newSim(seed = 1): Simulation {
  const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5 }, seed });
  sim.combat.graceUntil = 0;
  return sim;
}

export function spec(behavior: FighterSpec['behavior'], resilience: Resilience, equipment: FighterSpec['equipment'] = {}, extra: Partial<FighterSpec> = {}): FighterSpec {
  return { id: behavior, behavior, resilience, dominantHand: 'right', equipment, armor: [], ...extra };
}

export function heroSpec(weapon: ItemKind | null = 'long_sword', dominant: 'left' | 'right' = 'right'): FighterSpec {
  const eq = weapon ? (dominant === 'right' ? { right: weapon } : { left: weapon }) : {};
  return { id: 'hero', behavior: 'hero', resilience: 2, dominantHand: dominant, equipment: eq };
}

/** Бой с ИИ: соперник против пассивного манекена (или героя без ввода). */
export function encounterVsDummy(enemy: FighterSpec, seed = 5, hero: FighterSpec = spec('dummy', 2)): { sim: Simulation; enc: Encounter; foe: Fighter } {
  const sim = newSim(3);
  const enc = new Encounter(sim, { hero, waves: [{ enemies: [enemy] }], maxAttackers: 1, seed });
  enc.start();
  return { sim, enc, foe: enc.enemies[0] };
}

export function runEnc(enc: Encounter, seconds: number, each?: (events: SimEvent[]) => void): void {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    enc.preTick(DT);
    enc.sim.tick();
    enc.postTick(DT);
    each?.(enc.sim.events);
  }
}

export function run(sim: Simulation, seconds: number, each?: (events: SimEvent[], t: number) => void): void {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    sim.tick();
    each?.(sim.events, sim.time);
  }
}

export function setMove(f: Fighter, x: number, z: number, mag = 1): void {
  f.intent.active = mag > 0;
  f.intent.mag = mag;
  if (mag > 0) f.intent.dir.set(x, 0, z).normalize();
}

export function release(f: Fighter): void {
  f.intent.active = false;
  f.intent.mag = 0;
}

export function spawnSword(sim: Simulation, pos: Vector3): ReturnType<Simulation['spawnItem']> {
  return sim.spawnItem('long_sword', pos, new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2));
}

/** Явная команда атаки на следующий тик. */
export function attack(f: Fighter, dir: AttackDir = 'center'): void {
  f.intent.attack = dir;
}

/** Явная команда отбива на следующий тик. */
export function parry(f: Fighter): void {
  f.intent.parry = true;
}

/** Добавить манекен после того, как оружие героя встало в стойку (без начального пересечения клинка с телом). */
export function addDummy(sim: Simulation, pos: Vector3, yaw = Math.PI, extra: Partial<FighterSpec> = {}): Fighter {
  const d = sim.addFighter(spec('dummy', 2, {}, extra), pos, yaw, 1);
  return d;
}
