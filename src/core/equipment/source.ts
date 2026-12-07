import type { FlowNode, LoadInit } from '../load.js';
import type { Simulation } from '../simulation.js';

export interface SourceOptions {
  id: string;
  /** Where new loads are placed (usually the start of a track). */
  output: FlowNode;
  /** Seconds between arrivals: a constant, or a function (e.g. `sim => sim.rng.exp(10)`). */
  interval: number | ((sim: Simulation) => number);
  /** Describe the next load; return null to skip this arrival. Default: a plain load. */
  make?: (sim: Simulation, index: number) => LoadInit | null;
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

  constructor(
    readonly sim: Simulation,
    private readonly opts: SourceOptions,
  ) {
    this.id = opts.id;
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
    return typeof i === 'number' ? i : i(this.sim);
  }

  private arrive(): void {
    if (this.stopped) return;
    const limit = this.opts.limit ?? Infinity;
    if (this.created + (this.pending ? 1 : 0) >= limit) return;
    if (this.pending) {
      this.sim.metrics.inc(`${this.id}.blocked`);
    } else {
      const init = this.opts.make ? this.opts.make(this.sim, this.created + 1) : {};
      if (init) this.pending = init;
      this.tryRelease();
    }
    this.sim.schedule(Math.max(1e-6, this.nextInterval()), () => this.arrive());
  }

  private tryRelease(): void {
    const init = this.pending;
    if (!init) return;
    const length = init.length ?? 0.6;
    if (!this.opts.output.canAccept({ length })) return;
    this.pending = null;
    this.created++;
    const load = this.sim.createLoad(init, this.id);
    this.opts.output.accept(load);
  }

  step(): void {
    if (this.pending) this.tryRelease();
  }
}
