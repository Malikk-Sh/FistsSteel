import { DT } from '../sim/constants';
import { Encounter, type EncounterSetup } from '../sim/encounter/Encounter';
import type { FighterSpec } from '../sim/fighter/profiles';
import { frameToIntent, type IntentFrame } from '../sim/fighter/Intent';
import { Simulation } from '../sim/Simulation';

export type Seat = 0 | 1;
export type Hand = FighterSpec['dominantHand'];
export type Pair<T> = [T, T];
export type Winner = Seat | 'draw';
export const ROUND_TICKS = 90 * 60;

export function duelSetup(hands: Pair<Hand>): EncounterSetup {
  const human = (n: Seat): FighterSpec => ({
    id: 'duel' + n,
    behavior: 'hero',
    resilience: 2,
    dominantHand: hands[n],
    equipment: { [hands[n]]: 'long_sword' },
    name: n ? 'Красный' : 'Синий',
  });
  return { hero: human(0), waves: [{ enemies: [human(1)] }], seed: 1, maxAttackers: 0 };
}

// No network, renderer, wall clock or AI. Only a completed physics tick can score.
export class DuelRound {
  readonly sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5, surface: 'sand' } });
  readonly enc: Encounter;
  winner: Winner | null = null;
  constructor(hands: Pair<Hand>, reverse: boolean) {
    this.enc = new Encounter(this.sim, duelSetup(hands));
    this.enc.startDuel(reverse);
  }

  step(inputs: Pair<IntentFrame | undefined>): Winner | null {
    if (this.winner !== null) return this.winner;
    for (const [i, f] of this.sim.fighters.entries()) {
      const it = frameToIntent(inputs[i], f.intent);
      // The weapon may have changed while a command was in transit.
      it.swordStick = !!f.caps.weaponHand;
      if (it.swordStick || !f.caps.freeHand || it.drop) it.pickup = false;
      if (!it.swordStick) {
        it.aimActive = false;
        it.aimX = it.aimY = it.aimDX = it.aimDY = it.aimSpan = it.aimSpeed = 0;
      }
    }
    this.sim.tick();
    this.sim.combat.hitstopRequest = 0;
    this.enc.postTick(DT);
    if (this.enc.outcome) {
      this.winner = this.enc.outcome === 'victory' ? 0 : this.enc.outcome === 'defeat' ? 1 : 'draw';
    } else if (this.sim.tickCount >= ROUND_TICKS) {
      this.sim.finishCombat();
      this.winner = 'draw';
    }
    return this.winner;
  }
  dispose() {
    this.sim.dispose();
  }
}
