// A stock-and-flow model beside a simulation, on the simulation's clock. At
// each sync step it reads the simulation's measures into the model's inputs,
// sets sources' arrival rates and crews' headcounts from model variables, and
// solves the model on to the next sync step. A simulation with no model
// attached runs exactly as before: nothing in the engine changes.
//
// Sources and crews take no rate or headcount from outside, so this file swaps
// in their options (a copy: the caller's objects are left alone):
//  - a source gets an interval and a make of its own, which turn a rate that
//    changes at sync steps into arrival times (see `DrivenSource`);
//  - a crew gets an `away` list of its own, to which it adds windows of one
//    sync step for each person who isn't on the payroll, renewed each step.
import { Crew, type CrewOptions } from '../core/equipment/crew.js';
import { Source, type SourceOptions } from '../core/equipment/source.js';
import type { FlowNode, LoadInit } from '../core/load.js';
import type { Rng } from '../core/rng.js';
import type { Simulation } from '../core/simulation.js';
import { type CompiledSd, SD_TIME_UNITS, type SdModelSpec, type SdTimeUnit, internalSd } from './model.js';
import { type SdResult, SdSolver, type SdSolverOptions, sdCsv } from './solver.js';

/** Set a source's arrival rate from a variable: arrivals per `per` (default: the model's time unit). */
export interface SdSourceDrive {
  variable: string;
  /** The source, or its id in `scenario`. */
  source: Source | string;
  /** The variable is arrivals per this unit. Default: the model's unit. */
  per?: SdTimeUnit;
  /** `"random"` (default): Poisson arrivals at that rate. `"even"`: evenly spaced. */
  arrivals?: 'random' | 'even';
}

/** Set a crew's headcount from a variable: people with an index from the headcount up are away. */
export interface SdCrewDrive {
  variable: string;
  /** The crew, or its id. Its `size` is the most people it can have. */
  crew: Crew | string;
  /** How a headcount that isn't whole is rounded. Default `"nearest"`. */
  round?: 'nearest' | 'down' | 'up';
}

/** Anything else: called at each sync step with the variable's value. */
export interface SdCustomDrive {
  variable: string;
  apply: (value: number, sim: Simulation) => void;
}

export type SdDrive = SdSourceDrive | SdCrewDrive | SdCustomDrive;

/**
 * Read the simulation into an input at each sync step. `counter`: a counter
 * (`sim.metrics.count`), as its total or as a rate over the last sync step
 * (per `per`, default the model's unit; the first sync step keeps the input's
 * starting value). `loadsOn`: loads held by these nodes now (a queue on a
 * conveyor). `waiting`: tasks waiting for a person in a crew. `read`: your own.
 */
export type SdMeasure =
  | { input: string; counter: string; as?: 'total' | 'rate'; per?: SdTimeUnit }
  | { input: string; loadsOn: string | readonly string[] }
  | { input: string; waiting: string }
  | { input: string; read: (sim: Simulation) => number };

export interface AttachSdOptions extends Omit<SdSolverOptions, 'dt'> {
  /** Seconds of simulation between sync steps: a whole number of model steps. Default: one model step. */
  sync?: number;
  drives?: readonly SdDrive[];
  measures?: readonly SdMeasure[];
  /** The built scenario (`buildScenario`'s result), to find sources by id. */
  scenario?: { nodes: Map<string, unknown> };
}

const ATTACH_OPTIONS = ['sync', 'drives', 'measures', 'scenario', 'method', 'inputs', 'recordEvery'];

/** What `attachSd` returns. */
export interface SdLink {
  readonly solver: SdSolver;
  /** Seconds of simulation between sync steps. */
  readonly sync: number;
  /** Simulation time the model's start lines up with. */
  readonly startedAt: number;
  /** A variable's value at the last sync step. */
  value(name: string): number;
  /** Model time for a simulation time. */
  modelTime(simTime: number): number;
  /** Every variable from the start to the last whole model step the simulation has reached. */
  result(): SdResult;
  /** The same as CSV (`sdCsv`). */
  csv(names?: readonly string[]): string;
  /** Stop syncing. Sources go back to their own intervals from their next arrival; crews' away windows run out. */
  stop(): void;
}

/** Sources and crews driven by a model, so two models can't drive one. */
const driven = new WeakSet<object>();

/**
 * Run a stock-and-flow model beside a simulation, on its clock: model time
 * starts at the simulation's time now, and one model time unit is that many
 * seconds (`time.unit`). Attach after the scenario is built and before it runs.
 */
export function attachSd(sim: Simulation, model: SdModelSpec | CompiledSd, opts: AttachSdOptions = {}): SdLink {
  if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError('attachSd: options must be an object');
  for (const k of Object.keys(opts)) if (!ATTACH_OPTIONS.includes(k)) throw new Error(`attachSd: unknown option "${k}" (known: ${ATTACH_OPTIONS.join(', ')})`);
  const compiled = internalSd(model);
  const solver = new SdSolver(compiled, { method: opts.method, inputs: opts.inputs, recordEvery: opts.recordEvery });
  const unitSec = SD_TIME_UNITS[compiled.unit];
  const stepSec = compiled.dt * unitSec;
  const sync = opts.sync ?? stepSec;
  if (!(typeof sync === 'number' && Number.isFinite(sync) && sync > 0)) throw new RangeError(`attachSd: sync must be a number of seconds more than 0 (got ${sync})`);
  const per = sync / stepSec;
  const stepsPerSync = Math.round(per);
  if (stepsPerSync < 1 || Math.abs(per - stepsPerSync) > 1e-9 * Math.max(1, per)) throw new RangeError(`attachSd: sync (${sync} s) must be a whole number of model steps (dt ${compiled.dt} ${compiled.unit} is ${stepSec} s)`);
  if (sync < sim.dt - 1e-12) throw new RangeError(`attachSd: sync (${sync} s) is shorter than the simulation's step (${sim.dt} s)`);
  const t0 = sim.time;
  const timeOf = (k: number) => t0 + k * sync;
  const isVar = (v: unknown, where: string) => {
    if (typeof v !== 'string' || !compiled.index.has(v)) throw new Error(`attachSd: ${where}: no variable ${JSON.stringify(v)} in the model (variables: ${compiled.names.join(', ')})`);
    return v;
  };
  const unitOf = (u: unknown, where: string): number => {
    if (u === undefined) return unitSec;
    if (typeof u !== 'string' || !Object.hasOwn(SD_TIME_UNITS, u)) throw new Error(`attachSd: ${where}.per must be one of ${Object.keys(SD_TIME_UNITS).join(', ')} (got ${JSON.stringify(u)})`);
    return SD_TIME_UNITS[u as SdTimeUnit];
  };

  let next = 0;
  let stopped = false;
  let scheduled = -1;

  // Measures.
  const reads: { input: string; read: (k: number) => number | null }[] = [];
  for (const [j, m] of (opts.measures ?? []).entries()) {
    const where = `measures[${j}]`;
    if (!m || typeof m !== 'object') throw new TypeError(`attachSd: ${where} must be an object`);
    const input = isVar((m as { input?: unknown }).input, `${where}.input`);
    if (compiled.kinds[compiled.index.get(input)!] !== 'input') throw new Error(`attachSd: ${where}.input: "${input}" is not under the model's inputs, so it can't be set from the simulation`);
    const keys = ['counter', 'loadsOn', 'waiting', 'read'].filter((k) => k in m);
    if (keys.length !== 1) throw new Error(`attachSd: ${where} needs exactly one of counter, loadsOn, waiting or read (got ${keys.length ? keys.join(', ') : 'none'})`);
    if ('counter' in m) {
      known(m, ['input', 'counter', 'as', 'per'], where);
      if (typeof m.counter !== 'string' || !m.counter) throw new TypeError(`attachSd: ${where}.counter must be a counter's name, such as "out.consumed"`);
      const as = m.as ?? 'rate';
      if (as !== 'rate' && as !== 'total') throw new Error(`attachSd: ${where}.as must be "rate" or "total" (got ${JSON.stringify(m.as)})`);
      const name = m.counter;
      if (as === 'total') reads.push({ input, read: () => sim.metrics.count(name) });
      else {
        const perSec = unitOf(m.per, where);
        let last = sim.metrics.count(name);
        reads.push({
          input,
          read: (k) => {
            const now = sim.metrics.count(name);
            const rate = ((now - last) / sync) * perSec;
            last = now;
            return k === 0 ? null : rate;
          },
        });
      }
    } else if ('loadsOn' in m) {
      known(m, ['input', 'loadsOn'], where);
      const ids = typeof m.loadsOn === 'string' ? [m.loadsOn] : m.loadsOn;
      if (!Array.isArray(ids) || !ids.length || !ids.every((x) => typeof x === 'string')) throw new TypeError(`attachSd: ${where}.loadsOn must be a node id or a list of them`);
      const nodes = new Set<FlowNode>(ids.map((id) => nodeOf(sim, id, `${where}.loadsOn`)));
      reads.push({
        input,
        read: () => {
          let n = 0;
          for (const l of sim.loads) if (l.holder && nodes.has(l.holder)) n++;
          return n;
        },
      });
    } else if ('waiting' in m) {
      known(m, ['input', 'waiting'], where);
      const crew = crewOf(sim, m.waiting, `${where}.waiting`);
      reads.push({ input, read: () => crew.waiting });
    } else {
      known(m, ['input', 'read'], where);
      const fn = m.read;
      if (typeof fn !== 'function') throw new TypeError(`attachSd: ${where}.read must be a function (sim) => number`);
      reads.push({
        input,
        read: () => {
          const v = fn(sim);
          if (typeof v !== 'number' || !Number.isFinite(v)) throw new RangeError(`attachSd: ${where}.read returned ${String(v)}, not a finite number (at ${sim.time} s)`);
          return v;
        },
      });
    }
  }

  // Drives.
  // Checked first, then made: a mistake in one drive leaves every source and crew as it was.
  type Apply = { variable: number; apply: (v: number, k: number) => void; stop?: () => void };
  const makers: (() => Apply)[] = [];
  const targets = new Set<object>();
  const once = (o: Source | Crew, what: string, where: string) => {
    if (driven.has(o)) throw new Error(`attachSd: ${where}: ${what} "${o.id}" is already driven by a model`);
    if (targets.has(o)) throw new Error(`attachSd: ${where}: ${what} "${o.id}" is driven twice`);
    targets.add(o);
  };
  let link: SdLink;
  for (const [j, d] of (opts.drives ?? []).entries()) {
    const where = `drives[${j}]`;
    if (!d || typeof d !== 'object') throw new TypeError(`attachSd: ${where} must be an object`);
    const variable = compiled.index.get(isVar((d as { variable?: unknown }).variable, `${where}.variable`))!;
    const keys = ['source', 'crew', 'apply'].filter((k) => k in d);
    if (keys.length !== 1) throw new Error(`attachSd: ${where} needs exactly one of source, crew or apply (got ${keys.length ? keys.join(', ') : 'none'})`);
    if ('source' in d) {
      known(d, ['variable', 'source', 'per', 'arrivals'], where);
      const src = sourceOf(d.source, opts.scenario, `${where}.source`);
      if (d.arrivals !== undefined && d.arrivals !== 'random' && d.arrivals !== 'even') throw new Error(`attachSd: ${where}.arrivals must be "random" or "even" (got ${JSON.stringify(d.arrivals)})`);
      once(src, 'source', where);
      const perSec = unitOf(d.per, where);
      const mode = d.arrivals ?? 'random';
      makers.push(() => {
        const ds = new DrivenSource(sim, src, perSec, mode, () => syncDue(), (k) => timeOf(k), () => next);
        return { variable, apply: (v) => ds.setRate(v), stop: () => ds.release() };
      });
    } else if ('crew' in d) {
      known(d, ['variable', 'crew', 'round'], where);
      const crew = crewOf(sim, d.crew, `${where}.crew`);
      if (d.round !== undefined && !['nearest', 'down', 'up'].includes(d.round)) throw new Error(`attachSd: ${where}.round must be "nearest", "down" or "up" (got ${JSON.stringify(d.round)})`);
      once(crew, 'crew', where);
      const round = d.round ?? 'nearest';
      makers.push(() => {
        const dc = new DrivenCrew(sim, crew, round);
        return { variable, apply: (v, k) => dc.set(v, timeOf(k + 1)), stop: () => dc.release() };
      });
    } else {
      known(d, ['variable', 'apply'], where);
      const fn = d.apply;
      if (typeof fn !== 'function') throw new TypeError(`attachSd: ${where}.apply must be a function (value, sim) => void`);
      makers.push(() => ({ variable, apply: (v) => fn(v, sim) }));
    }
  }
  const applies = makers.map((make) => make());

  const runSync = (k: number) => {
    solver.stepTo(k * stepsPerSync);
    for (const r of reads) {
      const v = r.read(k);
      if (v !== null) solver.setInput(r.input, v);
    }
    for (const a of applies) {
      const v = solver.value(compiled.names[a.variable]!);
      a.apply(v, k);
    }
  };
  // Run every sync step that is due. A driven source asks too, before it draws, so it never uses the last step's rate.
  const syncDue = () => {
    while (!stopped && timeOf(next) <= sim.time + 1e-9) runSync(next++);
  };
  const tick = () => {
    syncDue();
    if (stopped || scheduled === next) return;
    scheduled = next;
    sim.at(timeOf(next), tick);
  };
  tick();

  link = {
    solver,
    sync,
    startedAt: t0,
    value: (name) => solver.value(name),
    modelTime: (t) => compiled.start + (t - t0) / unitSec,
    result: () => {
      if (!stopped) {
        const steps = Math.floor((sim.time - t0) / stepSec + 1e-9);
        // Steps past the last sync step use the inputs of that step, as the next sync step would.
        solver.stepTo(Math.max(solver.steps, Math.min(steps, next * stepsPerSync)));
      }
      return solver.result();
    },
    csv: (names) => sdCsv(link.result(), names),
    stop: () => {
      if (stopped) return;
      stopped = true;
      for (const a of applies) a.stop?.();
    },
  };
  return link;
}

function known(o: object, keys: readonly string[], where: string): void {
  for (const k of Object.keys(o)) if (!keys.includes(k)) throw new Error(`attachSd: ${where}: unknown field "${k}" (known: ${keys.join(', ')})`);
}

function nodeOf(sim: Simulation, id: string, where: string): FlowNode {
  try {
    return sim.node(id);
  } catch {
    throw new Error(`attachSd: ${where}: no node "${id}" in the simulation`);
  }
}

function crewOf(sim: Simulation, c: unknown, where: string): Crew {
  if (c instanceof Crew) return c;
  if (typeof c !== 'string') throw new TypeError(`attachSd: ${where} must be a Crew or a crew's id`);
  const n = nodeOf(sim, c, where);
  if (!(n instanceof Crew)) throw new Error(`attachSd: ${where}: "${c}" is not a crew`);
  return n;
}

function sourceOf(s: unknown, scenario: AttachSdOptions['scenario'], where: string): Source {
  if (s instanceof Source) return s;
  if (typeof s !== 'string') throw new TypeError(`attachSd: ${where} must be a Source or a source's id`);
  if (!scenario) throw new Error(`attachSd: ${where}: to find source "${s}" by id, give the built scenario as the scenario option`);
  const n = scenario.nodes.get(s);
  if (!(n instanceof Source)) throw new Error(`attachSd: ${where}: ${n === undefined ? `no node "${s}" in the scenario` : `"${s}" is not a source`}`);
  return n;
}

interface SourceInternals {
  opts: SourceOptions;
  pending: LoadInit | null;
}

/**
 * A source whose rate is set at each sync step. Between sync steps the rate is
 * constant, so arrivals follow from the rate's running total: the next arrival
 * comes when the total since the last one reaches a draw from Exp(1) (or 1,
 * for even arrivals). A gap that would cross the next sync step stops there
 * with an arrival that makes nothing (its make returns null) and goes on at
 * the new rate. For random arrivals this is exact: a Poisson process with a
 * rate that changes at the sync steps.
 */
class DrivenSource {
  private rate = 0;
  private need = -1;
  private sum = 0;
  /** The arrival now scheduled only marks a sync step (`marked`); its make is to return null (`hollow`, cleared by make). */
  private marked = false;
  private hollow = false;
  private readonly own: SourceOptions;
  private warnedNeg = false;

  constructor(
    private readonly sim: Simulation,
    private readonly src: Source,
    private readonly perSec: number,
    private readonly mode: 'random' | 'even',
    private readonly syncDue: () => void,
    private readonly timeOf: (k: number) => number,
    private readonly nextSync: () => number,
  ) {
    if (driven.has(src)) throw new Error(`attachSd: source "${src.id}" is already driven by a model`);
    driven.add(src);
    const inner = src as unknown as SourceInternals;
    this.own = inner.opts;
    const make = this.own.make;
    inner.opts = {
      ...this.own,
      interval: (_s, rng) => this.gap(rng),
      make: (s, i, rng) => {
        if (this.hollow) {
          this.hollow = false;
          return null;
        }
        return make ? make(s, i, rng) : {};
      },
    };
    // Before its first arrival: that one only starts the rate's clock.
    if (src.count === 0 && sim.time <= (this.own.startAt ?? 0)) this.hollow = this.marked = true;
  }

  setRate(v: number): void {
    if (!(v >= 0)) {
      if (!this.warnedNeg) this.sim.warn(`attachSd: the arrival rate of source "${this.src.id}" is ${v}; it is taken as 0 while it is below 0`);
      this.warnedNeg = true;
      v = 0;
    }
    this.rate = v / this.perSec;
  }

  release(): void {
    (this.src as unknown as SourceInternals).opts = this.own;
    driven.delete(this.src);
  }

  private gap(rng: Rng): number {
    if (this.marked) {
      this.marked = false;
      // Its make wasn't called: the source was blocked, and counted a blocked arrival that wasn't one.
      if (this.hollow) {
        this.hollow = false;
        if ((this.src as unknown as SourceInternals).pending) this.sim.metrics.inc(`${this.src.id}.blocked`, -1);
      }
    } else this.need = -1;
    this.syncDue();
    if (this.need < 0) {
      this.need = this.mode === 'random' ? rng.exp(1) : 1;
      this.sum = 0;
    }
    const now = this.sim.time;
    let to = this.timeOf(this.nextSync()) - now;
    if (to <= 1e-9) to = this.timeOf(this.nextSync() + 1) - now;
    const left = this.need - this.sum;
    if (this.rate > 0 && left <= this.rate * to) {
      // Arrives before the next sync step.
      const g = left / this.rate;
      this.sum = this.need;
      return g;
    }
    this.sum += this.rate * to;
    this.hollow = true;
    this.marked = true;
    return to;
  }
}

interface CrewInternals {
  opts: CrewOptions;
}

/** A crew whose headcount is set at each sync step, through away windows of its own. */
class DrivenCrew {
  private readonly away: { person: number; from: number; to?: number }[];
  private readonly mine = new Set<object>();
  private readonly own: CrewOptions;
  private warnedOver = false;

  constructor(
    private readonly sim: Simulation,
    private readonly crew: Crew,
    private readonly round: 'nearest' | 'down' | 'up',
  ) {
    if (driven.has(crew)) throw new Error(`attachSd: crew "${crew.id}" is already driven by a model`);
    driven.add(crew);
    const inner = crew as unknown as CrewInternals;
    this.own = inner.opts;
    this.away = [...(this.own.away ?? [])];
    inner.opts = { ...this.own, away: this.away };
  }

  set(v: number, until: number): void {
    const size = this.crew.members.length;
    let n = this.round === 'down' ? Math.floor(v + 1e-9) : this.round === 'up' ? Math.ceil(v - 1e-9) : Math.round(v);
    if (!Number.isFinite(n)) n = 0;
    if (n > size && !this.warnedOver) {
      this.warnedOver = true;
      this.sim.warn(`attachSd: crew "${this.crew.id}" was asked for ${n} people but has ${size} (its size); it works with ${size}`);
    }
    n = Math.max(0, Math.min(size, n));
    const now = this.sim.time;
    // Windows that have ended are of no more use.
    for (let i = this.away.length - 1; i >= 0; i--) {
      const w = this.away[i]!;
      if (this.mine.has(w) && (w.to ?? Infinity) <= now) {
        this.away.splice(i, 1);
        this.mine.delete(w);
      }
    }
    for (let p = n; p < size; p++) {
      const w = { person: p, from: now, to: until };
      this.away.push(w);
      this.mine.add(w);
    }
  }

  release(): void {
    driven.delete(this.crew);
  }
}
