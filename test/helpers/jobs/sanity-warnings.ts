// Runs scenarios and reports their "station outputs", "fleet traffic" and "fleet lockups" sanity checks, for
// test/sanity-warnings.test.ts to run in a child process (test/helpers/child.ts): the runs are
// seconds of work each.
import { readFileSync } from 'node:fs';
import { Simulation, buildScenario, type ScenarioSpec } from '../../../src/core/index.js';
import { FlowMonitor, sanityChecks } from '../../../src/ai/index.js';
import { TASKS } from '../../../bench/agents/tasks.js';

const NAMES = ['station outputs', 'fleet traffic', 'fleet lockups'];

function run(spec: ScenarioSpec, seed: number, duration?: number) {
  const sim = new Simulation({ seed, dt: spec.dt, streams: spec.streams });
  const built = buildScenario(sim, spec);
  const monitor = new FlowMonitor(sim);
  sim.run(duration ?? spec.duration ?? 3600);
  const kpis = Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)]));
  return sanityChecks(sim, monitor, kpis)
    .filter((c) => NAMES.includes(c.name))
    .map((c) => ({ name: c.name, status: c.status, detail: c.detail }));
}

/** The checks on each scenario file (repository-relative paths), one run per seed. */
export function fileWarnings(files: string[], seeds: number[] = [1]) {
  return files.map((file) => {
    const spec = JSON.parse(readFileSync(file, 'utf8')) as ScenarioSpec;
    return { file, runs: seeds.map((seed) => ({ seed, checks: run(spec, seed) })) };
  });
}

/** The checks on the benchmark task references named (all when none), one run per seed. */
export function referenceWarnings(ids: string[] = [], seeds: number[] = [1]) {
  return TASKS.filter((t) => !ids.length || ids.includes(t.id)).map((t) => ({ file: t.id, runs: seeds.map((seed) => ({ seed, checks: run(t.reference, seed) })) }));
}
