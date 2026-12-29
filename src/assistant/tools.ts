// The assistant's simulation tools: browser-safe versions of the MCP server's
// scenario_schema, validate_scenario, run_scenario, check_scenario,
// explain_bottleneck and diff_scenarios (bin/mcp-tools.mjs). The server's
// handlers read files and run in worker threads (node:fs, node:worker_threads),
// so they can't run in a page; these call the library directly, with the same
// steps and the same result fields (test/assistant-tools.test.ts runs both and
// compares them). Scenarios only: no operations file, no `path`.
import { markBusy, ShiftingBottleneck, utilisationReport } from '../core/bottleneck.js';
import { editDistance } from '../core/keys.js';
import { Simulation } from '../core/simulation.js';
import { FlowMonitor, sanityChecks, type SanityCheck } from '../ai/checks.js';
import { diffScenarios } from '../ai/diff.js';
import type { BuiltScenario } from '../scenario/assemble.js';
import { buildScenario } from '../scenario/build.js';
import { validateKpis } from '../scenario/kpicheck.js';
import { SCENARIO_LIMITS } from '../scenario/limits.js';
import { fullSchema, scenarioJsonSchema } from '../scenario/schema.js';
import { registeredNodeSchemas } from '../scenario/kinds.js';
import { describeScenarioSchema, nodeTypeSchema } from '../scenario/schema-help.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { staticChecks } from '../scenario/static-checks.js';
import { validateScenario } from '../scenario/validate.js';
import { runMeasured } from '../scenario/warmup.js';
import { toolProvenance } from './provenance.js';

/** A tool as the model is given it: a name, what it does, and a JSON Schema of its arguments. */
export interface AssistantTool {
  name: string;
  description: string;
  /** JSON Schema of the arguments (an object). */
  parameters: { type: 'object'; properties: Record<string, unknown>; required?: string[] };
}

/** Limits on what one tool call may ask for. */
export interface ToolLimits {
  /** Most simulated seconds one run may cover. */
  maxDuration: number;
  /** Most wall-clock milliseconds one tool call may take; a run over it is stopped and answered with an error. */
  maxRunMs: number;
  /**
   * Not a limit: when true, an object result gets the `provenance` block the
   * MCP server attaches (engine version, tool, scenario hash, the run's seed,
   * duration, warm-up and streams), so a backend can tie a result to its input.
   * It travels with the limits to a worker (`workerToolRunner`). Default false:
   * results as before.
   */
  provenance?: boolean;
}

/** The names of the simulation tools, in the order the model gets them. */
export const SIMULATION_TOOLS = ['scenario_schema', 'validate_scenario', 'run_scenario', 'check_scenario', 'explain_bottleneck', 'diff_scenarios'] as const;
export type SimulationToolName = (typeof SIMULATION_TOOLS)[number];

const scenarioArg = { scenario: { type: 'object', description: 'A scenario (openflow3d scenario JSON, version 1). Default: the scenario now on the page.' } };
const runArgs = {
  seed: { type: 'integer', description: "Random seed. Default: the scenario's seed." },
  duration: { type: 'number', description: "Seconds to simulate. Default: the scenario's duration, else 3600. Runs here are short: there is a limit." },
};
const warmupArg = { warmup: { type: 'number', description: 'Seconds at the start that are not measured. Default 0.' } };
const streamsArg = { streams: { type: 'string', enum: ['shared', 'separate'], description: 'Random streams: "separate" puts demand and failures on their own streams. Default: the scenario\'s.' } };

const TYPE_ARG = { type: 'string', description: 'A node type, e.g. "aisle" or "lift": that type\'s fields only, each with its detail and description.' };

/** The simulation tools' definitions. */
export const SIMULATION_TOOL_DEFS: readonly AssistantTool[] = [
  {
    name: 'scenario_schema',
    description: 'The JSON Schema of openflow3d scenario files: nodes (tracks, storage aisles, stations, workstations, sorters, fleets, lifts, docks, palletizers), demand, failures and KPIs. Read it before writing a scenario. With type (a node type, e.g. "aisle"): that node type\'s fields in full, where the schema points to scenario_schema type.',
    parameters: { type: 'object', properties: { type: TYPE_ARG } },
  },
  {
    name: 'validate_scenario',
    description: 'Check a scenario and list problems with exact JSON paths and suggestions ("did you mean …").',
    parameters: { type: 'object', properties: { ...scenarioArg } },
  },
  {
    name: 'run_scenario',
    description: 'Run a scenario headless and return its KPIs, every counter, and the busiest parts (utilisation over the measured period), with `warnings` from building and running it. Deterministic.',
    parameters: { type: 'object', properties: { ...scenarioArg, ...runArgs, ...warmupArg, ...streamsArg, top: { type: 'integer', description: 'How many of the busiest parts to list. Default 8.' } } },
  },
  {
    name: 'check_scenario',
    description:
      "Run a scenario from time 0 and apply sanity checks: loads conserved, Little's law, keeping up (no growing backlog), no dropped arrivals, utilisation within 0–100%, finite KPIs, every sink reached, no station removing the loads it finishes (no output), fleet vehicles not mostly waiting for each other's lanes nor locking up, stations of several places using more than one, and any warning the run raised. Run it after building or editing a scenario, before quoting results. It also returns `kpis`, the run's KPIs as run_scenario gives them with no warm-up, so they can be quoted without running it again.",
    parameters: { type: 'object', properties: { ...scenarioArg, ...runArgs } },
  },
  {
    name: 'explain_bottleneck',
    description:
      'Find what limits throughput: utilisation of every part after the warm-up, the shifting-bottleneck shares (how long each part was the longest-running fully busy part), and a short explanation with the next constraint. `keepingUp` is false when a backlog grows, arrivals are dropped (as check_scenario sees it), or more than 10 orders are open at the end and more are open than completed; then throughput is never said to be set by demand.',
    parameters: { type: 'object', properties: { ...scenarioArg, ...runArgs, ...warmupArg, ...streamsArg, interval: { type: 'number', description: 'Sampling interval for the shifting-bottleneck method, seconds. Default 60.' } } },
  },
  {
    name: 'diff_scenarios',
    description: 'What changed between two scenarios: added, removed and changed values with their JSON paths (nodes, demand and failures matched by id). Both must be valid scenarios. `before` defaults to the scenario now on the page.',
    parameters: {
      type: 'object',
      properties: { before: { type: 'object', description: 'A scenario. Default: the scenario now on the page.' }, after: { type: 'object', description: 'A scenario.' } },
      required: ['after'],
    },
  },
];

/** The arguments each tool takes, with their kind, so a misspelt or wrong one is answered with an error the model can fix. */
const ARGS: Record<SimulationToolName, Record<string, 'object' | 'integer' | 'number' | 'streams' | 'string'>> = {
  scenario_schema: { type: 'string' },
  validate_scenario: { scenario: 'object' },
  run_scenario: { scenario: 'object', seed: 'integer', duration: 'number', warmup: 'number', streams: 'streams', top: 'integer' },
  check_scenario: { scenario: 'object', seed: 'integer', duration: 'number' },
  explain_bottleneck: { scenario: 'object', seed: 'integer', duration: 'number', warmup: 'number', streams: 'streams', interval: 'number' },
  diff_scenarios: { before: 'object', after: 'object' },
};

/** Thrown for a tool call past a limit (`maxRunMs`); its message is given to the model. */
export class ToolLimitError extends Error {
  override name = 'ToolLimitError';
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

/** Check a call's arguments: an object, known names, the right kinds. Throws an Error naming the problem. */
export function checkToolArguments(name: string, args: unknown): Record<string, unknown> {
  if (!(SIMULATION_TOOLS as readonly string[]).includes(name)) {
    const near = SIMULATION_TOOLS.find((t) => editDistance(name, t) <= 3);
    throw new Error(`unknown tool "${name}"${near ? ` (did you mean "${near}"?)` : ''}`);
  }
  const a = args ?? {};
  if (!isObj(a)) throw new Error(`${name}: the arguments must be a JSON object, not ${Array.isArray(a) ? 'a list' : typeof a}`);
  const spec = ARGS[name as SimulationToolName];
  const problems: string[] = [];
  for (const [k, v] of Object.entries(a)) {
    const kind = spec[k];
    if (!kind) {
      const near = Object.keys(spec).find((x) => editDistance(k, x) <= 2);
      problems.push(`unknown argument "${k}"${near ? ` (did you mean "${near}"?)` : ''}; known: ${Object.keys(spec).join(', ') || 'none'}`);
    } else if (v === undefined || v === null) continue;
    else if (kind === 'object' && !isObj(v)) problems.push(`${k} must be a JSON object (a scenario)`);
    else if (kind === 'integer' && !Number.isInteger(v)) problems.push(`${k} must be a whole number, not ${JSON.stringify(v)}`);
    else if (kind === 'number' && !(typeof v === 'number' && Number.isFinite(v))) problems.push(`${k} must be a finite number, not ${JSON.stringify(v)}`);
    else if (kind === 'streams' && v !== 'shared' && v !== 'separate') problems.push(`${k} must be "shared" or "separate", not ${JSON.stringify(v)}`);
    else if (kind === 'string' && typeof v !== 'string') problems.push(`${k} must be text, not ${JSON.stringify(v)}`);
  }
  // As the MCP server and the scenario file have it: a seed outside this range would be the same run as another seed.
  if (Number.isInteger(a.seed) && !((a.seed as number) >= 0 && (a.seed as number) <= SCENARIO_LIMITS.maxSeed)) problems.push(`seed must be a whole number from 0 to ${SCENARIO_LIMITS.maxSeed}, not ${a.seed}`);
  if (typeof a.duration === 'number' && !(a.duration > 0)) problems.push(`duration must be more than 0, not ${a.duration}`);
  if (typeof a.top === 'number' && a.top < 0) problems.push(`top must be 0 or more, not ${a.top}`);
  if (typeof a.interval === 'number' && !(a.interval > 0)) problems.push(`interval must be more than 0, not ${a.interval}`);
  if (problems.length) throw new Error(`Invalid arguments for ${name}:\n${problems.join('\n')}`);
  return a;
}

const RANK: Record<string, number> = { pass: 0, skip: 0, warn: 1, fail: 2 };
/** Build-time warnings, then each distinct warning the run raised (`sim.warnings`) that is not among them. */
function withRunWarnings(built: readonly string[], sim: Simulation): string[] {
  return [...built, ...sim.warnings.filter((w) => !built.includes(w))];
}

const round = (x: number): number => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : x);

function scenarioOf(a: Record<string, unknown>, name = 'scenario'): unknown {
  if (a[name] === undefined || a[name] === null) throw new Error(`${name}: no scenario given and none on the page`);
  return a[name];
}

/** Validate a scenario, and set its random streams when the call asks for them. */
function checked(spec: unknown, streams?: unknown): ScenarioSpec {
  const issues = validateScenario(spec);
  if (issues.length) throw new Error(`The scenario has problems:\n${issues.map((i) => `${i.path}: ${i.message}`).join('\n')}`);
  return (streams === undefined ? spec : { ...(spec as object), streams }) as ScenarioSpec;
}

/** Seconds to run: the argument, else the scenario's duration, else 3600, within the limit. */
function endOf(duration: unknown, spec: ScenarioSpec, limits: ToolLimits): number {
  const end = (duration as number | undefined) ?? spec.duration ?? 3600;
  if (end > limits.maxDuration) throw new ToolLimitError(`The run (${end} s) is over this assistant's limit of ${limits.maxDuration} s simulated; give a shorter \`duration\`.`);
  return end;
}

/** @internal */
export function warmupWithin(w: number, end: number): number {
  if (!(w >= 0) || !(w < end)) throw new Error(`warmup (${w} s) must be 0 or more and less than the duration (${end} s).`);
  return w;
}

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * A simulation that stops with a ToolLimitError once a run has taken more than
 * `maxRunMs` of wall-clock time. It checks every 256 steps, between steps, so
 * what it simulates is unchanged; a run that ends in time gives the same result
 * as a plain Simulation. (A run in a worker, `workerToolRunner`, is also
 * stopped from outside, by ending the worker.)
 */
function timedSimulation(opts: ConstructorParameters<typeof Simulation>[0], limits: ToolLimits): Simulation {
  const sim = new Simulation(opts);
  const deadline = now() + limits.maxRunMs;
  const step = sim.step.bind(sim);
  let n = 0;
  sim.step = () => {
    if ((++n & 255) === 0 && now() > deadline) throw new ToolLimitError(`The run was stopped after ${limits.maxRunMs} ms of wall-clock time, at ${round(sim.time)} s simulated: it is too slow to run here (a very small dt, or a long duration with many loads). Make it lighter or shorter and try again.`);
    step();
  };
  return sim;
}

function measure(spec: ScenarioSpec, a: Record<string, unknown>, limits: ToolLimits) {
  const sim = timedSimulation({ seed: (a.seed as number | undefined) ?? spec.seed, dt: spec.dt, streams: spec.streams }, limits);
  const built = buildScenario(sim, spec);
  const end = endOf(a.duration, spec, limits);
  const w = warmupWithin((a.warmup as number | undefined) ?? 0, end);
  let mark: ReturnType<typeof markBusy> | undefined;
  const values = runMeasured(sim, built, built.kpis, end, w, () => {
    mark = markBusy(sim);
  });
  const kpis = Object.fromEntries(built.kpis.map((k, i) => [k.name, values[i]!]));
  return { sim, built, end, warmup: w, kpis, busiest: utilisationReport(sim, mark), counters: sim.metrics.snapshot() };
}

/**
 * explain_bottleneck on a simulation already built (`built` from `sim`, not yet run): run it to `end`, measure
 * from `w`, and say what limits throughput. Shared with `explainBottleneck` (openflow3d/operations). @internal
 */
export function explainRun(sim: Simulation, built: BuiltScenario, end: number, w: number, interval: number) {
  let mark!: ReturnType<typeof markBusy>;
  let sb!: ShiftingBottleneck;
  type Multi = { id: string; capacity: number; serverBusyTime(): number };
  const multi = [...built.nodes.values()].filter((n) => typeof (n as unknown as Multi).serverBusyTime === 'function' && (n as unknown as Multi).capacity > 1) as unknown as Multi[];
  const served = new Map<string, number>();
  const monitor = new FlowMonitor(sim);
  const kpiValues = runMeasured(sim, built, built.kpis, end, w, () => {
    mark = markBusy(sim);
    for (const n of multi) served.set(n.id, n.serverBusyTime());
    sb = new ShiftingBottleneck(sim, { interval });
  });
  const busiest = utilisationReport(sim, mark);
  const shares = sb.shares();
  const top = shares[0];
  const second = shares.find((s) => s.id !== top?.id && s.total > 0.05);
  const span = sim.time - mark.time;
  const busy = (id: string): number => {
    const n = multi.find((m) => m.id === id);
    return n && span > 0 ? (n.serverBusyTime() - served.get(id)!) / (n.capacity * span) : (busiest.find((b) => b.id === id)?.busy ?? 0);
  };
  const busyText = (id: string) => `${Math.round(busy(id) * 100)}% ${multi.some((m) => m.id === id) ? 'of its capacity in use' : 'busy'}`;
  const checks = sanityChecks(sim, monitor);
  const behindChecks = checks.filter((c) => (c.name === 'keeping up' || c.name === 'arrivals turned away') && c.status === 'warn');
  const orders = monitor.backlogs.orders;
  const openOrders = orders.length ? orders[orders.length - 1]![1] : 0;
  const completedOrders = sim.metrics.count('orders.completed');
  const ordersBehind = openOrders > 10 && openOrders > completedOrders;
  const keepingUp = !behindChecks.length && !ordersBehind;
  const measured = sim.time - w;
  let explanation: string;
  if (!top || top.total < 0.05) {
    const busiestText = busiest[0] ? `the busiest is ${busiest[0].id} at ${Math.round(busiest[0].busy * 100)}%` : 'no part reports busy time';
    if (keepingUp) explanation = busiest[0] ? `No part was fully busy for long: ${busiestText}. The run keeps up with demand, so throughput is set by demand, not capacity.` : 'No part reports busy time.';
    else {
      const why = [...behindChecks.map((c) => c.detail), ...(ordersBehind ? [`${openOrders} orders are still open at the end against ${completedOrders} completed.`] : [])];
      explanation = `No single part was fully busy for long (${busiestText}), yet the run is not keeping up: ${why.join(' ')} The limit is not one saturated part: look for a release rule or WIP cap, blocking between parts, or vehicles and people waiting on each other.`;
      if (interval > measured / 10) explanation += ` The sampling interval (${interval} s over ${round(measured)} s measured) may also be too coarse to see a part fully busy: try a shorter interval.`;
    }
  } else {
    explanation = `${top.id} was the bottleneck ${Math.round(top.total * 100)}% of the time (${Math.round(top.sole * 100)}% alone), ${busyText(top.id)}.`;
    if (second) explanation += ` Next: ${second.id} (${Math.round(second.total * 100)}% of the time, ${busyText(second.id)}); adding capacity at ${top.id} moves the limit there.`;
    else explanation += ' No other part shares the role: adding capacity there raises throughput until another part fills up.';
    if (keepingUp) explanation += ' The run keeps up with demand overall, so this part limits the peaks, not the average throughput.';
  }
  return {
    explanation,
    keepingUp,
    measured,
    seed: sim.seed,
    duration: end,
    warmup: w,
    streams: sim.streamMode,
    bottlenecks: shares.filter((s) => s.total > 0).slice(0, 8).map((s) => ({ id: s.id, total: round(s.total), sole: round(s.sole), shifting: round(s.shifting), busy: round(busy(s.id)) })),
    busiest: busiest.slice(0, 12).map((b) => ({ id: b.id, busy: round(b.busy) })),
    kpis: Object.fromEntries(built.kpis.map((k, i) => [k.name, round(kpiValues[i]!)])),
  };
}

type Handler = (a: Record<string, unknown>, limits: ToolLimits) => unknown;

/** The scenario schema with its descriptions (units, defaults), made once. */
let describedSchema: object | undefined;
let describedExtra: { list: object[]; schema: object } | undefined;

const handlers: Record<SimulationToolName, Handler> = {
  scenario_schema: (a) => {
    // With node types registered from outside the core (openflow3d/equipment-extra), their schemas join the nodes'.
    const extra = registeredNodeSchemas();
    if (!extra.length) describedSchema ??= describeScenarioSchema(scenarioJsonSchema);
    // Rebuilt when the registered schemas change (one added, or one registered again in place of another).
    else if (describedExtra?.list.length !== extra.length || describedExtra.list.some((x, i) => x !== extra[i])) {
      const s = fullSchema(scenarioJsonSchema) as unknown as { properties: { nodes: { items: { oneOf: object[] } } } };
      s.properties.nodes.items.oneOf.push(...extra);
      describedExtra = { list: extra, schema: describeScenarioSchema(s as unknown as typeof scenarioJsonSchema) };
    }
    const all = extra.length ? describedExtra!.schema : describedSchema!;
    return a.type === undefined || a.type === null ? all : nodeTypeSchema(all, a.type);
  },
  validate_scenario: (a) => {
    const issues = validateScenario(scenarioOf(a));
    return issues.length ? { valid: false, issues } : { valid: true };
  },
  run_scenario: (a, limits) => {
    const spec = checked(scenarioOf(a), a.streams);
    const t0 = now();
    const m = measure(spec, a, limits);
    // Build-time warnings, then those the run raised (a fleet that locked up, say), each once.
    const warnings = withRunWarnings(m.built.warnings, m.sim);
    return {
      scenario: spec.name ?? null,
      seed: m.sim.seed,
      simulated: m.end,
      warmup: m.warmup,
      streams: m.sim.streamMode,
      wallMs: Math.round(now() - t0),
      kpis: Object.fromEntries(Object.entries(m.kpis).map(([k, v]) => [k, round(v)])),
      busiest: m.busiest.slice(0, (a.top as number | undefined) ?? 8).map((b) => ({ id: b.id, busy: round(b.busy) })),
      counters: m.counters,
      ...(warnings.length ? { warnings } : {}),
    };
  },
  check_scenario: (a, limits) => {
    const spec = checked(scenarioOf(a));
    const sim = timedSimulation({ seed: (a.seed as number | undefined) ?? spec.seed, dt: spec.dt, streams: spec.streams }, limits);
    const built = buildScenario(sim, spec);
    const kpiIssues = validateKpis(sim, built);
    const kpiCheck: SanityCheck = kpiIssues.length
      ? { name: 'KPI names', status: 'warn', detail: kpiIssues.map((i) => `${i.path}: ${i.message}`).join('; ') }
      : { name: 'KPI names', status: 'pass', detail: 'Every KPI reads something the simulation records.' };
    const monitor = new FlowMonitor(sim);
    sim.run(endOf(a.duration, spec, limits));
    const kpis = Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)]));
    const checks: { name: string; status: string; detail: string }[] = [kpiCheck, ...sanityChecks(sim, monitor, kpis)];
    for (const c of staticChecks(spec)) {
      const i = checks.findIndex((x) => x.name === c.name);
      if (i < 0) checks.push(c);
      else if ((RANK[c.status] ?? 0) > (RANK[checks[i]!.status] ?? 0)) checks[i] = c;
    }
    if (built.warnings.length) checks.push(...built.warnings.map((w) => ({ name: 'settings', status: 'warn', detail: w })));
    // What the run itself warned about (sim.warnings: a fleet that locked up, say), each once.
    checks.push(...withRunWarnings(built.warnings, sim).slice(built.warnings.length).map((w) => ({ name: 'run warning', status: 'warn', detail: w })));
    const worst = checks.some((c) => c.status === 'fail') ? 'fail' : checks.some((c) => c.status === 'warn') ? 'warn' : 'pass';
    return { status: worst, seed: sim.seed, simulated: sim.time, streams: sim.streamMode, checks, kpis: Object.fromEntries(Object.entries(kpis).map(([k, v]) => [k, round(v)])) };
  },
  explain_bottleneck: (a, limits) => {
    const spec = checked(scenarioOf(a), a.streams);
    const sim = timedSimulation({ seed: (a.seed as number | undefined) ?? spec.seed, dt: spec.dt, streams: spec.streams }, limits);
    const built = buildScenario(sim, spec);
    const end = endOf(a.duration, spec, limits);
    return explainRun(sim, built, end, warmupWithin((a.warmup as number | undefined) ?? 0, end), (a.interval as number | undefined) ?? 60);
  },
  diff_scenarios: (a) => {
    const spec = (x: unknown, name: string) => {
      if (x === undefined || x === null) throw new Error(`${name}: no scenario given${name === 'before' ? ' and none on the page' : ''}`);
      try {
        return checked(x);
      } catch (e) {
        throw new Error(`${name}: ${(e as Error).message}`);
      }
    };
    const changes = diffScenarios(spec(a.before, 'before'), spec(a.after, 'after'));
    return { changes: changes.length, diff: changes };
  },
};

/**
 * Run one simulation tool in this thread: check the arguments, then do what the
 * MCP tool of the same name does. Throws an Error (a ToolLimitError past a
 * limit) with a message for the model. Default scenarios (the page's) must be
 * filled in by the caller. Works in browsers, workers and Node: a backend
 * calls it directly, or off the event loop with `workerToolRunner(nodeWorker(file))`.
 * With `limits.provenance` true, an object result gets the MCP server's
 * `provenance` block (`ToolProvenance`); otherwise results are unchanged.
 */
export function runSimulationTool(name: string, args: unknown, limits: ToolLimits): unknown {
  const a = checkToolArguments(name, args);
  const out = handlers[name as SimulationToolName](a, limits);
  if (limits.provenance !== true || !out || typeof out !== 'object' || Array.isArray(out)) return out;
  // As the MCP server: the hashes, then the seed, duration, warm-up and random streams a run used.
  return { ...out, provenance: { ...toolProvenance(name, args), ...runSettings(name, out as Record<string, unknown>) } };
}

/** The run settings the MCP server puts in a result's provenance, read back from the result. */
function runSettings(name: string, r: Record<string, unknown>): Record<string, unknown> {
  if (name === 'run_scenario') return { seed: r.seed, duration: r.simulated, warmup: r.warmup, streams: r.streams };
  if (name === 'check_scenario') return { seed: r.seed, duration: r.simulated, streams: r.streams };
  if (name === 'explain_bottleneck') return { seed: r.seed, duration: r.duration, warmup: r.warmup, streams: r.streams };
  return {};
}
