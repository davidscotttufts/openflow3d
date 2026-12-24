import type { FlowNode, LoadInit } from '../load.js';
import type { Rng } from '../rng.js';
import type { Simulation } from '../simulation.js';
import { Track } from '../track.js';
import { assertId, assertInteger, assertNode, assertNonNegative, warnUnknownKeys } from './check.js';

/** Shortest gap between arrivals, in seconds: a shorter one (0 included) is kept as this. */
const MIN_GAP = 1e-6;

export interface SourceOptions {
  id: string;
  /** Where new loads are placed (usually the start of a track). Required. */
  output: FlowNode;
  /**
   * Seconds between arrivals: a constant, or a function (e.g. `(sim, rng) => rng.exp(10)`).
   * `rng` is the source's own generator (`source.rng`): draw from it rather than
   * `sim.rng`, so that arrivals stay apart from other draws.
   * Infinity means no more arrivals. A function that returns 0 a thousand times in a row throws.
   * Gaps shorter than 1 µs (0 included) are kept as 1 µs, so a source makes at most
   * a million loads a second; a constant interval below 1 µs throws.
   */
  interval: number | ((sim: Simulation, rng: Rng) => number);
  /** Describe the next load; return null to skip this arrival. Default: a plain load. */
  make?: (sim: Simulation, index: number, rng: Rng) => LoadInit | null;
  /** Stop after creating this many loads: a whole number, 1 or more. Default unlimited. */
  limit?: number;
  /** Time of the first arrival. Default 0. */
  startAt?: number;
}

/**
 * Creates loads at intervals and places them on its output. If the output has no
 * room, the arrival waits (the source is blocked) and later arrivals are dropped
 * until it clears; dropped arrivals are counted in `<id>.blocked`.
 */
export class Source {
  readonly id: string;
  private pending: LoadInit | null = null;
  /** Gaps of 0 in a row: a function that always returns 0 would run the source every microsecond. */
  private zeros = 0;
  private created = 0;
  private stopped = false;
  private factor = 1;
  private over: Partial<Pick<SourceOptions, 'interval' | 'make'>> | null = null;
  /** Generator for this source's draws: `sim.rngFor('demand:<id>')` (`sim.rng` with `streams: 'shared'`). */
  readonly rng: Rng;

  constructor(
    readonly sim: Simulation,
    private readonly opts: SourceOptions,
  ) {
    this.id = assertId('Source', opts);
    warnUnknownKeys((m) => sim.warn(m), `Source "${opts.id}"`, opts, ['id', 'output', 'interval', 'make', 'limit', 'startAt']);
    assertNode(opts.id, 'output', opts.output);
    // Infinity: one arrival only. NaN, 0 and gaps under 1 µs throw.
    if (typeof opts.interval === 'number') {
      if (!(opts.interval >= MIN_GAP)) throw new Error(`"${opts.id}": interval must be at least 1e-6 s (got ${opts.interval})`);
    } else if (typeof opts.interval !== 'function') throw new TypeError(`"${opts.id}": interval is required: a number of seconds or a function (got ${opts.interval === undefined ? 'nothing' : typeof opts.interval})`);
    if (opts.make !== undefined && typeof opts.make !== 'function') throw new TypeError(`"${opts.id}": make must be a function`);
    if (opts.limit !== Infinity) assertInteger(opts.id, 'limit', opts.limit);
    this.rng = sim.rngFor(`demand:${opts.id}`);
    assertNonNegative(opts.id, 'startAt', opts.startAt);
    if (opts.output instanceof Track) {
      opts.output['sourceFed'] = true;
      sim.invalidateRoutes();
    }
    sim.add(this);
    sim.at(opts.startAt ?? 0, () => this.arrive());
  }

  /** Number of loads created so far. */
  get count(): number {
    return this.created;
  }

  stop(): void {
    this.stopped = true;
  }

  /** The factor set by `setRate`. 1 unless changed. */
  get rateFactor(): number {
    return this.factor;
  }

  /**
   * Arrivals `factor` times as often from now: every gap drawn after this is
   * the source's own divided by `factor` (an arrival already scheduled keeps
   * its time), though never below 1e-6 s. `factor` is more than 0; 1 goes back
   * to the source's own rate.
   * Co-simulation and system dynamics drive sources through this and `override`.
   */
  setRate(factor: number): void {
    if (!(typeof factor === 'number' && factor > 0 && Number.isFinite(factor))) throw new RangeError(`Source "${this.id}": setRate needs a factor > 0, got ${factor}`);
    this.factor = factor;
  }

  /**
   * Draw the gaps between arrivals (`interval`) or describe the loads (`make`)
   * some other way from now, in place of the source's own; `null` goes back to
   * the source's own. Each works as the option of the same name; one left out
   * stays the source's own. `setRate` still divides the gaps.
   */
  override(over: Partial<Pick<SourceOptions, 'interval' | 'make'>> | null): void {
    if (over === null) {
      this.over = null;
      return;
    }
    const i = over?.interval;
    const bad = typeof over === 'object' ? Object.keys(over).find((k) => k !== 'interval' && k !== 'make') : String(over);
    if (bad !== undefined || (i !== undefined && !(typeof i === 'function' || i >= MIN_GAP)) || (over.make !== undefined && typeof over.make !== 'function'))
      throw new TypeError(`Source "${this.id}": override takes { interval?, make? } (a function or at least 1e-6 s, and a function) or null${bad ? `, not "${bad}"` : ''}`);
    this.over = { ...over };
  }

  private nextInterval(): number {
    const i = this.over?.interval ?? this.opts.interval;
    const gap = typeof i === 'number' ? i : i(this.sim, this.rng);
    // Divided by setRate's factor, but a positive gap never below the smallest a source takes. A gap of 0, a
    // negative one or NaN goes through as it is, so arrive() still refuses it or counts it as it does without a factor.
    if (this.factor === 1) return gap;
    const g = gap / this.factor;
    return g > 0 ? Math.max(MIN_GAP, g) : g;
  }

  private arrive(): void {
    if (this.stopped) return;
    const limit = this.opts.limit ?? Infinity;
    if (this.created + (this.pending ? 1 : 0) >= limit) return;
    if (this.pending) {
      this.sim.metrics.inc(`${this.id}.blocked`);
    } else {
      const make = this.over?.make ?? this.opts.make;
      const init = make ? make(this.sim, this.created + 1, this.rng) : {};
      if (init !== null && init !== undefined && (typeof init !== 'object' || Array.isArray(init))) throw new TypeError(`Source "${this.id}": make must return an object or null (got ${JSON.stringify(init)})`);
      if (init) this.pending = init;
      this.tryRelease();
    }
    const gap = this.nextInterval();
    if (gap === Infinity) return; // no more arrivals
    if (!(typeof gap === 'number' && gap >= 0)) throw new Error(`Source "${this.id}": interval must be a number of seconds, 0 or more, got ${gap}`);
    this.zeros = gap > 0 ? 0 : this.zeros + 1;
    if (this.zeros >= 1000) throw new Error(`Source "${this.id}": interval returned 0 1000 times in a row`);
    this.sim.schedule(Math.max(MIN_GAP, gap), () => this.arrive());
  }

  private tryRelease(): void {
    const init = this.pending;
    if (!init) return;
    // The size the load will have (Load's defaults), so outputs that pack by size can judge it.
    const size = { length: init.length ?? 0.6, width: init.width ?? 0.4, height: init.height ?? 0.3 };
    const out = this.opts.output;
    // Onto a track that other tracks lead into too: not into a load just coming off one of them.
    if (!out.canAccept(size) || (out instanceof Track && !out['feedersClear'](size))) return;
    this.pending = null;
    this.created++;
    const load = this.sim.createLoad(init, this.id);
    this.opts.output.accept(load);
  }

  step(): void {
    if (this.pending) this.tryRelease();
  }
}
