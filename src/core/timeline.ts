import { SIM_OPTIONS, Simulation, type SimulationOptions } from './simulation.js';
import { warnUnknownKeys } from './equipment/check.js';

/** Most checkpoints a timeline keeps: each one is a whole parked simulation in memory. */
const MAX_KEEP = 1000;

/** Builds a scenario into a fresh simulation. Must be deterministic: no Math.random, no wall-clock time. */
export type ScenarioBuilder<T = void> = (sim: Simulation) => T;

export interface CheckpointOptions {
  /** Seconds between checkpoints. */
  every: number;
  /** Checkpoints kept at most (1 to 1000: each is a whole simulation in memory); beyond this they are spaced further apart. Default 8. */
  keep?: number;
  /** Prepare checkpoints up to this time even before playback gets there. Default: the furthest time seen. */
  horizon?: number;
}

export interface TimelineOptions extends SimulationOptions {
  /**
   * Make backward seeks fast on long runs. A simulation's pending work holds
   * closures, so it cannot be copied; instead the timeline keeps spare runs
   * parked at checkpoint times, prepared with `warm()` (FlowView calls it when
   * the browser is idle). A backward seek continues from the nearest parked
   * run at or before the target instead of replaying from zero.
   */
  checkpoints?: CheckpointOptions;
}

interface Parked<T> {
  at: number;
  sim: Simulation;
  ctx: T;
}

/**
 * Seekable playback of a deterministic scenario. Seeking forward steps the
 * current run; seeking backward continues from a checkpoint, or rebuilds from
 * the seed and runs forward again. Because runs are deterministic, `seek(t)`
 * always shows the same state for the same `t`, which is what frame-by-frame
 * video rendering needs.
 */
export class Timeline<T = void> {
  private current!: Simulation;
  private ctx!: T;
  /** Number of times the scenario has been rebuilt from time 0 by a seek (for diagnostics). */
  rebuilds = 0;
  /** Number of backward seeks served from a checkpoint (for diagnostics). */
  restores = 0;
  private readonly parked: Parked<T>[] = [];
  /** Runs being advanced toward a checkpoint by warm(). */
  private readonly warming: Parked<T>[] = [];
  private furthest = 0;
  /** Build hooks, with how many times each was added. */
  private readonly setups = new Map<(sim: Simulation) => void, number>();

  constructor(
    private readonly build: ScenarioBuilder<T>,
    private readonly opts: TimelineOptions = {},
  ) {
    if (typeof build !== 'function') throw new TypeError('Timeline: the scenario builder must be a function (sim) => ...');
    const cp = opts.checkpoints;
    if (cp) {
      if (!(Number.isFinite(cp.every) && cp.every > 0)) throw new RangeError(`Timeline: checkpoints.every must be a positive number of seconds, got ${cp.every}`);
      if (cp.keep !== undefined && !(Number.isInteger(cp.keep) && cp.keep >= 1 && cp.keep <= MAX_KEEP)) throw new RangeError(`Timeline: checkpoints.keep must be a whole number from 1 to ${MAX_KEEP} (each checkpoint is a whole simulation kept in memory), got ${cp.keep}`);
      if (cp.horizon !== undefined && !(Number.isFinite(cp.horizon) && cp.horizon >= 0)) throw new RangeError(`Timeline: checkpoints.horizon must be a finite number of seconds, 0 or more, got ${cp.horizon}`);
    }
    this.reset();
    this.rebuilds = 1;
    const warn = (m: string) => this.current.warn(m);
    warnUnknownKeys(warn, 'Timeline', opts, [...SIM_OPTIONS, 'checkpoints']);
    if (cp) warnUnknownKeys(warn, 'Timeline checkpoints', cp, ['every', 'keep', 'horizon']);
  }

  /** The live simulation. Replaced on a backward seek, so don't hold on to it. */
  get sim(): Simulation {
    return this.current;
  }

  /** Whatever the builder returned (handles to equipment, for example). */
  get context(): T {
    return this.ctx;
  }

  get time(): number {
    return this.current.time;
  }

  /** Times of the checkpoints ready to use. */
  get checkpoints(): number[] {
    return this.parked.map((p) => p.at).sort((a, b) => a - b);
  }

  private fresh(): { sim: Simulation; ctx: T } {
    // Only the simulation's own options (a misspelt key is warned about once, by the constructor, not on every rebuild).
    const simOpts: Record<string, unknown> = {};
    for (const k of SIM_OPTIONS) if (k in this.opts) simOpts[k] = (this.opts as Record<string, unknown>)[k];
    const sim = new Simulation(simOpts as SimulationOptions);
    const ctx = this.build(sim);
    for (const f of this.setups.keys()) f(sim);
    return { sim, ctx };
  }

  /**
   * Run `fn` on every simulation this timeline builds from now on (including
   * spare runs for checkpoints), right after the scenario is built. Use it for
   * observers that must start at time 0 to be reproducible, such as monitors.
   * Also runs on the current simulation if it is still at time 0. Adding the
   * same function again doesn't run it twice; it counts, for `offBuild`.
   */
  onBuild(fn: (sim: Simulation) => void): void {
    const n = this.setups.get(fn) ?? 0;
    this.setups.set(fn, n + 1);
    if (n) return;
    if (this.current.time === 0) fn(this.current);
    // Spare runs built before this hook don't have it: rebuild them.
    this.parked.length = 0;
    this.warming.length = 0;
  }

  /**
   * Undo one `onBuild(fn)`: once it has been undone as often as it was added,
   * simulations built from then on don't run `fn`. Returns false if `fn` wasn't
   * added.
   */
  offBuild(fn: (sim: Simulation) => void): boolean {
    const n = this.setups.get(fn);
    if (!n) return false;
    if (n > 1) this.setups.set(fn, n - 1);
    else {
      this.setups.delete(fn);
      // Spare runs built with the hook still run it: rebuild them without.
      this.parked.length = 0;
      this.warming.length = 0;
    }
    return true;
  }

  /** Rebuild from scratch at time 0. */
  reset(): void {
    const f = this.fresh();
    this.current = f.sim;
    this.ctx = f.ctx;
    this.rebuilds++;
  }

  /** Move to simulation time `t` (in seconds): a finite number (a negative one is the start). */
  seek(t: number): Simulation {
    if (!(typeof t === 'number' && Number.isFinite(t))) throw new RangeError(`Timeline.seek: time must be a finite number of seconds, got ${t}`);
    if (t < this.current.time - this.current.dt / 2) {
      // Backward: the latest parked run at or before t, else from zero.
      let best = -1;
      for (let i = 0; i < this.parked.length; i++) {
        const p = this.parked[i]!;
        if (p.at <= t + 1e-9 && (best < 0 || p.at > this.parked[best]!.at)) best = i;
      }
      if (best >= 0) {
        const [p] = this.parked.splice(best, 1);
        this.current = p!.sim;
        this.ctx = p!.ctx;
        this.restores++;
      } else this.reset();
    }
    this.current.advanceTo(t);
    this.furthest = Math.max(this.furthest, this.current.time);
    return this.current;
  }

  /** The checkpoint times wanted now. */
  private wanted(): number[] {
    const c = this.opts.checkpoints;
    if (!c || !(c.every > 0)) return [];
    const horizon = Math.max(this.furthest, c.horizon ?? 0);
    const keep = Math.max(1, c.keep ?? 8);
    let every = c.every;
    while (Math.floor(horizon / every) > keep) every *= 2;
    const out: number[] = [];
    for (let at = every; at <= horizon + 1e-9; at += every) out.push(Math.round(at * 1e6) / 1e6);
    return out;
  }

  /**
   * Prepare checkpoints for a while: advances spare runs toward the wanted
   * checkpoint times, for at most `budgetMs` milliseconds. Returns true when
   * every wanted checkpoint is ready. Cheap to call often. Spare runs are
   * built one at a time inside the budget, so a call overruns it by at most
   * one scenario build or 250 simulation steps.
   */
  warm(budgetMs = 8): boolean {
    if (!(typeof budgetMs === 'number' && budgetMs >= 0)) throw new RangeError(`Timeline.warm: budgetMs must be a number of milliseconds, 0 or more, got ${budgetMs}`);
    const wanted = this.wanted();
    if (!wanted.length) return true;
    const want = new Set(wanted);
    // Drop parked runs no longer wanted (spacing changed).
    for (let i = this.parked.length - 1; i >= 0; i--) if (!want.has(this.parked[i]!.at)) this.parked.splice(i, 1);
    for (let i = this.warming.length - 1; i >= 0; i--) if (!want.has(this.warming[i]!.at)) this.warming.splice(i, 1);
    const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const end = now() + budgetMs;
    let missing: number[] | null = null;
    while (now() < end) {
      if (!this.warming.some((w) => want.has(w.at))) {
        // Start the nearest checkpoint not parked or under way.
        if (!missing) {
          const have = new Set([...this.parked, ...this.warming].map((p) => p.at));
          missing = wanted.filter((at) => !have.has(at));
        }
        const at = missing.shift();
        if (at === undefined) break;
        const f = this.fresh();
        this.warming.push({ at, sim: f.sim, ctx: f.ctx });
        continue;
      }
      // Nearest checkpoint first: short backward seeks are the common case.
      this.warming.sort((a, b) => a.at - b.at);
      const w = this.warming[0]!;
      if (!want.has(w.at)) {
        this.warming.shift();
        continue;
      }
      // Run in slices of at most 250 steps so the budget is respected.
      w.sim.advanceTo(w.at, 250);
      if (w.sim.time >= w.at - w.sim.dt / 2) {
        this.warming.shift();
        this.parked.push(w);
      }
    }
    const parked = new Set(this.parked.map((p) => p.at));
    return wanted.every((at) => parked.has(at));
  }

  /** Prepare every wanted checkpoint now (blocking). */
  warmAll(): void {
    while (!this.warm(1000)) {
      /* keep going */
    }
  }
}
