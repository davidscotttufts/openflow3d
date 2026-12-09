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
} as const;
