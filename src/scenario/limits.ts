// The scenario bounds on their own, so the worker pool can check run options
// without pulling in the validator.

/**
 * The largest values a scenario may give, so that a typo (an extra zero, a
 * seed pasted twice) is an error instead of a run that never ends or a
 * silently different random stream. The CLI applies the same bounds to its
 * flags (`--duration`, `--seed`, `--seeds`).
 */
export const SCENARIO_LIMITS = {
  /** Seeds are whole numbers 0 to 2^32 − 1 (the generator's state is 32 bits). */
  maxSeed: 4294967295,
  /** Seconds simulated in one run: 30 days. */
  maxDuration: 2_592_000,
  /** Time step range, seconds. */
  minDt: 0.0001,
  maxDt: 10,
  /** Storage aisle levels and bays. */
  maxLevels: 200,
  maxBays: 5000,
  /** Vehicles in one fleet, people in one crew. */
  maxVehicles: 2000,
  maxCrew: 2000,
  /** Carriers on one sorter. */
  maxCarriers: 20_000,
  /** Places at one station, dock, buffer or queue. */
  maxCapacity: 100_000,
  /**
   * Arrivals per hour from one source or order stream (about 280 a second).
   * The same bound holds for an `interval` (and failures' `mtbf`): its mean
   * must be at least 3600 / maxRate = 0.0036 s, so a zero there is an error,
   * not a run that makes events without moving the clock.
   */
  maxRate: 1_000_000,
  /** Degrees turned by one path `arc` segment: 10 full turns (a tall spiral conveyor). */
  maxArcDegrees: 3600,
  /**
   * Metres: every coordinate is within ±maxExtent of the origin, and no path
   * segment (a straight, an arc's radius, a climb) is longer. 100 km is far
   * more than any plant; a drawing in millimetres imported as metres, or an
   * extra zero, is an error instead of a run on a 1e12 m conveyor.
   */
  maxExtent: 100_000,
  /**
   * Metres: the most a track's `spacing` (the gap kept between queued loads)
   * may be. A gap longer than 100 m is a typo, not a conveyor setting.
   */
  maxSpacing: 100,
  /**
   * Lines in one order of an order stream: no number in `lines` (a mean, a
   * bound, a choice's value; not a choice's weight) may be above this. The run
   * makes one object per line, so an extra zero is an error here rather than a
   * run that runs out of memory.
   */
  maxOrderLines: 10_000,
  /** SKUs in one order stream's `skus.count` (the sampler keeps a table of this size). */
  maxSkus: 10_000_000,
} as const;

/**
 * @internal An aisle shuttle's fields that run in Node only: for shuttles that serve several levels
 * (src/core/equipment/storage-bands.ts) and the telescope's time per position deeper (storage-deep.ts).
 */
export const BAND_KEYS = ['levels', 'bands', 'change', 'changeTime', 'climbSpeed', 'climbAccel', 'perBand', 'deepTime'] as const;
