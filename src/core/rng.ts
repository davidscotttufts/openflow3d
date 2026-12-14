/**
 * Seeded pseudo-random number generator (mulberry32). Every random choice in a
 * simulation must go through the simulation's `rng` so that runs are repeatable.
 */
export class Rng {
  private state: number;

  /** `seed`: a whole number (used modulo 2^32). Anything else throws. */
  constructor(seed = 1) {
    if (!Number.isSafeInteger(seed)) throw new RangeError(`Rng: seed must be a whole number, got ${seed}`);
    this.state = seed >>> 0;
  }

  /** Uniform float in [0, 1). */
  next(): number {
    let t = (this.state = (this.state + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Uniform float in [min, max). Throws unless both are finite numbers with min ≤ max. */
  range(min: number, max: number): number {
    if (!(Number.isFinite(min) && Number.isFinite(max))) throw new RangeError(`Rng.range: min and max must be finite numbers, got ${min} and ${max}`);
    if (max < min) throw new RangeError(`Rng.range: max (${max}) must be ≥ min (${min})`);
    const u = this.next();
    const d = max - min;
    // A range wider than the largest number (say -1e308 to 1e308): mix the ends instead, so it stays finite.
    return Number.isFinite(d) ? min + d * u : min * (1 - u) + max * u;
  }

  /**
   * Uniform integer in [min, max] (inclusive). Throws if either isn't a whole number, or max < min.
   * One draw covers up to 2^32 values; a wider range takes two, so every value in it can come out.
   */
  int(min: number, max: number): number {
    if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max)) throw new RangeError(`Rng.int: min and max must be whole numbers, got ${min} and ${max}`);
    if (!(max >= min)) throw new RangeError(`Rng.int: max (${max}) must be ≥ min (${min})`);
    const span = max - min + 1;
    if (span <= 4294967296) return min + Math.floor(this.next() * span);
    // 53 random bits: 21 from one draw, 32 from the next.
    const u = (Math.floor(this.next() * 2097152) * 4294967296 + this.next() * 4294967296) / 9007199254740992;
    return Math.min(max, min + Math.floor(u * span));
  }

  /** A random element of a non-empty array (or other array-like: a typed array, or a string for a random character). */
  pick<T>(items: readonly T[]): T {
    if (!(items != null && Number.isInteger(items.length))) throw new TypeError(`Rng.pick: expected an array, got ${JSON.stringify(items) ?? String(items)}`);
    if (items.length === 0) throw new Error('Rng.pick: empty array');
    return items[Math.floor(this.next() * items.length)] as T;
  }

  /** Exponentially distributed value with the given mean, a finite number ≥ 0 (for Poisson arrivals). */
  exp(mean: number): number {
    if (!(mean >= 0 && mean <= Number.MAX_VALUE)) throw new RangeError(`Rng.exp: mean must be a finite number, 0 or more, got ${mean}`);
    return -mean * Math.log(1 - this.next());
  }

  /** True with probability p (never below 0, always above 1). Throws for NaN or a non-number. */
  chance(p: number): boolean {
    if (typeof p !== 'number' || Number.isNaN(p)) throw new RangeError(`chance: p must be a probability (a number, 0 to 1), got ${p}`);
    return this.next() < p;
  }

  /** The generator's internal state, to save and later restore with `setState`. */
  getState(): number {
    return this.state;
  }

  /** Restore a state saved with `getState`: the same numbers follow as after the save. */
  setState(state: number): void {
    if (!(typeof state === 'number' && Number.isInteger(state))) throw new TypeError(`Rng.setState: state must be a whole number from getState, got ${JSON.stringify(state) ?? String(state)}`);
    this.state = state >>> 0;
  }

  /**
   * An independent generator for a named stream, derived from a seed and the
   * name only. Two streams with different names don't share draws, so drawing
   * from one never shifts the numbers of another.
   */
  static derive(seed: number, name: string): Rng {
    return new Rng(streamSeed(seed, name));
  }
}

/** The seed of the named stream of `seed` (FNV-1a over the name, mixed with the seed). */
export function streamSeed(seed: number, name: string): number {
  if (typeof name !== 'string') throw new TypeError(`stream name must be a string, got ${typeof name}`);
  let h = 0x811c9dc5 ^ (seed >>> 0);
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  // Final avalanche (murmur3 fmix32) so nearby names give unrelated seeds.
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}
