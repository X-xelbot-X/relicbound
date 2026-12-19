import { mulberry32 } from './math';

/**
 * Small deterministic PRNG. Every procedural decision in a run goes through one
 * of these so that a seed fully reproduces a dungeon.
 */
export class Rng {
  private readonly gen: () => number;

  constructor(seed: number) {
    this.gen = mulberry32(seed >>> 0);
  }

  /** Float in [0, 1). */
  next(): number {
    return this.gen();
  }

  /** Integer in [0, maxExclusive). */
  int(maxExclusive: number): number {
    if (maxExclusive <= 0) return 0;
    return Math.floor(this.next() * maxExclusive);
  }

  /** Float in [min, max). */
  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  /** True with probability p. */
  chance(p: number): boolean {
    return this.next() < p;
  }

  pick<T>(items: readonly T[]): T {
    return items[this.int(items.length)];
  }

  /** In-place Fisher-Yates shuffle, returns the same array. */
  shuffle<T>(items: T[]): T[] {
    for (let i = items.length - 1; i > 0; i--) {
      const j = this.int(i + 1);
      const tmp = items[i];
      items[i] = items[j];
      items[j] = tmp;
    }
    return items;
  }

  /** Derive an independent child generator. */
  fork(): Rng {
    return new Rng((this.next() * 4294967296) >>> 0);
  }
}

export function randomSeed(): number {
  return (Date.now() ^ Math.floor(Math.random() * 4294967296)) >>> 0;
}
