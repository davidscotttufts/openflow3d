// explainBottleneck: what limits a site's throughput, with its operations file (booked trucks, shifts, pick areas),
// the same steps and result as the MCP server's explain_bottleneck given `operations`, and as the assistant's tool
// (runSimulationTool('explain_bottleneck', …), a scenario alone) without them.
import { checkToolArguments, explainRun, warmupWithin } from '../assistant/tools.js';
import { assertKnownKeys } from '../core/keys.js';
import { Simulation } from '../core/simulation.js';
import { buildScenario } from '../scenario/build.js';
import { ScenarioError } from '../scenario/error.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { validateScenario } from '../scenario/validate.js';
import { buildSite } from './build-site.js';
import type { OperationsSpec } from './spec.js';
import { validateOperations } from './validate.js';

/** Options of `explainBottleneck`, as the tool's arguments. */
export interface ExplainBottleneckOptions {
  /** Random seed. Default the scenario's. */
  seed?: number;
  /** Seconds to simulate. Default the scenario's duration, else 3600. */
  duration?: number;
  /** Seconds at the start that are not measured. Default 0. */
  warmup?: number;
  /** "separate" puts demand and failures on their own random streams. Default the scenario's. */
  streams?: 'shared' | 'separate';
  /** Sampling interval of the shifting-bottleneck method, seconds. Default 60. */
  interval?: number;
}

/** What `explainBottleneck` finds: the fields of the explain_bottleneck tool's result. */
export interface BottleneckExplanation {
  /** A short explanation in English, with the next constraint. */
  explanation: string;
  /** False when a backlog grows, arrivals are dropped, or more than 10 orders are open at the end and more are open than completed. */
  keepingUp: boolean;
  /** Seconds measured: the duration less the warm-up. */
  measured: number;
  seed: number;
  duration: number;
  warmup: number;
  streams: 'shared' | 'separate';
  /** Shifting-bottleneck shares, largest first: of the time measured, how long each part was the bottleneck (alone, shifting), and how busy it was. */
  bottlenecks: { id: string; total: number; sole: number; shifting: number; busy: number }[];
  /** The busiest parts after the warm-up, busy share 0 to 1. */
  busiest: { id: string; busy: number }[];
  /** Every KPI of both files, over the measured period. */
  kpis: Record<string, number>;
}

/**
 * Find what limits a site's throughput: run the scenario with its operations file (or alone, when `operations` is
 * undefined) and give the utilisation of every part after the warm-up, the shifting-bottleneck shares and a short
 * explanation. The same steps and result as the MCP server's explain_bottleneck with `operations`. Deterministic.
 * Throws a ScenarioError when either file is invalid.
 */
export function explainBottleneck(scenario: unknown, operations?: unknown, options: ExplainBottleneckOptions = {}): BottleneckExplanation {
  assertKnownKeys(options, ['seed', 'duration', 'warmup', 'streams', 'interval'], 'explainBottleneck');
  checkToolArguments('explain_bottleneck', options);
  const issues = operations === undefined ? validateScenario(scenario) : validateOperations(operations, scenario);
  if (issues.length) throw new ScenarioError(issues);
  const o = options;
  const spec = (o.streams === undefined ? scenario : { ...(scenario as object), streams: o.streams }) as ScenarioSpec;
  const sim = new Simulation({ seed: o.seed ?? spec.seed, dt: spec.dt, streams: spec.streams });
  const built = operations === undefined ? buildScenario(sim, spec) : buildSite(sim, spec, operations as OperationsSpec);
  const end = o.duration ?? spec.duration ?? 3600;
  return explainRun(sim, built, end, warmupWithin(o.warmup ?? 0, end), o.interval ?? 60) as BottleneckExplanation;
}
