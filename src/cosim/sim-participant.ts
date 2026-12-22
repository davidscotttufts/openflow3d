// openflow3d itself as a co-simulation participant. It drives the ordinary
// Simulation API from outside (step, tracks, failures, metrics): nothing in
// the engine changes, and a model run through it gives the same results as
// one run on its own while no input changes.
//
// Saving and restoring state uses determinism instead of a snapshot of the
// engine: a state is the step count plus the inputs set so far, and restoring
// one rebuilds the model from its seed and replays those inputs at the same
// steps. That is exact, and costs a re-run from time 0 (see docs/cosim.md).
import { failures } from '../core/failures.js';
import type { FlowNode, Load } from '../core/load.js';
import { Simulation } from '../core/simulation.js';
import { Source, type SourceOptions } from '../core/equipment/source.js';
import { Station } from '../core/equipment/station.js';
import { type Router, Track } from '../core/track.js';
import type { BuiltScenario } from '../scenario/assemble.js';
import { buildScenario } from '../scenario/build.js';
import { assertScenario } from '../scenario/validate.js';
import type { CosimBind, CosimModel, CosimValue, CosimVariable } from './model.js';
import { BIND_FIELDS } from './model.js';
import { CosimError, type CosimStepResult, ParticipantBase } from './participant.js';

/** What `SimParticipant` builds: the simulation and, when there is one, the scenario built in it (for KPIs). */
export interface SimBuild {
  sim: Simulation;
  built?: BuiltScenario;
}

export interface SimParticipantOptions {
  /** Instance name. Default "openflow3d". */
  name?: string;
  /** The variables and what each is bound to (`bind`). */
  model: CosimModel;
  /** A scenario (JSON) to build. Give this or `create`. */
  scenario?: unknown;
  /** Seed for `scenario`. Default the scenario's own, else 1. */
  seed?: number;
  /** Builds the model in a new simulation; called again, the same way, to restore a state. Give this or `scenario`. */
  create?: () => SimBuild;
}

/** One input set: the step count it applies from, the variable and the value. */
type LogEntry = readonly [step: number, name: string, value: CosimValue];

interface Extra {
  step: number;
  log: LogEntry[];
  len: number;
}

/** A track whose entering loads are watched. */
class EntryWatch {
  private present = new Set<number>();
  entered = 0;
  last: { id: number; length: number; width: number; height: number; speed: number } | null = null;
  constructor(readonly track: Track) {}

  poll(): void {
    const loads = this.track.loads;
    let fresh: Load | null = null;
    let n = 0;
    const now = new Set<number>();
    for (const l of loads) {
      now.add(l.id);
      if (!this.present.has(l.id)) {
        n++;
        // The furthest back of the new ones is the one that came in last.
        fresh = l;
      }
    }
    this.present = now;
    if (n) {
      this.entered += n;
      const l = fresh as Load;
      this.last = { id: l.id, length: l.length, width: l.width, height: l.height, speed: this.track.speed };
    }
  }
}

/** The tightest bend of a track's path, in metres, from its points (0 when it is straight). */
export function trackBendRadius(track: Track): number {
  const p = track.path.points;
  let r = Infinity;
  for (let i = 1; i + 1 < p.length; i++) {
    const a = p[i - 1]!;
    const b = p[i]!;
    const c = p[i + 1]!;
    // In plan (x, z): the circle through three points.
    const ab = Math.hypot(b.x - a.x, b.z - a.z);
    const bc = Math.hypot(c.x - b.x, c.z - b.z);
    const ca = Math.hypot(a.x - c.x, a.z - c.z);
    const cross = Math.abs((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x));
    if (cross < 1e-9 * ab * bc || ab < 1e-9 || bc < 1e-9) continue;
    r = Math.min(r, (ab * bc * ca) / (2 * cross));
  }
  return Number.isFinite(r) ? r : 0;
}

interface Bound {
  get(): CosimValue;
  set?(v: CosimValue): void;
}

/**
 * openflow3d as a co-simulation participant (FMI 3.0 Co-Simulation
 * concepts): its inputs set track speeds, conveyors running, diverts,
 * equipment up or down and source rates; its outputs read counts, zones,
 * the loads that enter a track, stations, counters and KPIs, as the model
 * description's `bind`s say. Step sizes are whole multiples of the
 * simulation's step `dt`. With `earlyReturnAllowed`, a step ends at the
 * first simulation step in which an `earlyReturn` output changed.
 */
export class SimParticipant extends ParticipantBase {
  private readonly create: () => SimBuild;
  private build!: SimBuild;
  private bound = new Map<string, Bound>();
  private watches = new Map<Track, EntryWatch>();
  private log: LogEntry[] = [];
  private readonly early: string[];
  private readonly outputs: string[];

  constructor(opts: SimParticipantOptions) {
    if (!opts || typeof opts !== 'object') throw new TypeError('SimParticipant: options must be an object with model and scenario (or create)');
    for (const k of Object.keys(opts)) if (!['name', 'model', 'scenario', 'seed', 'create'].includes(k)) throw new TypeError(`SimParticipant: unknown option "${k}"; allowed: name, model, scenario, seed, create`);
    if ((opts.scenario === undefined) === (opts.create === undefined)) throw new TypeError('SimParticipant: give scenario (JSON) or create (a function that builds the simulation), not both or neither');
    if (opts.create !== undefined && typeof opts.create !== 'function') throw new TypeError('SimParticipant: create must be a function returning { sim, built? }');
    let create = opts.create;
    if (opts.scenario !== undefined) {
      const spec = assertScenario(opts.scenario);
      if (opts.seed !== undefined && !Number.isSafeInteger(opts.seed)) throw new TypeError(`SimParticipant: seed must be a whole number, got ${opts.seed}`);
      const seed = opts.seed ?? spec.seed ?? 1;
      create = () => {
        const sim = new Simulation({ seed, dt: spec.dt, streams: spec.streams });
        return { sim, built: buildScenario(sim, spec) };
      };
    } else if (opts.seed !== undefined) throw new TypeError('SimParticipant: seed is for scenario; with create, seed the simulation you build');
    const model = opts.model;
    const name = opts.name ?? 'openflow3d';
    super(name, model);
    for (const v of this.model.variables) if (!v.bind) throw new CosimError(`${this.name}: variable "${v.name}" has no bind: say what it reads or sets in the model`);
    this.create = create as () => SimBuild;
    this.early = this.model.variables.filter((v) => v.earlyReturn).map((v) => v.name);
    this.outputs = this.model.variables.filter((v) => v.causality === 'output').map((v) => v.name);
    this.rebuild();
    (this as { model: CosimModel }).model = {
      ...this.model,
      capabilities: { canGetAndSetState: true, mightReturnEarly: this.early.length > 0, fixedInternalStepSize: this.sim.dt },
    };
    this.updateNow();
  }

  /** The live simulation. Replaced when a state is restored, so don't hold on to it. */
  get sim(): Simulation {
    return this.build.sim;
  }

  /** The scenario built in it, when it was built from one. */
  get built(): BuiltScenario | undefined {
    return this.build.built;
  }

  private rebuild(): void {
    const b = this.create();
    if (!b || !(b.sim instanceof Simulation)) throw new CosimError(`${this.name}: create must return { sim, built? } with a Simulation`);
    if (b.sim.stepCount !== 0) throw new CosimError(`${this.name}: create must return a simulation that has not run yet (it is at step ${b.sim.stepCount})`);
    this.build = b;
    this.watches = new Map();
    this.bound = new Map();
    for (const v of this.model.variables) this.bound.set(v.name, this.bind(v));
  }

  private node(id: string, v: CosimVariable): FlowNode | undefined {
    return this.build.built?.nodes.get(id) ?? (this.sim.hasId(id) ? safeNode(this.sim, id) : undefined);
  }

  private bind(v: CosimVariable): Bound {
    const b = v.bind as CosimBind;
    const where = `${this.name}: variable "${v.name}"`;
    const sim = this.sim;
    if (b.track !== undefined) {
      const t = this.node(b.track, v);
      if (!(t instanceof Track)) throw new CosimError(`${where}: "${b.track}" is ${t ? 'not a track' : 'not in the model'}`);
      return this.bindTrack(t, b, where);
    }
    if (b.equipment !== undefined) {
      const why = failures(sim).check(b.equipment);
      if (why !== null) throw new CosimError(`${where}: ${why}`);
      const id = b.equipment;
      return { get: () => failures(this.sim).isDown(id), set: (x) => failures(this.sim).set(id, x as boolean) };
    }
    if (b.source !== undefined) {
      const src = this.findSource(b.source);
      if (!src) throw new CosimError(`${where}: no source "${b.source}" in the model`);
      if (b.field === 'count') return { get: () => src.count };
      const opts = (src as unknown as { opts: SourceOptions }).opts;
      const base = opts.interval;
      let factor = 1;
      return {
        get: () => factor,
        set: (x) => {
          factor = x as number;
          const f = factor;
          // The next gap drawn is the source's own divided by the factor; one already scheduled stays.
          (src as unknown as { opts: SourceOptions }).opts = { ...opts, interval: typeof base === 'number' ? base / f : (s, rng) => base(s, rng) / f };
        },
      };
    }
    if (b.station !== undefined) {
      const st = this.node(b.station, v);
      if (!(st instanceof Station)) throw new CosimError(`${where}: "${b.station}" is ${st ? 'not a station' : 'not in the model'}`);
      return b.field === 'occupancy' ? { get: () => st.occupancy } : { get: () => st.down };
    }
    if (b.counter !== undefined) {
      const c = b.counter;
      return { get: () => this.sim.metrics.count(c) };
    }
    if (b.kpi !== undefined) {
      const k = this.build.built?.kpis.find((x) => x.name === b.kpi);
      if (!k) throw new CosimError(`${where}: no KPI "${b.kpi}" in the scenario${this.build.built ? ` (it has ${this.build.built.kpis.map((x) => `"${x.name}"`).join(', ') || 'none'})` : ' (create returned no built scenario)'}`);
      return {
        get: () => {
          const x = k.value(this.sim);
          return Number.isFinite(x) ? x : 0;
        },
      };
    }
    throw new CosimError(`${where}: bind names nothing (${Object.keys(BIND_FIELDS).join(', ')})`);
  }

  private findSource(id: string): Source | undefined {
    const n = this.build.built?.nodes.get(id) as unknown;
    if (n instanceof Source) return n;
    // Built in code: sources are registered as steppers.
    const steppers = (this.sim as unknown as { steppers: readonly unknown[] }).steppers;
    return steppers.find((s): s is Source => s instanceof Source && s.id === id);
  }

  private watch(t: Track): EntryWatch {
    let w = this.watches.get(t);
    if (!w) {
      w = new EntryWatch(t);
      w.poll();
      // Loads already on it at the start are not counted as entering.
      w.entered = 0;
      w.last = null;
      this.watches.set(t, w);
    }
    return w;
  }

  private bindTrack(t: Track, b: CosimBind, where: string): Bound {
    switch (b.field) {
      case 'speed':
        return { get: () => t.speed, set: (x) => (t.speed = x as number) };
      case 'running':
        return { get: () => t.running, set: (x) => (t.running = x as boolean) };
      case 'divert': {
        let pick = -1;
        let own: Router | undefined;
        let wrapped = false;
        const sim = this.sim;
        const wrapper: Router = (load, tr, s) => {
          if (pick >= 0) return tr.exits[pick] ?? null;
          if (own) return own(load, tr, s);
          tr.router = undefined;
          try {
            return sim.route(tr, load);
          } finally {
            tr.router = wrapper;
          }
        };
        return {
          get: () => pick,
          set: (x) => {
            pick = x as number;
            if (!wrapped && pick >= 0) {
              own = t.router;
              t.router = wrapper;
              wrapped = true;
            }
          },
        };
      }
      case 'loads':
        return { get: () => t.loads.length };
      case 'blocked':
        return { get: () => t.blocked };
      case 'occupied': {
        const at = b.at as number;
        if (at > t.path.length + 1e-9) throw new CosimError(`${where}: at ${at} m is past the end of "${t.id}" (${+t.path.length.toFixed(3)} m long)`);
        const half = (b.zone ?? 0) / 2;
        return { get: () => t.loads.some((l) => l.s + l.length / 2 >= at - half && l.s - l.length / 2 <= at + half) };
      }
      case 'radius': {
        const r = trackBendRadius(t);
        return { get: () => r };
      }
      default: {
        const w = this.watch(t);
        const f = b.field;
        if (f === 'entered') return { get: () => w.entered };
        if (f === 'lastLoad') return { get: () => w.last?.id ?? 0 };
        if (f === 'lastLength') return { get: () => w.last?.length ?? 0 };
        if (f === 'lastWidth') return { get: () => w.last?.width ?? 0 };
        if (f === 'lastHeight') return { get: () => w.last?.height ?? 0 };
        return { get: () => w.last?.speed ?? 0 };
      }
    }
  }

  protected override checkInput(name: string, value: CosimValue): string | null {
    const b = this.vars.get(name)?.bind as CosimBind;
    if (b.field === 'speed' && !((value as number) >= 0 && (value as number) <= 100)) return `must be from 0 to 100 (m/s), got ${value}`;
    if (b.field === 'rateFactor' && !((value as number) > 0)) return `must be more than 0, got ${value}`;
    if (b.field === 'divert') {
      const t = this.node(b.track as string, this.vars.get(name) as CosimVariable) as Track;
      if (!((value as number) >= -1 && (value as number) < t.exits.length)) return `must be -1 (the model's own routing) or an exit of "${t.id}" from 0 to ${t.exits.length - 1}, got ${value}`;
    }
    return null;
  }

  protected override onSet(name: string, value: CosimValue): void {
    this.log.push([this.sim.stepCount, name, value]);
    this.bound.get(name)?.set?.(value);
  }

  protected override onEnterInitialization(startTime: number): void {
    if (startTime !== 0) throw new CosimError(`${this.name}: an openflow3d participant starts at time 0, got startTime ${startTime}`);
    // Inputs start at their start values (FMI 3.0): set them in the model.
    for (const v of this.model.variables) if (v.causality === 'input' && !this.log.some((e) => e[1] === v.name)) this.onSet(v.name, this.value(v.name));
  }

  private updateNow(): void {
    for (const n of this.outputs) this.output(n, (this.bound.get(n) as Bound).get());
  }

  protected override updateOutputs(): void {
    this.updateNow();
  }

  private poll(): void {
    for (const w of this.watches.values()) w.poll();
  }

  protected advance(t: number, h: number, earlyReturnAllowed: boolean): CosimStepResult {
    const dt = this.sim.dt;
    const n = Math.round(h / dt);
    if (n < 1 || Math.abs(n * dt - h) > 1e-9 * Math.max(1, h)) throw new CosimError(`${this.name}: stepSize ${h} s is not a whole number of simulation steps (dt ${dt} s)`);
    const watch = this.early.map((e) => this.bound.get(e) as Bound);
    const before = watch.map((b) => b.get());
    for (let i = 0; i < n; i++) {
      this.sim.step();
      this.poll();
      if (earlyReturnAllowed && i < n - 1 && watch.some((b, j) => b.get() !== before[j])) {
        this.time = this.sim.time;
        return { earlyReturn: true, lastSuccessfulTime: this.time, eventHandlingNeeded: true, terminateSimulation: false };
      }
    }
    // Time from the step count, as the simulation keeps it; the master's time within rounding.
    this.time = t + h;
    // Whether or not it could return early: an earlyReturn output changed during the step.
    const changed = watch.some((b, j) => b.get() !== before[j]);
    return { earlyReturn: false, lastSuccessfulTime: this.time, eventHandlingNeeded: changed, terminateSimulation: false };
  }

  protected override saveExtra(): Extra {
    return { step: this.sim.stepCount, log: this.log, len: this.log.length };
  }

  protected override restoreExtra(extra: unknown, time: number): void {
    const e = extra as Extra;
    if (e.log === this.log && e.len === this.log.length && e.step === this.sim.stepCount) return;
    // A new branch of inputs from here on: the saved log is never changed.
    const log = e.log.slice(0, e.len);
    this.rebuild();
    this.log = [];
    let i = 0;
    const apply = (step: number) => {
      for (; i < log.length && (log[i] as LogEntry)[0] <= step; i++) {
        const [s, name, value] = log[i] as LogEntry;
        this.log.push([s, name, value]);
        this.bound.get(name)?.set?.(value);
      }
    };
    while (this.sim.stepCount < e.step) {
      apply(this.sim.stepCount);
      this.sim.step();
      this.poll();
    }
    apply(e.step);
    if (Math.abs(this.sim.time - time) > this.sim.dt / 2) throw new CosimError(`${this.name}: restoring reached ${this.sim.time} s, not ${time} s`);
  }
}

function safeNode(sim: Simulation, id: string): FlowNode | undefined {
  try {
    return sim.node(id);
  } catch {
    return undefined;
  }
}
