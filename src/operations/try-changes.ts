import { drain, runSteps, type StepOptions, type Steps } from '../core/steps.js';
import { Crew } from '../core/equipment/crew.js';
import { Fleet, type FleetPickup } from '../core/equipment/fleet.js';
import { assertKnownKeys } from '../core/keys.js';
import { type Activity, Simulation } from '../core/simulation.js';
import { ScenarioError } from '../scenario/error.js';
import { checkDuration, checkLevel, checkSeeds } from '../scenario/options.js';
import { type PairedDifference, pairResults } from '../scenario/replicate.js';
import type { FailureSpec, ScenarioSpec } from '../scenario/spec.js';
import { type BuiltOperations, buildOperations } from './build.js';
import type { AppointmentSpec, OperationsSpec } from './spec.js';
import { bookedTrucks, isLate } from './booked.js';
import { assertOperations, validateOperations } from './validate.js';

/** One thing to do differently. Times are seconds of simulated time. */
export type Change =
  /** More people in a crew, or vehicles in a fleet, from `from` (default the start) to `to` (default the end). */
  | { add: string; count?: number; from?: number; to?: number }
  /**
   * Something out of use for a while: "forklifts/vehicle/2", "pickers/person/0",
   * a dock ("door-1", which then takes no new truck), or any other equipment,
   * named as in a scenario's `failures`.
   */
  | { out: string; from?: number; to?: number; reason?: string }
  /** Move a crew's shifts by so many seconds; below 0 is earlier. */
  | { shift: string; by: number }
  /** Other shifts for one person, "pickers/person/2": [start, end] seconds of the day, in place of the crew's. */
  | { hours: string; shifts: [number, number][] }
  /** Book a truck for another time or other doors, or take it off the list. */
  | { truck: string; at?: number; leaveBy?: number; doors?: string[]; cancel?: boolean }
  /**
   * A truck that comes `delay` seconds later than it would have, with its luck
   * otherwise the same, or that comes at `arrives` for sure. Its booking and
   * `leaveBy` stay, so it counts as late if it leaves after them.
   */
  | { truck: string; delay?: number; arrives?: number; doors?: string[] };

/** Changes to try together. */
export interface Plan {
  name: string;
  changes: Change[];
}

const KEYS: Record<string, string[]> = { add: ['count', 'from', 'to'], out: ['from', 'to', 'reason'], shift: ['by'], hours: ['shifts'], truck: ['at', 'leaveBy', 'doors', 'cancel', 'delay', 'arrives'] };
const DAY = 86400;
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/**
 * The scenario and operations with some changes made. Both are copies: save
 * them, look at what is different, or run them like any other.
 */
export function applyChanges(scenario: unknown, operations: unknown, changes: readonly Change[]): { scenario: ScenarioSpec; operations: OperationsSpec } {
  const who = 'applyChanges';
  assertOperations(operations ?? { operations: 1 }, scenario);
  if (!Array.isArray(changes)) throw new TypeError(`${who}: changes must be a list`);
  const spec = copy(scenario) as ScenarioSpec;
  const ops = copy(operations ?? { operations: 1 }) as OperationsSpec;
  (changes as readonly Change[]).forEach((c, i) => {
    const bad = (m: string): never => {
      throw new Error(`${who}: changes[${i}]: ${m}`);
    };
    if (!c || typeof c !== 'object') bad('must be an object, such as { "add": "forklifts", "from": 61200 }');
    const kinds = Object.keys(KEYS).filter((k) => k in c);
    if (kinds.length !== 1) bad(`must have exactly one of ${Object.keys(KEYS).join(', ')}`);
    assertKnownKeys(c, [kinds[0]!, ...KEYS[kinds[0]!]!], `${who}: changes[${i}]`, 'key');
    const time = (k: string, v: unknown) => void (v === undefined || (typeof v === 'number' && Number.isFinite(v) && v >= 0) || bad(`${k} must be a number of seconds, 0 or more`));
    const span = (from: number | undefined, to: number | undefined) => {
      time('from', from);
      time('to', to);
      if (to !== undefined && to <= (from ?? 0)) bad('to must be after from');
      return { from: from ?? 0, ...(to !== undefined && { to }) };
    };
    const nodeOf = (id: string) => spec.nodes.find((n) => n.id === id) ?? bad(`there is no "${id}" in the scenario`);

    if ('add' in c) {
      const n = nodeOf(c.add);
      const more = c.count ?? 1;
      if (!(Number.isInteger(more) && more >= 1)) bad('count must be a whole number, 1 or more');
      const { from, to } = span(c.from, c.to);
      const out = [...(from > 0 ? [{ from: 0, to: from }] : []), ...(to !== undefined ? [{ from: to }] : [])];
      if (n.type === 'crew') {
        const had = n.size ?? 1;
        n.size = had + more;
        for (let p = had; out.length && p < n.size; p++) ((ops.crews ??= {})[n.id] ??= {}).away = [...(ops.crews![n.id]!.away ?? []), ...out.map((o) => ({ person: p, ...o }))];
      } else if (n.type === 'fleet') {
        const had = n.vehicles;
        n.vehicles = had + more;
        for (let v = had; out.length && v < n.vehicles; v++) ((ops.fleets ??= {})[n.id] ??= {}).away = [...(ops.fleets![n.id]!.away ?? []), ...out.map((o) => ({ vehicle: v, ...o }))];
      } else bad(`"${c.add}" is a ${n.type}; add is for a crew or a fleet`);
      return;
    }

    if ('out' in c) {
      const when = { ...span(c.from, c.to), ...(c.reason !== undefined && { reason: c.reason }) };
      const [id, part, index, ...rest] = String(c.out).split('/');
      const n = nodeOf(id!);
      const one = part !== undefined && rest.length === 0 && /^\d+$/.test(index ?? '') ? Number(index) : undefined;
      if (n.type === 'crew') {
        if (part !== 'person' || one === undefined) bad(`say who of the crew is away: "${id}/person/0"`);
        ((ops.crews ??= {})[n.id] ??= {}).away = [...(ops.crews![n.id]!.away ?? []), { person: one!, ...when }];
      } else if (n.type === 'fleet' && part !== undefined) {
        if (part !== 'vehicle' || one === undefined) bad(`say which vehicle is out of use: "${id}/vehicle/0"`);
        ((ops.fleets ??= {})[n.id] ??= {}).away = [...(ops.fleets![n.id]!.away ?? []), { vehicle: one!, ...when }];
      } else if (n.type === 'dock' && part === undefined) {
        const d = ((ops.docks ??= {})[n.id] ??= {});
        d.closures = [...(d.closures ?? []), { ...when, to: when.to ?? 365 * DAY }];
      } else {
        const f: FailureSpec = { target: c.out, at: when.from, ...(when.to !== undefined && { duration: when.to - when.from }) };
        spec.failures = [...(spec.failures ?? []), f];
      }
      return;
    }

    if ('shift' in c) {
      const n = nodeOf(c.shift);
      if (n.type !== 'crew' || !n.shifts?.length) return bad(`"${c.shift}" is not a crew with shifts`);
      if (typeof c.by !== 'number' || !Number.isFinite(c.by)) bad('by must be a number of seconds');
      // A shift that ends at midnight stays one that ends at 86400, not at 0.
      const move = (t: number, end: boolean) => {
        const x = (((t + c.by) % DAY) + DAY) % DAY;
        return end && x === 0 ? DAY : x;
      };
      n.shifts = n.shifts.map(([a, b]) => (Math.abs(b - a) === DAY ? [a, b] : [move(a, false), move(b, true)]));
      return;
    }

    if ('hours' in c) {
      const [, id, person] = /^(.+)\/person\/(\d+)$/.exec(c.hours) ?? [];
      if (id === undefined || nodeOf(id).type !== 'crew') return bad('hours is for one person of a crew, such as "pickers/person/0"');
      const crew = ((ops.crews ??= {})[id] ??= {});
      crew.hours = [...(crew.hours ?? []).filter((h) => h.person !== Number(person)), { person: Number(person), shifts: c.shifts }];
      return;
    }

    if (!('truck' in c)) return;
    const found: { a: AppointmentSpec; yard: boolean; list: AppointmentSpec[]; owner: string }[] = [];
    const look = (owner: string, list: AppointmentSpec[] | undefined, yard: boolean) => list?.forEach((a, k) => (a.id ?? `${owner}/${k + 1}`) === c.truck && found.push({ a, yard, list, owner }));
    for (const [d, o] of Object.entries(ops.docks ?? {})) look(d, o.appointments, false);
    for (const y of ops.yards ?? []) look(y.id, y.appointments, true);
    if (found.length !== 1) bad(found.length ? `${found.length} booked trucks are called "${c.truck}"` : `no booked truck is called "${c.truck}"`);
    const { a, yard, list, owner } = found[0]!;
    // One type for both kinds of truck change: read what is there.
    const t = c as { at?: number; leaveBy?: number; doors?: string[]; cancel?: boolean; delay?: number; arrives?: number };
    time('at', t.at);
    time('leaveBy', t.leaveBy);
    if (t.cancel !== undefined && typeof t.cancel !== 'boolean') bad('cancel must be true or false');
    if (t.delay !== undefined || t.arrives !== undefined) {
      if (t.delay !== undefined && t.arrives !== undefined) bad('give delay or arrives, not both');
      if (t.at !== undefined || t.leaveBy !== undefined || t.cancel !== undefined) bad('a late truck keeps its booking: give at, leaveBy or cancel in a change of their own');
      if (t.delay !== undefined) {
        time('delay', t.delay);
        a.delay = (a.delay ?? 0) + t.delay;
      } else {
        time('arrives', t.arrives);
        // It comes then for sure: no luck of its own is left to draw.
        const late = t.arrives! - a.at;
        a.late = late >= 0 ? late : { choice: [[late, 1]] };
        delete a.noShow;
        delete a.delay;
      }
    } else if (t.at === undefined && t.leaveBy === undefined && t.doors === undefined && !t.cancel) bad('says nothing to change: give at, leaveBy, doors, cancel, delay or arrives');
    if (t.at !== undefined) a.at = t.at;
    if (t.leaveBy !== undefined) a.leaveBy = t.leaveBy;
    if (t.doors !== undefined) {
      if (!yard) bad('doors is for a truck booked at a yard');
      a.doors = t.doors;
    }
    if (!t.cancel) return;
    // Trucks without an id are named by their place in the list, which is about to change.
    list.forEach((x, k) => (x.id ??= `${owner}/${k + 1}`));
    list.splice(list.indexOf(a), 1);
    // Orders that named it go on the first truck that can take them.
    for (const o of ops.orders ?? []) for (const l of o.list ?? []) if (l.truck === c.truck && (o.shipping === undefined || ops.shipping?.find((s) => s.id === o.shipping)?.doors.includes(owner))) delete l.truck;
  });
  const issues = validateOperations(ops, spec);
  if (issues.length) throw new ScenarioError(issues);
  return { scenario: spec, operations: ops };
}

export interface TryChangesOptions {
  /** One pair of runs for each. Default 1 to 10. */
  seeds?: readonly number[];
  /** Seconds to run. Default: the scenario's duration, else 3600. */
  duration?: number;
  /** Confidence level of the intervals: 0.9, 0.95 (default) or 0.99. */
  level?: number;
}

export interface ChangeResult {
  name: string;
  /** Each figure as it is, with the changes, and the difference with its interval. */
  differences: PairedDifference[];
}

export interface TryChangesResult {
  seeds: number[];
  duration: number;
  results: ChangeResult[];
}

/** The site's KPIs and a few figures that most changes are about. */
function measure(scenario: ScenarioSpec, operations: OperationsSpec, seed: number, duration: number): { seed: number; kpis: { name: string; value: number }[] } {
  const sim = new Simulation({ seed, dt: scenario.dt, streams: 'separate' });
  const built: BuiltOperations = buildOperations(sim, scenario, operations);
  const begun: Activity[] = [];
  sim.on('activity', (a) => void begun.push(a));
  sim.run(duration);
  return { seed, kpis: figures(sim, built, operations, begun) };
}

/**
 * After a run: the site's KPIs, the trucks late, and how long work waited for
 * each crew and fleet. `begun` is every activity the run gave.
 */
export function figures(sim: Simulation, built: BuiltOperations, operations: OperationsSpec, begun: readonly Activity[]): { name: string; value: number }[] {
  const end = sim.time;
  const kpis = built.kpis.map((k) => ({ name: k.name, value: k.value(sim) }));
  const figure = (name: string, value: number) => {
    // A KPI of the site's own keeps its name.
    if (!kpis.some((k) => k.name === name)) kpis.push({ name, value });
  };

  const due = bookedTrucks(built, operations).filter((b) => b.a.leaveBy !== undefined && b.a.leaveBy <= end);
  if (due.length) figure('Trucks late', due.filter(isLate).length);

  for (const t of built.nodes.values()) {
    if (!(t instanceof Crew || t instanceof Fleet)) continue;
    const what = t instanceof Crew ? 'person' : 'vehicle';
    const waits = begun.filter((a) => a.asked !== undefined && !a.first && a.actor.startsWith(`${t.id}/${what}/`)).map((a) => a.began - a.asked!);
    // What still waits at the end has waited that long at least; leaving it out would flatter a site that falls behind.
    if (t instanceof Crew) waits.push(...t.waitingTasks.map((w) => end - w.since));
    else for (const p of t.pickups as readonly FleetPickup[]) waits.push(...p.waiting.slice(p.claimed).map((l) => end - (p.cameAt(l) ?? end)));
    figure(`Wait for a ${what} of ${t.id} (s)`, waits.length ? waits.reduce((a, b) => a + b, 0) / waits.length : 0);
  }
  return kpis;
}

/**
 * "What if?" Runs a site as it is and with each plan of changes, with the same
 * luck: in a pair of runs the same trucks are late by as much, the same orders
 * come in and the same equipment breaks down. So the difference is the change,
 * and its interval is far narrower than that of either figure alone.
 *
 * It compares the site's KPIs, the trucks that leave late, and how long work
 * waits for each crew and fleet.
 */
export function tryChanges(scenario: unknown, operations: unknown, plans: readonly Plan[], opts: TryChangesOptions = {}): TryChangesResult {
  return drain(tryChangesSteps(scenario, operations, plans, opts));
}

/** `tryChanges` one simulation run at a time, with progress and a way to stop (see `runSteps`); the same result. */
export function tryChangesAsync(scenario: unknown, operations: unknown, plans: readonly Plan[], opts: TryChangesOptions = {}, steps: StepOptions = {}): Promise<TryChangesResult> {
  return runSteps(tryChangesSteps(scenario, operations, plans, opts), steps, 'tryChanges');
}

/** `tryChanges` as a generator that yields after each simulation run. */
export function* tryChangesSteps(scenario: unknown, operations: unknown, plans: readonly Plan[], opts: TryChangesOptions = {}): Steps<TryChangesResult> {
  const who = 'tryChanges';
  assertKnownKeys(opts, ['seeds', 'duration', 'level'], who);
  const seeds = [...(opts.seeds ?? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])];
  checkSeeds(seeds, who);
  if (seeds.length < 2) throw new Error(`${who}: give at least two seeds; one pair of runs says nothing about chance`);
  checkDuration(opts.duration, who);
  checkLevel(opts.level, who);
  if (!Array.isArray(plans) || !plans.length) throw new Error(`${who}: give at least one plan, { name, changes }`);
  const names = new Set<string>();
  // All are checked before the first run.
  const changed = (plans as readonly Plan[]).map((p, i) => {
    assertKnownKeys(p, ['name', 'changes'], `${who}: plans[${i}]`, 'key');
    if (typeof p.name !== 'string' || !p.name) throw new TypeError(`${who}: plans[${i}].name must be a non-empty string`);
    if (names.has(p.name)) throw new Error(`${who}: two plans are called "${p.name}"`);
    names.add(p.name);
    try {
      return { name: p.name, ...applyChanges(scenario, operations, p.changes) };
    } catch (e) {
      throw new Error(`${who}: "${p.name}": ${(e as Error).message}`);
    }
  });
  const base = applyChanges(scenario, operations, []);
  const duration = opts.duration ?? base.scenario.duration ?? 3600;
  const total = seeds.length * (1 + changed.length);
  let done = 0;
  const runs: ReturnType<typeof measure>[][] = [];
  for (const x of [base, ...changed]) {
    const r: ReturnType<typeof measure>[] = [];
    for (const s of seeds) {
      r.push(measure(x.scenario, x.operations, s, duration));
      yield { done: ++done, total };
    }
    runs.push(r);
  }
  const before = runs[0]!;
  return { seeds, duration, results: changed.map((c, i) => ({ name: c.name, differences: pairResults(before, runs[i + 1]!, opts.level) })) };
}
