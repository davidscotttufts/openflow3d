// The openflow3d MCP tools: definitions and handlers, shared by the stdio
// server (bin/openflow3d-mcp.mjs) and its worker threads for long runs.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  KpiRecorder,
  ShiftingBottleneck,
  Simulation,
  buildScenario,
  capacitySweep,
  compareScenarios,
  markBusy,
  policyNames,
  scenarioJsonSchema,
  utilisationReport,
  validateScenario,
} from '../dist/core/index.js';
import { FlowMonitor, ScenarioEnv, diffScenarios, evaluateBatch, optimize, sanityChecks } from '../dist/ai/index.js';

const scenarioArg = {
  scenario: { type: 'object', description: 'A scenario (openflow3d scenario JSON, version 1). Give this or `path`.' },
  path: { type: 'string', description: 'Path to a scenario .json file. Give this or `scenario`.' },
};
const runArgs = {
  seed: { type: 'integer', description: "Random seed. Default: the scenario's seed." },
  duration: { type: 'number', description: "Seconds to simulate. Default: the scenario's duration, else 3600." },
  warmup: { type: 'number', description: 'Seconds to run before measuring rates and utilisation. Default: the scenario warmup, else 0.' },
};

export const TOOLS = [
  {
    name: 'scenario_schema',
    description: 'The JSON Schema of openflow3d scenario files: nodes (tracks, storage aisles, stations, workstations, sorters, fleets, lifts, docks, palletizers), demand, failures and KPIs. Read it before writing a scenario.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'validate_scenario',
    description: 'Check a scenario and list problems with exact JSON paths and suggestions ("did you mean …").',
    inputSchema: { type: 'object', properties: { ...scenarioArg } },
  },
  {
    name: 'run_scenario',
    description: "Run a scenario headless and return its KPIs, every counter, and the busiest parts (utilisation over the measured period). Deterministic.",
    inputSchema: { type: 'object', properties: { ...scenarioArg, ...runArgs, top: { type: 'integer', description: 'How many of the busiest parts to list. Default 8.' } } },
  },
  {
    name: 'compare_scenarios',
    description: 'Run several scenario variants on the same seed and duration and compare their KPIs, the first as the baseline (with % changes).',
    inputSchema: {
      type: 'object',
      properties: {
        variants: { type: 'array', description: 'Variants: { name, scenario } or { name, path }.', items: { type: 'object' } },
        seed: runArgs.seed,
        duration: runArgs.duration,
      },
      required: ['variants'],
    },
  },
  {
    name: 'capacity_sweep',
    description:
      'Find what a design can do: run the scenario at several demand rates (sets demand[i].rate) and seeds, and report achieved throughput per rate, the knee (highest rate still kept up with, ≥ 95%), the capacity and the binding resource. Throughput is a counter per hour over the measured period.',
    inputSchema: {
      type: 'object',
      properties: {
        ...scenarioArg,
        rates: { type: 'array', items: { type: 'number' }, description: 'Demand rates to try (per hour), e.g. [200, 400, 600, 800].' },
        counter: { type: 'string', description: 'Counter that measures throughput, e.g. "orders.completed". Default "orders.completed".' },
        demand: { type: 'integer', description: 'Index of the demand entry whose rate is varied. Default 0.' },
        seeds: { type: 'array', items: { type: 'integer' }, description: 'Seeds (replications). Default [1, 2, 3].' },
        duration: runArgs.duration,
        warmup: runArgs.warmup,
      },
      required: ['rates'],
    },
  },
  {
    name: 'show_scenario',
    description:
      'Show a scenario as an interactive 3D simulation in the chat (hosts with MCP Apps), with play, speed, seek and heat maps. Elsewhere it returns the scene and a short summary. Use it after building or changing a scenario, so the user can see it work.',
    inputSchema: { type: 'object', properties: { ...scenarioArg, seed: runArgs.seed, title: { type: 'string', description: 'Title shown above the view.' } } },
    _meta: { ui: { resourceUri: 'ui://openflow3d/player.html' } },
  },
  {
    name: 'list_policies',
    description: 'Named decision policies (fleet dispatch, crew task choice, order release, storage slotting, sorter chutes) that a scenario can set with "policy": name or { name, params }. Optionally of one kind.',
    inputSchema: { type: 'object', properties: { kind: { type: 'string', enum: ['fleet', 'crew', 'release', 'storage', 'sorter'] } } },
  },
  {
    name: 'diff_scenarios',
    description: 'What changed between two scenarios: added, removed and changed values with their JSON paths (nodes and failures matched by id). Use it to explain or check an edit.',
    inputSchema: {
      type: 'object',
      properties: { before: { type: 'object', description: 'A scenario, or { path }.' }, after: { type: 'object', description: 'A scenario, or { path }.' } },
      required: ['before', 'after'],
    },
  },
  {
    name: 'check_scenario',
    description:
      "Run a scenario from time 0 and apply sanity checks: loads conserved, Little's law (load-seconds in the system match the loads' times), keeping up (no growing backlog), no dropped arrivals, utilisation within 0–100%, finite KPIs, every sink reached. Run it after building or editing a scenario, before quoting results.",
    inputSchema: { type: 'object', properties: { ...scenarioArg, seed: runArgs.seed, duration: runArgs.duration } },
  },
  {
    name: 'explain_bottleneck',
    description:
      'Find what limits throughput: utilisation of every part after the warm-up, the shifting-bottleneck shares (how long each part was the longest-running fully busy part), and a short explanation with the next constraint.',
    inputSchema: { type: 'object', properties: { ...scenarioArg, ...runArgs, interval: { type: 'number', description: 'Sampling interval for the shifting-bottleneck method, seconds. Default 60.' } } },
  },
  {
    name: 'kpi_series',
    description: "The scenario's KPIs and the number of loads in the system over time, one row per interval. For charts and for seeing warm-up, peaks and drift.",
    inputSchema: { type: 'object', properties: { ...scenarioArg, seed: runArgs.seed, duration: runArgs.duration, every: { type: 'number', description: 'Seconds between rows. Default: the duration / 60, at least 60.' } } },
  },
  {
    name: 'sweep_parameters',
    description:
      'Run scenario variants given as decision variables and candidate values, every candidate over the same seeds (common random numbers), and return the objective and every KPI per candidate with confidence intervals. Variables: { name, path: "nodes[id=pick].capacity", type: "int"|"float"|"choice", min, max, choices }.',
    inputSchema: {
      type: 'object',
      properties: {
        ...scenarioArg,
        variables: { type: 'array', items: { type: 'object' } },
        candidates: { type: 'array', items: {}, description: 'Values per candidate: a list in variable order, or an object by variable name.' },
        seeds: { type: 'array', items: { type: 'integer' }, description: 'Default [1, 2, 3].' },
        duration: runArgs.duration,
        objective: { type: 'string', description: 'KPI to report as the objective. Default: the first KPI.' },
      },
      required: ['variables', 'candidates'],
    },
  },
  {
    name: 'optimize',
    description:
      'Search decision variables for the best value of a KPI with CMA-ES (integers and choices allowed), each candidate over the same seeds. Optionally add a cost per unit of each variable, e.g. { "servers": 40 }, to trade capacity against performance. Deterministic for a seed.',
    inputSchema: {
      type: 'object',
      properties: {
        ...scenarioArg,
        variables: { type: 'array', items: { type: 'object' }, description: 'Decision variables with min and max (or choices).' },
        objective: { type: 'string', description: 'KPI name. Default: the first KPI.' },
        maximize: { type: 'boolean', description: 'Maximise the KPI instead of minimising. Default false.' },
        costs: { type: 'object', description: 'Added to the minimised objective: cost per unit of each numeric variable, by name.' },
        seeds: { type: 'array', items: { type: 'integer' }, description: 'Default [1, 2, 3].' },
        duration: runArgs.duration,
        budget: { type: 'integer', description: 'Total runs allowed (candidates × seeds). Default 120.' },
        seed: { type: 'integer', description: "The optimiser's own seed. Default 1." },
      },
      required: ['variables'],
    },
  },
  {
    name: 'agent_step',
    description:
      'Act as the decision maker for a fleet, crew or order release, one decision at a time, without server state: give the scenario, what to drive, a seed and every choice made so far; the run is replayed exactly and the next decision (its choices and features) is returned, with the reward so far. Append your choice index to `actions` and call again.',
    inputSchema: {
      type: 'object',
      properties: {
        ...scenarioArg,
        drive: { type: 'array', items: { type: 'string' }, description: 'Ids of fleets, crews or order releases to decide for.' },
        seed: { type: 'integer', description: 'Default 1.' },
        actions: { type: 'array', items: { type: 'integer' }, description: 'Choice indices made so far, in order. Default [].' },
        horizon: { type: 'number', description: 'Seconds to run in total. Default 3600.' },
      },
      required: ['drive'],
    },
  },
];
function load(args) {
  if (args.scenario && typeof args.scenario === 'object') return args.scenario;
  if (typeof args.path === 'string') return JSON.parse(readFileSync(resolve(args.path), 'utf8'));
  throw new Error('Give `scenario` (an object) or `path` (a .json file).');
}

function checked(spec) {
  const issues = validateScenario(spec);
  if (issues.length) throw new Error(`The scenario has problems:\n${issues.map((i) => `${i.path}: ${i.message}`).join('\n')}`);
  return spec;
}

/** Build, warm up, run; measure counters and utilisation after the warm-up. */
function measure(spec, { seed, duration, warmup }) {
  const sim = new Simulation({ seed: seed ?? spec.seed, dt: spec.dt });
  const built = buildScenario(sim, spec);
  const end = duration ?? spec.duration ?? 3600;
  const w = Math.min(Math.max(0, warmup ?? spec.warmup ?? 0), end);
  sim.run(w);
  const before = sim.metrics.snapshot();
  const mark = markBusy(sim);
  sim.run(end - w);
  const after = sim.metrics.snapshot();
  const hours = (end - w) / 3600;
  const perHour = (name) => (hours > 0 ? ((after[name] ?? 0) - (before[name] ?? 0)) / hours : 0);
  return { sim, built, end, warmup: w, perHour, busiest: utilisationReport(sim, mark), counters: after };
}

const round = (x) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : x);

export const handlers = {
  scenario_schema: () => scenarioJsonSchema,
  validate_scenario: (a) => {
    const issues = validateScenario(load(a));
    return issues.length ? { valid: false, issues } : { valid: true };
  },
  run_scenario: (a) => {
    const spec = checked(load(a));
    const t0 = performance.now();
    const m = measure(spec, a);
    return {
      scenario: spec.name ?? null,
      seed: m.sim.seed,
      simulated: m.end,
      warmup: m.warmup,
      wallMs: Math.round(performance.now() - t0),
      kpis: Object.fromEntries(m.built.kpis.map((k) => [k.name, round(k.value(m.sim))])),
      busiest: m.busiest.slice(0, a.top ?? 8).map((b) => ({ id: b.id, busy: round(b.busy) })),
      counters: m.counters,
    };
  },
  compare_scenarios: (a) => {
    if (!Array.isArray(a.variants) || a.variants.length < 2) throw new Error('Give at least two variants.');
    const variants = a.variants.map((v, i) => ({ name: v.name ?? `variant ${i + 1}`, scenario: checked(load(v)) }));
    const cmp = compareScenarios(variants, { seed: a.seed, duration: a.duration });
    return { kpis: cmp.kpis, runs: cmp.runs.map((r) => ({ name: r.name, values: r.values.map(round) })), table: cmp.table() };
  },
  capacity_sweep: async (a) => {
    const spec = checked(load(a));
    const di = a.demand ?? 0;
    if (!spec.demand?.[di]) throw new Error(`The scenario has no demand[${di}] to vary.`);
    const counter = a.counter ?? 'orders.completed';
    const r = await capacitySweep({
      loads: a.rates,
      seeds: a.seeds,
      run: (rate, seed) => {
        const s = { ...spec, demand: spec.demand.map((d, i) => (i === di ? { ...d, rate } : d)) };
        const m = measure(s, { seed, duration: a.duration, warmup: a.warmup });
        return { throughput: m.perHour(counter), utilisation: Object.fromEntries(m.busiest.slice(0, 12).map((b) => [b.id, b.busy])) };
      },
    });
    return {
      counter: `${counter} per hour`,
      knee: r.knee,
      capacity: round(r.capacity),
      binding: r.binding,
      points: r.points.map((p) => ({
        rate: p.load,
        achieved: round(p.throughput.mean),
        range: [round(p.throughput.min), round(p.throughput.max)],
        keepsUp: p.keepsUp,
        busiest: p.busiest,
        busiestShare: p.busiest ? round(p.utilisation[p.busiest]) : null,
      })),
    };
  },
  show_scenario: (a) => {
    const spec = checked(load(a));
    const scenario = a.seed === undefined ? spec : { ...spec, seed: a.seed };
    const kinds = {};
    for (const n of scenario.nodes) kinds[n.type] = (kinds[n.type] ?? 0) + 1;
    return {
      summary: `${scenario.name ?? 'Scenario'}: ${Object.entries(kinds).map(([k, n]) => `${n} ${k}${n > 1 ? 's' : ''}`).join(', ')}; seed ${scenario.seed ?? 1}.`,
      scene: { title: a.title ?? scenario.name ?? 'Simulation', scenario, view: { autoplay: true } },
    };
  },
  list_policies: (a) => policyNames(a.kind),
  diff_scenarios: (a) => {
    const spec = (x) => (x && typeof x === 'object' && typeof x.path === 'string' && !x.nodes ? load(x) : x && typeof x === 'object' && x.scenario ? x.scenario : x);
    const changes = diffScenarios(spec(a.before), spec(a.after));
    return { changes: changes.length, diff: changes };
  },
  check_scenario: (a) => {
    const spec = checked(load(a));
    const sim = new Simulation({ seed: a.seed ?? spec.seed, dt: spec.dt });
    const built = buildScenario(sim, spec);
    const monitor = new FlowMonitor(sim);
    sim.run(a.duration ?? spec.duration ?? 3600);
    const kpis = Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)]));
    const checks = sanityChecks(sim, monitor, kpis);
    const worst = checks.some((c) => c.status === 'fail') ? 'fail' : checks.some((c) => c.status === 'warn') ? 'warn' : 'pass';
    return { status: worst, seed: sim.seed, simulated: sim.time, checks, kpis: Object.fromEntries(Object.entries(kpis).map(([k, v]) => [k, round(v)])) };
  },
  explain_bottleneck: (a) => {
    const spec = checked(load(a));
    const sim = new Simulation({ seed: a.seed ?? spec.seed, dt: spec.dt });
    const built = buildScenario(sim, spec);
    const end = a.duration ?? spec.duration ?? 3600;
    const w = Math.min(Math.max(0, a.warmup ?? spec.warmup ?? 0), end);
    sim.run(w);
    const mark = markBusy(sim);
    const sb = new ShiftingBottleneck(sim, { interval: a.interval ?? 60 });
    sim.run(end - w);
    const busiest = utilisationReport(sim, mark);
    const shares = sb.shares();
    const top = shares[0];
    const second = shares.find((s) => s.id !== top?.id && s.total > 0.05);
    const busy = (id) => busiest.find((b) => b.id === id)?.busy ?? 0;
    let explanation;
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
  kpi_series: (a) => {
    const spec = checked(load(a));
    const sim = new Simulation({ seed: a.seed ?? spec.seed, dt: spec.dt });
    const built = buildScenario(sim, spec);
    const end = a.duration ?? spec.duration ?? 3600;
    const every = Math.max(a.every ?? Math.max(60, end / 60), end / 500);
    const kpis = [...built.kpis, { name: 'Loads in system', value: (s) => s.loadCount }];
    const rec = new KpiRecorder(sim, kpis, every);
    sim.run(end);
    return { every, columns: ['t', ...kpis.map((k) => k.name)], rows: rec.rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, round(v)]))) };
  },
  sweep_parameters: (a) => {
    const spec = checked(load(a));
    const res = evaluateBatch(spec, a.variables, a.candidates, { seeds: a.seeds, duration: a.duration, objective: a.objective });
    const sum = (x) => ({ mean: round(x.mean), half: round(x.half), low: round(x.low), high: round(x.high), n: x.n });
    return { seeds: a.seeds ?? [1, 2, 3], results: res.map((r) => ({ values: r.values, objective: sum(r.objective), perSeed: r.perSeed.map(round), kpis: Object.fromEntries(Object.entries(r.kpis).map(([k, v]) => [k, sum(v)])) })) };
  },
  optimize: (a) => {
    const spec = checked(load(a));
    const costs = a.costs ?? {};
    const sign = a.maximize ? -1 : 1;
    const objective = (kpis, values) => {
      const name = a.objective ?? Object.keys(kpis)[0];
      if (!(name in kpis)) throw new Error(`No KPI "${name}" (KPIs: ${Object.keys(kpis).join(', ')})`);
      let y = sign * kpis[name];
      for (const [k, c] of Object.entries(costs)) y += c * (Number(values[k]) || 0);
      return y;
    };
    const r = optimize(spec, a.variables, { objective, seeds: a.seeds, duration: a.duration, budget: a.budget ?? 120, seed: a.seed });
    const view = (e) => ({ values: e.values, score: round(e.objective.mean), half: round(e.objective.half), kpis: Object.fromEntries(Object.entries(e.kpis).map(([k, s]) => [k, round(s.mean)])) });
    return {
      score: `${a.maximize ? '−' : ''}${a.objective ?? 'first KPI'}${Object.keys(costs).length ? ' + costs' : ''} (lower is better)`,
      best: view(r.best),
      evaluated: r.history.length,
      generations: r.generations,
      history: r.history.map(view),
    };
  },
  agent_step: (a) => {
    const spec = checked(load(a));
    const env = new ScenarioEnv(spec, { drive: a.drive, horizon: a.horizon ?? 3600 });
    let s = env.reset(a.seed ?? 1);
    let reward = s.reward;
    const actions = a.actions ?? [];
    for (const [i, act] of actions.entries()) {
      if (!s.decisions.length) throw new Error(`actions[${i}]: the run had already ended`);
      s = env.step({ [s.decisions[0].id]: act });
      reward += s.reward;
    }
    const d = s.decisions[0];
    return {
      t: round(s.t),
      done: s.terminated || s.truncated,
      reward: round(reward),
      step: actions.length,
      decision: d ? { owner: d.owner, point: d.point, choices: d.choices.length, options: d.choices.map((c, i) => ({ index: i, choice: c, features: d.features[i].map(round) })) } : null,
      kpis: Object.fromEntries(env.kpis().map((k) => [k.name, round(k.value)])),
    };
  },
};


/** FNV-1a hash of a scenario's JSON, so a result can be tied to the exact scenario that produced it. */
export function scenarioHash(args) {
  let spec;
  try {
    spec = load(args);
  } catch {
    return null;
  }
  const text = JSON.stringify(spec);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}
