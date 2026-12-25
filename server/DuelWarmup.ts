import { DuelRound } from '../src/duel/Round';

const STARTUP = 96;
const EXTRA = 256;

// Compile Rapier's lazy paths at startup. Finish warming frequent physics
// code gradually while there is no real arena. Never catch up idle ticks.
export class DuelWarmup {
  private round: DuelRound | undefined = new DuelRound(['right', 'right'], false);
  private ticks = 0;
  private next = 0;

  constructor() {
    try {
      while (this.round && this.ticks < STARTUP) this.step();
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  private step() {
    const round = this.round!;
    const i = this.ticks++;
    const ax = Math.sin(i * 0.32) * 0.92;
    round.step([
      { x: 1, z: 0, m: i < 32 ? 0.85 : 0, ax, ay: 0.2, q: 1 },
      { x: -1, z: 0, m: 0, p: i === 29 ? 1 : undefined },
    ]);
    if (round.winner !== null || this.ticks >= STARTUP + EXTRA) this.dispose();
  }

  idle(now: number) {
    if (!this.round || now < this.next) return;
    this.next = now + 45;
    this.step();
  }

  dispose() {
    this.round?.dispose();
    this.round = undefined;
  }
}
