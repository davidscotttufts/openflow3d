import type { FlowNode, LoadInit } from '../load.js';
import type { Rng } from '../rng.js';
import type { Simulation } from '../simulation.js';
import { assertCapacity, assertNonNegative } from './check.js';

export interface SourceOptions {
  id: string;
  /** Where new loads are placed (usually the start of a track). */
  output: FlowNode;
  /**
   * Seconds between arrivals: a constant, or a function (e.g. `(sim, rng) => rng.exp(10)`).
   * `rng` is the source's own generator (`source.rng`): draw from it rather than
   * `sim.rng` so `streams: 'separate'` keeps arrivals apart from other draws.
   * Infinity means no more arrivals.
   */
  interval: number | ((sim: Simulation, rng: Rng) => number);
  /** Describe the next load; return null to skip this arrival. Default: a plain load. */
  make?: (sim: Simulation, index: number, rng: Rng) => LoadInit | null;
  /** Stop after creating this many loads. Default unlimited. */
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
  private created = 0;
  private stopped = false;
  /** Generator for this source's draws: `sim.rngFor('demand:<id>')` (`sim.rng` unless streams are separate). */
  readonly rng: Rng;

  constructor(
    readonly sim: Simulation,
    private readonly opts: SourceOptions,
  ) {
    this.id = opts.id;
    this.rng = sim.rngFor(`demand:${opts.id}`);
    if (typeof opts.interval === 'number') assertCapacity(opts.id, 'interval', opts.interval); // Infinity: one arrival only
    assertCapacity(opts.id, 'limit', opts.limit);
    assertNonNegative(opts.id, 'startAt', opts.startAt);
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

  private nextInterval(): number {
    const i = this.opts.interval;
    return typeof i === 'number' ? i : i(this.sim, this.rng);
  }

  private arrive(): void {
    if (this.stopped) return;
    const limit = this.opts.limit ?? Infinity;
    if (this.created + (this.pending ? 1 : 0) >= limit) return;
    if (this.pending) {
      this.sim.metrics.inc(`${this.id}.blocked`);
    } else {
      const init = this.opts.make ? this.opts.make(this.sim, this.created + 1, this.rng) : {};
      if (init) this.pending = init;
      this.tryRelease();
    }
    const gap = this.nextInterval();
    if (gap === Infinity) return; // no more arrivals
    if (Number.isNaN(gap) || gap === -Infinity) throw new Error(`Source "${this.id}": interval must be a number of seconds, got ${gap}`);
    this.sim.schedule(Math.max(1e-6, gap), () => this.arrive());
  }

  private tryRelease(): void {
    const init = this.pending;
    if (!init) return;
    // The size the load will have (Load's defaults), so outputs that pack by size can judge it.
    if (!this.opts.output.canAccept({ length: init.length ?? 0.6, width: init.width ?? 0.4, height: init.height ?? 0.3 })) return;
    this.pending = null;
    this.created++;
    const load = this.sim.createLoad(init, this.id);
    this.opts.output.accept(load);
  }

  step(): void {
    if (this.pending) this.tryRelease();
  }
}
