import { RULES, ROUND_SIZE, seriesCode } from '../sim/encounter/Endless';

const KEY = 'fistssteel.endless.v' + RULES;
export function validScore(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER;
}

export class ArenaRecord {
  best = 0;
  persistent = true;
  constructor() {
    this.refresh();
  }
  private refresh() {
    try {
      const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? '0');
      if (validScore(value)) this.best = Math.max(this.best, value);
    } catch (error) {
      if (!(error instanceof SyntaxError)) this.persistent = false;
    }
  }
  credit(score: number) {
    if (!validScore(score) || score <= this.best) return;
    this.refresh();
    if (score <= this.best) return;
    this.best = score;
    try {
      localStorage.setItem(KEY, String(score));
      this.persistent = true;
    } catch {
      this.persistent = false;
    }
  }
}

export class Series {
  cleared = 0;
  readonly code: string;
  constructor(
    readonly seed: number,
    readonly record: ArenaRecord,
    readonly target?: number,
  ) {
    this.code = seriesCode(seed);
  }
  get champions() {
    return Math.floor(this.cleared / ROUND_SIZE);
  }
  /** Absolute wave numbers make repeated post-tick notifications idempotent. */
  confirm(wave: number) {
    if (wave !== this.cleared + 1) return;
    this.cleared = wave;
    this.record.credit(wave);
  }
}
