import { type DecisionVariable, type EvaluateOptions, type Evaluation, type OptimizeOptions, type OptimizeResult, type RunCandidate, evaluateWith, optimizeWith } from '../ai/optimize.js';
import { assertKnownKeys } from '../core/keys.js';
import { Simulation } from '../core/simulation.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { runMeasured } from '../scenario/warmup.js';
import { buildSite } from './build-site.js';
import { assertOperations } from './validate.js';

/** A scenario and how it is run. */
export interface Site {
  scenario: unknown;
  operations: unknown;
}

/** Both files as one, which is what a variable's path looks into. Checked before the first run. */
function joined(site: Site, who: string): unknown {
  assertKnownKeys(site, ['scenario', 'operations'], `${who}: site`, 'key');
  assertOperations(site.operations, site.scenario);
  return { ...(site.scenario as object), operations: site.operations };
}

const run: RunCandidate = (both, seed, duration, warmup = 0) => {
  const { operations, ...rest } = both as Record<string, unknown>;
  // Again for each candidate: a value can make a file invalid.
  const ops = assertOperations(operations, rest);
  const scenario = rest as unknown as ScenarioSpec;
  const sim = new Simulation({ seed, dt: scenario.dt, streams: scenario.streams });
  const built = buildSite(sim, scenario, ops);
  const values = runMeasured(sim, built, built.kpis, duration ?? scenario.duration ?? 3600, warmup);
  return { kpis: Object.fromEntries(built.kpis.map((k, i) => [k.name, values[i]!])) };
};

/**
 * `evaluateBatch` for a scenario with its operations file: run each candidate
 * over the same seeds. A variable's path that starts with `operations.` is in
 * the operations file, any other is in the scenario:
 *
 * ```ts
 * sweepSite({ scenario, operations }, [
 *   { name: 'people', path: 'nodes[id=pickers].size', type: 'int' },
 *   { name: 'carts', path: 'operations.pickAreas[id=racks].cart', type: 'int' },
 * ], [[3, 6], [4, 6], [3, 12]], { objective: 'Late orders' });
 * ```
 */
export function sweepSite(site: Site, vars: readonly DecisionVariable[], candidates: readonly (readonly number[] | Record<string, unknown>)[], opts: EvaluateOptions = {}): Evaluation[] {
  return evaluateWith(run, joined(site, 'sweepSite'), vars, candidates, opts);
}

/** `optimize` for a scenario with its operations file. Paths are as in `sweepSite`. */
export function optimizeSite(site: Site, vars: readonly DecisionVariable[], opts: OptimizeOptions = {}): OptimizeResult {
  return optimizeWith(run, joined(site, 'optimizeSite'), vars, opts);
}
