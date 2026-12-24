// Runs a submitted scenario the same way for every attempt and collects what
// the expectations look at. Ids are the model's own, so the figures here are
// id-agnostic where they can be: totals over sinks, means over stations, and
// node counts by type.
import { Simulation, Station, buildScenario, markBusy, utilisationReport, validateScenario, type ScenarioSpec } from '../../src/core/index.js';
import { FlowMonitor, sanityChecks, type SanityCheck } from '../../src/ai/index.js';

export interface StationMeasure {
  id: string;
  capacity: number;
  processed: number;
  /** Share of the run with at least one load being processed. */
  busy: number;
  crew: string | null;
}

export interface RunMeasure {
  seed: number;
  duration: number;
  /** Loads created over the run. */
  created: number;
  /** Loads into every sink, per hour. */
  throughput: number;
  consumedBySink: Record<string, number>;
  /** Mean time in the system of loads that reached a sink, seconds (NaN if none). */
  timeInSystem: number;
  stations: StationMeasure[];
  /** Busy share over the whole run of every part that reports one (stations, shuttles, lifts, fleets, vehicles, sorters, crews, docks…). */
  busy: Record<string, number>;
  /** Seconds of work in crew tasks finished over the run, per crew: from reaching the task to finishing it, so walking is not in it (it is in `busy`). */
  crewWork: Record<string, number>;
  /** Every counter at the end of the run. */
  counters: Record<string, number>;
  /** Mean of every statistic at the end of the run. */
  stats: Record<string, number>;
  checks: SanityCheck[];
  kpis: Record<string, number>;
  /** Loads created and loads into sinks in each hour of the run (the last one may be partial). */
  hourly: { created: number; consumed: number }[];
}

export interface Measured {
  spec: ScenarioSpec;
  /** Node counts by type. */
  nodeCount: Record<string, number>;
  runs: RunMeasure[];
  /** Mean over the runs of a figure. */
  mean(f: (r: RunMeasure) => number): number;
}

/** Seeds every submitted scenario is graded on (the scenario's own seed is ignored, so a model can't pick a lucky one). */
export const GRADE_SEEDS = [1, 2, 3];

/** Wall-clock limit of grading one scenario (all its seeds), milliseconds. */
export const GRADE_TIMEOUT_MS = 120_000;

/** Grading ran over its wall-clock limit (a scenario too slow to run, such as one with a tiny `dt`). */
export class GradeTimeout extends Error {}

/** Steps run between looks at the clock. */
const STEPS_PER_LOOK = 20_000;

/**
 * Run `seconds` of simulated time as `sim.run` does (the same steps, then the
 * 'end' event), looking at the clock every STEPS_PER_LOOK steps: past
 * `deadline` (a performance.now() time) it throws GradeTimeout.
 */
function runUntil(sim: Simulation, seconds: number, deadline: number, limitMs: number): void {
  const target = sim.time + seconds;
  while (sim.advanceTo(target, STEPS_PER_LOOK) === STEPS_PER_LOOK)
    if (performance.now() > deadline) throw new GradeTimeout(`the grading runs took over ${limitMs / 1000} s of wall-clock time (stopped at ${Math.round(sim.time)} s of simulated time): too slow to run`);
  sim.run(0);
}

export function measureRun(spec: ScenarioSpec, seed: number, { deadline = Infinity, limitMs = GRADE_TIMEOUT_MS }: { deadline?: number; limitMs?: number } = {}): RunMeasure {
  const sim = new Simulation({ seed, dt: spec.dt, streams: spec.streams });
  const tasks: { actor: string; reached?: number; ended?: number }[] = [];
  sim.on('activity', (a) => void (a.kind === 'task' && tasks.push(a)));
  const built = buildScenario(sim, spec);
  const monitor = new FlowMonitor(sim);
  const mark = markBusy(sim);
  const duration = spec.duration ?? 3600;
  const sinks = spec.nodes.filter((n) => n.type === 'sink').map((n) => n.id);
  const consumed = () => sinks.reduce((a, id) => a + sim.metrics.count(`${id}.consumed`), 0);
  const hourly: RunMeasure['hourly'] = [];
  for (let t = 0; t < duration - 1e-9; t += 3600) {
    const c0 = sim.loadsCreated;
    const k0 = consumed();
    runUntil(sim, Math.min(3600, duration - t), deadline, limitMs);
    hourly.push({ created: sim.loadsCreated - c0, consumed: consumed() - k0 });
  }
  const kpis = Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)]));
  // Expectations are measured here, not read from the scenario's KPIs, so a
  // scenario without KPIs is not graded down for it (the KPI check is left out).
  const checks = sanityChecks(sim, monitor, spec.kpis?.length ? kpis : undefined);
  const consumedBySink = Object.fromEntries(sinks.map((id) => [id, sim.metrics.count(`${id}.consumed`)]));
  let tisSum = 0;
  let tisN = 0;
  for (const id of sinks) {
    const s = sim.metrics.stat(`${id}.timeInSystem`);
    tisSum += s.sum;
    tisN += s.count;
  }
  const hours = sim.time / 3600;
  const total = Object.values(consumedBySink).reduce((a, b) => a + b, 0);
  const stations: StationMeasure[] = built.stations.map((st: Station) => ({
    id: st.id,
    capacity: st.capacity,
    processed: sim.metrics.count(`${st.id}.processed`),
    busy: st.utilisation(),
    crew: st.crew ? st.crew.id : null,
  }));
  const busy = Object.fromEntries(utilisationReport(sim, mark).map((b) => [b.id, b.busy]));
  const crewWork: Record<string, number> = {};
  for (const a of tasks) {
    if (a.reached === undefined || a.ended === undefined) continue;
    const crew = a.actor.slice(0, a.actor.lastIndexOf('/person/'));
    crewWork[crew] = (crewWork[crew] ?? 0) + a.ended - a.reached;
  }
  const stats = Object.fromEntries(sim.metrics.statNames().map((n) => [n, sim.metrics.stat(n).mean]));
  return {
    seed,
    duration: sim.time,
    created: sim.loadsCreated,
    throughput: hours > 0 ? total / hours : 0,
    consumedBySink,
    timeInSystem: tisN ? tisSum / tisN : NaN,
    stations,
    busy,
    crewWork,
    counters: sim.metrics.snapshot(),
    stats,
    checks,
    kpis,
    hourly,
  };
}

/**
 * Validate, then run on every grading seed. Throws with the validation issues
 * if the scenario is invalid, and GradeTimeout when the runs together take
 * over `timeoutMs` of wall-clock time.
 */
export function measure(spec: ScenarioSpec, seeds = GRADE_SEEDS, { timeoutMs = GRADE_TIMEOUT_MS }: { timeoutMs?: number } = {}): Measured {
  const issues = validateScenario(spec);
  if (issues.length) throw new Error(issues.map((i) => `${i.path}: ${i.message}`).join('\n'));
  const nodeCount: Record<string, number> = {};
  for (const n of spec.nodes) nodeCount[n.type] = (nodeCount[n.type] ?? 0) + 1;
  const deadline = performance.now() + timeoutMs;
  const runs = seeds.map((s) => measureRun(spec, s, { deadline, limitMs: timeoutMs }));
  return { spec, nodeCount, runs, mean: (f) => runs.reduce((a, r) => a + f(r), 0) / runs.length };
}
