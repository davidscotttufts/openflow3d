// Runs scenarios and reports their "station outputs", "fleet traffic", "fleet lockups" and "station places" sanity checks (or the ones named), for
// test/sanity-warnings.test.ts to run in a child process (test/helpers/child.ts): the runs are
// seconds of work each.
import { readFileSync } from 'node:fs';
import { Simulation, buildScenario, type ScenarioSpec } from '../../../src/core/index.js';
import { FlowMonitor, sanityChecks } from '../../../src/ai/index.js';
import { TASKS } from '../../../bench/agents/tasks.js';
// Stacker cranes, cube-grid storage and tugger trains: the examples under examples/equipment-extra use them.
import '../../../src/equipment-extra/index.js';

const NAMES = ['station outputs', 'fleet traffic', 'fleet lockups', 'station places'];

function run(spec: ScenarioSpec, seed: number, names = NAMES) {
  const sim = new Simulation({ seed, dt: spec.dt, streams: spec.streams });
  const built = buildScenario(sim, spec);
  const monitor = new FlowMonitor(sim);
  sim.run(spec.duration ?? 3600);
  const kpis = Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)]));
  return sanityChecks(sim, monitor, kpis)
    .filter((c) => names.includes(c.name))
    .map((c) => ({ name: c.name, status: c.status, detail: c.detail }));
}

/** The checks on each scenario file (repository-relative paths), one run per seed. */
export function fileWarnings(files: string[], seeds: number[] = [1], names = NAMES) {
  return files.map((file) => {
    const spec = JSON.parse(readFileSync(file, 'utf8')) as ScenarioSpec;
    return { file, runs: seeds.map((seed) => ({ seed, checks: run(spec, seed, names) })) };
  });
}

/** The checks on the benchmark task references named (all when none), one run per seed. */
export function referenceWarnings(ids: string[] = [], seeds: number[] = [1], names = NAMES) {
  return TASKS.filter((t) => !ids.length || ids.includes(t.id)).map((t) => ({ file: t.id, runs: seeds.map((seed) => ({ seed, checks: run(t.reference, seed, names) })) }));
}
