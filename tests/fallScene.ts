import { Simulation } from '../src/sim/Simulation';
import { Encounter } from '../src/sim/encounter/Encounter';
import { DT } from '../src/sim/constants';
import { frameToIntent, type IntentFrame } from '../src/sim/fighter/Intent';
import { heroSpec, spec } from './helpers';

// Same initial conditions and 60 Hz input as the browser's scene B.
export function fallScene() {
  const sim = new Simulation({ arena: { radius: 6.5, curbHeight: 0.5, surface: 'sand' }, seed: 7 });
  const enc = new Encounter(sim, {
    hero: heroSpec(),
    waves: [{ enemies: [spec('swordsman', 0, { left: null, right: 'long_sword' }, { id: 'opponent' })] }],
    maxAttackers: 1, seed: 7, passiveEnemies: true,
  });
  enc.start();
  enc.hero.followNearest = true;
  return enc;
}

const commands: IntentFrame[] = Array.from({ length: 240 }, (_, i) => ({
  fs: 4, x: 1, z: -0.18, m: i >= 15 && i < 43 ? 1 : 0,
  ...(i >= 20 ? { q: 1, ax: 0.94 * (1 - 2 * Math.max(0, Math.min(1, (i - 82) / 9))), ay: 0.27 } : {}),
}));

export function advanceDuel(enc: Encounter) {
  if (!enc.outcome) frameToIntent(commands[enc.sim.tickCount], enc.hero.intent);
  enc.preTick(DT);
  enc.sim.tick();
  enc.postTick(DT);
}
