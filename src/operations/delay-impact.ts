import { drain, runSteps, type StepOptions, type Steps } from '../core/steps.js';
import { assertKnownKeys } from '../core/keys.js';
import { type Activity, Simulation } from '../core/simulation.js';
import { Timeline } from '../core/timeline.js';
import { checkDuration, checkLevel, checkSeed, checkSeeds } from '../scenario/options.js';
import { type PairedDifference, type Summary, pairResults, summaryOf } from '../scenario/replicate.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { type Booked, bookedTrucks, isLate } from './booked.js';
import { type BuiltOperations, type OperationsBuildOptions, buildOperations } from './build.js';
import { type Chance, chance } from './chance.js';
import { orderKey } from './order-key.js';
import type { OperationsSpec } from './spec.js';
import { type TruckVisit, suits } from './truck.js';
import { type Change, applyChanges, figures } from './try-changes.js';
import { AHEAD, EARLIER, Look, MORE, Watch, handlingTimes } from './why-late.js';
import { clock, describeChange, minutes } from './change-text.js';

/** Which truck is late, and by how much. Times are seconds of simulated time. */
export interface DelayOptions {
  /** The booked truck, by its id. */
  truck: string;
  /** Seconds it comes after it would have. Give this or `arrives`. */
  delay?: number;
  /** When it comes, for sure. Give this or `delay`. */
  arrives?: number;
}

export interface DelayImpactOptions extends DelayOptions {
  /** One pair of runs for each, as it is and with the delay. Default 1 to 10. */
  seeds?: readonly number[];
  /** Seconds to run. Default: the scenario's duration, else 3600. */
  duration?: number;
  /** Confidence level of the intervals: 0.9, 0.95 (default) or 0.99. */
  level?: number;
  /** False: don't look for a fix. Default true. */
  fixes?: boolean;
}

/** The figure as it is, with the delay, and the difference with its interval. Seconds. */
export interface BeforeAfter {
  before: Summary;
  after: Summary;
  diff: Summary;
}

/** The truck that is late. */
export interface DelayedTruck {
  truck: string;
  /** The dock or yard it is booked at. */
  at: string;
  booked: number;
  leaveBy?: number;
  /** Runs in which it came both as it is and with the change (a truck that would not have come still doesn't). */
  came: number;
  /** Runs it came in by the end of the run, as it is and with the change. */
  comes?: { before: number; after: number };
  /** Runs it didn't come at all (a no-show), as it is and with the change. The rest of the runs it hadn't come by the end. */
  noShows?: { before: number; after: number };
  /** Runs it was coming both ways, not a no-show either way: those that `late` is of. */
  due?: number;
  arrived: BeforeAfter;
  /** When it pulled away; the end of the run if it hadn't. */
  left: BeforeAfter;
  /** How often it leaves after its `leaveBy`, of the runs it was coming both ways (`due`). One that hasn't come or left by the end of the run, after its `leaveBy`, is late. */
  late: { before: Chance; after: Chance };
  /** Runs it was at each door. */
  doors: { before: Record<string, number>; after: Record<string, number> };
}

/** One dock door. */
export interface DoorImpact {
  door: string;
  /** Seconds a truck stood at it, backing up and pulling away included. */
  busy: PairedDifference;
  /** Runs the late truck was at this door. */
  delayed: { before: number; after: number };
}

/** A truck that waited for a door a minute or more, in some run. */
export interface DoorWait {
  truck: string;
  /** The dock or yard it is booked at: another dock may have a truck of the same id. */
  at?: string;
  /** The door it went to most often with the delay. */
  door?: string;
  /** Runs it waited a minute or more, and its mean wait in seconds over the runs it came. */
  before: { runs: number; mean: number };
  after: { runs: number; mean: number };
  /** Runs in which it waited only with the delay. */
  new: number;
}

/** How long work waited for a crew or fleet. */
export interface TeamImpact {
  team: string;
  kind: 'crew' | 'fleet';
  /** Mean seconds a task waited for a person or vehicle. */
  wait: PairedDifference;
}

/** An order of a shipping plan that ships late, or on another truck, more often with the delay. */
export interface OrderSlip {
  order: string;
  lines: number;
  /** The truck it was first planned on, and when that has to leave. */
  promised: string;
  shipBy: number;
  /** Runs it left after `shipBy` (or not by the end). */
  late: { before: number; after: number };
  /** Runs it was not on the truck it was promised. */
  missed: { before: number; after: number };
  /** The truck it is on with the delay, most often; missing when no truck is left for it. */
  truck?: string;
}

/** What happened to the orders of the shipping plans. */
export interface OrdersImpact {
  /** Orders that slip, most first. */
  slipped: OrderSlip[];
  /** Orders, and their lines, that leave after their `shipBy` a run. */
  late: PairedDifference;
  lines: PairedDifference;
  /** Orders a run that are not on the truck they were promised. */
  missed: PairedDifference;
}

/** A later truck's departure. */
export interface DepartureImpact {
  truck: string;
  at: string;
  booked: number;
  leaveBy?: number;
  /** Runs in which it came. */
  runs: number;
  /** When it pulled away, over the runs it came; the end of the run if it hadn't. */
  left: BeforeAfter;
  late: { before: Chance; after: Chance };
  /** Runs in which it was in time and is late with the delay. */
  pushed: number;
}

/** One link of the knock-on chain: `truck` left later because `by` stood at its door. */
export interface KnockOn {
  truck: string;
  by: string;
  door: string;
  /** Runs this happened in. */
  runs: number;
  /** Mean seconds it left later in those runs. */
  later: number;
}

/** A change tried, to bring the rest of the schedule back. */
export interface DelayFix {
  change: Change;
  kind: 'earlier' | 'later' | 'door' | 'more';
  /** The other trucks that leave late, a run: as it is, with the delay, and with the delay and this change. */
  othersLate: { before: number; delayed: number; after: number };
  /** How often the late truck itself leaves late with the change. */
  late: Chance;
  /** True when no more of the other trucks are late than without the delay. */
  back: boolean;
}

export interface DelayImpact {
  truck: string;
  /** The change that makes it late, for `applyChanges` and `tryChanges`. */
  change: Change;
  seeds: number[];
  duration: number;
  /** A few lines in plain words, most important first. */
  summary: string[];
  /**
   * Each line of `summary` as a stable code and the values it names, in the same order, for a page that says them in
   * its own words (docs/operations.md lists the codes). Times are seconds; shares are runs out of `runs`.
   */
  summaryCodes?: { code: string; params: Record<string, string | number> }[];
  delayed: DelayedTruck;
  doors: DoorImpact[];
  /** Trucks that waited for a door, longest wait with the delay first. */
  waited: DoorWait[];
  teams: TeamImpact[];
  /** Missing without a shipping plan. */
  orders?: OrdersImpact;
  /** Every other booked truck booked from the late one's time on, or whose departure moved, by booked time. */
  departures: DepartureImpact[];
  /** Trucks the delay makes late: late more often, and in some run only because of it; most often first. */
  pushed: string[];
  /** Which truck delayed which, from the late truck on. */
  chain: KnockOn[];
  /** Every figure, as `tryChanges` gives them, with door and order figures added. */
  figures: PairedDifference[];
  /** The best change that brings the rest of the schedule back, if one was found. */
  fix?: DelayFix;
  /** The smallest of each kind that helped on the run it was tried on, checked on every seed, best first. */
  fixes: DelayFix[];
  /** Changes tried. */
  tried: Change[];
}

/** A truck that waited less than this for a door didn't wait. */
const WAITED = 60;
/** Departures that move by less than this haven't moved. */
const MOVED = 1;
/** Pushed trucks whose bookings are tried. */
const TRY_TRUCKS = 3;

const DOORS = 'Door ';
const TEAM = /^Wait for a (person|vehicle) of (.+) \(s\)$/;

type Files = { scenario: ScenarioSpec; operations: OperationsSpec };

interface TruckRun {
  b: Booked;
  came: boolean;
  /** Didn't come at all. */
  noShow: boolean;
  /** Left after its `leaveBy`, or hadn't come or left by the end of the run, after its `leaveBy`; not a no-show. */
  overdue: boolean;
  arrived?: number;
  left: number;
  late: boolean;
  door?: string;
  visit?: TruckVisit;
}

interface Run {
  seed: number;
  end: number;
  kpis: { name: string; value: number }[];
  trucks: Map<string, TruckRun>;
  /** Every booked truck that came, by where it is booked and its id, with its wait for a door, seconds, and door. */
  waits: Map<string, { id: string; at: string; wait: number; door?: string }>;
  orders: Map<string, { lines: number; promised: string; shipBy: number; truck?: string; late: boolean; missed: boolean }>;
  look: Look;
  built: BuiltOperations;
}

const keyOf = (b: { at: string; id: string }) => `${b.at}\u0000${b.id}`;

/** The truck change, checked. */
function delayChange(o: DelayOptions, who: string): Change {
  if (typeof o.truck !== 'string' || !o.truck) throw new TypeError(`${who}: truck must be the id of a booked truck`);
  if ((o.delay === undefined) === (o.arrives === undefined)) throw new Error(`${who}: give delay (seconds later than it would have come) or arrives (when it comes), one of them`);
  const time = (k: 'delay' | 'arrives') => {
    const v = o[k];
    if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v) && v >= 0)) throw new RangeError(`${who}: ${k} must be a number of seconds, 0 or more (got ${String(v)})`);
  };
  time('delay');
  time('arrives');
  return o.delay !== undefined ? { truck: o.truck, delay: o.delay } : { truck: o.truck, arrives: o.arrives! };
}

function runOnce(x: Files, seed: number, duration: number): Run {
  const sim = new Simulation({ seed, dt: x.scenario.dt, streams: 'separate' });
  const built = buildOperations(sim, x.scenario, x.operations);
  const begun: Activity[] = [];
  sim.on('activity', (a) => void begun.push(a));
  const handling = handlingTimes(x.scenario);
  const watch = new Watch(sim, built.doors, handling);
  sim.run(duration);
  const end = sim.time;
  const maneuver = new Map(x.scenario.nodes.flatMap((n) => (n.type === 'dock' ? [[n.id, n.maneuverTime ?? 60] as const] : [])));
  const kpis = figures(sim, built, x.operations, begun);
  for (const d of built.doors) {
    const busy = d.visits.reduce((n, v) => (v.called === undefined ? n : n + Math.max(0, Math.min(end, v.left === undefined ? end : v.left + maneuver.get(d.id)!) - v.called)), 0);
    kpis.push({ name: `${DOORS}${d.id} busy (s)`, value: busy });
  }

  const doorOf = new Map<TruckVisit, string>();
  for (const d of built.doors) for (const v of d.visits) doorOf.set(v, d.id);
  // By where each truck is booked as well as its id: ids need only be unique at one dock or yard.
  const waits: Run['waits'] = new Map();
  const trucks = new Map<string, TruckRun>();
  for (const b of bookedTrucks(built, x.operations)) {
    const v = b.visit;
    if (v?.arrived !== undefined) waits.set(keyOf(b), { id: b.id, at: b.at, wait: (v.called ?? end) - v.arrived, ...(doorOf.has(v) && { door: doorOf.get(v)! }) });
    const came = !!v && !v.noShow && v.arrived !== undefined;
    trucks.set(keyOf(b), {
      b,
      came,
      noShow: !!v?.noShow,
      overdue: !v?.noShow && b.a.leaveBy !== undefined && b.a.leaveBy <= end && isLate(b),
      ...(v?.arrived !== undefined && { arrived: v.arrived }),
      left: v?.left ?? end,
      late: came && b.a.leaveBy !== undefined && b.a.leaveBy <= end && isLate(b),
      ...(v && doorOf.has(v) && { door: doorOf.get(v)! }),
      ...(v && { visit: v }),
    });
  }

  const orders: Run['orders'] = new Map();
  for (const p of built.shipping)
    for (const r of p.records) {
      const late = r.shipBy <= end && (r.left ?? Infinity) > r.shipBy + 1e-9;
      orders.set(`${p.id}\u0000${orderKey(r.order)}`, { lines: r.order.lines.length, promised: r.promised, shipBy: r.shipBy, ...(r.truck !== undefined && { truck: r.truck }), late, missed: r.truck !== r.promised });
    }
  if (built.shipping.length) {
    const list = [...orders.values()];
    kpis.push({ name: 'Orders late', value: list.filter((o) => o.late).length }, { name: 'Lines late', value: list.reduce((n, o) => n + (o.late ? o.lines : 0), 0) }, { name: 'Orders off their truck', value: list.filter((o) => o.missed).length });
  }
  const look = new Look(built, x.operations, watch, handling, maneuver, end, sim.dt);
  return { seed, end, kpis, trucks, waits, orders, look, built };
}

/** Trucks other than this one that leave late, in a run. */
const othersLate = (r: Run, skip: string) => [...r.trucks].filter(([k, t]) => k !== skip && t.late).length;
const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const most = (xs: readonly (string | undefined)[]) => {
  const n = new Map<string, number>();
  for (const x of xs) if (x !== undefined) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
};
const tally = (xs: readonly (string | undefined)[]) => {
  const n: Record<string, number> = {};
  for (const x of xs) if (x !== undefined) n[x] = (n[x] ?? 0) + 1;
  return n;
};

/**
 * "What if this truck is late?" Runs the site as it is and with one booked
 * truck coming later, in pairs with the same luck (as `tryChanges`): in a pair
 * the same other trucks are late by as much, the same orders come in and the
 * same equipment breaks down, so every difference is the delay's.
 *
 * It gives, for each door, how long trucks stood at it and which trucks
 * waited for it; how long work waited for each crew and fleet; the orders that
 * ship late or on another truck; every later truck's departure, which of them
 * the delay makes late, and which truck held up which. Last, the smallest
 * change of those `whyLate` tries (another booking of a truck it holds up,
 * another door, or more people or vehicles) that brings the rest of the
 * schedule back, if one does.
 */
export function delayImpact(scenario: unknown, operations: unknown, opts: DelayImpactOptions): DelayImpact {
  return drain(delayImpactSteps(scenario, operations, opts));
}

/** `delayImpact` one simulation run at a time, with progress and a way to stop (see `runSteps`); the same result. */
export function delayImpactAsync(scenario: unknown, operations: unknown, opts: DelayImpactOptions, steps: StepOptions = {}): Promise<DelayImpact> {
  return runSteps(delayImpactSteps(scenario, operations, opts), steps, 'delayImpact');
}

/** `delayImpact` as a generator that yields after each simulation run. While it looks for fixes, `total` changes as it learns how many runs are left. */
export function* delayImpactSteps(scenario: unknown, operations: unknown, opts: DelayImpactOptions): Steps<DelayImpact> {
  const who = 'delayImpact';
  if (!opts || typeof opts !== 'object') throw new TypeError(`${who}: give options, such as { truck: "north-4", delay: 1800 }`);
  assertKnownKeys(opts, ['truck', 'delay', 'arrives', 'seeds', 'duration', 'level', 'fixes'], who);
  const change = delayChange(opts, who);
  const seeds = [...(opts.seeds ?? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])];
  checkSeeds(seeds, who);
  if (seeds.length < 2) throw new Error(`${who}: give at least two seeds; one pair of runs says nothing about chance`);
  checkDuration(opts.duration, who);
  checkLevel(opts.level, who);
  if (opts.fixes !== undefined && typeof opts.fixes !== 'boolean') throw new TypeError(`${who}: fixes must be true or false`);
  const level = opts.level ?? 0.95;
  const base = applyChanges(scenario, operations, []);
  let late: Files;
  try {
    late = applyChanges(base.scenario, base.operations, [change]);
  } catch (e) {
    throw new Error(`${who}: ${(e as Error).message.replace(/^applyChanges: changes\[0\]: /, '')}`);
  }
  const duration = opts.duration ?? base.scenario.duration ?? 3600;
  let done = 0;
  let total = 2 * seeds.length;
  const before: Run[] = [];
  const after: Run[] = [];
  for (const [x, list] of [[base, before], [late, after]] as const)
    for (const s of seeds) {
      list.push(runOnce(x, s, duration));
      yield { done: ++done, total };
    }
  const first = before[0]!;
  const it = [...first.trucks.values()].filter((t) => t.b.id === opts.truck);
  if (it.length !== 1) throw new Error(`${who}: ${it.length ? `${it.length} booked trucks are` : 'no booked truck is'} called "${opts.truck}"`);
  const me = it[0]!.b;
  const myKey = keyOf(me);
  const pairs = seeds.map((_, i) => [before[i]!, after[i]!] as const);
  const all = pairResults(before, after, level);
  const pick = (name: string) => all.find((d) => d.kpi === name)!;
  const ba = (b: number[], a: number[]): BeforeAfter => ({ before: summaryOf(b, level), after: summaryOf(a, level), diff: summaryOf(a.map((x, i) => x - b[i]!), level) });

  // The late truck.
  const mine = pairs.map(([b, a]) => [b.trucks.get(myKey)!, a.trucks.get(myKey)!] as const);
  const came = mine.filter(([b, a]) => b.came && a.came);
  // Coming both ways, though maybe after the end of the run: whether it leaves late is known for these.
  const due = mine.filter(([b, a]) => !b.noShow && !a.noShow);
  const count = (f: (t: TruckRun) => boolean) => ({ before: mine.filter(([b]) => f(b)).length, after: mine.filter(([, a]) => f(a)).length });
  const delayed: DelayedTruck = {
    truck: me.id,
    at: me.at,
    booked: me.a.at,
    ...(me.a.leaveBy !== undefined && { leaveBy: me.a.leaveBy }),
    came: came.length,
    comes: count((t) => t.came),
    noShows: count((t) => t.noShow),
    due: due.length,
    arrived: ba(
      came.map(([b]) => b.arrived!),
      came.map(([, a]) => a.arrived!),
    ),
    left: ba(
      came.map(([b]) => b.left),
      came.map(([, a]) => a.left),
    ),
    late: { before: chance(due.filter(([b]) => b.overdue).length, due.length), after: chance(due.filter(([, a]) => a.overdue).length, due.length) },
    doors: { before: tally(mine.map(([b]) => b.door)), after: tally(mine.map(([, a]) => a.door)) },
  };

  const doors: DoorImpact[] = all
    .filter((d) => d.kpi.startsWith(DOORS))
    .map((d) => {
      const door = d.kpi.slice(DOORS.length, -' busy (s)'.length);
      return { door, busy: d, delayed: { before: delayed.doors.before[door] ?? 0, after: delayed.doors.after[door] ?? 0 } };
    });

  // Waits for a door.
  const ids = new Set(pairs.flatMap(([b, a]) => [...b.waits.keys(), ...a.waits.keys()]));
  const waited: DoorWait[] = [];
  for (const k of ids) {
    const w = pairs.map(([b, a]) => [b.waits.get(k), a.waits.get(k)] as const);
    const { id, at } = w.flatMap((x) => [x[0], x[1]]).find((x) => x !== undefined)!;
    const side = (k: 0 | 1) => {
      const got = w.map((x) => x[k]).filter((x) => x !== undefined);
      return { runs: got.filter((x) => x.wait >= WAITED).length, mean: mean(got.map((x) => x.wait)) };
    };
    const b = side(0);
    const a = side(1);
    if (!b.runs && !a.runs) continue;
    const door = most(w.map((x) => x[1]?.door));
    waited.push({ truck: id, at, ...(door !== undefined && { door }), before: b, after: a, new: w.filter(([x, y]) => (y?.wait ?? 0) >= WAITED && !((x?.wait ?? 0) >= WAITED)).length });
  }
  waited.sort((x, y) => y.after.mean - x.after.mean || (x.truck < y.truck ? -1 : 1));

  const teams: TeamImpact[] = all.flatMap((d) => {
    const m = TEAM.exec(d.kpi);
    return m ? [{ team: m[2]!, kind: m[1] === 'person' ? ('crew' as const) : ('fleet' as const), wait: d }] : [];
  });

  // Orders.
  let orders: OrdersImpact | undefined;
  if (all.some((d) => d.kpi === 'Orders late')) {
    const keys = new Set(pairs.flatMap(([b, a]) => [...b.orders.keys(), ...a.orders.keys()]));
    const slipped: OrderSlip[] = [];
    for (const k of keys) {
      const o = pairs.map(([b, a]) => [b.orders.get(k), a.orders.get(k)] as const);
      const count = (i: 0 | 1, f: 'late' | 'missed') => o.filter((x) => x[i]?.[f]).length;
      const lateBA = { before: count(0, 'late'), after: count(1, 'late') };
      const missed = { before: count(0, 'missed'), after: count(1, 'missed') };
      if (lateBA.after <= lateBA.before && missed.after <= missed.before) continue;
      const one = o.find((x) => x[1])![1]!;
      const truck = most(o.map((x) => x[1]?.truck));
      slipped.push({ order: k.slice(k.indexOf('\u0000') + 1), lines: one.lines, promised: one.promised, shipBy: one.shipBy, late: lateBA, missed, ...(truck !== undefined && { truck }) });
    }
    slipped.sort((x, y) => y.late.after - y.late.before - (x.late.after - x.late.before) || y.missed.after - y.missed.before - (x.missed.after - x.missed.before) || x.shipBy - y.shipBy || (x.order < y.order ? -1 : 1));
    orders = { slipped, late: pick('Orders late'), lines: pick('Lines late'), missed: pick('Orders off their truck') };
  }

  // The next loading schedule.
  const departures: DepartureImpact[] = [];
  for (const [k, t0] of first.trucks) {
    if (k === myKey) continue;
    const runs = pairs.map(([b, a]) => [b.trucks.get(k)!, a.trucks.get(k)!] as const).filter(([b, a]) => b.came && a.came);
    const moved = runs.some(([b, a]) => Math.abs(a.left - b.left) > MOVED);
    if (t0.b.a.at < me.a.at && !moved) continue;
    departures.push({
      truck: t0.b.id,
      at: t0.b.at,
      booked: t0.b.a.at,
      ...(t0.b.a.leaveBy !== undefined && { leaveBy: t0.b.a.leaveBy }),
      runs: runs.length,
      left: ba(
        runs.map(([b]) => b.left),
        runs.map(([, a]) => a.left),
      ),
      late: { before: chance(runs.filter(([b]) => b.late).length, runs.length), after: chance(runs.filter(([, a]) => a.late).length, runs.length) },
      pushed: runs.filter(([b, a]) => !b.late && a.late).length,
    });
  }
  departures.sort((x, y) => x.booked - y.booked || (x.truck < y.truck ? -1 : 1));
  const pushed = departures
    .filter((d) => d.pushed > 0 && d.late.after.share > d.late.before.share)
    .sort((x, y) => y.pushed - x.pushed || x.booked - y.booked)
    .map((d) => d.truck);

  // Which truck held up which: the one at its door when it waited, as whyLate finds it.
  const edges = new Map<string, { truck: string; by: string; door: (string | undefined)[]; later: number[] }>();
  for (const [b, a] of pairs) {
    for (const [k, ta] of a.trucks) {
      const tb = b.trucks.get(k)!;
      if (k === myKey || !ta.came || !ta.visit || ta.left - tb.left <= WAITED) continue;
      const by = a.look.before(ta.visit);
      if (!by) continue;
      const key = `${by.id}\u0000${ta.b.id}`;
      const e = edges.get(key) ?? { truck: ta.b.id, by: by.id, door: [], later: [] };
      e.door.push(ta.door);
      e.later.push(ta.left - tb.left);
      edges.set(key, e);
    }
  }
  const chain: KnockOn[] = [];
  const reached = new Set([me.id]);
  for (let fresh = [me.id]; fresh.length; ) {
    const next: string[] = [];
    const links = [...edges.values()].filter((e) => fresh.includes(e.by) && !reached.has(e.truck)).sort((x, y) => y.later.length - x.later.length || (x.truck < y.truck ? -1 : 1));
    for (const e of links) {
      chain.push({ truck: e.truck, by: e.by, door: most(e.door) ?? '', runs: e.later.length, later: mean(e.later) });
      if (!reached.has(e.truck)) next.push(e.truck);
      reached.add(e.truck);
    }
    fresh = next;
  }

  const result: DelayImpact = { truck: me.id, change, seeds, duration, summary: [], delayed, doors, waited, teams, ...(orders && { orders }), departures, pushed, chain, figures: all, fixes: [], tried: [] };

  // A fix: the smallest change of each kind that brings the others back on the run the delay hurts most.
  const lateBefore = mean(before.map((r) => othersLate(r, myKey)));
  const lateAfter = mean(after.map((r) => othersLate(r, myKey)));
  if (opts.fixes !== false && lateAfter > lateBefore + 1e-9) {
    const worst = pairs.reduce((w, p) => (othersLate(p[1], myKey) - othersLate(p[0], myKey) > othersLate(w[1], myKey) - othersLate(w[0], myKey) ? p : w), pairs[0]!);
    const target = othersLate(worst[0], myKey);
    const delayedThere = othersLate(worst[1], myKey);
    /** Other trucks late on that run with this change; undefined if it can't be made. */
    const lateWith = (c: Change): number | undefined => {
      let x: Files;
      try {
        x = applyChanges(late.scenario, late.operations, [c]);
      } catch {
        return undefined;
      }
      let r: Run;
      try {
        r = runOnce(x, worst[0].seed, duration);
      } catch {
        // Such as a fleet with no room for one more vehicle.
        return undefined;
      }
      result.tried.push(c);
      return othersLate(r, myKey);
    };
    const found: { change: Change; kind: DelayFix['kind'] }[] = [];
    // The changes to try, in order, each kind's smallest first.
    const tries: [DelayFix['kind'], Change[]][] = [];
    const byId = new Map([...first.trucks.values()].map((t) => [t.b.id, t.b]));
    const held = [...new Set([...chain.map((c) => c.truck), ...pushed])].slice(0, TRY_TRUCKS).flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
    for (const b of held) tries.push(['earlier', EARLIER.filter((s) => s <= b.a.at).map((s) => ({ truck: b.id, at: b.a.at - s }))]);
    // Another door, for the late truck or one it holds up, at a yard.
    for (const b of [me, ...held]) {
      const yard = first.built.yards.find((y) => y.id === b.at);
      if (!yard) continue;
      // Any door of the yard that can take it, whatever its booking says now.
      const booking = { ...b.a, doors: undefined, load: b.a.load && { ...b.a.load, dest: undefined, color: undefined } };
      const used = most(after.map((r) => r.trucks.get(keyOf(b))?.door));
      tries.push(['door', yard.doors.filter((d) => d.id !== used && suits(d, booking as never)).map((d) => ({ truck: b.id, doors: [d.id] }))]);
    }
    for (const b of held) if (b.a.leaveBy !== undefined) tries.push(['later', EARLIER.map((s) => ({ truck: b.id, at: b.a.at + s, leaveBy: b.a.leaveBy! + s }))]);
    const from = Math.max(0, me.a.at - AHEAD);
    const to = Math.max(me.a.leaveBy ?? 0, ...held.map((b) => b.a.leaveBy ?? 0));
    for (const n of base.scenario.nodes) if (n.type === 'crew' || n.type === 'fleet') tries.push(['more', MORE.map((count) => ({ add: n.id, count, from, ...(to > from && { to }) }))]);
    total += tries.reduce((k, [, list]) => k + list.length, 0);
    // Of each list, the smallest that brings that run back; else the smallest that helps there at all.
    for (const [kind, list] of tries) {
      let some: Change | undefined;
      let back: Change | undefined;
      for (let i = 0; i < list.length && !back; i++) {
        const c = list[i]!;
        const n = lateWith(c);
        if (n !== undefined && n <= target) {
          back = c;
          total -= list.length - i - 1;
        } else if (n !== undefined && n < delayedThere) some ??= c;
        yield { done: ++done, total };
      }
      if (back ?? some) found.push({ change: (back ?? some)!, kind });
    }

    const rank = { earlier: 0, door: 1, later: 2, more: 3 };
    total += found.length * seeds.length;
    const checked: DelayFix[] = [];
    for (const { change: c, kind } of found) {
      const x = applyChanges(late.scenario, late.operations, [c]);
      const runs: Run[] = [];
      for (const s of seeds) {
        runs.push(runOnce(x, s, duration));
        yield { done: ++done, total };
      }
      const mineFixed = runs.map((r) => r.trucks.get(myKey)!).filter((t) => t.came);
      const now = mean(runs.map((r) => othersLate(r, myKey)));
      checked.push({ change: c, kind, othersLate: { before: lateBefore, delayed: lateAfter, after: now }, late: chance(mineFixed.filter((t) => t.late).length, mineFixed.length), back: now <= lateBefore + 1e-9 });
    }
    result.fixes = checked
      .sort((a, b) => a.othersLate.after - b.othersLate.after || rank[a.kind] - rank[b.kind]);
    const fix = result.fixes.find((f) => f.back);
    if (fix) result.fix = fix;
  }
  const codes: DelayImpact['summaryCodes'] = [];
  result.summary = summarize(result, lateBefore, lateAfter, opts.fixes !== false, (code, params) => codes.push({ code, params }));
  result.summaryCodes = codes;
  return result;
}

const runsOf = (k: number, n: number) => `${k} of ${n} runs`;
const share = (c: Chance, n: number) => Math.round(c.share * n);

function summarize(r: DelayImpact, lateBefore: number, lateAfter: number, looked: boolean, code: (code: string, params: Record<string, string | number>) => void): string[] {
  const out: string[] = [];
  const add = (text: string, c: string, params: Record<string, string | number>) => (out.push(text), code(c, params));
  const d = r.delayed;
  const n = r.seeds.length;
  const how = 'delay' in r.change && r.change.delay !== undefined ? `comes ${minutes(r.change.delay)} later than it would have` : `comes at ${clock((r.change as { arrives: number }).arrives)}`;
  const delay = 'delay' in r.change ? r.change.delay : undefined;
  add(`${d.truck} ${how}; it stays booked for ${clock(d.booked)}${d.leaveBy === undefined ? '' : `, to leave by ${clock(d.leaveBy)}`}.`, delay !== undefined ? 'delayed' : 'arrives', { truck: d.truck, ...(delay !== undefined ? { delay } : { arrives: (r.change as { arrives: number }).arrives }), booked: d.booked, ...(d.leaveBy !== undefined && { leaveBy: d.leaveBy }) });
  const comes = d.comes ?? { before: d.came, after: d.came };
  const noShows = d.noShows ?? { before: n - d.came, after: n - d.came };
  const due = d.due ?? d.came;
  if (noShows.before === noShows.after) {
    if (noShows.after) add(`It doesn't come at all in ${runsOf(noShows.after, n)}, as it is either.`, 'no-show-same', { after: noShows.after, runs: n });
  } else if (!noShows.after) add(`It comes in every run, though as it is it doesn't come at all in ${runsOf(noShows.before, n)}.`, 'no-show-gone', { before: noShows.before, runs: n });
  else add(`It doesn't come at all in ${runsOf(noShows.after, n)}, against ${noShows.before} as it is.`, 'no-show', { after: noShows.after, before: noShows.before, runs: n });
  const notYet = { before: n - comes.before - noShows.before, after: n - comes.after - noShows.after };
  if (notYet.after || notYet.before) add(`It hasn't come by the end of the run, at ${clock(r.duration)}, in ${runsOf(notYet.after, n)}, against ${notYet.before} as it is.`, 'not-come', { end: r.duration, after: notYet.after, before: notYet.before, runs: n });
  if (d.leaveBy !== undefined && due) add(`It leaves after its time in ${runsOf(share(d.late.after, due), due)}, against ${share(d.late.before, due)} as it is.`, 'leaves-late', { after: share(d.late.after, due), before: share(d.late.before, due), runs: due });
  const fresh = r.waited.filter((w) => w.new > 0 && !(w.truck === d.truck && w.at === d.at));
  if (fresh.length) add(`${fresh.length === 1 ? '1 more truck waits' : `${fresh.length} more trucks wait`} for a door: ${fresh.slice(0, 5).map((w) => `${w.truck} (in ${w.new} of ${n} runs)`).join(', ')}${fresh.length > 5 ? ', …' : ''}.`, 'more-wait', { trucks: fresh.map((w) => w.truck).join(', '), count: fresh.length });
  const busier = r.doors.filter((x) => x.busy.significant && x.busy.diff.mean > 0).sort((a, b) => b.busy.diff.mean - a.busy.diff.mean)[0];
  if (busier) add(`${busier.door} has a truck at it ${minutes(busier.busy.diff.mean)} longer.`, 'door-busier', { door: busier.door, seconds: busier.busy.diff.mean });
  for (const t of r.teams) if (t.wait.significant && t.wait.diff.mean > 0) add(`Work waits ${Math.round(t.wait.diff.mean)} s longer for ${t.team}.`, 'team-waits', { team: t.team, seconds: Math.round(t.wait.diff.mean) });
  if (r.orders && r.orders.slipped.length) {
    const lines = r.orders.lines.diff.mean;
    add(`${r.orders.slipped.length === 1 ? '1 order ships' : `${r.orders.slipped.length} orders ship`} late or on another truck more often; ${r.orders.late.diff.mean >= 0 ? '+' : ''}${fmt(r.orders.late.diff.mean)} orders (${lines >= 0 ? '+' : ''}${fmt(lines)} lines) late a run.`, 'orders-slip', { count: r.orders.slipped.length, orders: Number(fmt(r.orders.late.diff.mean)), lines: Number(fmt(lines)) });
  }
  if (r.pushed.length) {
    const by = new Map(r.departures.map((x) => [x.truck, x]));
    add(`The delay makes ${r.pushed.length === 1 ? 'another truck' : `${r.pushed.length} other trucks`} leave late: ${r.pushed.slice(0, 5).map((id) => `${id} (${share(by.get(id)!.late.before, by.get(id)!.runs)} → ${share(by.get(id)!.late.after, by.get(id)!.runs)} of ${by.get(id)!.runs} runs)`).join(', ')}${r.pushed.length > 5 ? ', …' : ''}.`, 'pushed', { trucks: r.pushed.join(', '), count: r.pushed.length });
    const first = r.chain[0];
    if (first) add(`${first.truck} waits for ${first.by} at ${first.door} (in ${first.runs} of ${n} runs)${r.chain.length > 1 ? `, and that goes on to ${r.chain.slice(1, 4).map((c) => c.truck).join(', ')}` : ''}.`, 'chain', { truck: first.truck, by: first.by, door: first.door, in: first.runs, runs: n, then: r.chain.slice(1, 4).map((c) => c.truck).join(', ') });
  } else if (lateAfter <= lateBefore + 1e-9) add('The rest of the schedule absorbs it: no other truck leaves late more often.', 'absorbed', {});
  if (lateAfter > lateBefore + 1e-9 && looked) {
    if (r.fix) add(`Smallest fix tried: ${describeChange(r.fix.change)}. Other trucks late a run: ${fmt(r.fix.othersLate.before)} as it is, ${fmt(r.fix.othersLate.delayed)} with the delay, ${fmt(r.fix.othersLate.after)} with this.`, 'fix', { fix: r.fix.kind, change: describeChange(r.fix.change), before: Number(fmt(r.fix.othersLate.before)), delayed: Number(fmt(r.fix.othersLate.delayed)), after: Number(fmt(r.fix.othersLate.after)) });
    else add(`None of the ${r.tried.length} changes tried brings the rest of the schedule back.`, 'no-fix', { tried: r.tried.length });
  }
  return out;
}

const fmt = (x: number) => String(Math.round(x * 10) / 10);

export interface DelayTimelinesOptions extends DelayOptions, Pick<OperationsBuildOptions, 'activities' | 'floor'> {
  /** The run to show, as one of `delayImpact`'s seeds. Default: the scenario's seed, else 1. */
  seed?: number;
}

/**
 * Two seekable runs of one day, as it is and with the truck late, with the
 * same luck as a pair of `delayImpact`'s runs: for two 3D views side by side
 * (`linkViews` in `openflow3d/operations/three` keeps them at the same time).
 */
export function delayTimelines(scenario: unknown, operations: unknown, opts: DelayTimelinesOptions): { before: Timeline<BuiltOperations>; after: Timeline<BuiltOperations>; seed: number } {
  const who = 'delayTimelines';
  if (!opts || typeof opts !== 'object') throw new TypeError(`${who}: give options, such as { truck: "north-4", delay: 1800 }`);
  assertKnownKeys(opts, ['truck', 'delay', 'arrives', 'seed', 'activities', 'floor'], who);
  const change = delayChange(opts, who);
  if (opts.seed !== undefined) checkSeed(opts.seed, who);
  const base = applyChanges(scenario, operations, []);
  let late: Files;
  try {
    late = applyChanges(base.scenario, base.operations, [change]);
  } catch (e) {
    throw new Error(`${who}: ${(e as Error).message.replace(/^applyChanges: changes\[0\]: /, '')}`);
  }
  const seed = opts.seed ?? base.scenario.seed ?? 1;
  const { activities, floor } = opts;
  const timeline = (x: Files) => new Timeline((sim) => buildOperations(sim, x.scenario, x.operations, { activities, floor }), { seed, dt: x.scenario.dt, streams: 'separate' });
  return { before: timeline(base), after: timeline(late), seed };
}

