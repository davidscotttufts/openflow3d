import { Simulation, type SimulationOptions } from './simulation.js';

/** Builds a scenario into a fresh simulation. Must be deterministic: no Math.random, no wall-clock time. */
export type ScenarioBuilder<T = void> = (sim: Simulation) => T;

/**
 * Seekable playback of a deterministic scenario. Seeking forward steps the
 * current run; seeking backward rebuilds from the seed and runs forward again.
 * Because runs are deterministic, `seek(t)` always shows the same state for the
 * same `t`, which is what frame-by-frame video rendering needs.
 */
export class Timeline<T = void> {
  private current!: Simulation;
  private ctx!: T;
  /** Number of times the scenario has been rebuilt (for diagnostics). */
  rebuilds = 0;

  constructor(
    private readonly build: ScenarioBuilder<T>,
    private readonly opts: SimulationOptions = {},
  ) {
    this.reset();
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

  /** Rebuild from scratch at time 0. */
  reset(): void {
    this.current = new Simulation(this.opts);
    this.ctx = this.build(this.current);
    this.rebuilds++;
  }

  /** Move to simulation time `t` (in seconds). */
  seek(t: number): Simulation {
    if (t < this.current.time - this.current.dt / 2) this.reset();
    this.current.advanceTo(t);
    return this.current;
  }
}
