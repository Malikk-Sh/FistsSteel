import type { Fighter } from './Fighter';

/** Ratios around a neutral build. Never changes the requested speed or consumes RNG. */
export function movementStyle(f: Fighter) {
  const b = f.sk.build;
  const load = b.bulk - 1,
    height = b.height - 1;
  return {
    width: 1 + 0.26 * load,
    stride: 1 + 0.52 * height,
    period: 1 + 0.45 * height + 0.22 * load,
    lift: 1 + 0.4 * height - 0.35 * load,
    lean: 1 - 0.52 * load,
    shoulders: 1 + 0.7 * load,
    recovery: 1 + 0.4 * load - 0.2 * height,
    breath: 1 + 0.55 * load + 0.18 * (b.width - 1),
  };
}
