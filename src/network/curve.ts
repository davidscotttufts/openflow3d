// Capacity curves of a building: throughput, service, lead time, the busiest
// resource, labour and cost over a grid of demand volumes × staffing levels
// (× shift patterns), with replications. For network-planning tools.
import { busyTotals } from '../core/bottleneck.js';
import { Station } from '../core/equipment/station.js';
import { VERSION } from '../core/index.js';
import { assertKnownKeys } from '../core/keys.js';
import { Simulation } from '../core/simulation.js';
import { buildOperations } from '../operations/build.js';
import type { OperationsSpec } from '../operations/spec.js';
import { assertOperations } from '../operations/validate.js';
import { buildScenario } from '../scenario/build.js';
import { scenarioDigest } from '../scenario/fingerprint.js';
import { checkDuration, checkLevel, checkSeeds, checkStreams, checkWarmup } from '../scenario/options.js';
import { type Summary, summaryOf } from '../scenario/replicate.js';
import type { CrewSpec, ScenarioSpec, StationSpec } from '../scenario/spec.js';
import { capacitySweep } from '../scenario/sweep.js';
import { assertScenario } from '../scenario/validate.js';
import { type DemandGenerator, bookingsOf, demandGenerators, scaleBookings, scaleGenerators, volumeFactors } from './demand.js';

/** A scenario alone, or a scenario with its operations file. */
export type CurveSite = unknown | { scenario: unknown; operations?: unknown };

/** A shift pattern to try: it replaces the shifts of every crew that is staffed. */
export interface ShiftPattern {
  /** Its name in the results, e.g. "two shifts". */
  name: string;
  /** [start, end] seconds of the day, as a crew's `shifts`; one that ends before it starts runs past midnight. */
  shifts: [number, number][];
}

/** What labour and the building cost. These are inputs: openflow3d does not know them. */
export interface CurveCosts {
  /** Cost of one paid hour of a person: one figure, or one per staffed crew or station id. */
  labourPerHour: number | Record<string, number>;
  /** Everything else per hour of operation (rent, power, people not staffed here). Default 0. */
  fixedPerHour?: number;
  /** A label only, e.g. "EUR". */
  currency?: string;
}

/** The work one replication does: what a worker is sent. Plain data. */
export interface CurveJob {
  scenario: ScenarioSpec;
  operations?: OperationsSpec;
  seed: number;
  duration: number;
  warmup: number;
  streams?: 'shared' | 'separate';
  /** Statistics that get one value, the lead time in seconds, per finished order or load. */
  leadTime: string[];
  /** Seconds an order or load should be done within. */
  targetTime: number;
  /** Ids of the staffed crews and stations, whose paid hours are labour. */
  staff: string[];
}

/** What one replication measured, over (warmup, duration]. */
export interface CurveSample {
  /** Orders or loads finished in the window. */
  completed: number;
  /** Hours in the window. */
  hours: number;
  /** Of those finished, how many within the target time. */
  withinTarget: number;
  /** Mean and 95th percentile of their lead time, in seconds (NaN when none finished). */
  leadMean: number;
  leadP95: number;
  /** Busy share of each resource: a crew over its people's paid time, a station per place, others over the window. */
  utilisation: Record<string, number>;
  /** Paid hours in the window of each staffed crew or station. */
  labourHours: Record<string, number>;
}

export interface CapacityCurveOptions {
  /** Offered volumes to try, per hour, in the unit the demand makes (orders or loads): distinct and > 0. */
  volumes: number[];
  /** Which crews or stations to staff, and at what levels. */
  staffing: {
    /** A crew id (its people) or a station id (its places, one person each). Default: the scenario's only crew. */
    target?: string | string[];
    /** People: a number with one target, or `{ id: people }` naming every target. */
    levels: (number | Record<string, number>)[];
  };
  /** Shift patterns to try for the staffed crews. Default: the crews' own shifts. */
  shifts?: ShiftPattern[];
  /** Seconds an order or load should be done within, for the service level. */
  targetTime: number;
  /** Share of orders or loads done within `targetTime` that counts as meeting service: more than 0, at most 1. Default 0.95. */
  serviceLevel?: number;
  /** Throughput at or above this share of the offered volume counts as keeping up (as `capacitySweep`). Default 0.95. */
  keepUp?: number;
  /** Replications per point: distinct seeds. Default [1, 2, 3]. */
  seeds?: number[];
  /** Seconds to run. Default: the scenario's duration, else 3600. */
  duration?: number;
  /** Seconds at the start that are not measured. Default 0. */
  warmup?: number;
  /** Random streams. Default: the scenario's. */
  streams?: 'shared' | 'separate';
  /** Confidence level of each summary: 0.9, 0.95 (default) or 0.99. */
  level?: number;
  /** Ids of the demand generators whose volume is set; the others stay as they are. Default: all of them. */
  demand?: string[];
  /** Shares of the volume by generator id or load kind, adding up to 1. Default: the shares the files have. */
  mix?: Record<string, number>;
  /** What is counted. Default: "orders.cycleTime" when there are orders, else every sink's "<sink>.timeInSystem". */
  measure?: { leadTime?: string | string[]; unit?: string };
  /** Labour and other costs, as inputs. Without them there are no cost figures. */
  costs?: CurveCosts;
  /**
   * Scale the operations file's booked trucks and listed orders with the volume too, by the volume over the demand's
   * own (`scaleBookings`: picked evenly, a copy at the same time as its truck or order). Default false: they stay as
   * they are at every volume; the result's `metadata.bookings` and `assumptions` say how they were treated.
   */
  scaleBookings?: boolean;
  /** Run one replication: default `runCurveJob` in this thread; give one that sends the job to a worker (`curveWorkers`) to run in parallel. */
  run?: (job: CurveJob) => CurveSample | Promise<CurveSample>;
}

const OPTIONS = ['volumes', 'staffing', 'shifts', 'targetTime', 'serviceLevel', 'keepUp', 'seeds', 'duration', 'warmup', 'streams', 'level', 'demand', 'mix', 'measure', 'costs', 'run', 'scaleBookings'];

/** One volume × staffing level × shift pattern, over the seeds. */
export interface CurvePoint {
  /** The staffing option's name, e.g. "pickers=4" or "pickers=4 @ two shifts". */
  option: string;
  /** Offered volume per hour. */
  volume: number;
  /** People in the staffed crews and stations together. */
  headcount: number;
  people: Record<string, number>;
  shift: string | null;
  /** Finished per hour. */
  throughput: Summary;
  /** Share finished within the target time. */
  serviceLevel: Summary;
  /** Mean lead time per replication, seconds. */
  leadTime: Summary;
  /** 95th percentile of lead time per replication, seconds. */
  leadTimeP95: Summary;
  /** Mean busy share of each resource. */
  utilisation: Record<string, number>;
  /** The busiest resource here, and its busy share. */
  binding: string | null;
  bindingUtilisation: number;
  /** Paid hours of the staffed people per hour of operation. */
  labourHoursPerHour: number;
  /** With `costs`: labour, fixed and total per hour, and the total per unit finished. */
  cost?: { labourPerHour: number; fixedPerHour: number; perHour: number; perUnit: Summary };
  /** Throughput ≥ keepUp × volume. */
  keepsUp: boolean;
  /** Mean service level ≥ the target. */
  meetsService: boolean;
  /** Both. */
  feasible: boolean;
}

/** One staffing option over the volumes: its knee as `capacitySweep` finds it. */
export interface CurveOption {
  option: string;
  headcount: number;
  people: Record<string, number>;
  shift: string | null;
  /** The highest volume kept up with, or null. */
  knee: number | null;
  /** The highest mean throughput seen. */
  capacity: number;
  /** The busiest resource at the first volume past the knee: what to add next. */
  binding: string | null;
  /** The highest volume at which it is feasible (keeps up and meets service), or null. */
  maxFeasible: number | null;
}

/** How the curve was made, for the files. */
export interface CurveMetadata {
  engine: 'openflow3d';
  engineVersion: string;
  scenarioDigest: string;
  operationsDigest: string | null;
  name: string | null;
  seeds: number[];
  duration: number;
  warmup: number;
  level: number;
  keepUp: number;
  targetTime: number;
  serviceLevel: number;
  unit: string;
  leadTime: string[];
  demand: { id: string; kind: string; baseline: number; scaled: boolean }[];
  /** Booked trucks and listed orders of the operations file, and whether they were scaled with the volume (`scaleBookings`). Only when it has some. */
  bookings?: { trucks: number; orders: number; scaled: boolean };
  mix: Record<string, number> | null;
  staff: { id: string; type: 'crew' | 'station' }[];
  shifts: ShiftPattern[] | null;
  /** The cost inputs as given, or null. */
  costs: (CurveCosts & { source: 'input' }) | null;
  assumptions: string[];
}

export interface CapacityCurveResult {
  points: CurvePoint[];
  options: CurveOption[];
  /** For each volume, the feasible option with the fewest people (then the lowest cost), or null. */
  byVolume: { volume: number; option: string | null }[];
  metadata: CurveMetadata;
}

/** The scenario and operations file of the input, checked. */
export function siteOf(input: CurveSite, who: string): { scenario: ScenarioSpec; operations: OperationsSpec | undefined } {
  const o = input as Record<string, unknown> | null;
  if (o && typeof o === 'object' && !Array.isArray(o) && 'scenario' in o && !('nodes' in o)) {
    assertKnownKeys(o, ['scenario', 'operations'], `${who}: site`, 'key');
    const scenario = assertScenario(o.scenario);
    return { scenario, operations: o.operations === undefined ? undefined : assertOperations(o.operations, scenario) };
  }
  return { scenario: assertScenario(input), operations: undefined };
}

/** Seconds of (a, b] inside daily shifts. */
export function shiftSeconds(shifts: readonly [number, number][] | undefined, a: number, b: number): number {
  if (!shifts) return Math.max(0, b - a);
  let t = 0;
  for (let d = Math.floor(a / 86400) - 1; d <= Math.floor(b / 86400); d++)
    for (const [s, e] of shifts) {
      const st = d * 86400 + s;
      const en = d * 86400 + (e > s ? e : e + 86400);
      t += Math.max(0, Math.min(b, en) - Math.max(a, st));
    }
  return t;
}

/** Paid seconds in (a, b] of each person of every crew. */
function paidSeconds(scenario: ScenarioSpec, ops: OperationsSpec | undefined, a: number, b: number): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const n of scenario.nodes) {
    if (n.type !== 'crew') continue;
    const own = ops?.crews?.[n.id]?.hours;
    out.set(
      n.id,
      Array.from({ length: n.size ?? 1 }, (_, i) => shiftSeconds(own?.find((h) => h.person === i)?.shifts ?? n.shifts, a, b)),
    );
  }
  return out;
}

const quantile = (sorted: readonly number[], q: number): number => {
  if (!sorted.length) return Number.NaN;
  const x = q * (sorted.length - 1);
  const i = Math.floor(x);
  const f = x - i;
  return i + 1 < sorted.length ? sorted[i]! * (1 - f) + sorted[i + 1]! * f : sorted[i]!;
};

/**
 * Run one replication of a curve point and measure it. Deterministic: the same
 * job gives the same sample. What a worker runs (`handleCurveJob`).
 */
export function runCurveJob(job: CurveJob): CurveSample {
  const scenario = assertScenario(job.scenario);
  const ops = job.operations === undefined ? undefined : assertOperations(job.operations, scenario);
  checkDuration(job.duration, 'runCurveJob');
  checkWarmup(job.warmup, job.duration, 'runCurveJob');
  const sim = new Simulation({ seed: job.seed, dt: scenario.dt, streams: job.streams ?? scenario.streams });
  // Each lead time added to these statistics in the window is kept. Only read: the run is the same.
  const lead: number[] = [];
  let measuring = !(job.warmup > 0);
  for (const name of job.leadTime) {
    const st = sim.metrics.stat(name);
    const add = st.add.bind(st);
    st.add = (v: number) => {
      add(v);
      if (measuring) lead.push(v);
    };
  }
  if (ops) buildOperations(sim, scenario, ops);
  else buildScenario(sim, scenario);
  const start = sim.time;
  if (job.warmup > 0) sim.run(job.warmup);
  measuring = true;
  const stations = [...sim.nodes].filter((n): n is Station => n instanceof Station);
  const busy0 = busyTotals(sim);
  const served0 = new Map(stations.map((s) => [s.id, s.serverBusyTime()]));
  const t0 = sim.time;
  sim.run(Math.max(0, start + job.duration - sim.time));
  const t1 = sim.time;
  const span = t1 - t0;
  const busy1 = busyTotals(sim);
  const paid = paidSeconds(scenario, ops, t0, t1);
  const utilisation: Record<string, number> = {};
  const crewBusy = new Map<string, number>();
  for (const [id, total] of busy1) {
    const d = total - (busy0.get(id) ?? 0);
    const m = /^(.*)\/person\/\d+$/.exec(id);
    if (m && paid.has(m[1]!)) crewBusy.set(m[1]!, (crewBusy.get(m[1]!) ?? 0) + d);
    else utilisation[id] = span > 0 ? Math.min(1, Math.max(0, d / span)) : 0;
  }
  for (const s of stations) utilisation[s.id] = span > 0 ? Math.min(1, Math.max(0, (s.serverBusyTime() - served0.get(s.id)!) / (span * s.capacity))) : 0;
  for (const [id, b] of crewBusy) {
    const p = paid.get(id)!.reduce((x, y) => x + y, 0);
    utilisation[id] = p > 0 ? Math.min(1, Math.max(0, b / p)) : 0;
  }
  const labourHours: Record<string, number> = {};
  for (const id of job.staff) {
    const node = scenario.nodes.find((n) => n.id === id);
    if (node?.type === 'crew') labourHours[id] = paid.get(id)!.reduce((x, y) => x + y, 0) / 3600;
    else if (node?.type === 'station') labourHours[id] = ((node.capacity ?? 1) * span) / 3600;
    else throw new Error(`runCurveJob: staff "${id}" is no crew or station in the scenario`);
  }
  const sorted = [...lead].sort((a, b) => a - b);
  return {
    completed: lead.length,
    hours: span / 3600,
    withinTarget: lead.filter((v) => v <= job.targetTime).length,
    leadMean: lead.length ? lead.reduce((s, v) => s + v, 0) / lead.length : Number.NaN,
    leadP95: quantile(sorted, 0.95),
    utilisation,
    labourHours,
  };
}

interface Option {
  name: string;
  people: Record<string, number>;
  headcount: number;
  shift: ShiftPattern | null;
}

const isShare = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0 && x <= 1;
const isCount = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 1 && x <= 10000;

/** The staffing options to try, checked. */
function optionsOf(scenario: ScenarioSpec, opts: CapacityCurveOptions, who: string): { targets: { id: string; type: 'crew' | 'station' }[]; options: Option[] } {
  const s = opts.staffing as CapacityCurveOptions['staffing'] | undefined;
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw new TypeError(`${who}: staffing must be { target, levels } (e.g. { target: "pickers", levels: [2, 4, 6] })`);
  assertKnownKeys(s, ['target', 'levels'], `${who}: staffing`, 'key');
  const crews = scenario.nodes.filter((n): n is CrewSpec => n.type === 'crew');
  let ids: string[];
  if (s.target === undefined) {
    if (crews.length !== 1) throw new Error(`${who}: staffing.target is needed: the scenario has ${crews.length ? `${crews.length} crews (${crews.map((c) => c.id).join(', ')})` : 'no crew'}; name a crew or a station`);
    ids = [crews[0]!.id];
  } else ids = typeof s.target === 'string' ? [s.target] : Array.isArray(s.target) ? [...s.target] : [];
  if (!ids.length || ids.some((x) => typeof x !== 'string')) throw new TypeError(`${who}: staffing.target must be a crew or station id, or a list of them`);
  if (new Set(ids).size !== ids.length) throw new Error(`${who}: staffing.target names one id twice`);
  const targets = ids.map((id) => {
    const n = scenario.nodes.find((x) => x.id === id);
    if (!n) throw new Error(`${who}: staffing.target "${id}" is not in the scenario`);
    if (n.type === 'crew') return { id, type: 'crew' as const };
    if (n.type === 'station') {
      const st = n as StationSpec;
      if (st.crew !== undefined) throw new Error(`${who}: staffing.target "${id}" is a station worked by crew "${st.crew}"; staff the crew instead`);
      if (st.operator === 'none') throw new Error(`${who}: staffing.target "${id}" is a machine (operator "none"), not staffed by people`);
      return { id, type: 'station' as const };
    }
    throw new Error(`${who}: staffing.target "${id}" is a ${n.type}; staff a crew (its size) or a station (its places, one person each)`);
  });
  if (!Array.isArray(s.levels) || !s.levels.length) throw new Error(`${who}: staffing.levels must be a non-empty list of people (e.g. [2, 4, 6])`);
  const levels = s.levels.map((l, i): Record<string, number> => {
    if (typeof l === 'number') {
      if (targets.length > 1) throw new Error(`${who}: staffing.levels[${i}] is a number, but there are ${targets.length} targets; give { ${targets.map((t) => `"${t.id}": n`).join(', ')} }`);
      if (!isCount(l)) throw new Error(`${who}: staffing.levels[${i}] must be a whole number of people from 1 to 10000, not ${String(l)}`);
      return { [targets[0]!.id]: l };
    }
    if (!l || typeof l !== 'object' || Array.isArray(l)) throw new TypeError(`${who}: staffing.levels[${i}] must be a number of people or { id: people }`);
    assertKnownKeys(l, ids, `${who}: staffing.levels[${i}]`, 'target');
    for (const id of ids) if (!isCount(l[id])) throw new Error(`${who}: staffing.levels[${i}].${id} must be a whole number of people from 1 to 10000, not ${String(l[id])}`);
    return Object.fromEntries(ids.map((id) => [id, l[id]!]));
  });
  const shifts = opts.shifts;
  if (shifts !== undefined) {
    if (!Array.isArray(shifts) || !shifts.length) throw new Error(`${who}: shifts must be a non-empty list of { name, shifts } (leave it out for the crews' own)`);
    if (!targets.some((t) => t.type === 'crew')) throw new Error(`${who}: shifts apply to staffed crews, and no crew is staffed`);
    shifts.forEach((p, i) => {
      if (!p || typeof p !== 'object') throw new TypeError(`${who}: shifts[${i}] must be { name, shifts }`);
      assertKnownKeys(p, ['name', 'shifts'], `${who}: shifts[${i}]`, 'key');
      if (typeof p.name !== 'string' || !p.name.trim()) throw new Error(`${who}: shifts[${i}].name must be a name`);
      if (shifts.findIndex((q) => q.name === p.name) !== i) throw new Error(`${who}: shift pattern "${p.name}" is given twice`);
      if (!Array.isArray(p.shifts) || !p.shifts.length) throw new Error(`${who}: shifts[${i}].shifts must be a list of [start, end] seconds of the day`);
      p.shifts.forEach((w, j) => {
        if (!Array.isArray(w) || w.length !== 2 || !w.every((x) => typeof x === 'number' && x >= 0 && x <= 86400) || w[0] === w[1])
          throw new Error(`${who}: shifts[${i}].shifts[${j}] must be [start, end], two different numbers of seconds from 0 to 86400, not ${JSON.stringify(w)}`);
      });
    });
  }
  const options: Option[] = [];
  const seen = new Set<string>();
  for (const people of levels) {
    const base = ids.map((id) => `${id}=${people[id]}`).join(',');
    if (seen.has(base)) throw new Error(`${who}: staffing level ${base} is given twice`);
    seen.add(base);
    const headcount = ids.reduce((sum, id) => sum + people[id]!, 0);
    for (const shift of shifts ?? [null]) options.push({ name: shift ? `${base} @ ${shift.name}` : base, people, headcount, shift });
  }
  return { targets, options };
}

/** The files with one staffing option applied. */
function staffed(scenario: ScenarioSpec, ops: OperationsSpec | undefined, option: Option): { scenario: ScenarioSpec; operations: OperationsSpec | undefined } {
  const crews = ops?.crews ? { ...ops.crews } : undefined;
  const nodes = scenario.nodes.map((n) => {
    const k = option.people[n.id];
    if (k === undefined) return n;
    if (n.type === 'station') return { ...n, capacity: k };
    if (n.type !== 'crew') return n;
    const more = crews?.[n.id];
    if (crews && more) {
      // People beyond the new size have no own hours or time away; a shift pattern replaces own hours.
      const hours = option.shift ? undefined : more.hours?.filter((h) => h.person < k);
      const away = more.away?.filter((a) => a.person < k);
      crews[n.id] = { ...(hours?.length && { hours }), ...(away?.length && { away }) };
    }
    return { ...n, size: k, ...(option.shift && { shifts: option.shift.shifts.map((w) => [...w] as [number, number]) }) };
  });
  return { scenario: { ...scenario, nodes }, operations: ops && { ...ops, ...(crews && { crews }) } };
}

/**
 * Throughput, service level, lead time, the binding resource, labour hours and
 * cost of a building over a grid of offered volumes × staffing levels (× shift
 * patterns), each over several seeds, with confidence intervals, and the knee
 * of each staffing option as `capacitySweep` finds it. Deterministic: the same
 * site and options give the same curve. Runs in this thread unless `run` sends
 * the jobs to workers.
 *
 * ```ts
 * const curve = await capacityCurve({ scenario, operations }, {
 *   volumes: [60, 90, 120], staffing: { target: 'pickers', levels: [4, 6, 8] }, targetTime: 1800,
 *   costs: { labourPerHour: 30 },
 * });
 * ```
 */
export async function capacityCurve(site: CurveSite, opts: CapacityCurveOptions): Promise<CapacityCurveResult> {
  const who = 'capacityCurve';
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError(`${who}: options must be an object`);
  assertKnownKeys(opts, OPTIONS, who);
  const { scenario, operations } = siteOf(site, who);
  if (!Array.isArray(opts.volumes) || !opts.volumes.length) throw new Error(`${who}: volumes must be a non-empty list of offered volumes per hour`);
  opts.volumes.forEach((v, i) => {
    if (!(typeof v === 'number' && Number.isFinite(v) && v > 0)) throw new Error(`${who}: volumes[${i}] must be a number per hour > 0, not ${String(v)}`);
  });
  const volumes = [...opts.volumes].sort((a, b) => a - b);
  volumes.forEach((v, i) => {
    if (i && v === volumes[i - 1]) throw new Error(`${who}: volume ${v} is given twice`);
  });
  if (!(typeof opts.targetTime === 'number' && Number.isFinite(opts.targetTime) && opts.targetTime > 0)) throw new Error(`${who}: targetTime must be the seconds an order or load should be done within (> 0), not ${String(opts.targetTime)}`);
  const serviceLevel = opts.serviceLevel ?? 0.95;
  if (!isShare(serviceLevel)) throw new Error(`${who}: serviceLevel must be a share more than 0 and at most 1 (e.g. 0.95), not ${String(serviceLevel)}`);
  const keepUp = opts.keepUp ?? 0.95;
  if (!isShare(keepUp)) throw new Error(`${who}: keepUp must be a share more than 0 and at most 1 (e.g. 0.95), not ${String(keepUp)}`);
  const seeds = opts.seeds ?? [1, 2, 3];
  checkSeeds(seeds, who);
  checkDuration(opts.duration, who);
  const duration = opts.duration ?? scenario.duration ?? 3600;
  const warmup = opts.warmup ?? 0;
  checkWarmup(warmup, duration, who);
  checkStreams(opts.streams, who);
  checkLevel(opts.level, who);
  const level = opts.level ?? 0.95;
  if (opts.scaleBookings !== undefined && typeof opts.scaleBookings !== 'boolean') throw new TypeError(`${who}: scaleBookings must be true or false, not ${JSON.stringify(opts.scaleBookings)}`);
  if (opts.run !== undefined && typeof opts.run !== 'function') throw new TypeError(`${who}: run must be a function, not ${typeof opts.run}`);

  // Demand.
  const all = demandGenerators(scenario, operations, warmup, duration);
  if (opts.demand !== undefined) {
    if (!Array.isArray(opts.demand) || !opts.demand.length) throw new Error(`${who}: demand must be a non-empty list of demand generator ids`);
    for (const id of opts.demand) if (!all.some((g) => g.id === id)) throw new Error(`${who}: demand "${id}" is no demand generator (they are: ${all.map((g) => g.id).join(', ') || 'none'})`);
  }
  const gens = all.filter((g) => opts.demand === undefined || opts.demand.includes(g.id));
  if (!gens.length) throw new Error(`${who}: the site has no demand to scale: give a source a rate or interval, or orders a rate`);
  for (const g of gens) if (!(Number.isFinite(g.baseline) && g.baseline > 0)) throw new Error(`${who}: demand "${g.id}" offers ${g.baseline} per hour in the measured window; a volume can only be set for demand that offers some`);
  const mix = checkMix(opts.mix, who);
  const base = gens.reduce((n, g) => n + g.baseline, 0);
  const booked = bookingsOf(operations);
  const bookings = booked.trucks + booked.orders ? { ...booked, scaled: opts.scaleBookings === true } : undefined;
  // Check the mix once, before any run.
  volumeFactors(gens, 1, mix, who);

  // What is counted.
  const m = opts.measure;
  if (m !== undefined) assertKnownKeys(m, ['leadTime', 'unit'], `${who}: measure`, 'key');
  const hasOrders = gens.some((g) => g.kind === 'order');
  const sinks = scenario.nodes.filter((n) => n.type === 'sink').map((n) => `${n.id}.timeInSystem`);
  const leadTime = m?.leadTime === undefined ? (hasOrders ? ['orders.cycleTime'] : sinks) : typeof m.leadTime === 'string' ? [m.leadTime] : m.leadTime;
  if (!Array.isArray(leadTime) || !leadTime.length || leadTime.some((x) => typeof x !== 'string' || !x)) throw new Error(`${who}: measure.leadTime must name statistics that get one lead time per finished order or load${m?.leadTime === undefined ? ' (the scenario has no sink to default to)' : ''}`);
  const unit = m?.unit ?? (hasOrders ? 'order' : 'load');
  if (typeof unit !== 'string' || !unit) throw new Error(`${who}: measure.unit must be a name such as "order"`);

  const { targets, options } = optionsOf(scenario, opts, who);
  const costs = checkCosts(opts.costs, targets.map((t) => t.id), who);

  // The jobs: every option × volume × seed.
  const run = opts.run ?? runCurveJob;
  const grid = options.map((option) => {
    const s = staffed(scenario, operations, option);
    return volumes.map((volume) => {
      const scaled = scaleGenerators(s.scenario, s.operations, gens, volumeFactors(gens, volume, mix, who));
      if (opts.scaleBookings && scaled.operations) scaled.operations = scaleBookings(scaled.operations, volume / base);
      return seeds.map((seed) =>
        run({ scenario: scaled.scenario, ...(scaled.operations && { operations: scaled.operations }), seed, duration, warmup, ...(opts.streams && { streams: opts.streams }), leadTime, targetTime: opts.targetTime, staff: targets.map((t) => t.id) }),
      );
    });
  });
  const samples = await Promise.all(grid.map((byVol) => Promise.all(byVol.map((bySeed) => Promise.all(bySeed)))));
  samples.forEach((byVol, i) =>
    byVol.forEach((bySeed, j) =>
      bySeed.forEach((r, k) => {
        if (!r || typeof r.completed !== 'number' || !(r.hours > 0)) throw new Error(`${who}: the run of ${options[i]!.name} at volume ${volumes[j]} with seed ${seeds[k]} gave no sample (is run returning what runCurveJob does?)`);
      }),
    ),
  );

  const points: CurvePoint[] = [];
  const curveOptions: CurveOption[] = [];
  for (const [i, option] of options.entries()) {
    const mine: CurvePoint[] = volumes.map((volume, j) => pointOf(option, volume, samples[i]![j]!, { level, keepUp, serviceLevel, costs, targets }));
    points.push(...mine);
    // The knee and the binding resource, as capacitySweep finds them, from the same samples.
    const sweep = await capacitySweep({
      loads: volumes,
      seeds: seeds.map((_, k) => k + 1),
      keepUp,
      level,
      run: (load, k) => {
        const r = samples[i]![volumes.indexOf(load)]![k - 1]!;
        return { throughput: r.completed / r.hours, utilisation: r.utilisation };
      },
    });
    const ok = mine.filter((p) => p.feasible);
    curveOptions.push({ option: option.name, headcount: option.headcount, people: option.people, shift: option.shift?.name ?? null, knee: sweep.knee, capacity: sweep.capacity, binding: sweep.binding, maxFeasible: ok.length ? ok[ok.length - 1]!.volume : null });
  }
  const byVolume = volumes.map((volume) => ({ volume, option: cheapest(points.filter((p) => p.volume === volume && p.feasible))?.option ?? null }));

  const assumptions = [
    `Volumes are offered ${unit}s per hour over the measured window (${warmup} s to ${duration} s), set by scaling ${gens.map((g) => `"${g.id}"`).join(', ')}${mix ? ' with the mix given' : ' in the proportions the files have'}; other demand stays as it is.`,
    ...(bookings
      ? [
          `The operations file's ${bookings.trucks} booked trucks and ${bookings.orders} listed orders ${bookings.scaled ? `are scaled with the volume, by the volume over the ${Math.round(base * 100) / 100} an hour the demand offers as it is: picked evenly, a copy comes at the same time as its truck or order` : 'stay as they are at every volume: they are not scaled (scaleBookings: true scales them too)'}.`,
        ]
      : []),
    `Throughput is ${unit}s finished in the window per hour; their lead times are the values of ${leadTime.map((x) => `"${x}"`).join(', ')}. ${unit[0]!.toUpperCase()}${unit.slice(1)}s still open at the end are not in the service level: read it with keepsUp.`,
    'A crew is busy over its people\'s paid hours; a station over its places; anything else over the window. Paid hours are shift hours, breaks included.',
    `Labour hours are those of the staffed ${targets.map((t) => `"${t.id}"`).join(', ')} only; other people's cost belongs in fixedPerHour.`,
    'A point is feasible when its mean throughput keeps up and its mean service level meets the target.',
    ...(costs ? ['Costs are inputs given by the user, not figures of the model.'] : []),
    ...(operations?.crews && options.some((o) => o.shift) ? ['A shift pattern replaces the staffed crews\' shifts and their people\'s own hours.'] : []),
  ];
  const metadata: CurveMetadata = {
    engine: 'openflow3d',
    engineVersion: VERSION,
    scenarioDigest: scenarioDigest(scenario),
    operationsDigest: operations ? scenarioDigest(operations) : null,
    name: scenario.name ?? null,
    seeds: [...seeds],
    duration,
    warmup,
    level,
    keepUp,
    targetTime: opts.targetTime,
    serviceLevel,
    unit,
    leadTime: [...leadTime],
    demand: all.map((g: DemandGenerator) => ({ id: g.id, kind: g.kind, baseline: g.baseline, scaled: gens.includes(g) })),
    ...(bookings && { bookings }),
    mix: mix ?? null,
    staff: targets,
    shifts: opts.shifts ? opts.shifts.map((p) => ({ name: p.name, shifts: p.shifts.map((w) => [...w] as [number, number]) })) : null,
    costs: costs ? { ...costs, source: 'input' } : null,
    assumptions,
  };
  return { points, options: curveOptions, byVolume, metadata };
}

/** Of feasible points, the one with the fewest people, then the lowest cost per unit, then the first. */
export function cheapest<T extends { headcount: number; cost?: { perUnit: Summary } }>(ps: readonly T[]): T | undefined {
  let best: T | undefined;
  for (const p of ps) if (!best || p.headcount < best.headcount || (p.headcount === best.headcount && (p.cost?.perUnit.mean ?? 0) < (best.cost?.perUnit.mean ?? 0))) best = p;
  return best;
}

function checkMix(mix: unknown, who: string): Record<string, number> | undefined {
  if (mix === undefined) return undefined;
  if (!mix || typeof mix !== 'object' || Array.isArray(mix)) throw new TypeError(`${who}: mix must be { kind or id: share }`);
  const e = Object.entries(mix as Record<string, unknown>);
  if (!e.length) throw new Error(`${who}: mix is empty`);
  for (const [k, v] of e) if (!(typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1)) throw new Error(`${who}: mix "${k}" must be a share from 0 to 1, not ${String(v)}`);
  const sum = e.reduce((s, [, v]) => s + (v as number), 0);
  if (Math.abs(sum - 1) > 1e-6) throw new Error(`${who}: the mix shares add up to ${sum}, not 1`);
  return mix as Record<string, number>;
}

function checkCosts(costs: unknown, ids: string[], who: string): CurveCosts | undefined {
  if (costs === undefined) return undefined;
  if (!costs || typeof costs !== 'object' || Array.isArray(costs)) throw new TypeError(`${who}: costs must be { labourPerHour, fixedPerHour?, currency? }`);
  assertKnownKeys(costs, ['labourPerHour', 'fixedPerHour', 'currency'], `${who}: costs`, 'key');
  const c = costs as CurveCosts;
  const money = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  if (typeof c.labourPerHour === 'object' && c.labourPerHour !== null) {
    assertKnownKeys(c.labourPerHour, ids, `${who}: costs.labourPerHour`, 'target');
    for (const id of ids) if (!money(c.labourPerHour[id])) throw new Error(`${who}: costs.labourPerHour.${id} must be a cost per hour ≥ 0, not ${String(c.labourPerHour[id])}`);
  } else if (!money(c.labourPerHour)) throw new Error(`${who}: costs.labourPerHour must be a cost per paid hour ≥ 0 (or one per staffed id), not ${String(c.labourPerHour)}`);
  if (c.fixedPerHour !== undefined && !money(c.fixedPerHour)) throw new Error(`${who}: costs.fixedPerHour must be a cost per hour ≥ 0, not ${String(c.fixedPerHour)}`);
  if (c.currency !== undefined && typeof c.currency !== 'string') throw new TypeError(`${who}: costs.currency must be a label such as "EUR"`);
  return { labourPerHour: typeof c.labourPerHour === 'number' ? c.labourPerHour : { ...c.labourPerHour }, ...(c.fixedPerHour !== undefined && { fixedPerHour: c.fixedPerHour }), ...(c.currency !== undefined && { currency: c.currency }) };
}

function pointOf(option: Option, volume: number, runs: CurveSample[], c: { level: number; keepUp: number; serviceLevel: number; costs: CurveCosts | undefined; targets: { id: string }[] }): CurvePoint {
  const finite = (xs: number[]) => xs.filter((x) => Number.isFinite(x));
  const throughput = summaryOf(runs.map((r) => r.completed / r.hours), c.level);
  const serviceLevel = summaryOf(runs.map((r) => (r.completed ? r.withinTarget / r.completed : 0)), c.level);
  const leadTime = summaryOf(finite(runs.map((r) => r.leadMean)), c.level);
  const leadTimeP95 = summaryOf(finite(runs.map((r) => r.leadP95)), c.level);
  const names = [...new Set(runs.flatMap((r) => Object.keys(r.utilisation)))].sort();
  const utilisation: Record<string, number> = {};
  for (const n of names) {
    const xs = runs.flatMap((r) => (n in r.utilisation ? [r.utilisation[n]!] : []));
    utilisation[n] = xs.reduce((s, x) => s + x, 0) / xs.length;
  }
  let binding: string | null = null;
  for (const n of names) if (binding === null || utilisation[n]! > utilisation[binding]!) binding = n;
  const hours = runs.reduce((s, r) => s + r.hours, 0);
  const paid = (id: string) => runs.reduce((s, r) => s + (r.labourHours[id] ?? 0), 0);
  const labourHoursPerHour = c.targets.reduce((s, t) => s + paid(t.id), 0) / hours;
  let cost: CurvePoint['cost'];
  if (c.costs) {
    const rate = (id: string) => (typeof c.costs!.labourPerHour === 'number' ? c.costs!.labourPerHour : c.costs!.labourPerHour[id]!);
    const labourPerHour = c.targets.reduce((s, t) => s + paid(t.id) * rate(t.id), 0) / hours;
    const fixedPerHour = c.costs.fixedPerHour ?? 0;
    const perHour = labourPerHour + fixedPerHour;
    // Per run: what that run cost over what it finished; a run that finished nothing has no cost per unit.
    const perUnit = summaryOf(
      runs.flatMap((r) => (r.completed ? [(c.targets.reduce((s, t) => s + (r.labourHours[t.id] ?? 0) * rate(t.id), 0) + fixedPerHour * r.hours) / r.completed] : [])),
      c.level,
    );
    cost = { labourPerHour, fixedPerHour, perHour, perUnit };
  }
  const keepsUp = throughput.mean >= c.keepUp * volume;
  const meetsService = serviceLevel.mean >= c.serviceLevel;
  return {
    option: option.name,
    volume,
    headcount: option.headcount,
    people: { ...option.people },
    shift: option.shift?.name ?? null,
    throughput,
    serviceLevel,
    leadTime,
    leadTimeP95,
    utilisation,
    binding,
    bindingUtilisation: binding === null ? 0 : utilisation[binding]!,
    labourHoursPerHour,
    ...(cost && { cost }),
    keepsUp,
    meetsService,
    feasible: keepsUp && meetsService,
  };
}
