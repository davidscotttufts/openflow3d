// What `openflow3d batch` and `openflow3d studio` run, one run at a time: plain
// functions of their arguments (no files, no network), called in a worker thread
// (bin/jobs-worker.mjs) so that many runs go in parallel on the worker pool
// (bin/mcp-pool.mjs) and a long one never blocks the studio's server.
import { Simulation, buildScenario, recordStates, staticChecks, summary, validateScenario } from '../dist/core/index.js';
import { FlowMonitor, conservation, conservationLine, sanityChecks } from '../dist/ai/index.js';
import { buildOperations } from '../dist/operations/build.js';
import { buildSite } from '../dist/operations/build-site.js';
import { operationsChecks } from '../dist/operations/checks.js';
import { validateOperations } from '../dist/operations/validate.js';
import { runMeasured } from '../dist/scenario/warmup.js';
// Stacker cranes, cube-grid storage and tugger trains (experimental), as `openflow3d run` has them.
import '../dist/equipment-extra/index.js';

/** Most state segments a studio run sends back for its Gantt chart (the summary is always whole). */
export const MAX_SEGMENTS = 20_000;

const problems = (spec, ops) => (ops === undefined ? validateScenario(spec) : validateOperations(ops, spec));
const fail = (issues) => {
  throw new Error(issues.map((i) => `${i.path}: ${i.message}`).join('\n'));
};

/**
 * One replication: the scenario (with its operations file, if any) run with
 * `seed`, KPIs measured after `warmup`. The same run as `openflow3d run --seed`
 * (and, without operations, as one seed of `openflow3d compare --seeds`): the
 * random streams are `streams`, else the scenario's own.
 */
export function replication({ scenario, operations, seed, duration, warmup = 0, streams }) {
  const wrong = problems(scenario, operations);
  if (wrong.length) fail(wrong);
  const sim = new Simulation({ seed: seed ?? scenario.seed, dt: scenario.dt, streams: streams ?? scenario.streams });
  const built = operations === undefined ? buildScenario(sim, scenario) : buildSite(sim, scenario, operations);
  const values = runMeasured(sim, built, built.kpis, duration ?? scenario.duration ?? 3600, warmup);
  return { seed: sim.seed, kpis: built.kpis.map((k, i) => ({ name: k.name, value: values[i] })) };
}

/**
 * One run for the studio's results panel: the KPIs, the sanity checks (as
 * `openflow3d run` and `check` give them), load conservation, the counters, and
 * each resource's states over time for the Gantt chart. Invalid input is not
 * an error here: `issues` lists the problems and nothing is run.
 */
export function studioRun({ scenario, operations, seed, duration }) {
  const issues = problems(scenario, operations);
  if (issues.length) return { ok: false, issues };
  const sim = new Simulation({ seed: seed ?? scenario.seed, dt: scenario.dt, streams: scenario.streams });
  const built = operations === undefined ? buildScenario(sim, scenario) : buildOperations(sim, scenario, operations);
  const monitor = new FlowMonitor(sim);
  const states = recordStates(sim);
  const d = duration ?? scenario.duration ?? 3600;
  if (Math.round(d / sim.dt) < 1) throw new Error(`duration ${d} s is less than half a step (dt ${sim.dt} s): nothing would run`);
  sim.run(d);
  const kpis = built.kpis.map((k) => ({ name: k.name, value: k.value(sim) }));
  const checks = sanityChecks(sim, monitor, Object.fromEntries(kpis.map((k) => [k.name, k.value])));
  for (const c of operations === undefined ? staticChecks(scenario) : operationsChecks(scenario, operations)) {
    const i = checks.findIndex((x) => x.name === c.name);
    const rank = { pass: 0, skip: 0, warn: 1, fail: 2 };
    if (i < 0) checks.push(c);
    else if (rank[c.status] > rank[checks[i].status]) checks[i] = c;
  }
  for (const w of built.warnings ?? []) checks.push({ name: 'settings', status: 'warn', detail: w });
  const log = states.log();
  const cut = Math.max(0, log.segments.length - MAX_SEGMENTS);
  const { counters } = summary(sim);
  const conserved = conservation(sim);
  return {
    ok: true,
    seed: sim.seed,
    time: sim.time,
    kpis,
    checks,
    conservation: { ...conserved, line: conservationLine(conserved) },
    counters,
    states: { from: log.from, to: log.to, resources: log.resources, segments: cut ? log.segments.slice(cut) : log.segments, dropped: log.dropped + cut, summary: log.summary },
  };
}

/** The worker's jobs, by name. */
export const jobs = { replication, studioRun };
