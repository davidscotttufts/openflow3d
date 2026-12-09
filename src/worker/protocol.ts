/** A run request sent to a scenario worker. */
export interface RunRequest {
  of3dRun: 1;
  id: number;
  /** A scenario (validated in the worker). */
  scenario: unknown;
  /** Seconds to simulate. Default: the scenario's duration, else 3600. */
  duration?: number;
  /** Override the scenario's seed (for replications). */
  seed?: number;
  /** Seconds at the start that the scenario's KPIs ignore (see `ReplicateOptions.warmup`). Default 0. */
  warmup?: number;
  /** Random streams, overriding the scenario's `streams`. */
  streams?: 'shared' | 'separate';
  /** Also return every counter. Default false. */
  counters?: boolean;
}

/** What a run gives back. */
export interface RunResult {
  /** The scenario's KPIs at the end of the run, in order. */
  kpis: { name: string; value: number }[];
  /** Simulated seconds. */
  time: number;
  /** The seed the run used (the request's, else the scenario's), so results can be paired by seed in any order. */
  seed?: number;
  /** Wall-clock milliseconds the run took in the worker. */
  ms: number;
  counters?: Record<string, number>;
}

export type RunReply = { of3dRun: 1; id: number; ok: true; result: RunResult } | { of3dRun: 1; id: number; ok: false; error: string };
