#!/usr/bin/env node
// openflow3d MCP server (Model Context Protocol, stdio): lets an AI assistant
// validate, run, compare and size scenarios, and find bottlenecks.
//
//   claude mcp add openflow3d -- npx -y -p openflow3d@next openflow3d-mcp
//
// Every run is deterministic: the same scenario, seed and duration give the
// same answer, so an assistant's numbers can be checked by re-running them.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import {
  Simulation,
  VERSION,
  buildScenario,
  capacitySweep,
  compareScenarios,
  markBusy,
  scenarioJsonSchema,
  utilisationReport,
  validateScenario,
} from '../dist/core/index.js';

const PROTOCOL = '2025-06-18';

const scenarioArg = {
  scenario: { type: 'object', description: 'A scenario (openflow3d scenario JSON, version 1). Give this or `path`.' },
  path: { type: 'string', description: 'Path to a scenario .json file. Give this or `scenario`.' },
};
const runArgs = {
  seed: { type: 'integer', description: "Random seed. Default: the scenario's seed." },
  duration: { type: 'number', description: "Seconds to simulate. Default: the scenario's duration, else 3600." },
  warmup: { type: 'number', description: 'Seconds to run before measuring rates and utilisation. Default: the scenario warmup, else 0.' },
};

const TOOLS = [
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

const handlers = {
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
};

// ---------------------------------------------------------------- JSON-RPC over stdio

const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const error = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

async function onMessage(m) {
  if (!m || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return;
  const { id, method, params = {} } = m;
  if (id === undefined) return; // notifications (initialized, cancelled): nothing to do
  switch (method) {
    case 'initialize':
      return reply(id, {
        protocolVersion: params.protocolVersion ?? PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: 'openflow3d', version: VERSION },
        instructions:
          'openflow3d simulates material flow (conveyors, storage aisles, shuttles, lifts, stations, sorters, AMR fleets). Read scenario_schema before writing a scenario; validate it; then run, compare or capacity_sweep. Runs are deterministic: quote the seed and duration with any figure.',
      });
    case 'ping':
      return reply(id, {});
    case 'tools/list':
      return reply(id, { tools: TOOLS });
    case 'tools/call': {
      const fn = handlers[params.name];
      if (!fn) return error(id, -32602, `Unknown tool: ${params.name}`);
      try {
        const out = await fn(params.arguments ?? {});
        return reply(id, { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], structuredContent: out });
      } catch (e) {
        return reply(id, { content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }], isError: true });
      }
    }
    default:
      return error(id, -32601, `Method not found: ${method}`);
  }
}

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return error(null, -32700, 'Parse error');
  }
  void onMessage(m);
});
