import { assertKnownKeys } from '../core/keys.js';
import { checkSeed, checkSeeds } from '../scenario/options.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { SCENARIO_LIMITS } from '../scenario/limits.js';
import { Simulation } from '../core/simulation.js';
import { type TruckArrival, truckNews } from './arrivals.js';
import { buildOperations } from './build.js';
import { orderKey } from './order-key.js';
import { type OrderProgress, type OrderStage, orderProgress, stageOf } from './order-progress.js';
import { type PlanAgainstActual, planAgainstActual } from './plan-actual.js';
import type { ShipRecord } from './ship-plan.js';
import { type DoorState, doorStates } from './site-state.js';
import { type TruckForecast, forecastTrucks } from './truck-forecast.js';
import { assertOperations } from './validate.js';
import { type WorkTeam, workByHour } from './work-by-hour.js';

export interface HandoverOptions {
  /** The moment of the handover, seconds of simulated time. */
  now: number;
  /** How far ahead the page looks, in seconds. Default 4 hours. */
  ahead?: number;
  /**
   * What has really come by `now`, in place of the model's luck up to then: a
   * booked truck that isn't in the list hasn't come yet. `importArrivals` reads
   * them from CSV. Default: the trucks that came in the run with `seed`.
   */
  arrivals?: readonly TruckArrival[];
  /** Seed of the run up to `now`. Default: the scenario's. */
  seed?: number;
  /** One run from `now` on for each. Default 1 to 10. */
  seeds?: readonly number[];
}

/**
 * Something for the next shift to see to, most pressing first:
 * - `blocked`: a truck can't be unloaded, as the way out is full.
 * - `down`: a door that has failed.
 * - `late`: a truck is past its `leaveBy`, or can't be ready by then.
 * - `at risk`: a truck with a chance of `chance` or more to leave late.
 * - `orders`: orders that are past their promised time and still here.
 * - `short`: hours in which a crew or fleet has more work than it can do, on most days.
 */
const TASK_ORDER: Record<HandoverTask['kind'], number> = { blocked: 0, down: 1, late: 2, orders: 3, 'at risk': 4, short: 5 };

export interface HandoverTask {
  kind: 'blocked' | 'down' | 'late' | 'at risk' | 'orders' | 'short';
  /** The door, truck, shipping plan, crew or fleet. */
  what: string;
  door?: string;
  /** When it matters: the truck's `leaveBy`, or the hours that are short. */
  from?: number;
  to?: number;
  /** Of `at risk`. */
  chance?: number;
  /** Of `orders`: how many. Of `short`: people or vehicles missing, on average. */
  count?: number;
}

export interface LateOrder {
  id: string;
  service: string;
  shipBy: number;
  stage: OrderStage;
  /** The truck it goes on now, if any can take it. */
  truck?: string;
}

/** Something not in use in the hours ahead. */
export interface HandoverOut {
  what: string;
  from: number;
  /** Missing: to the end. */
  to?: number;
  reason?: string;
}

export interface Handover {
  name?: string;
  now: number;
  /** The end of the hours ahead. */
  until: number;
  /** Loads booked and done. Missing if no truck has a `leaveBy`. */
  plan?: Pick<PlanAgainstActual, 'behind' | 'level' | 'worst'> & { done: number; booked: number };
  tasks: HandoverTask[];
  doors: DoorState[];
  /** Trucks that are here, or booked or to leave in the hours ahead. */
  trucks: TruckForecast[];
  orders: OrderProgress[];
  /** Orders past their promised time and still here, longest first. */
  lateOrders: LateOrder[];
  /** What each crew and fleet has to do and can do in the hours ahead. */
  teams: WorkTeam[];
  out: HandoverOut[];
}

/** A chance of leaving late from which a truck is listed. */
const RISK = 0.2;
/** Seconds a truck has to be held up for to be listed. */
const STUCK = 120;

/** Still here after its promised time. */
const isLate = (r: ShipRecord, now: number) => r.left === undefined && now > r.shipBy + 1e-9;

/**
 * Where a site stands at the end of a shift, what the next one should see to
 * first, and what is coming: everything for the page that `handoverPage` makes.
 *
 * What has happened is from one run up to `now`; what is to come is a forecast
 * over several runs from there. The work of the crews and fleets is that of a
 * usual day, not of this one.
 */
export function handover(scenario: unknown, operations: unknown, opts: HandoverOptions): Handover {
  const who = 'handover';
  assertKnownKeys(opts, ['now', 'arrivals', 'ahead', 'seed', 'seeds'], who);
  const ops = assertOperations(operations, scenario);
  const spec = scenario as ScenarioSpec;
  const { now } = opts;
  if (!(typeof now === 'number' && Number.isFinite(now) && now >= 0)) throw new Error(`${who}: now is required: the moment of the handover, in seconds (got ${String(now)})`);
  const ahead = opts.ahead ?? 4 * 3600;
  if (!(typeof ahead === 'number' && ahead >= 900 && ahead <= 86_400)) throw new Error(`${who}: ahead must be from 900 to 86400 seconds, not ${String(ahead)}`);
  if (opts.seed !== undefined) checkSeed(opts.seed, who);
  const seeds = opts.seeds ?? Array.from({ length: 10 }, (_, i) => i + 1);
  checkSeeds(seeds, who);
  const until = now + ahead;
  // Refused before the run up to `now`, which would otherwise take minutes first.
  if (until > SCENARIO_LIMITS.maxDuration) throw new Error(`${who}: now + ahead is ${until} s, more than the maximum of ${SCENARIO_LIMITS.maxDuration} s (30 days); now and ahead are in seconds`);

  const sim = new Simulation({ seed: opts.seed ?? spec.seed, dt: spec.dt, streams: spec.streams });
  const built = buildOperations(sim, spec, ops, { news: truckNews(ops, opts.arrivals, now, who) });
  sim.run(Math.max(0, now - STUCK));
  // Full for a moment isn't worth a line.
  const full = new Set(doorStates(built).flatMap((d) => (d.status === 'blocked' ? [d.truck] : [])));
  if (now > sim.time) sim.run(now - sim.time);
  const doors = doorStates(built);
  const booked = [...Object.values(ops.docks ?? {}), ...(ops.yards ?? [])].flatMap((x) => x.appointments ?? []);
  // An hour on, for the trucks that leave late.
  const look = { now, arrivals: opts.arrivals, seed: opts.seed, seeds, until: Math.min(until, Math.max(now, ...booked.map((a) => a.leaveBy ?? a.at))) + 3600 };
  const all = booked.length ? forecastTrucks(spec, ops, look).trucks : [];
  const p = booked.some((a) => a.leaveBy !== undefined) ? planAgainstActual(spec, ops, look) : undefined;
  const here = p?.points.find((x) => x.t === now);

  const lateOrders = built.shipping
    .flatMap((s) => s.records)
    .filter((r) => isLate(r, now))
    .sort((a, b) => a.shipBy - b.shipBy)
    .map((r): LateOrder => ({ id: orderKey(r.order), service: r.service, shipBy: r.shipBy, stage: stageOf(r), ...(r.truck !== undefined && { truck: r.truck }) }));

  const end = until;
  const teams = spec.nodes.some((n) => n.type === 'crew' || n.type === 'fleet')
    ? workByHour(spec, ops, { seeds: seeds.slice(0, 8), duration: end }).teams.map((t) => ({ ...t, hours: t.hours.filter((h) => h.to > now && h.from < until) }))
    : [];

  const out: HandoverOut[] = [];
  const add = (what: string, a: { from: number; to?: number; reason?: string }) => {
    if (a.from < until && (a.to ?? Infinity) > now) out.push({ what, from: a.from, ...(a.to !== undefined && { to: a.to }), ...(a.reason !== undefined && { reason: a.reason }) });
  };
  for (const [id, c] of Object.entries(ops.crews ?? {})) for (const a of c.away ?? []) add(`${id}/person/${a.person}`, a);
  for (const [id, f] of Object.entries(ops.fleets ?? {})) for (const a of f.away ?? []) add(`${id}/vehicle/${a.vehicle}`, a);
  for (const [id, d] of Object.entries(ops.docks ?? {})) for (const c of d.closures ?? []) add(id, c);
  out.sort((a, b) => a.from - b.from);

  const tasks: HandoverTask[] = [];
  for (const d of doors) {
    if (d.status === 'blocked' && full.has(d.truck)) tasks.push({ kind: 'blocked', what: d.truck!, door: d.id });
    if (d.status === 'down') tasks.push({ kind: 'down', what: d.id });
  }
  const behind = new Set<string>();
  for (const d of doors)
    if (d.late && d.truck !== undefined && d.status !== 'leaving') {
      behind.add(d.truck);
      tasks.push({ kind: 'late', what: d.truck, door: d.id, to: d.leaveBy });
    }
  for (const s of built.shipping) {
    const count = s.records.filter((r) => isLate(r, now)).length;
    if (count) tasks.push({ kind: 'orders', what: s.id, count });
  }
  for (const t of all)
    if (t.now !== 'left' && t.late && t.late.share >= RISK && !behind.has(t.id) && t.leaveBy! <= until) tasks.push({ kind: t.leaveBy! < now ? 'late' : 'at risk', what: t.id, ...(t.door !== undefined && { door: t.door }), to: t.leaveBy, ...(t.leaveBy! >= now && { chance: t.late.share }) });
  for (const t of teams) {
    // Hours in a row are one line.
    let open: HandoverTask | undefined;
    for (const h of t.hours) {
      if (h.short.share <= 0.5) {
        open = undefined;
        continue;
      }
      const missing = Math.max(1, Math.ceil(((h.needed - h.possible) * 3600) / (h.to - h.from) - 1e-9));
      if (open) {
        open.to = h.to;
        open.count = Math.max(open.count!, missing);
      } else tasks.push((open = { kind: 'short', what: t.id, from: Math.max(now, h.from), to: h.to, count: missing }));
    }
  }

  // In the order the docs give (most pressing first), whatever order they were found in: a failed door
  // was listed before a blocked truck at the next door, and a yard truck past its leaveBy after the orders.
  tasks.sort((a, b) => TASK_ORDER[a.kind] - TASK_ORDER[b.kind]);

  return {
    ...(spec.name !== undefined && { name: spec.name }),
    now,
    until,
    ...(p && { plan: { behind: p.behind, level: p.level, worst: p.worst, done: here!.done!, booked: here!.booked } }),
    tasks,
    doors,
    trucks: all.filter((t) => (t.now === 'waiting' || t.now === 'at the door' ? true : t.now === 'due' && Math.min(t.booked, t.leaveBy ?? Infinity) < until)),
    orders: orderProgress(built),
    lateOrders,
    teams,
    out,
  };
}
