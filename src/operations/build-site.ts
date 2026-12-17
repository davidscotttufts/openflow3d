import type { Simulation } from '../core/simulation.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { type BuiltOperations, type OperationsBuildOptions, buildOperations } from './build.js';
import type { OperationsSpec } from './spec.js';

/**
 * `buildOperations` with the KPIs of both files in `spec.kpis`, in the order of
 * `built.kpis`: `runMeasured` finds there how to leave a warm-up out of each.
 */
export function buildSite(sim: Simulation, spec: ScenarioSpec, ops: OperationsSpec, options: OperationsBuildOptions = {}): BuiltOperations {
  const built = buildOperations(sim, spec, ops, options);
  return { ...built, spec: { ...built.spec, kpis: [...(spec.kpis ?? []), ...(ops.kpis ?? [])] } };
}
