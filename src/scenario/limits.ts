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
 * @internal An aisle shuttle's fields kept in their own modules: for shuttles that serve several levels
 * (src/core/equipment/storage-bands.ts) and the telescope's time per position deeper (storage-deep.ts).
 */
export const BAND_KEYS = ['levels', 'bands', 'change', 'changeTime', 'climbSpeed', 'climbAccel', 'perBand', 'deepTime', 'changeLift'] as const;
/**
 * @internal The shapes of an aisle shuttle's band fields (v1.4), which the compact schema leaves out; schema-help.ts
 * and schema.ts carry them as field detail (not enumerable), so `fullSchema` and `scenario_schema` with `type` "aisle"
 * have them; here so the validator and the aisle share them without importing the schema (a tool openflow3d.js stubs).
 */
export const BAND_SHAPES: Record<string, unknown> = {
  levels: { type: 'integer', minimum: 1, maximum: 200 },
  bands: { type: 'array', minItems: 1, items: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'integer', minimum: 0 } } },
  change: { enum: ['lift', 'climb'] },
  changeTime: { type: 'number', minimum: 0, maximum: 3600 },
  climbSpeed: { type: 'number', exclusiveMinimum: 0, maximum: 20 },
  armSpeed: { type: 'number', exclusiveMinimum: 0, maximum: 20 },
  climbAccel: { type: 'number', exclusiveMinimum: 0, maximum: 50 },
  perBand: { type: 'integer', minimum: 1, maximum: 200 },
  deepTime: { type: 'number', minimum: 0, maximum: 3600 },
  changeLift: {
    type: 'object',
    additionalProperties: false,
    properties: { speed: { type: 'number', exclusiveMinimum: 0, maximum: 20 }, accel: { type: 'number', exclusiveMinimum: 0, maximum: 50 }, transferTime: { type: 'number', minimum: 0, maximum: 3600 }, position: { enum: ['front-end', 'far-end'] } },
  },
};
/** @internal The descriptions of an aisle shuttle's band fields (v1.4; docs/equipment.md, "Shuttles that serve several levels"). */
export const BANDS: Record<string, string> = {
  levels: 'Levels each shuttle serves, adjacent, from the bottom (the top band may be shorter). Default 1: a shuttle per level.',
  bands: 'Or the bands as inclusive level ranges, e.g. [[0, 3], [4, 7]], covering every level once.',
  change: '"lift": a shuttle changes level by riding the aisle\'s lift, which loads also use; "climb": it climbs the rack where it stands (climbSpeed, climbAccel). Default "lift".',
  changeTime: 'Seconds to get on or off the lift, or (climb) to latch onto the level climbed to. Default 5.',
  climbSpeed: 'With change "climb": climbing top speed in m/s. Default 1.',
  armSpeed: 'Telescopic arms: m/s they reach out and back empty, within handlingTime. Default unset.',
  climbAccel: 'With change "climb": climbing acceleration and deceleration in m/s². Default 1.',
  perBand: 'Shuttles in each band, at most the levels of the smallest band; never two on one level (each locks its level, a climbing one every level it passes). Default 1.',
  deepTime: 'Extra seconds per position deeper, at each end of a move to or from a slot (the telescope reaching in). Default 0.',
  changeLift: 'With change "lift": a lift at one end of the aisle for shuttles changing level only (never loads), booked in place of the aisle\'s lifts. Left out, shuttles ride the aisle\'s lifts.',
  'changeLift.speed': 'Top speed in m/s. Default: the aisle\'s lift speed.',
  'changeLift.accel': 'Acceleration and deceleration in m/s². Default: the aisle\'s lift accel.',
  'changeLift.transferTime': 'Seconds for a shuttle to get on or off it. Default: changeTime.',
  'changeLift.position': '"front-end": by the aisle\'s lifts, where shuttles hand over (default); "far-end": beyond the rack\'s far end.',
};

/**
 * @internal The scenario's `liftGroups` (v1.4), set by src/core/lift-groups.ts when it is loaded: their schema (for
 * the described one; the compact schema leaves it out), check and build. Without it a scenario with groups is refused.
 */
export const LIFT_GROUPS: {
  shape?: object;
  check?: (groups: unknown, ids: ReadonlyMap<string, string>, err: (path: string, message: string) => void, suggest: (word: string, known: string[]) => string) => void;
  build?: (sim: import('../core/simulation.js').Simulation, groups: readonly { id: string; members: string[]; rule?: string }[], node: (id: string) => import('../core/load.js').FlowNode | undefined) => void;
} = {};

/** @internal What is wrong with a storage aisle's `feedBeside` ('' if nothing), as the aisle and the validator say it. */
export const feedBesideProblem = (v: unknown, beside: boolean): string => (v === undefined || v === false || (v === true && beside) ? '' : 'must be true (with bufferBeside) or false');

/**
 * @internal What is wrong with a storage aisle's `bufferBeside` (metres from the aisle's centre), or '' when it fits:
 * the aisle and the scenario validator give the same message. A buffer's load (up to slotDepth across) stands clear of
 * the shuttle's lane (half the aisle's width, `half`, from the centre), no further out than the rack's back, and at most 10 m.
 */
export function bufferBesideProblem(v: unknown, half: number, slotDepth: number, depth: number, halfText: string): string {
  const lo = half + slotDepth / 2, hi = Math.min(10, lo + (depth - 0.5) * slotDepth);
  if (typeof v === 'number' && v > lo - 1e-9 && v < hi + 1e-9) return '';
  let got: string;
  try { got = `; got ${typeof v === 'number' ? String(v) : JSON.stringify(v) ?? typeof v}`; } catch { got = ''; }
  if (lo > 10) return `can't be used with this rack: slotDepth ${slotDepth} is too deep for buffers in the rack line, which must stand clear of the shuttle's lane (from ${+lo.toFixed(3)} m out) and within 10 m of the aisle's centre; use a smaller slotDepth, or leave bufferBeside out${got}`;
  return `must be ${+lo.toFixed(3)} to ${+hi.toFixed(3)} m (${halfText} + slotDepth / 2, clear of the shuttle's lane, to ${halfText} + depth × slotDepth, the rack's back; at most 10)${got}`;
}
