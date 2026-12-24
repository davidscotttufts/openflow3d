import { drain, runSteps, type StepOptions, type Steps } from '../core/steps.js';
import { assertKnownKeys } from '../core/keys.js';
import { streamSeed } from '../core/rng.js';
import { Simulation } from '../core/simulation.js';
import { SCENARIO_LIMITS } from '../scenario/limits.js';
import { checkSeed, checkSeeds } from '../scenario/options.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { type BuiltOperations, buildOperations } from './build.js';
import { type TruckArrival, truckNews } from './arrivals.js';
import { type Chance, chance } from './chance.js';
import type { AppointmentSpec } from './spec.js';
import type { TruckVisit } from './truck.js';
import { assertOperations } from './validate.js';

export interface ForecastTrucksOptions {
  /** The moment to look ahead from, seconds of simulated time. All runs are the same until then. Default 0. */
  now?: number;
  /**
   * What has really come by `now`, in place of the model's luck up to then: a
   * booked truck that isn't in the list hasn't come yet. `importArrivals` reads
   * them from CSV. Default: the trucks that came in the run with `seed`.
   */
  arrivals?: readonly TruckArrival[];
  /** Seed of the run up to `now`. Default: the scenario's. */
  seed?: number;
  /** One run from `now` on for each. Default 1 to 40. */
  seeds?: readonly number[];
  /** Simulated time the runs stop. Default: an hour after the last `leaveBy` (or booked arrival, or `now`). */
  until?: number;
}

/** What may become of one truck. Times are seconds of simulated time. */
export interface TruckForecast {
  id: string;
  /** The dock or yard it is booked at. */
  at: string;
  booked: number;
  leaveBy?: number;
  /** Where it is at `now`. "due" also covers one that is late; "missing" is a truck known not to come. */
  now: 'due' | 'waiting' | 'at the door' | 'left' | 'missing';
  /** Its door, once that is known at `now`. */
  door?: string;
  /** Pulls away after its `leaveBy`, or comes but is still there when the runs stop. Only for a truck with a `leaveBy` by then. */
  late?: Chance;
  /** Never comes. */
  missing: Chance;
  /**
   * When it pulls away, over the runs in which it comes: one in ten are before
   * `early`, half before `middle`, nine in ten before `latest`. A time is left
   * out if it is after the runs stop.
   */
  leaves: { early?: number; middle?: number; latest?: number };
  /** For a truck of a shipping plan: how often it leaves without some of its orders, and without how many on average. */
  short?: Chance & { orders: number };
}

export interface TrucksForecast {
  now: number;
  until: number;
  runs: number;
  /** Booked trucks, soonest `leaveBy` first; those without one last. */
  trucks: TruckForecast[];
}

interface Booking {
  id: string;
  at: string;
  a: AppointmentSpec;
}

/**
 * "Will it leave on time?" Runs the site up to `now`, then many times on from
 * there, each with other luck (see `Simulation.reseed`), and gives for every
 * booked truck when it pulls away, the chance that it is late, and the chance
 * that it leaves without some of its orders.
 *
 * `now` is a moment of the simulated day, not of the real one: trucks that
 * have come by then are those that came in the run with `seed`.
 */
export function forecastTrucks(scenario: unknown, operations: unknown, opts: ForecastTrucksOptions = {}): TrucksForecast {
  return drain(forecastTrucksSteps(scenario, operations, opts));
}

/** `forecastTrucks` one simulation run at a time, with progress and a way to stop (see `runSteps`); the same result. */
export function forecastTrucksAsync(scenario: unknown, operations: unknown, opts: ForecastTrucksOptions = {}, steps: StepOptions = {}): Promise<TrucksForecast> {
  return runSteps(forecastTrucksSteps(scenario, operations, opts), steps, 'forecastTrucks');
}

/** `forecastTrucks` as a generator that yields after each simulation run. */
export function* forecastTrucksSteps(scenario: unknown, operations: unknown, opts: ForecastTrucksOptions = {}): Steps<TrucksForecast> {
  const who = 'forecastTrucks';
  assertKnownKeys(opts, ['now', 'arrivals', 'seed', 'seeds', 'until'], who);
  const ops = assertOperations(operations, scenario);
  const spec = scenario as ScenarioSpec;
  const seeds = opts.seeds ?? Array.from({ length: 40 }, (_, i) => i + 1);
  checkSeeds(seeds, who);
  if (opts.seed !== undefined) checkSeed(opts.seed, who);
  const time = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  const now = opts.now ?? 0;
  if (!time(now)) throw new Error(`${who}: now must be a number of seconds, 0 or more, not ${String(now)}`);

  const list = (at: string, l: AppointmentSpec[] | undefined): Booking[] => (l ?? []).map((a, i) => ({ id: a.id ?? `${at}/${i + 1}`, at, a }));
  const bookings = [...Object.entries(ops.docks ?? {}).flatMap(([d, o]) => list(d, o.appointments)), ...(ops.yards ?? []).flatMap((y) => list(y.id, y.appointments))];
  if (!bookings.length) throw new Error(`${who}: the operations have no booked trucks (appointments)`);
  bookings.sort((x, y) => (x.a.leaveBy ?? Infinity) - (y.a.leaveBy ?? Infinity) || x.a.at - y.a.at);

  const news = truckNews(ops, opts.arrivals, now, who);
  const until = opts.until ?? bookings.reduce((t, b) => Math.max(t, b.a.leaveBy ?? b.a.at), now) + 3600;
  if (!time(until) || until <= now) throw new Error(`${who}: until must be a time after now (${now} s), not ${String(until)}`);
  if (until > SCENARIO_LIMITS.maxDuration) throw new Error(`${who}: ${until} s is more than the maximum of ${SCENARIO_LIMITS.maxDuration} s (30 days)`);

  const visitsOf = (built: BuiltOperations): (TruckVisit | undefined)[] => {
    const by = new Map<string, Map<string, TruckVisit>>();
    // A truck of a yard is in the yard's list and its door's: it is looked up by where it was booked.
    for (const x of [...built.doors, ...built.yards]) by.set(x.id, new Map(x.visits.map((v) => [v.id, v])));
    return bookings.map((b) => by.get(b.at)?.get(b.id));
  };

  const out = bookings.map((b) => ({ b, state: 'due' as TruckForecast['now'], door: undefined as string | undefined, left: [] as number[], late: 0, missing: 0, shortRuns: 0, gone: 0, behind: 0, planned: false }));
  for (let run = 0; run < seeds.length; run++) {
    const seed = seeds[run]!;
    const sim = new Simulation({ seed: opts.seed ?? spec.seed, dt: spec.dt, streams: spec.streams });
    const built = buildOperations(sim, spec, ops, { news });
    if (now > 0) sim.run(now);
    if (run === 0)
      visitsOf(built).forEach((v, i) => {
        const o = out[i]!;
        if (!v) return;
        o.state = v.noShow ? 'missing' : v.left !== undefined ? 'left' : built.doors.some((d) => d.visit === v) ? 'at the door' : 'waiting';
        if (!v.noShow) o.door = v.door ?? (built.yards.some((y) => y.id === o.b.at) ? undefined : o.b.at);
      });
    // Mixed, so that no future follows the run up to now when the seeds happen to be the same.
    sim.reseed(streamSeed(seed, 'forecast'));
    sim.run(until - sim.time);
    visitsOf(built).forEach((v, i) => {
      const o = out[i]!;
      if (v?.noShow) {
        o.missing++;
        return;
      }
      const left = v?.left;
      o.left.push(left ?? Infinity);
      if (o.b.a.leaveBy !== undefined && (left ?? Infinity) > o.b.a.leaveBy + 1e-9) o.late++;
      for (const p of built.shipping) {
        // Names are unique in a plan, not between docks.
        if (!p.hasTruck(o.b.id, v?.door ?? o.b.at)) continue;
        o.planned = true;
        const n = p.leftBehind(o.b.id);
        if (left === undefined || n === undefined) continue;
        o.gone++;
        o.behind += n;
        if (n) o.shortRuns++;
      }
    });
    yield { done: run + 1, total: seeds.length };
  }

  return {
    now,
    until,
    runs: seeds.length,
    trucks: out.map(({ b, state, door, left, late, missing, shortRuns, gone, behind, planned }) => {
      left.sort((x, y) => x - y);
      const q = (p: number) => {
        const t = left[Math.ceil(p * left.length) - 1];
        return t === Infinity ? undefined : t;
      };
      const leaves = { early: q(0.1), middle: q(0.5), latest: q(0.9) };
      for (const k of ['early', 'middle', 'latest'] as const) if (leaves[k] === undefined) delete leaves[k];
      const { at: booked, leaveBy } = b.a;
      const known = (c: Chance): Chance => ({ share: c.share, low: c.share, high: c.share });
      const over = state === 'left' || state === 'missing';
      return {
        id: b.id,
        at: b.at,
        booked,
        ...(leaveBy !== undefined && { leaveBy }),
        now: state,
        ...(door !== undefined && { door }),
        ...(leaveBy !== undefined && leaveBy <= until && { late: over ? known(chance(late, seeds.length)) : chance(late, seeds.length) }),
        missing: state === 'due' ? chance(missing, seeds.length) : known(chance(missing, seeds.length)),
        leaves,
        ...(planned && { short: { ...(over ? known(chance(shortRuns, gone)) : chance(shortRuns, gone)), orders: gone ? behind / gone : 0 } }),
      };
    }),
  };
}
