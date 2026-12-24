// The checked ways to build and run a scenario: each validates the scenario
// (validate.ts), then builds it with assembleScenario (assemble.ts).
import { SIM_OPTIONS, Simulation, type SimulationOptions } from '../core/simulation.js';
import { assertKnownKeys } from '../core/keys.js';
import { Timeline, type TimelineOptions } from '../core/timeline.js';
import { checkDuration } from './options.js';
import { type BuildOptions, type BuiltScenario, assembleScenario, kpiDef } from './assemble.js';
import { buildPath } from './build-path.js';
import type { ScenarioSpec } from './spec.js';
import { assertScenario } from './validate.js';

export { buildPath, kpiDef, type BuildOptions, type BuiltScenario };

/** The connected parts of a graph, as lists of waypoint ids (largest first). */
function graphParts(ids: string[], lanes: readonly (readonly [string, string])[]): string[][] {
  const parent = new Map(ids.map((k) => [k, k]));
  const find = (k: string): string => {
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(k, r);
    return r;
  };
  for (const [a, b] of lanes) if (parent.has(a) && parent.has(b)) parent.set(find(a), find(b));
  const groups = new Map<string, string[]>();
  for (const k of ids) {
    const r = find(k);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(k);
  }
  return [...groups.values()].sort((x, y) => y.length - x.length);
}

/** Crew settings that are allowed but almost always a mistake, in sentences (BuiltScenario.warnings). */
function crewWarnings(spec: ScenarioSpec): string[] {
  const warnings: string[] = [];
  for (const n of spec.nodes) {
    if (n.type !== 'crew') continue;
    if (n.breaks && n.breaks.length >= n.breaks.after)
      warnings.push(`${n.id}: breaks of ${n.breaks.length} s after every ${n.breaks.after} s of work leave people on break at least half the time; both are in seconds.`);
    if (n.skills && n.skills.length !== (n.size ?? 1))
      warnings.push(`${n.id}: skills lists ${n.skills.length} ${n.skills.length === 1 ? 'person' : 'people'} but the crew has ${n.size ?? 1}; the lists repeat in order${n.skills.length > (n.size ?? 1) ? ' and the extra ones are unused' : ''}.`);
    if (n.learning && n.learning.first > 3)
      warnings.push(`${n.id}: learning.first ${n.learning.first} makes new people ${n.learning.first} times slower at first; typical values are 1.2 to 2.`);
    if (n.walkGraph) {
      const parts = graphParts(Object.keys(n.walkGraph.waypoints), n.walkGraph.lanes);
      if (parts.length > 1)
        warnings.push(
          `${n.id}: the walk graph is in ${parts.length} unconnected parts (${parts.map((p) => `{${p.slice(0, 4).join(', ')}${p.length > 4 ? ', …' : ''}}`).join(' ')}); a walk between parts goes in a straight line, ignoring the graph. Add lanes to connect them.`,
        );
    }
  }
  return warnings;
}

/** Build a validated scenario into a simulation. Throws a ScenarioError if it is invalid. */
export function buildScenario(sim: Simulation, input: unknown, options: BuildOptions = {}): BuiltScenario {
  const spec = assertScenario(input);
  const built = assembleScenario(sim, spec, options);
  built.warnings.push(...crewWarnings(spec));
  return built;
}

/** A seekable timeline for a scenario (seed and dt from the scenario unless overridden). */
export function scenarioTimeline(input: unknown, opts: TimelineOptions = {}): Timeline<BuiltScenario> {
  const spec = assertScenario(input);
  return new Timeline((sim) => buildScenario(sim, spec), { seed: spec.seed, dt: spec.dt, streams: spec.streams, ...opts });
}

/**
 * Build and run a scenario headless. Like the other entry points, a misspelt
 * option (`durration`) is an error, and the duration must be > 0 and at most
 * SCENARIO_LIMITS.maxDuration (30 days). To build without running, use
 * `buildScenario(new Simulation(...), spec)`.
 */
export function runScenario(input: unknown, opts: SimulationOptions & { duration?: number } = {}): { sim: Simulation; built: BuiltScenario } {
  assertKnownKeys(opts, [...SIM_OPTIONS, 'duration'], 'runScenario');
  checkDuration(opts?.duration, 'runScenario');
  const spec = assertScenario(input);
  const { duration, ...simOpts } = opts;
  const sim = new Simulation({ seed: spec.seed, dt: spec.dt, streams: spec.streams, ...simOpts });
  const built = buildScenario(sim, spec);
  sim.run(duration ?? spec.duration ?? 3600);
  return { sim, built };
}
