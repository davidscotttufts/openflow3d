// The built-in timing defaults of a site (trucks at the doors, people,
// vehicles, picking), each with the low and high end of its published range
// (docs/defaults.md has the sources), and a way to run a site with every
// default at its fast or its slow end. Times you set yourself stay as they are.

/** Where a default is used: a node type of the scenario, or a part of the operations file. */
export type TimingPlace = 'dock' | 'fleet' | 'crew' | 'workstation' | 'pickArea' | 'drivers' | 'staging';

/**
 * One built-in default, with the ends of its published range. Where none was
 * found, the ends are about half and double the default; where the default
 * lies outside every published range, the end on its side is the default
 * itself (docs/defaults.md proposes a new value for the owner to decide).
 */
export interface TimingDefault {
  /** `<place>.<field>`, as docs/defaults.md lists it. */
  key: string;
  place: TimingPlace;
  /** The option it is the default of. */
  field: string;
  /** The built-in default. */
  value: number;
  /** Low and high end of the published range, in `unit`. */
  low: number;
  high: number;
  unit: 's' | 'm/s';
}

const row = (place: TimingPlace, field: string, value: number, low: number, high: number, unit: 's' | 'm/s' = 's'): TimingDefault => Object.freeze({ key: `${place}.${field}`, place, field, value, low, high, unit });

/**
 * The built-in timing defaults a site uses when its scenario or operations
 * file leaves them out, each with the ends of its published range.
 * docs/defaults.md has a source for each and says which are assumptions.
 */
export const TIMING_DEFAULTS: readonly TimingDefault[] = Object.freeze([
  row('dock', 'maneuverTime', 60, 30, 120),
  row('dock', 'handlingTime', 60, 55, 70),
  row('fleet', 'speed', 1.5, 1.3, 2.8, 'm/s'),
  row('fleet', 'handlingTime', 4, 2, 15),
  row('crew', 'speed', 1.2, 0.8, 1.46, 'm/s'),
  row('workstation', 'pickTime', 4, 3.6, 8),
  row('pickArea', 'pickTime', 12, 10, 20),
  row('pickArea', 'setupTime', 180, 90, 360),
  row('pickArea', 'dropTime', 20, 10, 40),
  row('drivers', 'boardTime', 10, 5, 20),
  row('staging', 'loadTime', 10, 8.5, 17),
]);

/** The fast end (short times, high speeds) or the slow end (long times, low speeds). */
export type TimingEnd = 'fast' | 'slow';

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The value a default takes at one end: for a speed the fast end is the high one, for a time the low one. */
export function timingAt(d: TimingDefault, end: TimingEnd): number {
  return (end === 'fast') === (d.unit === 'm/s') ? d.high : d.low;
}

/**
 * A copy of a scenario and its operations file with every built-in timing
 * default that they leave out set to one end of its published range: `fast`
 * (short times, high speeds) or `slow`. What you set yourself stays. Run the
 * site with each and with neither to report a result as a band. Neither input
 * is changed.
 *
 * ```ts
 * const slow = timingPreset(scenario, operations, 'slow');
 * buildOperations(sim, slow.scenario, slow.operations);
 * ```
 */
export function timingPreset<S, O = undefined>(scenario: S, operations: O, end: TimingEnd): { scenario: S; operations: O } {
  const who = 'timingPreset';
  if (end !== 'fast' && end !== 'slow') throw new RangeError(`${who}: end must be "fast" or "slow", got ${JSON.stringify(end)}`);
  if (!isObject(scenario) || !Array.isArray(scenario.nodes)) throw new TypeError(`${who}: scenario must be a scenario object with a nodes list`);
  if (operations !== undefined && !isObject(operations)) throw new TypeError(`${who}: operations must be an operations file object, or undefined`);
  const at = (place: TimingPlace) => TIMING_DEFAULTS.filter((d) => d.place === place);
  const fill = (o: Record<string, unknown>, place: TimingPlace): Record<string, unknown> => {
    const out = { ...o };
    for (const d of at(place)) if (out[d.field] === undefined) out[d.field] = timingAt(d, end);
    return out;
  };
  const nodes = (scenario.nodes as unknown[]).map((n) => (isObject(n) && ['dock', 'fleet', 'crew', 'workstation'].includes(n.type as string) ? fill(n, n.type as TimingPlace) : n));
  const sc = { ...structuredClone(scenario), nodes: structuredClone(nodes) } as S;
  if (operations === undefined) return { scenario: sc, operations };
  const ops = structuredClone(operations) as Record<string, unknown>;
  if (Array.isArray(ops.pickAreas)) ops.pickAreas = ops.pickAreas.map((a) => (isObject(a) ? fill(a, 'pickArea') : a));
  if (isObject(ops.fleets))
    for (const [id, f] of Object.entries(ops.fleets)) if (isObject(f) && isObject(f.drivers)) ops.fleets[id] = { ...f, drivers: fill(f.drivers, 'drivers') };
  if (isObject(ops.docks))
    for (const [id, d] of Object.entries(ops.docks)) if (isObject(d) && isObject(d.staging)) ops.docks[id] = { ...d, staging: fill(d.staging, 'staging') };
  return { scenario: sc, operations: ops as O };
}
