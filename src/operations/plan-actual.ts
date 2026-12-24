import { drain, runSteps, type StepOptions, type Steps } from '../core/steps.js';
import { assertKnownKeys } from '../core/keys.js';
import { streamSeed } from '../core/rng.js';
import { Simulation } from '../core/simulation.js';
import { SCENARIO_LIMITS } from '../scenario/limits.js';
import { checkSeed, checkSeeds } from '../scenario/options.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { type Booked, bookedTrucks } from './booked.js';
import { type BuiltOperations, buildOperations } from './build.js';
import { type TruckArrival, truckNews } from './arrivals.js';
import { type Chance, chance } from './chance.js';
import type { OperationsSpec } from './spec.js';
import { assertOperations } from './validate.js';

export interface PlanAgainstActualOptions {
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
  /** One run from `now` on for each. Default 1 to 20. */
  seeds?: readonly number[];
  /** Simulated time the runs stop. Default: an hour after the last `leaveBy`. */
  until?: number;
  /** Seconds between points. Default 300. */
  every?: number;
}

export interface PlanPoint {
  t: number;
  /** Loads that should have been moved by then: those of every truck that has to have left. The mean of the runs. */
  booked: number;
  /** Loads moved by then. Up to `now`. */
  done?: number;
  /** Loads moved by then, over the runs: one in ten is below `low`, half below `middle`, nine in ten below `high`. From `now` on. */
  forecast?: { low: number; middle: number; high: number };
}

export interface PlanAgainstActual {
  now: number;
  until: number;
  runs: number;
  points: PlanPoint[];
  /** Loads behind the bookings at `now`; below 0 is ahead. */
  behind: number;
  /** When the work has caught up with the bookings, over the runs; `now` if it isn't behind. A time is missing if it is after the runs stop. */
  level: { early?: number; middle?: number; latest?: number };
  /** When the middle of the runs is furthest behind the bookings, from `now` on. `behind` is below 0 if it is ahead all the time. */
  worst: { t: number; behind: number };
  /** How often it hasn't caught up when the runs stop. */
  never: Chance;
}

/**
 * The work booked against the work done: loads on and off all booked trucks
 * with a `leaveBy`, added up over the day, with a forecast from `now` and the
 * time it is level again. A load counts as booked when its truck has to have
 * left, so being ahead is normal and being behind means that trucks are late.
 *
 * An order of a shipping plan is due with the truck it was first planned on, and
 * done when it is on any. A truck that never comes brings nothing.
 */
export function planAgainstActual(scenario: unknown, operations: unknown, opts: PlanAgainstActualOptions = {}): PlanAgainstActual {
  return drain(planSteps(scenario, operations, opts));
}

/** `planAgainstActual` one simulation run at a time, with progress and a way to stop (see `runSteps`); the same result. */
export function planAgainstActualAsync(scenario: unknown, operations: unknown, opts: PlanAgainstActualOptions = {}, steps: StepOptions = {}): Promise<PlanAgainstActual> {
  return runSteps(planSteps(scenario, operations, opts), steps, 'planAgainstActual');
}

/** `planAgainstActual` as a generator that yields after each simulation run. */
export function planAgainstActualSteps(scenario: unknown, operations: unknown, opts: PlanAgainstActualOptions = {}): Steps<PlanAgainstActual> {
  return planSteps(scenario, operations, opts);
}

/**
 * The work done as a live site knows it (`LiveSite.planAgainstActual`): `done` gives the loads really moved by
 * a time up to `now`, and the forecast runs `operations` with `arrivals`, the site as it is at `now`, adding the
 * loads moved after `now` to those really moved by then. Not part of the package's entry points.
 */
export interface LiveWork {
  done: (t: number) => number;
  operations: unknown;
  arrivals: readonly TruckArrival[];
}

/** `planAgainstActual`, with the work done up to `now` and the forecast from the live site when `live` is given. */
export function planAgainstActualWith(scenario: unknown, operations: unknown, opts: PlanAgainstActualOptions = {}, live?: LiveWork): PlanAgainstActual {
  return drain(planSteps(scenario, operations, opts, live));
}

/** `planAgainstActualWith` as a generator that yields after each run (a run with `live` simulates twice). */
export function* planSteps(scenario: unknown, operations: unknown, opts: PlanAgainstActualOptions = {}, live?: LiveWork): Steps<PlanAgainstActual> {
  const who = 'planAgainstActual';
  assertKnownKeys(opts, ['now', 'arrivals', 'seed', 'seeds', 'until', 'every'], who);
  const ops = assertOperations(operations, scenario);
  const spec = scenario as ScenarioSpec;
  const seeds = opts.seeds ?? Array.from({ length: 20 }, (_, i) => i + 1);
  checkSeeds(seeds, who);
  if (opts.seed !== undefined) checkSeed(opts.seed, who);
  const now = opts.now ?? 0;
  if (!(typeof now === 'number' && Number.isFinite(now) && now >= 0)) throw new Error(`${who}: now must be a number of seconds, 0 or more, not ${String(now)}`);
  const news = truckNews(ops, opts.arrivals, now, who);
  const every = opts.every ?? 300;
  if (!(typeof every === 'number' && every >= 10 && every <= 86_400)) throw new Error(`${who}: every must be from 10 to 86400 seconds, not ${String(every)}`);
  const last = [...Object.values(ops.docks ?? {}).flatMap((d) => d.appointments ?? []), ...(ops.yards ?? []).flatMap((y) => y.appointments ?? [])].reduce((t, a) => Math.max(t, a.leaveBy ?? -1), -1);
  if (last < 0) throw new Error(`${who}: no booked truck has a leaveBy, so nothing is due at any time`);
  const until = opts.until ?? Math.max(last, now) + 3600;
  if (!(typeof until === 'number' && Number.isFinite(until) && until > now)) throw new Error(`${who}: until must be a time after now (${now} s), not ${String(until)}`);
  if (until > SCENARIO_LIMITS.maxDuration) throw new Error(`${who}: ${until} s is more than the maximum of ${SCENARIO_LIMITS.maxDuration} s (30 days)`);

  const times: number[] = [];
  for (let t = 0; t < until - 1e-6; t += every) times.push(t);
  times.push(until);
  if (!times.includes(now)) times.push(now);
  times.sort((a, b) => a - b);

  /** Loads that this truck had to move by its `leaveBy`, as known when the run stops. */
  const due = (b: Booked, site: BuiltOperations): number => {
    const v = b.visit;
    const doors = site.doors.filter((d) => d.id === (v?.door ?? b.at) || (!v?.door && site.yards.some((y) => y.id === b.at && y.doors.includes(d) && (!b.a.doors || b.a.doors.includes(d.id)))));
    const room = Math.max(0, ...doors.map((d) => d.capacity));
    const job = b.a.direction ?? (b.a.takes !== undefined ? 'both' : (doors[0]?.kind ?? 'inbound'));
    const brings = job === 'outbound' || v?.noShow ? 0 : v?.emptied !== undefined ? v.unloaded : (b.a.loads ?? room);
    if (job === 'inbound') return brings;
    const plan = site.shipping.find((p) => doors.some((d) => p.hasTruck(b.id, d.id)));
    if (plan) return brings + plan.records.filter((r) => r.promised === b.id).length;
    return brings + (v?.noShow ? 0 : ((job === 'both' ? b.a.takes : b.a.loads) ?? room));
  };

  const liveOps = live ? assertOperations(live.operations, scenario) : undefined;
  const liveNews = live ? truckNews(liveOps!, live.arrivals, now, who) : undefined;
  const moved = (site: BuiltOperations, o: OperationsSpec) => bookedTrucks(site, o).reduce((n, b) => n + (b.a.leaveBy === undefined ? 0 : (b.visit?.unloaded ?? 0) + (b.visit?.loaded ?? 0)), 0);
  const runs: { done: number[]; booked: number[]; level: number }[] = [];
  for (let k = 0; k < seeds.length; k++) {
    const seed = seeds[k]!;
    const sim = new Simulation({ seed: opts.seed ?? spec.seed, dt: spec.dt, streams: spec.streams });
    const site = buildOperations(sim, spec, ops, { news });
    const done: number[] = [];
    let fresh = true;
    for (const t of times) {
      if (t > sim.time) sim.run(t - sim.time);
      done.push(moved(site, ops));
      // Once at `now`, on with other luck (see `forecastTrucks`).
      if (fresh && t >= now) {
        fresh = false;
        sim.reseed(streamSeed(seed, 'forecast'));
      }
    }
    if (live) {
      // Up to `now` what the feed told; from then on, those loads and what the site as it is moves after `now`.
      const fsim = new Simulation({ seed: opts.seed ?? spec.seed, dt: spec.dt, streams: spec.streams });
      const fsite = buildOperations(fsim, spec, liveOps!, { news: liveNews });
      const real = live.done(now);
      let base = 0;
      let reseeded = false;
      times.forEach((t, i) => {
        if (t > fsim.time) fsim.run(t - fsim.time);
        if (!reseeded && t >= now) {
          reseeded = true;
          base = moved(fsite, liveOps!);
          fsim.reseed(streamSeed(seed, 'forecast'));
        }
        done[i] = t <= now ? live.done(t) : real + moved(fsite, liveOps!) - base;
      });
    }
    const trucks = bookedTrucks(site, ops).flatMap((b) => (b.a.leaveBy === undefined ? [] : [{ by: b.a.leaveBy, n: due(b, site) }]));
    const booked = times.map((t) => trucks.reduce((n, x) => n + (x.by <= t + 1e-9 ? x.n : 0), 0));
    runs.push({ done, booked, level: times.find((t, i) => t >= now && done[i]! >= booked[i]!) ?? Infinity });
    yield { done: k + 1, total: seeds.length };
  }

  const quantile = (list: number[], p: number) => [...list].sort((a, b) => a - b)[Math.ceil(p * list.length) - 1]!;
  const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;
  const points = times.map((t, i): PlanPoint => {
    const done = runs.map((r) => r.done[i]!);
    return {
      t,
      booked: mean(runs.map((r) => r.booked[i]!)),
      ...(t <= now && { done: done[0]! }),
      ...(t >= now && { forecast: { low: quantile(done, 0.1), middle: quantile(done, 0.5), high: quantile(done, 0.9) } }),
    };
  });
  const here = points[times.indexOf(now)]!;
  const level: PlanAgainstActual['level'] = {};
  for (const [k, p] of [['early', 0.1], ['middle', 0.5], ['latest', 0.9]] as const) {
    const t = quantile(runs.map((r) => r.level), p);
    if (t < Infinity) level[k] = t;
  }
  const worst = points.reduce((w, p) => (p.forecast && p.booked - p.forecast.middle > w.behind + 1e-9 ? { t: p.t, behind: p.booked - p.forecast.middle } : w), { t: now, behind: -Infinity });
  return { now, until, runs: runs.length, points, behind: here.booked - here.done!, level, worst, never: chance(runs.filter((r) => r.level === Infinity).length, runs.length) };
}
