// The tools the model gets: the core of the openflow3d MCP server
// (bin/mcp-tools.mjs), with the same names, descriptions and results, run
// in-process on the sources, plus two that end an attempt: submit_scenario
// and give_up. Scenarios are passed inline (no file paths).
import {
  ShiftingBottleneck,
  Simulation,
  buildScenario,
  markBusy,
  scenarioJsonSchema,
  utilisationReport,
  validateScenario,
  type ScenarioSpec,
} from '../../src/core/index.js';
import { FlowMonitor, sanityChecks } from '../../src/ai/index.js';

export interface ToolDef {
  name: string;
  description: string;
  input_schema: { type: 'object'; properties: Record<string, unknown>; required?: string[] };
}

/** Longest run a tool (or the grader) will simulate, seconds. */
export const MAX_DURATION = 2 * 86400;

const scenarioArg = { scenario: { type: 'object', description: 'A scenario (openflow3d scenario JSON, version 1).' } };
const runArgs = {
  seed: { type: 'integer', description: "Random seed. Default: the scenario's seed." },
  duration: { type: 'number', description: "Seconds to simulate. Default: the scenario's duration, else 3600." },
  warmup: { type: 'number', description: 'Seconds to run before measuring rates and utilisation. Default: the scenario warmup, else 0.' },
};

export const SUBMIT = 'submit_scenario';
export const GIVE_UP = 'give_up';

export const TOOLS: ToolDef[] = [
  {
    name: 'scenario_schema',
    description:
      'The JSON Schema of openflow3d scenario files: nodes (tracks, storage aisles, stations, workstations, sorters, fleets, lifts, docks, palletizers), demand, failures and KPIs. Read it before writing a scenario.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'validate_scenario',
    description: 'Check a scenario and list problems with exact JSON paths and suggestions ("did you mean …").',
    input_schema: { type: 'object', properties: { ...scenarioArg }, required: ['scenario'] },
  },
  {
    name: 'run_scenario',
    description: 'Run a scenario headless and return its KPIs, every counter, and the busiest parts (utilisation over the measured period). Deterministic.',
    input_schema: { type: 'object', properties: { ...scenarioArg, ...runArgs, top: { type: 'integer', description: 'How many of the busiest parts to list. Default 8.' } }, required: ['scenario'] },
  },
  {
    name: 'check_scenario',
    description:
      "Run a scenario from time 0 and apply sanity checks: loads conserved, Little's law (load-seconds in the system match the loads' times), keeping up (no growing backlog), no dropped arrivals, utilisation within 0–100%, finite KPIs, every sink reached. Run it after building or editing a scenario, before quoting results.",
    input_schema: { type: 'object', properties: { ...scenarioArg, seed: runArgs.seed, duration: runArgs.duration }, required: ['scenario'] },
  },
  {
    name: 'explain_bottleneck',
    description:
      'Find what limits throughput: utilisation of every part after the warm-up, the shifting-bottleneck shares (how long each part was the longest-running fully busy part), and a short explanation with the next constraint.',
    input_schema: {
      type: 'object',
      properties: { ...scenarioArg, ...runArgs, interval: { type: 'number', description: 'Sampling interval for the shifting-bottleneck method, seconds. Default 60.' } },
      required: ['scenario'],
    },
  },
  {
    name: SUBMIT,
    description: 'Hand in your final scenario. This ends the task: call it once, when the scenario does what was asked.',
    input_schema: { type: 'object', properties: { ...scenarioArg }, required: ['scenario'] },
  },
  {
    name: GIVE_UP,
    description: 'End the task without a scenario, when you cannot build one that does what was asked. Say why.',
    input_schema: { type: 'object', properties: { reason: { type: 'string' } }, required: ['reason'] },
  },
];

export const SYSTEM_PROMPT = [
  'openflow3d simulates material flow (conveyors, storage aisles, shuttles, lifts, stations, sorters, AMR fleets, people). Read scenario_schema before writing a scenario; validate it; run check_scenario before quoting results; then run or explain_bottleneck. Runs are deterministic: quote the seed and duration with any figure.',
  '',
  'You are building a simulation scenario from a user request. Build exactly what is asked, with the run length asked for. When the scenario does what was asked, hand it in with submit_scenario. If you cannot, call give_up and say why. You have a limited number of tool calls, so do not repeat calls needlessly.',
].join('\n');

const round = (x: number) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : x);

/** Parse the scenario argument: an object, or JSON text of one. */
export function scenarioOf(args: Record<string, unknown>): ScenarioSpec {
  let s = args.scenario;
  if (typeof s === 'string') s = JSON.parse(s);
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error('Give `scenario` as an object.');
  return s as ScenarioSpec;
}

function checked(spec: ScenarioSpec, duration?: unknown): ScenarioSpec {
  const issues = validateScenario(spec);
  if (issues.length) throw new Error(`The scenario has problems:\n${issues.map((i) => `${i.path}: ${i.message}`).join('\n')}`);
  const d = typeof duration === 'number' ? duration : (spec.duration ?? 3600);
  if (!(d <= MAX_DURATION)) throw new Error(`Runs longer than ${MAX_DURATION} s are not available here.`);
  return spec;
}

const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);

const handlers: Record<string, (a: Record<string, unknown>) => unknown> = {
  scenario_schema: () => scenarioJsonSchema,
  validate_scenario: (a) => {
    const issues = validateScenario(scenarioOf(a));
    return issues.length ? { valid: false, issues } : { valid: true };
  },
  run_scenario: (a) => {
    const spec = checked(scenarioOf(a), a.duration);
    const sim = new Simulation({ seed: num(a.seed) ?? spec.seed, dt: spec.dt });
    const built = buildScenario(sim, spec);
    const end = num(a.duration) ?? spec.duration ?? 3600;
    const w = Math.min(Math.max(0, num(a.warmup) ?? spec.warmup ?? 0), end);
    sim.run(w);
    const mark = markBusy(sim);
    sim.run(end - w);
    return {
      scenario: spec.name ?? null,
      seed: sim.seed,
      simulated: end,
      warmup: w,
      kpis: Object.fromEntries(built.kpis.map((k) => [k.name, round(k.value(sim))])),
      busiest: utilisationReport(sim, mark).slice(0, num(a.top) ?? 8).map((b) => ({ id: b.id, busy: round(b.busy) })),
      counters: sim.metrics.snapshot(),
    };
  },
  check_scenario: (a) => {
    const spec = checked(scenarioOf(a), a.duration);
    const sim = new Simulation({ seed: num(a.seed) ?? spec.seed, dt: spec.dt });
    const built = buildScenario(sim, spec);
    const monitor = new FlowMonitor(sim);
    sim.run(num(a.duration) ?? spec.duration ?? 3600);
    const kpis = Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)]));
    const checks = sanityChecks(sim, monitor, kpis);
    const worst = checks.some((c) => c.status === 'fail') ? 'fail' : checks.some((c) => c.status === 'warn') ? 'warn' : 'pass';
    return { status: worst, seed: sim.seed, simulated: sim.time, checks, kpis: Object.fromEntries(Object.entries(kpis).map(([k, v]) => [k, round(v)])) };
  },
  explain_bottleneck: (a) => {
    const spec = checked(scenarioOf(a), a.duration);
    const sim = new Simulation({ seed: num(a.seed) ?? spec.seed, dt: spec.dt });
    const built = buildScenario(sim, spec);
    const end = num(a.duration) ?? spec.duration ?? 3600;
    const w = Math.min(Math.max(0, num(a.warmup) ?? spec.warmup ?? 0), end);
    sim.run(w);
    const mark = markBusy(sim);
    const sb = new ShiftingBottleneck(sim, { interval: num(a.interval) ?? 60 });
    sim.run(end - w);
    const busiest = utilisationReport(sim, mark);
    const shares = sb.shares();
    const top = shares[0];
    const second = shares.find((s) => s.id !== top?.id && s.total > 0.05);
    const busy = (id: string) => busiest.find((b) => b.id === id)?.busy ?? 0;
    let explanation: string;
    if (!top || top.total < 0.05)
      explanation = busiest[0]
        ? `No part was fully busy for long: the busiest is ${busiest[0].id} at ${Math.round(busiest[0].busy * 100)}%. Throughput is set by demand, not capacity.`
        : 'No part reports busy time.';
    else {
      explanation = `${top.id} was the bottleneck ${Math.round(top.total * 100)}% of the time (${Math.round(top.sole * 100)}% alone), ${Math.round(busy(top.id) * 100)}% busy.`;
      if (second) explanation += ` Next: ${second.id} (${Math.round(second.total * 100)}% of the time, ${Math.round(busy(second.id) * 100)}% busy); adding capacity at ${top.id} moves the limit there.`;
      else explanation += ' No other part shares the role: adding capacity there raises throughput until another part fills up.';
    }
    return {
      explanation,
      measured: sim.time - w,
      bottlenecks: shares.filter((s) => s.total > 0).slice(0, 8).map((s) => ({ id: s.id, total: round(s.total), sole: round(s.sole), shifting: round(s.shifting), busy: round(busy(s.id)) })),
      busiest: busiest.slice(0, 12).map((b) => ({ id: b.id, busy: round(b.busy) })),
      kpis: Object.fromEntries(built.kpis.map((k) => [k.name, round(k.value(sim))])),
    };
  },
};

/** Longest tool result passed back to the model, characters. */
const MAX_RESULT = 40_000;

/** Run one of the simulation tools. Errors become an error result, as an MCP server returns them. */
export function callTool(name: string, args: unknown): { text: string; isError: boolean } {
  const h = handlers[name];
  if (!h) return { text: `Unknown tool "${name}".`, isError: true };
  try {
    const out = h(args && typeof args === 'object' ? (args as Record<string, unknown>) : {});
    let text = JSON.stringify(out);
    if (text.length > MAX_RESULT) text = `${text.slice(0, MAX_RESULT)}… (cut at ${MAX_RESULT} characters)`;
    return { text, isError: false };
  } catch (e) {
    return { text: e instanceof Error ? e.message : String(e), isError: true };
  }
}
