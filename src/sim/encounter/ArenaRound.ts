import type { SimEvent } from '../Simulation';

/** Решение судьи за волну. Никакой связи с состоянием конечностей или способностью атаковать. */
export class ArenaRound {
  hero = 0;
  opponents = 0;
  private readonly counted = new Set<string>();
  private elapsed = 0;

  constructor(readonly seconds: number) {}

  get overtime(): boolean { return this.elapsed + 1e-6 >= this.seconds && this.hero === this.opponents; }
  get remaining(): number {
    return Math.max(0, Math.ceil(this.seconds + (this.overtime ? 3 : 0) - this.elapsed - 1e-6));
  }

  /** Сначала весь обмен, включая одновременные попадания, затем гонг. */
  tick(dt: number, events: SimEvent[], heroId: number, enemies: readonly { id: number }[]): 'win' | 'loss' | 'draw' | null {
    this.elapsed += dt;
    for (const e of events) {
      let by: number, against: number;
      if (e.type === 'hit') {
        if (!e.attackKey || e.armored || e.cut === 'mark') continue;
        if (e.dmg === 'cut' ? !e.cut : e.intensity < 0.5) continue;
        if (this.counted.has(e.attackKey)) continue;
        by = e.by;
        against = e.fighter;
      } else if (e.type === 'clash' && e.kind === 'parry') {
        by = e.defender;
        against = e.attacker;
      } else continue;
      if (by === heroId && enemies.some(f => f.id === against)) this.hero++;
      else if (against === heroId && enemies.some(f => f.id === by)) this.opponents++;
      else continue;
      if (e.type === 'hit') this.counted.add(e.attackKey!);
    }
    if (this.elapsed + 1e-6 < this.seconds) return null;
    if (this.hero !== this.opponents) return this.hero > this.opponents ? 'win' : 'loss';
    return this.remaining <= 0 ? 'draw' : null;
  }
}
