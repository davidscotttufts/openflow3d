import type { Simulation } from '../core/simulation.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { type BuiltOperations, buildOperations } from './build.js';
import type { OperationsSpec } from './spec.js';

/**
 * `buildOperations` with the KPIs of both files in `spec.kpis`, in the order of
 * `built.kpis`: `runMeasured` finds there how to leave a warm-up out of each.
 */
export function buildSite(sim: Simulation, spec: ScenarioSpec, ops: OperationsSpec): BuiltOperations {
  const built = buildOperations(sim, spec, ops);
  return { ...built, spec: { ...built.spec, kpis: [...(spec.kpis ?? []), ...(ops.kpis ?? [])] } };
}
