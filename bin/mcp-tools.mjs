// The openflow3d MCP tools: definitions and handlers, shared by the stdio
// server (bin/openflow3d-mcp.mjs) and its worker threads for long runs.
import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isMainThread } from 'node:worker_threads';
import {
  KpiRecorder,
  ShiftingBottleneck,
  Simulation,
  buildScenario,
  capacitySweep,
  compareScenarios,
  markBusy,
  policyNames,
  SCENARIO_LIMITS,
  staticChecks,
  scenarioJsonSchema,
  utilisationReport,
  validateKpis,
  validateScenario,
} from '../dist/core/index.js';
import { VERSION } from '../dist/core/index.js';
import { EQUIPMENT_BINDING, applyEquipment, equipmentDigest, validateEquipment } from '../dist/data/index.js';
import { genericRecords, recordsFor, recordsIn, summary } from './equipment-library.mjs';
import { FlowMonitor, ScenarioEnv, diffScenarios, evaluateBatch, optimize, proveScenario, sanityChecks, sizeLine, verifyProof } from '../dist/ai/index.js';
import { runMeasured } from '../dist/scenario/warmup.js';
import { comparisonOf } from '../dist/scenario/compare.js';
import { canonicalJson } from '../dist/scenario/fingerprint.js';
import { buildOperations, validateOperationsKpis } from '../dist/operations/build.js';
import { buildSite } from '../dist/operations/build-site.js';
import { operationsChecks } from '../dist/operations/checks.js';
import { proveSite, verifySiteProof } from '../dist/operations/proof.js';
import { SiteEnv } from '../dist/operations/site-env.js';
import { optimizeSite, sweepSite } from '../dist/operations/sweep-site.js';
import { delayImpact } from '../dist/operations/delay-impact.js';
import { operationsJsonSchema } from '../dist/operations/schema.js';
import { describeScenarioSchema } from '../dist/scenario/schema-help.js';
// Stacker cranes, cube-grid storage and tugger trains (experimental): registers their node types.
import { EXTRA_TYPES, scenarioExtraJsonSchema } from '../dist/equipment-extra/index.js';
import { validateOperations } from '../dist/operations/validate.js';
import { checkStockScan } from '../dist/operations/stock-scan.js';
import { LINK_LIMITS, LinkError, sceneLink } from '../dist/standalone/link.js';
import { buildScenePage } from './build-scene.mjs';
import { EnergyModelError, energyOfScenario, energyOptionsFromFile } from '../dist/energy/index.js';
import { CAMERA_COVERAGE_TOOL, cameraCoverageAnswer } from '../dist/cameras/tool.js';
import { TRACKS_SUMMARY_TOOL, tracksSummaryAnswer } from '../dist/tracks/tool.js';
import { AREA_STATUS_TOOL, areaStatusAnswer } from '../dist/areas/tool.js';

/**
 * Sensitive cameras (openflow3d/cameras: security cameras by default) are
 * left out of camera_coverage answers unless whoever starts the server sets
 * OPENFLOW3D_MCP_SENSITIVE_CAMERAS=1: the host decides, not the assistant.
 */
export const sensitiveCamerasAllowed = () => process.env.OPENFLOW3D_MCP_SENSITIVE_CAMERAS === '1';
import { capacityCurve, capacityCurveFile } from '../dist/network/index.js';
import { ComposeError, composeScenario, mergeScenarios } from '../dist/compose/index.js';

/**
 * Most work one tool call may ask for. Each can be changed with an environment
 * variable, e.g. OPENFLOW3D_MCP_MAX_DURATION=2592000 for 30 days.
 */
const limit = (name, dflt, max = Infinity, why = '', whole = false) => {
  const raw = process.env[`OPENFLOW3D_MCP_MAX_${name}`];
  const v = raw === undefined || raw === '' ? dflt : Number(raw);
  if (!(Number.isFinite(v) && v > 0)) badLimit(`OPENFLOW3D_MCP_MAX_${name} must be a positive number, not "${raw}"`);
  if (whole && !Number.isInteger(v)) badLimit(`OPENFLOW3D_MCP_MAX_${name} is a count and must be a whole number, not "${raw}"`);
  if (v > max) badLimit(`OPENFLOW3D_MCP_MAX_${name} must be at most ${max}${why}, not ${raw}`);
  return v;
};
/** A bad limit: the server stops at start with one line naming the variable (no stack trace); elsewhere it throws. */
function badLimit(message) {
  if (isMainThread && /openflow3d-mcp(\.mjs)?$/.test(process.argv[1] ?? '')) {
    process.stderr.write(`openflow3d-mcp: ${message}\n`);
    process.exit(1);
  }
  throw new Error(message);
}
export const LIMITS = {
  /** Simulated seconds per run (7 days); never more than SCENARIO_LIMITS.maxDuration (30 days), which the library enforces anyway. */
  duration: limit('DURATION', 7 * 86400, SCENARIO_LIMITS.maxDuration, ' (SCENARIO_LIMITS.maxDuration, 30 days)'),
  /** Seeds per call. */
  seeds: limit('SEEDS', 100, Infinity, '', true),
  /** Runs per call in all (candidates or rates × seeds, the optimiser's budget, variants). */
  runs: limit('RUNS', 2000, Infinity, '', true),
  /** Points per call: rates in a capacity sweep, candidates in a parameter sweep. */
  points: limit('POINTS', 200, Infinity, '', true),
  /** Decisions replayed by one agent_step call. */
  actions: limit('ACTIONS', 100000, Infinity, '', true),
  /**
   * Wall-clock seconds one tool call may run in a worker (10 minutes). A call
   * over it is stopped (its worker is terminated) and answered with an error:
   * a scenario that takes hours to run (a tiny time step over a long run)
   * cannot hold a worker. At most 2147483 (the timer's limit).
   */
  seconds: limit('SECONDS', 600, 2_147_483, ' (the largest timer Node.js can set)'),
  /** Heap of each worker thread, in MB: a call that needs more fails alone instead of taking the server down. */
  memoryMb: limit('MEMORY_MB', 2048),
  /** Tasks working at once for this server's client (each stdio server has one client). */
  tasks: limit('TASKS', 32, Infinity, '', true),
  /**
   * Plain (non-task) tool calls waiting for a worker or running at once. One
   * more is refused with a JSON-RPC error (-32000), so a client can't queue
   * calls (each up to requestMb of arguments) without bound.
   */
  calls: limit('CALLS', 32, Infinity, '', true),
  /** Size of one request line in MB (the scenario is in it). */
  requestMb: limit('REQUEST_MB', 32),
  /** Nesting depth of one request's JSON (a scenario needs about 10). */
  depth: limit('DEPTH', 64, 10_000, '', true),
  /** Pages build_scene_page may write in one server session (one process). */
  pages: limit('PAGES', 20, 1000, '', true),
};

/** build_scene_page: the subfolder of the working folder it writes to, and the most one page may weigh. */
export const PAGE_LIMITS = { folder: 'scenes', maxBytes: 2 * 1024 * 1024 };
/** A page file name (without .html): letters, digits, - and _, so it can never name another folder. */
export const PAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** The folder `path` arguments resolve against: the server's working directory (links resolved). */
export const ROOT = (() => {
  try {
    return realpathSync(process.cwd());
  } catch {
    return process.cwd();
  }
})();

const scenarioArg = {
  scenario: { type: 'object', description: 'A scenario (openflow3d scenario JSON, version 1). Give this or `path`, not both.' },
  path: { type: 'string', description: `Path to a scenario .json file, relative to this server's working folder (${ROOT}); list_scenarios lists the ones there. Give this or \`scenario\`, not both.` },
};
/** How the site is run, for the tools that can run it (experimental). */
const operationsArg = {
  operations: { type: 'object', description: 'How the site is run, beside the scenario: booked trucks, yards, pick areas, orders, shifts and charging (operations file JSON; scenario_schema with file "operations" gives its schema). Its KPIs are reported with the scenario\'s. Give this or `operationsPath`, not both.' },
  operationsPath: { type: 'string', description: "Path to an operations .json file under this server's working folder. Give this or `operations`, not both." },
};
const runArgs = {
  seed: { type: 'integer', description: "Random seed. Default: the scenario's seed." },
  duration: { type: 'number', description: "Seconds to simulate. Default: the scenario's duration, else 3600." },
  warmup: {
    type: 'number',
    description: "Seconds at the start that are not measured: KPIs, rates and utilisation cover only the time after it, within `duration`. Default 0. (The scenario's own `warmup` field only sets where a 3D view starts and is not used here.)",
  },
};
const streamsArg = {
  streams: {
    type: 'string',
    enum: ['shared', 'separate'],
    description: 'Random streams: "separate" puts demand and failures on their own streams, so variants that differ in structure see the same arrivals (tighter comparisons). Default: the scenario\'s `streams`, else "separate".',
  },
};

/** The scenario schema with its descriptions (units, defaults), made once. */
let describedScenarioSchema;
/** The same with openflow3d/equipment-extra's nodes (file "scenario-extra"). */
let describedExtraSchema;

export const TOOLS = [
  {
    name: 'scenario_schema',
    description: 'The JSON Schema of openflow3d scenario files: nodes (tracks, storage aisles, stations, workstations, sorters, fleets, lifts, docks, palletizers), demand, failures and KPIs. Read it before writing a scenario. With file "operations": the schema of the file beside it that says how the site is run. With file "scenario-extra": the scenario schema with stacker cranes, cube-grid storage and tugger trains as well (openflow3d/equipment-extra, experimental; this server runs them).',
    inputSchema: { type: 'object', properties: { file: { type: 'string', enum: ['scenario', 'operations', 'scenario-extra'], description: 'Which schema. Default "scenario".' } } },
  },
  {
    name: 'validate_scenario',
    description: 'Check a scenario and list problems with exact JSON paths and suggestions ("did you mean …").',
    inputSchema: { type: 'object', properties: { ...scenarioArg, ...operationsArg } },
  },
  {
    name: 'run_scenario',
    description: "Run a scenario headless and return its KPIs, every counter, and the busiest parts (utilisation over the measured period), with `warnings` from building and running it. Deterministic.",
    inputSchema: { type: 'object', properties: { ...scenarioArg, ...operationsArg, ...runArgs, ...streamsArg, top: { type: 'integer', description: 'How many of the busiest parts to list. Default 8.' } } },
  },
  {
    name: 'compare_scenarios',
    description: "Run several scenario variants on the same seed and duration (the call's, else the first variant's) and compare their KPIs, the first as the baseline (with % changes). The result gives the seed, duration, warm-up and streams used; `warnings` names a variant whose own seed or duration was not used.",
    inputSchema: {
      type: 'object',
      properties: {
        variants: { type: 'array', minItems: 2, description: 'Variants: { name, scenario } or { name, path }, each with its own `operations` or `operationsPath` if it has one.', items: { type: 'object' } },
        seed: runArgs.seed,
        duration: runArgs.duration,
        warmup: runArgs.warmup,
        ...streamsArg,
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
        ...operationsArg,
        rates: { type: 'array', items: { type: 'number' }, description: 'Demand rates to try (per hour), e.g. [200, 400, 600, 800].' },
        counter: { type: 'string', description: 'Counter of finished work that measures throughput, e.g. "orders.completed" or "<sink id>.consumed". Default "orders.completed". A counter of what arrives (such as "orders.created") follows demand whether or not the system keeps up: the result then carries a `warning`.' },
        demand: { type: 'integer', description: 'Index of the demand entry whose rate is varied. Default 0.' },
        seeds: { type: 'array', items: { type: 'integer' }, description: 'Seeds (replications). Default [1, 2, 3].' },
        duration: runArgs.duration,
        warmup: runArgs.warmup,
        ...streamsArg,
      },
      required: ['rates'],
    },
  },
  {
    name: 'show_scenario',
    description: `Show a scenario as an interactive 3D simulation in the chat (hosts with MCP Apps), with play, speed, seek and heat maps, and get a link that opens the same simulation in any browser. Use it after building or changing a scenario, so the user can see it work. Its text says whether this host shows the view; where it doesn't, give the user the link (or, for a local file that works offline, call build_scene_page) instead of writing a 3D version yourself. To show a file, give its \`path\` relative to this server's working folder (${ROOT}): call list_scenarios to see the scenario files there instead of asking the user for a folder.`,
    inputSchema: { type: 'object', properties: { ...scenarioArg, ...operationsArg, seed: runArgs.seed, title: { type: 'string', description: `Title shown above the view. The link carries only its first ${LINK_LIMITS.maxTitle} characters (the result's \`linkTitleCut\` says when it was cut).` } } },
    // ui.resourceUri is the MCP Apps key; the flat "ui/resourceUri" is its
    // deprecated form, kept for hosts built before the nested one.
    _meta: { ui: { resourceUri: 'ui://openflow3d/player.html' }, 'ui/resourceUri': 'ui://openflow3d/player.html' },
  },
  {
    name: 'list_policies',
    description: 'Named decision policies (fleet dispatch, crew task choice, order release, storage slotting, sorter chutes) that a scenario can set with "policy": name or { name, params }. Optionally of one kind.',
    inputSchema: { type: 'object', properties: { kind: { type: 'string', enum: ['fleet', 'crew', 'release', 'storage', 'sorter'] } } },
  },
  {
    name: 'diff_scenarios',
    description: 'What changed between two scenarios: added, removed and changed values with their JSON paths (nodes, demand and failures matched by id; a change in their order, which can change results, is reported with `order: true`). Both must be valid scenarios. Use it to explain or check an edit.',
    inputSchema: {
      type: 'object',
      properties: { before: { type: 'object', description: 'A scenario, or { path }.' }, after: { type: 'object', description: 'A scenario, or { path }.' } },
      required: ['before', 'after'],
    },
  },
  {
    name: 'check_scenario',
    description:
      "Run a scenario from time 0 and apply sanity checks: loads conserved, Little's law (load-seconds in the system match the loads' times), keeping up (no growing backlog of loads, open orders, waiting crew tasks or trucks in the yard), no dropped arrivals, utilisation within 0–100%, finite KPIs, every sink reached, no station removing the loads it finishes (no output), fleet vehicles not mostly waiting for each other's lanes nor locking up, stations of several places using more than one, and any warning the run raised. Run it after building or editing a scenario, before quoting results.",
    inputSchema: { type: 'object', properties: { ...scenarioArg, ...operationsArg, seed: runArgs.seed, duration: runArgs.duration } },
  },
  {
    name: 'explain_bottleneck',
    description:
      'Find what limits throughput: utilisation of every part after the warm-up, the shifting-bottleneck shares (how long each part was the longest-running fully busy part), and a short explanation with the next constraint. `keepingUp` is false when a backlog grows, arrivals are dropped (as check_scenario sees it), or more than 10 orders are open at the end and more are open than completed; then throughput is never said to be set by demand.',
    inputSchema: { type: 'object', properties: { ...scenarioArg, ...operationsArg, ...runArgs, ...streamsArg, interval: { type: 'number', description: 'Sampling interval for the shifting-bottleneck method, seconds. Default 60.' } } },
  },
  {
    name: 'kpi_series',
    description: "The scenario's KPIs and the number of loads in the system over time, one row per interval. For charts and for seeing warm-up, peaks and drift.",
    inputSchema: { type: 'object', properties: { ...scenarioArg, ...operationsArg, seed: runArgs.seed, duration: runArgs.duration, every: { type: 'number', description: 'Seconds between rows, at least the duration / 500 (at most 500 rows) and at most the duration. Default: the duration / 60, at least 60. The last row is always the end of the run, also when every does not divide the duration.' } } },
  },
  {
    name: 'sweep_parameters',
    description:
      'Run scenario variants given as decision variables and candidate values, every candidate over the same seeds (common random numbers), and return the objective and every KPI per candidate with confidence intervals. Variables: { name, path: "nodes[id=pick].capacity", type: "int"|"float"|"choice", min, max, choices }. A candidate value for an "int" variable must be a whole number. With operations, a path that starts with "operations." is in that file, e.g. "operations.pickAreas[id=racks].cart".',
    inputSchema: {
      type: 'object',
      properties: {
        ...scenarioArg,
        ...operationsArg,
        variables: { type: 'array', items: { type: 'object' } },
        candidates: { type: 'array', items: {}, description: 'Values per candidate: a list in variable order, or an object by variable name.' },
        seeds: { type: 'array', items: { type: 'integer' }, description: 'Default [1, 2, 3].' },
        duration: runArgs.duration,
        objective: { type: 'string', description: 'KPI to report as the objective. Default: the first KPI.' },
        ...streamsArg,
      },
      required: ['variables', 'candidates'],
    },
  },
  {
    name: 'optimize',
    description:
      'Search decision variables for the best value of a KPI with CMA-ES (integers and choices allowed), each candidate over the same seeds. Optionally add a cost per unit of each variable, e.g. { "servers": 40 }, to trade capacity against performance. Deterministic for a seed. `evaluated` counts the distinct candidates run (each over every seed); `generations` counts the search\'s rounds, including rounds that only proposed candidates already run (it stops after 30 such rounds in a row), so with integer variables it can be far above `evaluated`. With operations, a variable\'s path that starts with "operations." is in that file.',
    inputSchema: {
      type: 'object',
      properties: {
        ...scenarioArg,
        ...operationsArg,
        variables: { type: 'array', items: { type: 'object' }, description: 'Decision variables with min and max (or choices).' },
        objective: { type: 'string', description: 'KPI name. Default: the first KPI.' },
        maximize: { type: 'boolean', description: 'Maximise the KPI instead of minimising. Default false.' },
        costs: { type: 'object', description: 'Added to the minimised objective: cost per unit of each numeric variable, by name.' },
        seeds: { type: 'array', items: { type: 'integer' }, description: 'Default [1, 2, 3].' },
        duration: runArgs.duration,
        budget: { type: 'integer', description: 'Total runs allowed (candidates × seeds). Default 120; at most the server limit (2000 unless OPENFLOW3D_MCP_MAX_RUNS says otherwise).' },
        seed: { type: 'integer', description: "The optimiser's own seed. Default 1." },
        ...streamsArg,
      },
      required: ['variables'],
    },
  },
  {
    name: 'list_scenarios',
    description: `List the scenario files this server can read: valid scenario .json files under its working folder (${ROOT}), as paths to give other tools' \`path\`. Read-only. Folders starting with "." and node_modules are skipped, links are not followed, and the list is capped (200 paths, 2000 .json files looked at, folders 8 deep): \`truncated\` is true only when a valid scenario or a file to look at was left out, or a folder more than 8 levels down that holds a .json file or a folder was not searched. \`skipped\` (when not 0) counts .json files not listed because they are over 4 MB or hold an invalid scenario.`,
    inputSchema: { type: 'object', properties: { folder: { type: 'string', description: 'A folder under the working folder to list instead of all of it, e.g. "examples/scenarios".' } } },
  },
  {
    name: 'agent_step',
    description:
      'Act as the decision maker for a fleet, crew or order release, one decision at a time, without server state: give the scenario, what to drive, a seed and every choice made so far; the run is replayed exactly and the next decision (its choices and features) is returned, with the reward so far. Append your choice index to `actions` and call again.',
    inputSchema: {
      type: 'object',
      properties: {
        ...scenarioArg,
        ...operationsArg,
        drive: { type: 'array', items: { type: 'string' }, description: 'Ids of fleets, crews or order releases to decide for.' },
        seed: { type: 'integer', description: 'Default 1.' },
        actions: { type: 'array', items: { type: 'integer' }, description: 'Choice indices made so far, in order. Default [].' },
        horizon: { type: 'number', description: 'Seconds to run in total. Default 3600.' },
      },
      required: ['drive'],
    },
  },
  {
    name: 'prove_scenario',
    description:
      "The evidence for a scenario's figures, as one deterministic document: the scenario's SHA-256 digest, a reference run anyone can repeat (seed, duration, fingerprint of the end state), the reference run made twice, every sanity check on every seed, each KPI with its 95% confidence interval, and checks against figures worked out from the scenario alone (arrivals the sources are set to make, the work each station's process time allows). Use it before a figure goes to a person who will decide on it, and hand the proof over with the figure. A `fail` verdict means the figures are not to be used; `warn` lists the caveats to pass on. Give `references` to compare KPIs with figures from another tool or from measurements.",
    inputSchema: {
      type: 'object',
      properties: {
        ...scenarioArg,
        ...operationsArg,
        seeds: { type: 'array', items: { type: 'integer' }, description: 'Seeds, one run each; the first is the reference run. Default [1, 2, 3, 4, 5].' },
        duration: runArgs.duration,
        warmup: runArgs.warmup,
        library: { type: 'string', description: 'For a scenario set from equipment records (apply_equipment): the library they came from, as for list_equipment. Default: the generic library.' },
        references: {
          type: 'array',
          description: 'Figures from outside the engine to compare KPIs with.',
          items: { type: 'object', required: ['kpi', 'value', 'source'], additionalProperties: false, properties: { kpi: { type: 'string' }, value: { type: 'number' }, tolerance: { type: 'number', description: 'Allowed difference as a share of the value. Default 0.05.' }, source: { type: 'string', description: 'Where the figure comes from.' } } },
        },
      },
    },
  },
  {
    name: 'list_equipment',
    description:
      "List OpenEBF equipment records: simulator-neutral descriptions of how a kind of equipment behaves (speeds, cycle times, capacities, routing rules, failures), each with where its figures come from (`confidence`: measured, datasheet or estimate). Without `library` it lists the generic library that ships with openflow3d, which holds planning estimates, not vendor data. Use it before apply_equipment, to pick a record for each node. Give `ids` to get those records in full.",
    inputSchema: {
      type: 'object',
      properties: {
        library: { type: 'string', description: `A .json file under this server's working folder (${ROOT}) holding one record, a list of records, or { "records": [...] }. Default: the generic library.` },
        class: { type: 'string', description: 'Only records of this OpenEBF class (conveyor, station, goods-to-person-station, shuttle-aisle, vehicle, loop-sorter, palletizer, depalletizer, dock-door, crew).' },
        ids: { type: 'array', items: { type: 'string' }, description: 'Return these records in full (behaviour, failures, basis, validity), not only their summary.' },
      },
    },
  },
  {
    name: 'apply_equipment',
    description:
      "Set scenario nodes from OpenEBF equipment records and return the new scenario: each record's behaviour replaces the node's own values, its failures are added, and the scenario's `equipment` list notes the record, its version and digest, so prove_scenario can say which figures are measured and which are estimates. `uses` maps node ids to record ids; a node id ending in `*` takes every node of the record's kind whose id starts that way. Nothing is written to disk: pass the returned scenario on, or show it. Applying the same records again changes nothing.",
    inputSchema: {
      type: 'object',
      required: ['uses'],
      properties: {
        ...scenarioArg,
        uses: { type: 'object', additionalProperties: { type: 'string' }, description: 'Node id (or prefix*) → record id, e.g. { "pack*": "generic.station.manual-pack" }.' },
        library: { type: 'string', description: 'As for list_equipment. Default: the generic library.' },
      },
    },
  },
  {
    name: 'size_line',
    description:
      'How many stations does a line need? Give the units arriving per hour in the busiest hour and the seconds of work per unit; get the fewest stations that take that demand in simulation on every seed (at most 1% of arrivals turned away, no growing backlog, no station busier than allowed), the scenario that shows it, the proof of its figures, and the answer in plain sentences for someone without simulation staff. Use it for a first sizing question before any layout exists.',
    inputSchema: {
      type: 'object',
      required: ['demandPerHour', 'processTime'],
      properties: {
        demandPerHour: { type: 'number', description: 'Units arriving per hour in the busiest hour.' },
        processTime: { description: 'Seconds of work per unit: a number or a distribution object, e.g. { "triangular": [25, 40, 70] }.' },
        maxUtilisation: { type: 'number', description: 'The largest share of the time a station should be busy, 0.5 to 0.99. Default 0.85.' },
        maxStations: { type: 'integer', description: 'The most stations to consider. Default 24.' },
        hours: { type: 'number', description: 'Simulated hours per run, 0.5 to 24. Default 2.' },
      },
    },
  },
  {
    name: 'build_scene_page',
    description: `Write a scenario as one self-contained web page that runs the openflow3d engine (interactive 3D with play, speed, seek and heat maps; it works offline, from the file, in any browser) and return its path. Use it where the chat can't show show_scenario's view, or when the user wants a page to keep or share: give them the path to open. Don't write your own 3D version of a scenario: its timings and figures would not be the engine's. The page goes in the "${PAGE_LIMITS.folder}" folder under this server's working folder (${ROOT}); only .html pages this tool made are ever replaced, and one session writes at most ${LIMITS.pages} pages.`,
    inputSchema: {
      type: 'object',
      properties: {
        ...scenarioArg,
        ...operationsArg,
        seed: runArgs.seed,
        title: { type: 'string', description: 'Title shown on the page. Default: the scenario name.' },
        name: { type: 'string', description: 'File name without .html (letters, digits, - and _; up to 64). Default: from the title, with a short hash of the scenario.' },
        library: { type: 'string', description: 'For a scenario set from equipment records: the library they came from, so the page can show each record when its node is clicked. Default: the generic library.' },
        proof: { type: 'object', description: "The scenario's proof (from prove_scenario or size_line), to show in the page as its evidence. It must be for this scenario: its digests and reference run are checked first. The page shows it as not re-run until a viewer re-runs it there." },
      },
    },
  },
  {
    name: 'energy_report',
    description:
      "The electricity a run uses and the CO₂ that goes with it: kWh in all, by kind of equipment and by piece of equipment, per load and per order line, a power curve (kW per interval) with its peak, and the share used while nothing was being done; with a grid carbon intensity, kg CO₂, and with a price, the cost. Without `energy` figures it uses generic default figures, which are assumptions: say so when quoting them, and list them from `defaults`. It changes no simulation result. To see a change's effect on energy, call it for both scenarios with the same seed.",
    inputSchema: {
      type: 'object',
      properties: {
        ...scenarioArg,
        ...operationsArg,
        seed: runArgs.seed,
        duration: runArgs.duration,
        ...streamsArg,
        energy: { type: 'object', description: 'Energy figures and the grid, as an energy file (docs/energy.md): { kinds?, equipment?, carbon?, price?, currency?, startHour?, interval? }. `kinds` and `equipment` set watts by state (busy, travel, idle, standby) and joules per load, per metre and per lift, over the defaults. Give this or `energyPath`, not both.' },
        energyPath: { type: 'string', description: "Path to an energy .json file under this server's working folder. Give this or `energy`, not both." },
        carbon: { description: 'Grid carbon intensity, g CO₂ per kWh: a number, or a list of 24 (one for each hour of the day from midnight). Over the energy file\'s.' },
        price: { description: 'Price of a kWh: a number, or a list of 24 by hour of day. Over the energy file\'s.' },
        top: { type: 'integer', description: 'How many pieces of equipment to list, most energy first. Default 10.' },
      },
    },
  },
  {
    name: 'delay_impact',
    description:
      "What a late truck does to the day, before it happens: runs the site as it is and with one booked truck coming `delay` seconds later (or at `arrives`), keeping its booking and leave-by, in pairs of runs with the same luck. Gives a short plain-language `summary`; for each door the time a truck stood at it and the trucks that waited for it (`new`: only with the delay); how long work waited for each crew and fleet; orders and lines of a shipping plan that ship late or miss their truck; every later truck's departure before and after with the chance of leaving late (`pushed`: made late by the delay); which truck held up which (`chain`); and the smallest change tried (another booking, another door, or more people or vehicles) that brings the rest of the schedule back (`fix`). The figures are from simulated runs of the files given, not from a real site.",
    inputSchema: {
      type: 'object',
      required: ['truck'],
      properties: {
        ...scenarioArg,
        ...operationsArg,
        truck: { type: 'string', description: 'Id of the booked truck that is late.' },
        delay: { type: 'number', description: 'Seconds it comes later than it would have. Give this or `arrives`.' },
        arrives: { type: 'number', description: 'Second of simulated time it comes, for sure. Give this or `delay`.' },
        seeds: { type: 'array', items: { type: 'integer' }, description: 'One pair of runs for each seed (at least 2). Default 1 to 10.' },
        duration: runArgs.duration,
        fixes: { type: 'boolean', description: 'False: do not look for a fix (fewer runs). Default true.' },
        top: { type: 'integer', description: 'Most rows to list of waits, orders and departures each. Default 20.' },
      },
    },
  },
  {
    name: 'compose_scenario',
    description:
      'One ordinary scenario from a site file: scenario fragments with named ports (an in and an out track end), each placed with `at` and `rotate` under its own id prefix ("cell:pack") and joined port to port (schema/compose-v1.json, docs/compose.md). Use it to build a plant from repeated cells, then validate_scenario and check_scenario the result before quoting figures. Errors name the problem: an unknown fragment or port, ports that do not meet (gap or angle), ids used twice, fragments in a loop.',
    inputSchema: {
      type: 'object',
      properties: {
        site: { type: 'object', description: 'The site ({ compose: 1, kind: "site", fragments, use, connect, ... }). A fragment given as a file name is read under this server\'s working folder. Give this or `sitePath`, not both.' },
        sitePath: { type: 'string', description: "Path to a site .json file under this server's working folder; its fragment files are read beside it. Give this or `site`, not both." },
      },
    },
  },
  {
    name: 'merge_scenarios',
    description:
      'Merge two edits of one scenario (a three-way merge: the common ancestor `base`, `ours` and `theirs`), by id and field by field. Every conflict comes back with its JSON path and the three values, never settled quietly: without `prefer` a merge with conflicts has no `merged` scenario. `issues` lists what the validator finds in the merged scenario. Use it when two people changed one scenario.',
    inputSchema: {
      type: 'object',
      properties: {
        base: { type: 'object', description: 'The scenario both started from, or { path }.' },
        ours: { type: 'object', description: 'One edit, or { path }.' },
        theirs: { type: 'object', description: 'The other edit, or { path }.' },
        prefer: { type: 'string', enum: ['ours', 'theirs'], description: 'Take this side where the two conflict; each conflict is still listed, with `resolved`.' },
      },
      required: ['base', 'ours', 'theirs'],
    },
  },
  {
    name: 'capacity_curve',
    description:
      "The building's capacity curve for network planning: at each offered volume per hour × staffing level (× shift pattern), over the seeds with 95% intervals, the throughput, the share of orders or loads done within `targetTime`, lead time (mean and 95th percentile), the busiest resource, paid labour hours and, with `costs`, cost per unit; with the knee of each level and, per volume, the fewest people that keep up and meet service (`envelope`). Volume is set by scaling every demand generator (sources, orders) together. Costs are inputs the user gives: say so when quoting them. The result is the facility capacity file (schema/capacity-curve-v1.json) a network-planning tool reads. For one rate of one demand entry and no staffing, capacity_sweep is simpler.",
    inputSchema: {
      type: 'object',
      properties: {
        ...scenarioArg,
        ...operationsArg,
        volumes: { type: 'array', items: { type: 'number' }, description: 'Offered volumes per hour to try, in what the demand makes (orders or loads), e.g. [60, 110, 160].' },
        staff: { description: 'The crew (its size) or station (its places) to staff, or a list of them. Default: the scenario\'s only crew.' },
        levels: { type: 'array', description: 'People to try: numbers with one staffed id, else objects { id: people } naming each.' },
        shifts: { type: 'array', description: 'Shift patterns to try for the staffed crews: [{ name, shifts: [[start, end] seconds of the day] }]. Default: their own shifts.' },
        targetTime: { type: 'number', description: 'Seconds an order or load should be done within, for the service level.' },
        serviceLevel: { type: 'number', description: 'Share done within targetTime that meets service. Default 0.95.' },
        costs: { type: 'object', description: 'Inputs: { labourPerHour (a number, or { id: per hour }), fixedPerHour?, currency? }. Without it there are no cost figures.' },
        mix: { type: 'object', description: 'Shares of the volume by load kind or demand id, adding up to 1. Default: the shares the files have.' },
        seeds: { type: 'array', items: { type: 'integer' }, description: 'Seeds (replications). Default [1, 2, 3].' },
        duration: runArgs.duration,
        warmup: runArgs.warmup,
        ...streamsArg,
      },
      required: ['volumes', 'levels', 'targetTime'],
    },
  },
  {
    name: CAMERA_COVERAGE_TOOL.name,
    description: CAMERA_COVERAGE_TOOL.description,
    inputSchema: {
      type: 'object',
      properties: {
        ...scenarioArg,
        cameras: { type: 'object', description: 'The cameras file beside the scenario (openflow3d/cameras, `cameras: 1`). Give this or `camerasPath`, not both.' },
        camerasPath: { type: 'string', description: "Path to a cameras .json file under this server's working folder. Give this or `cameras`, not both." },
        ...CAMERA_COVERAGE_TOOL.parameters.properties,
      },
    },
  },
  {
    name: TRACKS_SUMMARY_TOOL.name,
    description: TRACKS_SUMMARY_TOOL.description,
    inputSchema: {
      type: 'object',
      properties: {
        recording: { type: 'object', description: 'The tracks recording (openflow3d/tracks, `tracks: 1`). Give this or `recordingPath`, not both.' },
        recordingPath: { type: 'string', description: "Path to a tracks recording .json file under this server's working folder. Give this or `recording`, not both." },
        areas: { type: 'object', description: 'An areas file (openflow3d/areas, `areas: 1`), for the time spent in each area. Optional; give this or `areasPath`.' },
        areasPath: { type: 'string', description: "Path to an areas .json file under this server's working folder. Optional; give this or `areas`." },
        ...TRACKS_SUMMARY_TOOL.parameters.properties,
      },
    },
  },
  {
    name: AREA_STATUS_TOOL.name,
    description: AREA_STATUS_TOOL.description,
    inputSchema: {
      type: 'object',
      properties: {
        areas: { type: 'object', description: 'The areas file (openflow3d/areas, `areas: 1`). Give this or `areasPath`, not both.' },
        areasPath: { type: 'string', description: "Path to an areas .json file under this server's working folder. Give this or `areas`, not both." },
        messages: { type: 'array', items: { type: 'object' }, maxItems: 1000, description: 'The figure messages the feed sent, oldest first: { areaFigures: 1, source, seq?, values: [{ area, figure, t, value }] }. At most 1000.' },
        ...AREA_STATUS_TOOL.parameters.properties,
      },
    },
  },
  {
    name: 'stock_scan',
    description:
      "An inventory scan export (from a scanning robot, a drone, an RFID portal or a handheld count) against the book stock of the site's storage aisles, place by place. Each place is one of: match, missing, unexpected, wrong-item, quantity-mismatch, empty-but-booked, occupied-but-empty, low-confidence (count it again) or not-scanned. Gives the counts, location, item and unit accuracy (definitions in docs/stock-scan.md), the places to look at most serious first, and every row of the export that was not used with its line. The `map` says the export's columns, its location pattern (such as {aisle}-{bay}-{level}-{position}), dates and confidence. The book is the simulated site's stock at `now` (default 0), or `book`, a warehouse system's export. Image references are kept as text, never fetched.",
    inputSchema: {
      type: 'object',
      required: ['scan'],
      properties: {
        ...scenarioArg,
        ...operationsArg,
        scan: { type: 'string', description: 'The scan export itself, as CSV or JSON text.' },
        map: { type: 'object', description: 'The scan map (docs/stock-scan.md): { fields, location: { pattern, aisles, first, positions, sides }, dates: { dayFirst, zone }, minConfidence, empty, noRead, coverage, rescan, book }. Default: columns by their usual names and the pattern {aisle}-{bay}-{level}-{position}.' },
        book: { type: 'string', description: "A warehouse system's stock export (CSV or JSON text) to compare with, in place of the simulated site's stock." },
        now: { type: 'number', description: 'Second of simulated time at which the site\'s stock is the book. Default 0 (the stock it starts with).' },
        seed: runArgs.seed,
        minConfidence: { type: 'number', description: "Readings with less confidence than this (0 to 1) aren't trusted. Over the map's." },
        top: { type: 'integer', description: 'Most places to look at, and rows not used, to list. Default 25.' },
      },
    },
  },
];
/** list_scenarios: at most this many listed, files looked at, folder levels, and bytes per file read. */
export const LIST_LIMITS = { listed: 200, files: 2000, depth: 8, bytes: 4 * 1024 * 1024 };

/**
 * True if `rel` (from path.relative(root, x)) leads out of the root: ".." itself,
 * "../…", or an absolute path (another drive). A name inside the root that only
 * starts with two dots, such as "..notes/a.json", is inside.
 */
const leavesRoot = (rel) => rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);

/**
 * Valid scenario .json files under the working folder (or `folder` within it),
 * as paths relative to it, sorted. Links are not followed, dot folders and
 * node_modules are skipped, and files over LIST_LIMITS.bytes are not read.
 * Only the paths are returned, never what the files hold.
 */
function listScenarios(folder) {
  let start = ROOT;
  if (folder !== undefined) {
    const refused = () => new Error(`folder "${folder}": no such folder under the server's working folder (${ROOT}).`);
    let full;
    try {
      full = realpathSync(resolve(ROOT, folder));
    } catch {
      throw refused();
    }
    const rel = relative(ROOT, full);
    if (leavesRoot(rel)) throw refused();
    try {
      if (!lstatSync(full).isDirectory()) throw refused();
    } catch {
      throw refused();
    }
    start = full;
  }
  const found = [];
  let looked = 0;
  let truncated = false;
  let skipped = 0;
  // Folders deeper than LIST_LIMITS.depth are not searched: if one holds a
  // .json file or a folder to search, something may be left out (truncated).
  let tooDeep = false;
  const walk = (dir, depth) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    } catch {
      return;
    }
    if (depth > LIST_LIMITS.depth) {
      if (entries.some((e) => (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules') || (e.isFile() && extname(e.name).toLowerCase() === '.json'))) tooDeep = true;
      return;
    }
    for (const e of entries) {
      if (truncated) return;
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (!e.name.startsWith('.') && e.name !== 'node_modules') walk(full, depth + 1);
        continue;
      }
      if (!e.isFile() || extname(e.name).toLowerCase() !== '.json') continue; // links and others are not followed
      // Over the files cap: the rest are not read (truncated). The scenarios cap
      // is checked below, once this file is known to be a scenario, so a full list
      // followed only by other files is not reported as truncated.
      if (++looked > LIST_LIMITS.files) {
        truncated = true;
        return;
      }
      try {
        if (lstatSync(full).size > LIST_LIMITS.bytes) {
          skipped++;
          continue;
        }
        const spec = JSON.parse(readFileSync(full, 'utf8'));
        if (!spec || typeof spec !== 'object' || Array.isArray(spec) || !Object.hasOwn(spec, 'version') || !Array.isArray(spec.nodes)) continue;
        if (validateScenario(spec).length) {
          skipped++;
          continue;
        }
        if (found.length >= LIST_LIMITS.listed) {
          truncated = true;
          return;
        }
        found.push(relative(ROOT, full).split('\\').join('/'));
      } catch {
        // Not JSON, or unreadable: not a scenario.
      }
    }
  };
  walk(start, 0);
  return { folder: ROOT, scenarios: found, ...(skipped ? { skipped } : {}), truncated: truncated || tooDeep };
}

/**
 * Read a scenario file named by a tool argument. Only `.json` files under the
 * server's working directory are read, and errors never quote the file's text.
 */
function readScenarioFile(path) {
  const spec = readJsonUnderRoot(path);
  // Only a file shaped like a scenario goes further: a tool's errors and diffs
  // of any other .json file (its keys, its values) would reveal what it holds.
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || !Object.hasOwn(spec, 'version') || !Array.isArray(spec.nodes))
    throw new Error(`path "${path}": the file does not hold a scenario (an object with "version" and a "nodes" list).`);
  return spec;
}

/** A .json file under the server's working directory, parsed. Errors never quote the file's text. */
function readJsonUnderRoot(path) {
  if (extname(path).toLowerCase() !== '.json') throw new Error(`path "${path}": only .json files can be read.`);
  // One message for "outside" and "missing", so nothing outside can be probed.
  const refused = () => new Error(`path "${path}": no such .json file under the server's working directory (only files there can be read).`);
  const root = realpathSync(process.cwd());
  let full;
  try {
    full = realpathSync(resolve(root, path)); // links resolved: a link cannot lead outside
  } catch {
    throw refused();
  }
  const rel = relative(root, full);
  if (rel === '' || leavesRoot(rel)) throw refused();
  // The rules hold for the file read, not only the name given: a link "a.json"
  // to ".env" (or to a folder or a pipe) is refused like the name ".env".
  if (extname(full).toLowerCase() !== '.json') throw new Error(`path "${path}": only .json files can be read (a link must lead to a .json file).`);
  let isFile = false;
  try {
    isFile = statSync(full).isFile();
  } catch {}
  if (!isFile) throw refused();
  let text;
  try {
    text = readFileSync(full, 'utf8');
  } catch {
    throw new Error(`path "${path}": the file could not be read.`);
  }
  let spec;
  try {
    spec = JSON.parse(text);
  } catch {
    throw new Error(`path "${path}": the file is not valid JSON.`);
  }
  return spec;
}

/**
 * An equipment library named by a tool argument, or the generic library. Read
 * like a scenario file (.json under the working folder only), and only a file
 * shaped like OpenEBF records goes further; every record must be valid.
 */
function equipmentLibrary(path) {
  if (path === undefined) return genericRecords();
  const text = readJsonUnderRoot(path);
  const records = recordsIn(text);
  if (!records || !records.every((r) => r && typeof r === 'object' && typeof r.openebf === 'string'))
    throw new Error(`library "${path}": the file does not hold OpenEBF records (one record, a list, or { "records": [...] }).`);
  const bad = records.flatMap((r, i) => validateEquipment(r).map((p) => `records[${i}]${p.path.slice(1)}: ${p.message}`));
  if (bad.length) throw new Error(`library "${path}": ${bad.slice(0, 5).join('; ')}${bad.length > 5 ? ` (and ${bad.length - 5} more)` : ''}`);
  return records;
}

/** The operations of a call or a variant: the object given, the file named, or undefined. */
function loadOperations(args) {
  if (args.operationsPath === undefined) return args.operations;
  const ops = readJsonUnderRoot(args.operationsPath);
  // As for a scenario: only a file shaped like one goes further, as errors would reveal what another holds.
  if (!ops || typeof ops !== 'object' || Array.isArray(ops) || !Object.hasOwn(ops, 'operations')) throw new Error(`operationsPath "${args.operationsPath}": the file does not hold operations (an object with "operations": 1).`);
  return ops;
}

/**
 * A compose file (a site or a fragment) under the working directory. Like a
 * scenario file, any other .json file is refused without saying what it holds.
 */
function readComposeFile(path, kind) {
  const f = readJsonUnderRoot(path);
  if (!f || typeof f !== 'object' || Array.isArray(f) || f.compose !== 1 || f.kind !== kind) throw new Error(`path "${path}": the file does not hold a compose ${kind} (an object with "compose": 1 and "kind": "${kind}").`);
  return f;
}

function load(args) {
  if (args.scenario && typeof args.scenario === 'object' && !Array.isArray(args.scenario)) return args.scenario;
  if (typeof args.path === 'string') return readScenarioFile(args.path);
  throw new Error('Give `scenario` (an object) or `path` (a .json file).');
}

// ---------------------------------------------------------------- argument checks

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
function typeOk(v, type) {
  const t = typeOf(v);
  if (type === 'number') return (t === 'integer' || t === 'number') && Number.isFinite(v);
  return t === type;
}
const describeType = (v) => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : typeOf(v));

/** Check a value against the small JSON Schema subset the tool schemas use. */
function checkValue(v, schema, at, problems) {
  if (schema.type && !typeOk(v, schema.type)) return problems.push(`${at}: expected ${schema.type === 'integer' ? 'an integer' : `a${/^[aeiou]/.test(schema.type) ? 'n' : ''} ${schema.type}`}, got ${describeType(v)}`);
  if (schema.enum && !schema.enum.includes(v)) return problems.push(`${at}: must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(', ')}, got ${JSON.stringify(v)}`);
  if (Array.isArray(v)) {
    if (schema.minItems !== undefined && v.length < schema.minItems) problems.push(`${at}: needs at least ${schema.minItems} item${schema.minItems > 1 ? 's' : ''}`);
    if (schema.items) v.forEach((x, i) => checkValue(x, schema.items, `${at}[${i}]`, problems));
  } else if (typeOf(v) === 'object') {
    // Nested objects are held to their schema at every depth: required keys,
    // known keys (additionalProperties: false) and each value's own schema.
    const props = schema.properties ?? {};
    for (const r of schema.required ?? []) if (v[r] === undefined) problems.push(`${at}.${r}: required`);
    for (const [k, x] of Object.entries(v)) {
      if (Object.hasOwn(props, k)) checkValue(x, props[k], `${at}.${k}`, problems);
      else if (schema.additionalProperties === false) problems.push(`${at}.${k}: unknown key (it takes ${Object.keys(props).join(', ')})${didYouMean(k, Object.keys(props))}`);
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') checkValue(x, schema.additionalProperties, `${at}.${k}`, problems);
    }
  }
}

const positive = (name) => (a, problems) => {
  if (a[name] !== undefined && !(a[name] > 0)) problems.push(`${name}: must be greater than 0, got ${a[name]}`);
};
const nonNegative = (name) => (a, problems) => {
  if (a[name] !== undefined && !(a[name] >= 0)) problems.push(`${name}: must be 0 or more, got ${a[name]}`);
};
/**
 * The most runs delayImpact's search for a fix can take: up to 3 trucks it holds up are each booked
 * 4 ways earlier and 4 later; it and they are tried at each other door of their yard; and each crew
 * and fleet gets 1 or 2 more. The best of each kind is run on every seed. Unread files count as none.
 */
function delayFixRuns(a, n) {
  let teams = 0;
  let doors = 0;
  try {
    teams = load(a).nodes.filter((x) => x?.type === 'crew' || x?.type === 'fleet').length;
    doors = Math.max(0, ...(loadOperations(a)?.yards ?? []).map((y) => (Array.isArray(y?.doors) ? y.doors.length : 0)));
  } catch {
    // The tool itself says what is wrong with them.
  }
  const tried = 24 + 4 * Math.max(0, doors - 1) + 2 * teams;
  const kinds = 6 + (doors > 1 ? 4 : 0) + teams;
  return tried + kinds * n;
}

const scenarioGiven = (a, problems) => {
  if (a.scenario === undefined && a.path === undefined) problems.push('Give `scenario` (an object) or `path` (a .json file).');
  else if (a.scenario !== undefined && a.path !== undefined) problems.push('Give `scenario` or `path`, not both: which one to run would be a guess.');
};
const operationsOnce = (a, problems) => {
  if (a.operations !== undefined && a.operationsPath !== undefined) problems.push('Give `operations` or `operationsPath`, not both.');
};
const warmupBeforeEnd = (a, problems) => {
  if (a.warmup !== undefined && a.duration !== undefined && a.warmup >= a.duration) problems.push(`warmup: must be less than duration (${a.duration}), got ${a.warmup}`);
};
const nonEmpty = (name) => (a, problems) => {
  if (Array.isArray(a[name]) && a[name].length === 0) problems.push(`${name}: must not be empty`);
};
const positiveItems = (name) => (a, problems) => {
  if (Array.isArray(a[name])) a[name].forEach((x, i) => typeof x === 'number' && !(x > 0) && problems.push(`${name}[${i}]: must be greater than 0, got ${x}`));
};
/** `before` / `after` of diff_scenarios: a scenario, { path } or { scenario }, nothing mixed. */
const scenarioRefs = (names) => (a, problems) => {
  for (const name of names) {
    const v = a[name];
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    for (const ref of ['path', 'scenario']) {
      if (v[ref] === undefined) continue;
      if (ref === 'path' && typeof v.path !== 'string') problems.push(`${name}.path: expected a string`);
      if (ref === 'scenario' && typeOf(v.scenario) !== 'object') problems.push(`${name}.scenario: expected an object`);
      const other = Object.keys(v).filter((k) => k !== ref);
      if (other.length) problems.push(`${name}: give a scenario, { ${ref} } alone, or { ${ref === 'path' ? 'scenario' : 'path'} } alone; ${other.map((k) => `"${k}"`).join(', ')} cannot go with "${ref}"`);
    }
  }
};
const eachVariant = (a, problems) => {
  if (!Array.isArray(a.variants)) return;
  a.variants.forEach((v, i) => {
    if (!v || typeof v !== 'object') return;
    if (v.scenario === undefined && v.path === undefined) problems.push(`variants[${i}]: give \`scenario\` or \`path\``);
    if (v.scenario !== undefined && typeOf(v.scenario) !== 'object') problems.push(`variants[${i}].scenario: expected an object, got ${typeOf(v.scenario)}`);
    if (v.path !== undefined && typeof v.path !== 'string') problems.push(`variants[${i}].path: expected a string, got ${typeOf(v.path)}`);
    if (v.operations !== undefined && typeOf(v.operations) !== 'object') problems.push(`variants[${i}].operations: expected an object, got ${typeOf(v.operations)}`);
    if (v.operationsPath !== undefined && typeof v.operationsPath !== 'string') problems.push(`variants[${i}].operationsPath: expected a string, got ${typeOf(v.operationsPath)}`);
    if (v.operations !== undefined && v.operationsPath !== undefined) problems.push(`variants[${i}]: give \`operations\` or \`operationsPath\`, not both`);
    if (v.name !== undefined && typeof v.name !== 'string') problems.push(`variants[${i}].name: expected a string, got ${typeOf(v.name)}`);
    for (const k of Object.keys(v)) if (!VARIANT_KEYS.includes(k)) problems.push(`variants[${i}].${k}: unknown key (a variant takes ${VARIANT_KEYS.join(', ')}${k === 'seed' ? '; give `seed` once, for every variant' : ''})`);
  });
  // Names label the results and their provenance hashes: two the same would merge.
  const seen = new Map();
  a.variants.forEach((v, i) => {
    if (!v || typeof v !== 'object') return;
    const name = typeof v.name === 'string' ? v.name : `variant ${i + 1}`;
    if (seen.has(name)) problems.push(`variants[${i}].name: "${name}" is already the name of variants[${seen.get(name)}]; names must differ`);
    else seen.set(name, i);
  });
};
const VARIANT_KEYS = ['name', 'scenario', 'path', 'operations', 'operationsPath'];
const VARIABLE_KEYS = ['name', 'path', 'type', 'min', 'max', 'choices'];

/** Keys that would reach an object's prototype: refused anywhere in the arguments and in variable paths. */
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);
const UNSAFE_SEGMENT = /(^|[.[\]"=])(__proto__|constructor|prototype)(?=$|[.[\]"])/;
/** No `__proto__` key anywhere in the arguments (JSON.parse keeps it as a plain key; a later copy could turn it into a prototype). */
function protoKeys(v, at, problems) {
  // Without recursion and to any depth: the request's depth limit (LIMITS.depth) may be raised to 10 000.
  const stack = [[v, at]];
  while (stack.length) {
    const [x, path, proto] = stack.pop();
    if (proto) problems.push(`${path}: this key is not allowed`);
    if (!x || typeof x !== 'object') continue;
    if (Array.isArray(x)) {
      for (let i = x.length - 1; i >= 0; i--) stack.push([x[i], `${path}[${i}]`]);
      continue;
    }
    const keys = Object.keys(x);
    for (let i = keys.length - 1; i >= 0; i--) stack.push(keys[i] === '__proto__' ? [null, `${path ? `${path}.` : ''}__proto__`, true] : [x[keys[i]], path ? `${path}.${keys[i]}` : keys[i]]);
  }
}
/** Decision variables: a safe name and path. */
const safeVariables = (a, problems) => {
  if (!Array.isArray(a.variables)) return;
  a.variables.forEach((v, i) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return problems.push(`variables[${i}]: expected an object { name, path, type, min, max, choices }`);
    if (typeof v.name !== 'string' || !v.name) problems.push(`variables[${i}].name: expected a non-empty string`);
    else if (UNSAFE.has(v.name)) problems.push(`variables[${i}].name: "${v.name}" is not allowed`);
    if (typeof v.path !== 'string' || !v.path) problems.push(`variables[${i}].path: expected a non-empty string`);
    else if (UNSAFE_SEGMENT.test(v.path)) problems.push(`variables[${i}].path: "${v.path}" uses __proto__, constructor or prototype, which are not allowed in a path`);
    for (const k of Object.keys(v)) if (!VARIABLE_KEYS.includes(k)) problems.push(`variables[${i}].${k}: unknown key (a variable takes ${VARIABLE_KEYS.join(', ')})${didYouMean(k, VARIABLE_KEYS)}`);
  });
};
/**
 * sweep_parameters: a candidate value for an "int" variable must be a whole number
 * (the library rounds it; a tool argument of 1.5 is more likely a mistake).
 */
const wholeCandidates = (a, problems) => {
  if (!Array.isArray(a.candidates) || !Array.isArray(a.variables)) return;
  a.candidates.forEach((c, i) => {
    a.variables.forEach((v, j) => {
      if (!v || typeof v !== 'object' || v.type !== 'int') return;
      const byName = c && typeof c === 'object' && !Array.isArray(c);
      const x = Array.isArray(c) ? c[j] : byName ? c[v.name] : undefined;
      if (typeof x === 'number' && !Number.isInteger(x)) problems.push(`candidates[${i}]${Array.isArray(c) ? `[${j}]` : `.${v.name}`}: ${x} is not a whole number, and "${v.name}" is an int variable`);
    });
  });
};
/** capacity_sweep: each rate once (the library's own message names its `load` option). */
const distinctRates = (a, problems) => {
  if (!Array.isArray(a.rates)) return;
  const seen = new Set();
  a.rates.forEach((x, i) => {
    if (seen.has(x)) problems.push(`rates[${i}]: rate ${x} is listed twice`);
    seen.add(x);
  });
};
/** Costs are per unit of a numeric variable: each key names one. */
const safeCosts = (a, problems) => {
  if (!a.costs || typeof a.costs !== 'object') return;
  const vars = Array.isArray(a.variables) ? a.variables.filter((v) => v && typeof v === 'object') : [];
  const names = vars.map((v) => v.name).filter((n) => typeof n === 'string');
  for (const [k, c] of Object.entries(a.costs)) {
    if (typeof c !== 'number' || !Number.isFinite(c)) problems.push(`costs.${k}: expected a number`);
    const v = vars.find((x) => x.name === k);
    if (!v) problems.push(`costs.${k}: no variable is named "${k}" (variables: ${names.join(', ') || 'none'})${didYouMean(k, names)}`);
    else if (v.type === 'choice' && !(Array.isArray(v.choices) && v.choices.every((x) => typeof x === 'number'))) problems.push(`costs.${k}: "${k}" is a choice of non-numbers, so it has no amount to cost`);
  }
};
/**
 * capacity_sweep: a warning when `counter` counts what arrives rather than what
 * is finished (orders created, lines released, truck arrivals): such a counter
 * follows the demand rate whether or not the system keeps up, so the sweep would
 * report a capacity the system doesn't have. Else null.
 */
function arrivalCounter(counter, spec) {
  const demand = new Set();
  for (const d of spec.demand ?? []) demand.add(d.id ?? 'orders').add(d.id ? `${d.id}.release` : 'release');
  const dot = counter.lastIndexOf('.');
  const node = dot > 0 ? counter.slice(0, dot) : '';
  const fromDemand = counter !== 'orders.completed' && demand.has(node);
  if (!fromDemand && !/\.(created|arrivals|blocked|rejected)$/.test(counter)) return null;
  return `"${counter}" counts what ${fromDemand ? 'the demand creates' : 'arrives or is turned away'}, not what is finished: it follows the demand rate whether or not the system keeps up, so "capacity" and "keepsUp" overstate what it can do. Sweep a completion counter instead, such as "orders.completed" (the default) or a sink's "<id>.consumed".`;
}

/** " (did you mean \"x\"?)" for a near miss, else "". */
function didYouMean(k, names) {
  const dist = (x, y) => {
    const d = Array.from({ length: x.length + 1 }, (_, i) => [i, ...Array(y.length).fill(0)]);
    for (let j = 1; j <= y.length; j++) d[0][j] = j;
    for (let i = 1; i <= x.length; i++)
      for (let j = 1; j <= y.length; j++) {
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
        if (i > 1 && j > 1 && x[i - 1] === y[j - 2] && x[i - 2] === y[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1); // a swap
      }
    return d[x.length][y.length];
  };
  let best = null;
  for (const n of names) {
    const dd = dist(k.toLowerCase(), n.toLowerCase());
    if (dd <= Math.max(1, Math.floor(n.length / 3)) && (!best || dd < best[1])) best = [n, dd];
  }
  return best ? ` (did you mean "${best[0]}"?)` : '';
}
/** Per-call work caps (LIMITS), with the limit and how to raise it in the message. */
const atMost = (name, max, what, env) => (a, problems) => {
  const v = a[name];
  const n = Array.isArray(v) ? v.length : v;
  if (typeof n === 'number' && n > max) problems.push(`${name}: ${Array.isArray(v) ? `${n} ${what}` : `${n}${what ? ` ${what}` : ''}`} is over this server's limit of ${max} (set ${env} to change it)`);
};
const capDuration = (name = 'duration') => atMost(name, LIMITS.duration, 's', 'OPENFLOW3D_MCP_MAX_DURATION');
const capSeeds = atMost('seeds', LIMITS.seeds, 'seeds', 'OPENFLOW3D_MCP_MAX_SEEDS');
const capRuns = (points) => (a, problems) => {
  const n = Array.isArray(a[points]) ? a[points].length : 0;
  const seeds = Array.isArray(a.seeds) ? a.seeds.length : 3;
  if (n * seeds > LIMITS.runs) problems.push(`${points} × seeds: ${n} × ${seeds} = ${n * seeds} runs is over this server's limit of ${LIMITS.runs} runs per call (set OPENFLOW3D_MCP_MAX_RUNS to change it)`);
};
const distinctSeeds = (a, problems) => {
  if (!Array.isArray(a.seeds)) return;
  const seen = new Set();
  a.seeds.forEach((x, i) => {
    if (seen.has(x)) problems.push(`seeds[${i}]: seed ${x} is listed twice; repeated seeds are not independent replications`);
    seen.add(x);
  });
};

/** Every `seed` and `seeds` item is a whole number 0..SCENARIO_LIMITS.maxSeed, as the library requires. */
const seedRange = (a, problems) => {
  const ok = (x) => Number.isInteger(x) && x >= 0 && x <= SCENARIO_LIMITS.maxSeed;
  if (a.seed !== undefined && !ok(a.seed)) problems.push(`seed: must be a whole number from 0 to ${SCENARIO_LIMITS.maxSeed}, got ${a.seed}`);
  if (Array.isArray(a.seeds)) a.seeds.forEach((x, i) => ok(x) || problems.push(`seeds[${i}]: must be a whole number from 0 to ${SCENARIO_LIMITS.maxSeed}, got ${x}`));
};

/** Checks beyond the schema: ranges and relations between arguments, by tool. */
const RANGES = {
  validate_scenario: [scenarioGiven, operationsOnce],
  run_scenario: [scenarioGiven, operationsOnce, positive('duration'), capDuration(), nonNegative('warmup'), warmupBeforeEnd, nonNegative('top')],
  compare_scenarios: [eachVariant, positive('duration'), capDuration(), nonNegative('warmup'), warmupBeforeEnd, atMost('variants', LIMITS.points, 'variants', 'OPENFLOW3D_MCP_MAX_POINTS')],
  capacity_sweep: [
    scenarioGiven,
    operationsOnce,
    nonEmpty('rates'),
    positiveItems('rates'),
    distinctRates,
    atMost('rates', LIMITS.points, 'rates', 'OPENFLOW3D_MCP_MAX_POINTS'),
    nonEmpty('seeds'),
    capSeeds,
    distinctSeeds,
    capRuns('rates'),
    nonNegative('demand'),
    positive('duration'),
    capDuration(),
    nonNegative('warmup'),
    warmupBeforeEnd,
  ],
  show_scenario: [scenarioGiven],
  build_scene_page: [
    scenarioGiven,
    operationsOnce,
    (a, problems) => {
      if (a.proof !== undefined && (!a.proof || typeof a.proof !== 'object' || Array.isArray(a.proof))) problems.push(`proof: expected a proof object (openflow3d.proof/1), got ${typeOf(a.proof)}`);
      if (a.name !== undefined && !PAGE_NAME.test(a.name)) problems.push(`name: must be 1 to 64 letters, digits, - or _ (starting with a letter or digit), with no folder and no extension, got ${JSON.stringify(a.name)}`);
    },
  ],
  diff_scenarios: [scenarioRefs(['before', 'after'])],
  merge_scenarios: [scenarioRefs(['base', 'ours', 'theirs'])],
  compose_scenario: [
    (a, problems) => {
      if (a.site === undefined && a.sitePath === undefined) problems.push('Give `site` (an object) or `sitePath` (a .json file).');
      else if (a.site !== undefined && a.sitePath !== undefined) problems.push('Give `site` or `sitePath`, not both.');
    },
  ],
  check_scenario: [scenarioGiven, operationsOnce, positive('duration'), capDuration()],
  prove_scenario: [scenarioGiven, operationsOnce, positive('duration'), capDuration(), nonNegative('warmup'), warmupBeforeEnd, capSeeds, distinctSeeds],
  size_line: [],
  list_equipment: [],
  apply_equipment: [
    scenarioGiven,
    (a, problems) => {
      if (!a.uses || typeof a.uses !== 'object' || Array.isArray(a.uses) || !Object.keys(a.uses).length) problems.push('uses: give at least one node id → record id');
      else for (const [k, v] of Object.entries(a.uses)) if (typeof v !== 'string') problems.push(`uses.${k}: expected a record id (a string), got ${typeOf(v)}`);
    },
  ],
  energy_report: [
    scenarioGiven,
    operationsOnce,
    positive('duration'),
    capDuration(),
    nonNegative('top'),
    (a, problems) => {
      if (a.energy !== undefined && a.energyPath !== undefined) problems.push('Give `energy` or `energyPath`, not both.');
    },
  ],
  stock_scan: [
    scenarioGiven,
    operationsOnce,
    nonNegative('now'),
    atMost('now', LIMITS.duration, 's', 'OPENFLOW3D_MCP_MAX_DURATION'),
    nonNegative('top'),
    (a, problems) => {
      if (a.minConfidence !== undefined && !(a.minConfidence >= 0 && a.minConfidence <= 1)) problems.push(`minConfidence: must be from 0 to 1, got ${a.minConfidence}`);
    },
  ],
  delay_impact: [
    scenarioGiven,
    operationsOnce,
    (a, problems) => {
      if (a.operations === undefined && a.operationsPath === undefined) problems.push('Give `operations` or `operationsPath`: the booked trucks are in it.');
      if ((a.delay === undefined) === (a.arrives === undefined)) problems.push('Give `delay` (seconds later than it would have come) or `arrives` (when it comes), one of them.');
      if (Array.isArray(a.seeds) && a.seeds.length < 2) problems.push('seeds: give at least 2; one pair of runs says nothing about chance');
    },
    nonNegative('delay'),
    atMost('delay', LIMITS.duration, 's', 'OPENFLOW3D_MCP_MAX_DURATION'),
    nonNegative('arrives'),
    atMost('arrives', LIMITS.duration, 's', 'OPENFLOW3D_MCP_MAX_DURATION'),
    capSeeds,
    distinctSeeds,
    // Two runs a seed, and for a fix: one run for each change tried, and each seed for the best of each kind.
    (a, problems) => {
      const n = Array.isArray(a.seeds) ? a.seeds.length : 10;
      const runs = 2 * n + (a.fixes === false ? 0 : delayFixRuns(a, n));
      if (runs > LIMITS.runs) problems.push(`seeds: ${n} seeds take up to ${runs} runs, over this server's limit of ${LIMITS.runs} runs per call (give fewer seeds, fixes: false, or set OPENFLOW3D_MCP_MAX_RUNS)`);
    },
    positive('duration'),
    capDuration(),
    nonNegative('top'),
  ],
  camera_coverage: [
    scenarioGiven,
    (a, problems) => {
      if (a.cameras === undefined && a.camerasPath === undefined) problems.push('Give `cameras` (the cameras file) or `camerasPath`.');
      else if (a.cameras !== undefined && a.camerasPath !== undefined) problems.push('Give `cameras` or `camerasPath`, not both.');
      if (a.cell !== undefined && !(a.cell >= 0.1 && a.cell <= 5)) problems.push(`cell: must be metres from 0.1 to 5, got ${a.cell}`);
      if (a.height !== undefined && !(a.height >= 0 && a.height <= 5)) problems.push(`height: must be metres from 0 to 5, got ${a.height}`);
      for (const [k, lo, hi] of [['atLeast', 1, 50], ['top', 1, 100]]) if (a[k] !== undefined && !(a[k] >= lo && a[k] <= hi)) problems.push(`${k}: must be from ${lo} to ${hi}, got ${a[k]}`);
    },
  ],
  tracks_summary: [
    (a, problems) => {
      if (a.recording === undefined && a.recordingPath === undefined) problems.push('Give `recording` (the tracks recording) or `recordingPath`.');
      else if (a.recording !== undefined && a.recordingPath !== undefined) problems.push('Give `recording` or `recordingPath`, not both.');
      if (a.areas !== undefined && a.areasPath !== undefined) problems.push('Give `areas` or `areasPath`, not both.');
    },
  ],
  area_status: [
    (a, problems) => {
      if (a.areas === undefined && a.areasPath === undefined) problems.push('Give `areas` (the areas file) or `areasPath`.');
      else if (a.areas !== undefined && a.areasPath !== undefined) problems.push('Give `areas` or `areasPath`, not both.');
      if (a.messages !== undefined && !Array.isArray(a.messages)) problems.push('messages: must be a list of figure messages');
    },
  ],
  explain_bottleneck: [scenarioGiven, operationsOnce, positive('duration'), capDuration(), nonNegative('warmup'), warmupBeforeEnd, positive('interval')],
  capacity_curve: [
    scenarioGiven,
    operationsOnce,
    nonEmpty('volumes'),
    positiveItems('volumes'),
    nonEmpty('levels'),
    positive('targetTime'),
    capSeeds,
    distinctSeeds,
    positive('duration'),
    capDuration(),
    nonNegative('warmup'),
    warmupBeforeEnd,
    (a, problems) => {
      const n = (Array.isArray(a.volumes) ? a.volumes.length : 0) * (Array.isArray(a.levels) ? a.levels.length : 0) * (Array.isArray(a.shifts) && a.shifts.length ? a.shifts.length : 1);
      if (n > LIMITS.points) problems.push(`volumes × levels × shifts: ${n} points is over this server's limit of ${LIMITS.points} points per call (set OPENFLOW3D_MCP_MAX_POINTS to change it)`);
      const runs = n * (Array.isArray(a.seeds) ? a.seeds.length : 3);
      if (runs > LIMITS.runs) problems.push(`points × seeds: ${runs} runs is over this server's limit of ${LIMITS.runs} runs per call (set OPENFLOW3D_MCP_MAX_RUNS to change it)`);
    },
  ],
  kpi_series: [scenarioGiven, operationsOnce, positive('duration'), capDuration(), positive('every')],
  sweep_parameters: [
    scenarioGiven,
    operationsOnce,
    nonEmpty('variables'),
    safeVariables,
    nonEmpty('candidates'),
    wholeCandidates,
    atMost('candidates', LIMITS.points, 'candidates', 'OPENFLOW3D_MCP_MAX_POINTS'),
    nonEmpty('seeds'),
    capSeeds,
    distinctSeeds,
    capRuns('candidates'),
    positive('duration'),
    capDuration(),
  ],
  optimize: [
    scenarioGiven,
    operationsOnce,
    nonEmpty('variables'),
    safeVariables,
    safeCosts,
    nonEmpty('seeds'),
    capSeeds,
    distinctSeeds,
    positive('duration'),
    capDuration(),
    positive('budget'),
    atMost('budget', LIMITS.runs, 'runs', 'OPENFLOW3D_MCP_MAX_RUNS'),
  ],
  agent_step: [scenarioGiven, nonEmpty('drive'), positive('horizon'), capDuration('horizon'), atMost('actions', LIMITS.actions, 'actions', 'OPENFLOW3D_MCP_MAX_ACTIONS'), (a, problems) => {
    if (Array.isArray(a.actions)) a.actions.forEach((x, i) => Number.isInteger(x) && x < 0 && problems.push(`actions[${i}]: must be 0 or more, got ${x}`));
  }],
};

/**
 * Check a tool's arguments against its inputSchema (required, unknown names,
 * types, enums, items) and the ranges above. Throws one error listing every problem.
 */
export function checkArguments(name, args) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`Unknown tool: ${name}`);
  if (typeOf(args) !== 'object') throw new Error(`${name}: arguments must be an object, got ${typeOf(args)}`);
  const { properties = {}, required = [] } = tool.inputSchema;
  const problems = [];
  protoKeys(args, '', problems);
  if (problems.length) throw new Error(`Invalid arguments for ${name}:\n${problems.join('\n')}`);
  for (const r of required) if (args[r] === undefined) problems.push(`${r}: required`);
  for (const [k, v] of Object.entries(args)) {
    if (!Object.hasOwn(properties, k)) {
      problems.push(`${k}: unknown argument (${name} takes ${Object.keys(properties).join(', ') || 'none'})`);
      continue;
    }
    if (v !== undefined) checkValue(v, properties[k], k, problems);
  }
  if (!problems.length) {
    seedRange(args, problems);
    for (const check of RANGES[name] ?? []) check(args, problems);
  }
  if (problems.length) throw new Error(`Invalid arguments for ${name}:\n${problems.join('\n')}`);
  return args;
}

const RANK = { pass: 0, skip: 0, warn: 1, fail: 2 };

/** Validate a scenario, and set its random streams when the call asks for them. */
function checked(spec, streams, ops) {
  const issues = ops === undefined ? validateScenario(spec) : validateOperations(ops, spec);
  if (issues.length) throw new Error(`The scenario${ops === undefined ? ' has' : ' with its operations has'} problems:\n${issues.map((i) => `${i.path}: ${i.message}`).join('\n')}`);
  return streams === undefined ? spec : { ...spec, streams };
}

/** Seconds to run: the argument, else the scenario's duration, else 3600, within the server's limit. */
function endOf(duration, spec) {
  const end = duration ?? spec.duration ?? 3600;
  if (end > LIMITS.duration) throw new Error(`The scenario's duration (${end} s) is over this server's limit of ${LIMITS.duration} s; give a shorter \`duration\` (or set OPENFLOW3D_MCP_MAX_DURATION).`);
  return end;
}

/** The warm-up must end before the run does (the duration may come from the scenario). */
function warmupWithin(w, end) {
  if (!(w >= 0) || !(w < end)) throw new Error(`warmup (${w} s) must be 0 or more and less than the duration (${end} s).`);
  return w;
}

/**
 * Build and run; the scenario's KPIs, counter rates and utilisation cover only
 * the time after the warm-up (`runMeasured`, as `replicateScenario` and
 * `openflow3d compare --warmup` do). The warm-up is the call's `warmup`
 * argument only: the scenario's own `warmup` field sets where a 3D view starts
 * and changes no figure.
 */
function measure(spec, { seed, duration, warmup }, ops) {
  const sim = new Simulation({ seed: seed ?? spec.seed, dt: spec.dt, streams: spec.streams });
  const built = ops === undefined ? buildScenario(sim, spec) : buildSite(sim, spec, ops);
  const end = endOf(duration, spec);
  const w = warmupWithin(warmup ?? 0, end);
  let before = {};
  let mark;
  const values = runMeasured(sim, built, built.kpis, end, w, () => {
    before = sim.metrics.snapshot();
    mark = markBusy(sim);
  });
  const after = sim.metrics.snapshot();
  const hours = (end - w) / 3600;
  const perHour = (name) => (hours > 0 ? ((after[name] ?? 0) - (before[name] ?? 0)) / hours : 0);
  const kpis = Object.fromEntries(built.kpis.map((k, i) => [k.name, values[i]]));
  return { sim, built, end, warmup: w, kpis, perHour, busiest: utilisationReport(sim, mark), counters: after };
}

/** Build-time warnings, then each distinct warning the run raised (`sim.warnings`) that is not among them. */
function withRunWarnings(built, sim) {
  return [...built, ...sim.warnings.filter((w) => !built.includes(w))];
}

const round = (x) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : x);

/** Key of a handler result's run settings (seed or seeds, duration, warmup, streams), moved into its provenance. */
const RUN = Symbol('run settings');

const toolHandlers = {
  scenario_schema: (a) => (a.file === 'operations' ? operationsJsonSchema : a.file === 'scenario-extra' ? (describedExtraSchema ??= describeScenarioSchema(scenarioExtraJsonSchema())) : (describedScenarioSchema ??= describeScenarioSchema(scenarioJsonSchema))),
  validate_scenario: (a) => {
    const ops = loadOperations(a);
    const issues = ops === undefined ? validateScenario(load(a)) : validateOperations(ops, load(a));
    return issues.length ? { valid: false, issues } : { valid: true };
  },
  run_scenario: (a) => {
    const ops = loadOperations(a);
    const spec = checked(load(a), a.streams, ops);
    const t0 = performance.now();
    const m = measure(spec, a, ops);
    // Build-time warnings, then those the run raised (a fleet that locked up, say), each once.
    const warnings = withRunWarnings(m.built.warnings, m.sim);
    return {
      scenario: spec.name ?? null,
      seed: m.sim.seed,
      simulated: m.end,
      warmup: m.warmup,
      streams: m.sim.streamMode,
      wallMs: Math.round(performance.now() - t0),
      kpis: Object.fromEntries(Object.entries(m.kpis).map(([k, v]) => [k, round(v)])),
      busiest: m.busiest.slice(0, a.top ?? 8).map((b) => ({ id: b.id, busy: round(b.busy) })),
      counters: m.counters,
      ...(warnings.length ? { warnings } : {}),
      [RUN]: { seed: m.sim.seed, duration: m.end, warmup: m.warmup, streams: m.sim.streamMode },
    };
  },
  compare_scenarios: (a) => {
    if (!Array.isArray(a.variants) || a.variants.length < 2) throw new Error('Give at least two variants.');
    const variants = a.variants.map((v, i) => ({ name: v.name ?? `variant ${i + 1}`, scenario: checked(load(v), a.streams, loadOperations(v)), operations: loadOperations(v) }));
    const duration = endOf(a.duration, variants[0].scenario);
    if (a.warmup !== undefined) warmupWithin(a.warmup, duration);
    // Every variant runs on one seed and one duration (the call's, else the first variant's), as compareScenarios does.
    const seed = a.seed ?? variants[0].scenario.seed ?? 1;
    const warmup = a.warmup ?? 0;
    // What was used goes in the result, and a variant whose own seed or duration was not used is named: never a silent change.
    const from = (key) => (a[key] !== undefined ? `the call's ${key}` : variants[0].scenario[key] !== undefined ? `the first variant's ${key}` : `the default ${key}`);
    const warnings = [];
    for (const v of variants) {
      const own = v.scenario;
      if (own.seed !== undefined && own.seed !== seed) warnings.push(`${v.name}: its own seed ${own.seed} was not used; every variant ran on seed ${seed} (${from('seed')}). Run it alone with run_scenario for its own seed.`);
      if (own.duration !== undefined && own.duration !== duration) warnings.push(`${v.name}: its own duration ${own.duration} s was not used; every variant ran for ${duration} s (${from('duration')}).`);
    }
    const byName = Object.fromEntries(variants.map((v) => [v.name, v.scenario.streams ?? 'separate']));
    const kinds = [...new Set(Object.values(byName))];
    const streams = kinds.length === 1 ? kinds[0] : byName;
    const used = { seed, duration, warmup, streams };
    let out;
    if (variants.some((v) => v.operations !== undefined)) {
      const results = variants.map((v) => ({ name: v.name, kpis: measure(v.scenario, { seed, duration, warmup: a.warmup }, v.operations).kpis }));
      const kpis = Object.keys(results[0].kpis);
      const cmp = comparisonOf(kpis, results.map((r) => ({ name: r.name, values: kpis.map((k) => r.kpis[k] ?? Number.NaN) })));
      out = { kpis, runs: cmp.runs.map((r) => ({ name: r.name, values: r.values.map(round) })), table: cmp.table() };
    } else {
      const cmp = compareScenarios(variants.map(({ name, scenario }) => ({ name, scenario })), { seed: a.seed, duration, warmup: a.warmup, streams: a.streams });
      out = { kpis: cmp.kpis, runs: cmp.runs.map((r) => ({ name: r.name, values: r.values.map(round) })), table: cmp.table() };
    }
    return { ...out, ...used, ...(warnings.length ? { warnings } : {}), [RUN]: used };
  },
  capacity_sweep: async (a) => {
    const operations = loadOperations(a);
    const spec = checked(load(a), a.streams, operations);
    const di = a.demand ?? 0;
    if (!spec.demand?.[di]) throw new Error(`The scenario has no demand[${di}] to vary.${operations?.orders?.length ? ' To vary orders of the operations file, use sweep_parameters with the path "operations.orders[0].rate".' : ''}`);
    const counter = a.counter ?? 'orders.completed';
    let named = false;
    const r = await capacitySweep({
      loads: a.rates,
      seeds: a.seeds,
      run: (rate, seed) => {
        const s = { ...spec, demand: spec.demand.map((d, i) => (i === di ? { ...d, rate } : d)) };
        const m = measure(s, { seed, duration: a.duration, warmup: a.warmup }, operations);
        if (!named) {
          // A counter nothing records (a typo) would read 0 at every rate: capacity 0 and a "binding" resource that means nothing.
          const kpis = [{ name: 'throughput', count: counter }];
          const issue = operations === undefined ? validateKpis(m.sim, { ...m.built, spec: { ...m.built.spec, kpis } })[0] : validateOperationsKpis(m.sim, { ...m.built, spec: { ...m.built.spec, kpis }, operations: { ...m.built.operations, kpis: [] } })[0];
          if (issue) throw new Error(`counter: ${issue.message.replace(/^KPI "throughput" reads /, '')}`.replace(/; it will read 0$/, '; the sweep would read 0 at every rate'));
          named = true;
        }
        return { throughput: m.perHour(counter), utilisation: Object.fromEntries(m.busiest.slice(0, 12).map((b) => [b.id, b.busy])) };
      },
    });
    const warning = arrivalCounter(counter, spec);
    const used = { seeds: a.seeds ?? [1, 2, 3], duration: endOf(a.duration, spec), warmup: a.warmup ?? 0, streams: spec.streams ?? 'separate' };
    return {
      ...used,
      [RUN]: used,
      counter: `${counter} per hour`,
      ...(warning ? { warning } : {}),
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
  build_scene_page: (a) => {
    const operations = loadOperations(a);
    const spec = checked(load(a), undefined, operations);
    const scenario = a.seed === undefined ? spec : { ...spec, seed: a.seed };
    const title = a.title ?? scenario.name ?? 'Simulation';
    const slug = String(title).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'scene';
    const name = a.name ?? `${slug}-${hashOf(operations === undefined ? scenario : [scenario, operations])}`;
    // The records the scenario's equipment notes name go in the page, shown when a node is clicked.
    const { used, missing } = scenario.equipment?.length || a.library !== undefined ? recordsFor(scenario, equipmentLibrary(a.library)) : { used: [], missing: [] };
    // A proof is checked before it goes in a page: its digests, and its reference run repeated here.
    // prove_scenario's result (and size_line's proof) is passed as it came, with the `provenance` this server adds.
    let proof;
    if (a.proof !== undefined) {
      const { provenance: _p, ...rest } = a.proof;
      proof = rest;
      const r = operations === undefined ? verifyProof(scenario, proof, { full: false }) : verifySiteProof(scenario, operations, proof, { full: false });
      if (!r.ok) throw new Error(`proof: it does not hold for this scenario${operations === undefined ? '' : ' with these operations'}${a.seed !== undefined ? ` (with seed ${a.seed}, it is another scenario)` : ''}: ${r.problems.join(' ')}`);
    }
    const page = buildScenePage({ scenario, operations, title, view: { autoplay: true }, equipment: used, ...(proof ? { proof } : {}) });
    const html = page.html;
    const warnings = [...page.warnings, ...missing.map((m) => `equipment record ${m} is not in ${a.library ?? 'the generic library'}; give its library as \`library\``)];
    const bytes = Buffer.byteLength(html);
    if (bytes > PAGE_LIMITS.maxBytes) throw new Error(`The page would be ${Math.round(bytes / 1024)} KiB, over the ${PAGE_LIMITS.maxBytes / 1024} KiB limit for build_scene_page.`);
    // The server writes the file (it keeps the per-session count); html is not part of the result.
    return { file: `${PAGE_LIMITS.folder}/${name}.html`, title, bytes, seed: scenario.seed ?? 1, warnings, html };
  },
  show_scenario: async (a) => {
    const operations = loadOperations(a);
    const spec = checked(load(a), undefined, operations);
    const scenario = a.seed === undefined ? spec : { ...spec, seed: a.seed };
    const site = { scenario, ...(operations === undefined ? {} : { operations }) };
    const kinds = {};
    for (const n of scenario.nodes) kinds[n.type] = (kinds[n.type] ?? 0) + 1;
    const title = a.title ?? scenario.name ?? 'Simulation';
    // A link to the hosted viewer with the scenario in its fragment (src/standalone/link.ts).
    let link = null;
    let linkProblem;
    let overBudget = false;
    // The chat's view and the hosted viewer don't draw openflow3d/equipment-extra nodes (their budgets have no room): no link, and say so.
    const extra = [...new Set(scenario.nodes.map((n) => n.type).filter((t) => EXTRA_TYPES.includes(t)))];
    if (extra.length) linkProblem = `This scenario has ${extra.join(', ')} nodes (openflow3d/equipment-extra, experimental), which the chat's view and the hosted viewer don't draw: call build_scene_page for a page that does (it runs scene-extra.js).`;
    else
      try {
        link = await sceneLink({ title, ...site }, VERSION);
      } catch (e) {
        if (!(e instanceof LinkError)) throw e;
        linkProblem = e.message;
        // Over the work budget (LINK_BUDGET): the chat's view refuses it too.
        overBudget = e.code === 'over-budget';
      }
    return {
      summary: `${scenario.name ?? 'Scenario'}: ${Object.entries(kinds).map(([k, n]) => `${n} ${k}${n > 1 ? 's' : ''}`).join(', ')}; seed ${scenario.seed ?? 1}${operations === undefined ? '' : ', run with its operations file'}.`,
      scene: { title, ...site, view: { autoplay: true } },
      link,
      ...(linkProblem ? { linkProblem } : {}),
      ...(overBudget ? { overBudget } : {}),
      // The link carries at most LINK_LIMITS.maxTitle characters of the title: say so, rather than cut it silently.
      ...(link && String(title).length > LINK_LIMITS.maxTitle ? { linkTitleCut: `The link shows only the first ${LINK_LIMITS.maxTitle} of the title's ${String(title).length} characters; the view in the chat shows all of it.` } : {}),
    };
  },
  list_policies: (a) => {
    if (a.kind !== undefined && !['fleet', 'crew', 'release', 'storage', 'sorter'].includes(a.kind)) throw new Error(`Unknown policy kind "${a.kind}" (fleet, crew, release, storage, sorter)`);
    // An object, as MCP structuredContent must be (the list is under `policies`).
    return { ...(a.kind ? { kind: a.kind } : {}), policies: policyNames(a.kind) };
  },
  compose_scenario: (a) => {
    const site = a.sitePath !== undefined ? readComposeFile(a.sitePath, 'site') : a.site;
    // Fragment files: beside the site file, or under the working folder for a site given inline.
    const from = a.sitePath !== undefined ? dirname(a.sitePath) : '.';
    const load = (ref) => readComposeFile(join(from, ref), 'fragment');
    try {
      const scenario = composeScenario(site, { load });
      return { nodes: scenario.nodes.length, scenario };
    } catch (e) {
      if (e instanceof ComposeError) throw new Error(`The site can't be composed:\n${e.issues.map((i) => `${i.path}: ${i.message}`).join('\n')}`);
      throw e;
    }
  },
  merge_scenarios: (a) => {
    const side = (x) => (x.path !== undefined ? load({ path: x.path }) : x.scenario !== undefined ? x.scenario : x);
    const r = mergeScenarios(side(a.base), side(a.ours), side(a.theirs), { prefer: a.prefer });
    return { clean: r.clean, conflicts: r.conflicts, merged: r.merged, issues: r.issues };
  },
  diff_scenarios: (a) => {
    // Both sides are checked as scenarios first: the diff of anything else
    // (a .json file under the working directory that is not a scenario) is refused, never returned.
    const spec = (x, name) => {
      const s = x.path !== undefined ? load({ path: x.path }) : x.scenario !== undefined ? x.scenario : x;
      try {
        return checked(s);
      } catch (e) {
        throw new Error(`${name}: ${e.message}`);
      }
    };
    const changes = diffScenarios(spec(a.before, 'before'), spec(a.after, 'after'));
    return { changes: changes.length, diff: changes };
  },
  prove_scenario: (a) => {
    const ops = loadOperations(a);
    const spec = checked(load(a), undefined, ops);
    // A scenario set from equipment records is proved with its library, so the proof checks the records.
    const equipment = spec.equipment?.length || a.library !== undefined ? equipmentLibrary(a.library) : undefined;
    // The scenario's own duration is held to the server's limit too, as every other run tool does.
    const opts = { seeds: a.seeds, duration: endOf(a.duration, spec), warmup: a.warmup, references: a.references, equipment };
    const proof = ops === undefined ? proveScenario(spec, opts) : proveSite(spec, ops, opts);
    const st = proof.settings;
    return st ? { ...proof, [RUN]: { seeds: st.seeds, duration: st.duration, warmup: st.warmup, streams: st.streams } } : proof;
  },
  list_equipment: (a) => {
    const records = equipmentLibrary(a.library);
    // A misspelt class is an error, not an empty list.
    if (a.class !== undefined) {
      const classes = [...new Set([...Object.keys(EQUIPMENT_BINDING), ...records.map((r) => r?.class).filter((c) => typeof c === 'string')])];
      if (!classes.includes(a.class)) throw new Error(`class: unknown OpenEBF class "${a.class}"${didYouMean(a.class, classes)} (classes: ${classes.join(', ')})`);
    }
    const chosen = a.class === undefined ? records : records.filter((r) => r?.class === a.class);
    const out = { library: a.library ?? 'generic', records: chosen.map(summary) };
    if (a.ids?.length) {
      out.full = a.ids.map((id) => {
        const r = records.find((x) => x?.id === id);
        if (!r) throw new Error(`ids: unknown record "${id}" (list_equipment lists the ids)`);
        return { ...r, digest: equipmentDigest(r) };
      });
    }
    return out;
  },
  apply_equipment: (a) => {
    const { scenario, changes } = applyEquipment(load(a), equipmentLibrary(a.library), a.uses);
    return { scenario, changes, equipment: scenario.equipment };
  },
  size_line: (a) => {
    const r = sizeLine({ demandPerHour: a.demandPerHour, processTime: a.processTime, maxUtilisation: a.maxUtilisation, maxStations: a.maxStations, hours: a.hours });
    return { stations: r.stations, arithmetic: r.arithmetic, answer: r.answer, trials: r.trials, scenario: r.scenario, proof: r.proof };
  },
  check_scenario: (a) => {
    const ops = loadOperations(a);
    const spec = checked(load(a), undefined, ops);
    const sim = new Simulation({ seed: a.seed ?? spec.seed, dt: spec.dt, streams: spec.streams });
    const built = ops === undefined ? buildScenario(sim, spec) : buildOperations(sim, spec, ops);
    // KPIs on names nothing records read 0 for ever: a warning, as `openflow3d check` gives it.
    const kpiIssues = ops === undefined ? validateKpis(sim, built) : validateOperationsKpis(sim, built);
    const kpiCheck = kpiIssues.length
      ? { name: 'KPI names', status: 'warn', detail: kpiIssues.map((i) => `${i.path}: ${i.message}`).join('; ') }
      : { name: 'KPI names', status: 'pass', detail: 'Every KPI reads something the simulation records.' };
    const monitor = new FlowMonitor(sim);
    sim.run(endOf(a.duration, spec));
    const kpis = Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)]));
    // The run's checks, with the static ones (destinations nothing leads to, on any track; a coarse dt) folded in.
    const checks = [kpiCheck, ...sanityChecks(sim, monitor, kpis)];
    for (const c of ops === undefined ? staticChecks(spec) : operationsChecks(spec, ops)) {
      const i = checks.findIndex((x) => x.name === c.name);
      if (i < 0) checks.push(c);
      else if ((RANK[c.status] ?? 0) > (RANK[checks[i].status] ?? 0)) checks[i] = c;
    }
    if (built.warnings.length) checks.push(...built.warnings.map((w) => ({ name: 'settings', status: 'warn', detail: w })));
    // What the run itself warned about (sim.warnings: a fleet that locked up, say), each once.
    checks.push(...withRunWarnings(built.warnings, sim).slice(built.warnings.length).map((w) => ({ name: 'run warning', status: 'warn', detail: w })));
    const worst = checks.some((c) => c.status === 'fail') ? 'fail' : checks.some((c) => c.status === 'warn') ? 'warn' : 'pass';
    return { status: worst, seed: sim.seed, simulated: sim.time, streams: sim.streamMode, [RUN]: { seed: sim.seed, duration: sim.time, streams: sim.streamMode }, checks, kpis: Object.fromEntries(Object.entries(kpis).map(([k, v]) => [k, round(v)])) };
  },
  explain_bottleneck: (a) => {
    const operations = loadOperations(a);
    const spec = checked(load(a), a.streams, operations);
    const sim = new Simulation({ seed: a.seed ?? spec.seed, dt: spec.dt, streams: spec.streams });
    const built = operations === undefined ? buildScenario(sim, spec) : buildSite(sim, spec, operations);
    const end = endOf(a.duration, spec);
    const w = warmupWithin(a.warmup ?? 0, end);
    let mark;
    let sb;
    // Stations with several servers: server-seconds at the mark, for the share of capacity in use (what ShiftingBottleneck uses).
    const multi = [...built.nodes.values()].filter((n) => typeof n.serverBusyTime === 'function' && n.capacity > 1);
    const served = new Map();
    // From time 0, for the same keeping-up and dropped-arrival checks as check_scenario.
    const monitor = new FlowMonitor(sim);
    const kpiValues = runMeasured(sim, built, built.kpis, end, w, () => {
      mark = markBusy(sim);
      for (const n of multi) served.set(n.id, n.serverBusyTime());
      sb = new ShiftingBottleneck(sim, { interval: a.interval ?? 60 });
    });
    const busiest = utilisationReport(sim, mark);
    const shares = sb.shares();
    const top = shares[0];
    const second = shares.find((s) => s.id !== top?.id && s.total > 0.05);
    const span = sim.time - mark.time;
    const busy = (id) => {
      const n = multi.find((m) => m.id === id);
      return n && span > 0 ? (n.serverBusyTime() - served.get(id)) / (n.capacity * span) : (busiest.find((b) => b.id === id)?.busy ?? 0);
    };
    const busyText = (id) => `${Math.round(busy(id) * 100)}% ${multi.some((m) => m.id === id) ? 'of its capacity in use' : 'busy'}`;
    // Is the run keeping up? Only then can throughput be set by demand. Behind
    // means a growing backlog or dropped arrivals (sanityChecks, as check_scenario
    // reports them), or more orders open at the end than were completed.
    const checks = sanityChecks(sim, monitor);
    const behindChecks = checks.filter((c) => (c.name === 'keeping up' || c.name === 'arrivals turned away') && c.status === 'warn');
    const orders = monitor.backlogs.orders;
    const openOrders = orders.length ? orders[orders.length - 1][1] : 0;
    const completedOrders = sim.metrics.count('orders.completed');
    const ordersBehind = openOrders > 10 && openOrders > completedOrders;
    const keepingUp = !behindChecks.length && !ordersBehind;
    const interval = a.interval ?? 60;
    const measured = sim.time - w;
    let explanation;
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
      [RUN]: { seed: sim.seed, duration: end, warmup: w, streams: sim.streamMode },
      bottlenecks: shares.filter((s) => s.total > 0).slice(0, 8).map((s) => ({ id: s.id, total: round(s.total), sole: round(s.sole), shifting: round(s.shifting), busy: round(busy(s.id)) })),
      busiest: busiest.slice(0, 12).map((b) => ({ id: b.id, busy: round(b.busy) })),
      kpis: Object.fromEntries(built.kpis.map((k, i) => [k.name, round(kpiValues[i])])),
    };
  },
  kpi_series: (a) => {
    const operations = loadOperations(a);
    const spec = checked(load(a), undefined, operations);
    const sim = new Simulation({ seed: a.seed ?? spec.seed, dt: spec.dt, streams: spec.streams });
    const built = operations === undefined ? buildScenario(sim, spec) : buildSite(sim, spec, operations);
    const end = endOf(a.duration, spec);
    // At most 500 rows: a shorter interval is an error naming the shortest allowed, not a silent change.
    if (a.every !== undefined && a.every < end / 500) throw new Error(`every: ${a.every} s would give more than 500 rows over ${end} s; give at least ${round(end / 500)} s (the duration / 500), or a shorter duration`);
    // Longer than the run, there would be no row at all: an error too, not an empty list.
    if (a.every !== undefined && a.every > end) throw new Error(`every: ${a.every} s is longer than the run (${end} s), so there would be no row; give at most ${end} s`);
    const every = a.every ?? Math.min(end, Math.max(60, end / 60, end / 500)); // a default never longer than the run
    const kpis = [...built.kpis, { name: 'Loads in system', value: (s) => s.loadCount }];
    const rec = new KpiRecorder(sim, kpis, every);
    sim.run(end);
    const rows = [...rec.rows];
    // The end of the run is always a row, also when `every` does not divide the duration.
    const tEnd = Math.round(sim.time * 1000) / 1000;
    if (!rows.length || rows[rows.length - 1].t < tEnd - 1e-6) rows.push({ t: tEnd, ...Object.fromEntries(kpis.map((k) => [k.name, k.value(sim)])) });
    return { seed: sim.seed, duration: end, streams: sim.streamMode, [RUN]: { seed: sim.seed, duration: end, streams: sim.streamMode }, every, columns: ['t', ...kpis.map((k) => k.name)], rows: rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, round(v)]))) };
  },
  sweep_parameters: (a) => {
    const operations = loadOperations(a);
    const spec = checked(load(a), a.streams, operations);
    const opts = { seeds: a.seeds, duration: endOf(a.duration, spec), objective: a.objective };
    const res = operations === undefined ? evaluateBatch(spec, a.variables, a.candidates, opts) : sweepSite({ scenario: spec, operations }, a.variables, a.candidates, opts);
    const sum = (x) => ({ mean: round(x.mean), half: round(x.half), low: round(x.low), high: round(x.high), n: x.n });
    const used = { seeds: a.seeds ?? [1, 2, 3], duration: opts.duration, streams: spec.streams ?? 'separate' };
    return { ...used, [RUN]: used, results: res.map((r) => ({ values: r.values, objective: sum(r.objective), perSeed: r.perSeed.map(round), kpis: Object.fromEntries(Object.entries(r.kpis).map(([k, v]) => [k, sum(v)])) })) };
  },
  optimize: (a) => {
    const operations = loadOperations(a);
    const spec = checked(load(a), a.streams, operations);
    const costs = a.costs ?? {};
    const sign = a.maximize ? -1 : 1;
    const objective = (kpis, values) => {
      const name = a.objective ?? Object.keys(kpis)[0];
      if (!(name in kpis)) throw new Error(`No KPI "${name}" (KPIs: ${Object.keys(kpis).join(', ')})`);
      let y = sign * kpis[name];
      for (const [k, c] of Object.entries(costs)) y += c * (Number(values[k]) || 0);
      return y;
    };
    const opts = { objective, seeds: a.seeds, duration: endOf(a.duration, spec), budget: a.budget ?? 120, seed: a.seed };
    const r = operations === undefined ? optimize(spec, a.variables, opts) : optimizeSite({ scenario: spec, operations }, a.variables, opts);
    const view = (e) => ({ values: e.values, score: round(e.objective.mean), half: round(e.objective.half), kpis: Object.fromEntries(Object.entries(e.kpis).map(([k, s]) => [k, round(s.mean)])) });
    const used = { seeds: a.seeds ?? [1, 2, 3], duration: opts.duration, streams: spec.streams ?? 'separate' };
    return {
      ...used,
      [RUN]: used,
      score: `${a.maximize ? '−' : ''}${a.objective ?? 'first KPI'}${Object.keys(costs).length ? ' + costs' : ''} (lower is better)`,
      best: view(r.best),
      evaluated: r.history.length,
      generations: r.generations,
      history: r.history.map(view),
    };
  },
  list_scenarios: (a) => listScenarios(a.folder),
  energy_report: (a) => {
    const operations = loadOperations(a);
    const spec = checked(load(a), a.streams, operations);
    const file = a.energyPath === undefined ? (a.energy ?? {}) : readJsonUnderRoot(a.energyPath);
    const named = (e, what) => new Error(`${what}: ${e.issues.map((i) => `${i.path.replace(/^\$\.model/, '$')}: ${i.message}`).join('; ')}`);
    let energy;
    try {
      energy = energyOptionsFromFile(file);
    } catch (e) {
      throw e instanceof EnergyModelError ? named(e, a.energyPath === undefined ? 'energy' : `energyPath "${a.energyPath}"`) : e;
    }
    const duration = endOf(a.duration, spec);
    // As the command line says: a run shorter than half a step measures nothing.
    const dt = spec.dt ?? 0.02;
    if (Math.round(duration / dt) < 1) throw new Error(`duration: ${duration} s is less than half a step (dt ${dt} s): nothing would run`);
    let r;
    try {
      r = energyOfScenario(spec, {
        ...energy,
        ...(operations !== undefined && { operations }),
        ...(a.seed !== undefined && { seed: a.seed }),
        duration,
        ...(a.carbon !== undefined && { carbon: a.carbon }),
        ...(a.price !== undefined && { price: a.price }),
      });
    } catch (e) {
      throw e instanceof EnergyModelError ? named(e, 'energy') : e;
    }
    const rep = r.report;
    const top = [...rep.equipment].sort((x, y) => y.kWh - x.kWh || (x.id < y.id ? -1 : 1)).slice(0, a.top ?? 10);
    const roundAll = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? round(v) : v]));
    const streams = spec.streams ?? 'separate';
    return {
      scenario: r.scenario,
      seed: r.seed,
      simulated: r.duration,
      streams,
      [RUN]: { seed: r.seed, duration: r.duration, streams },
      kWh: round(rep.kWh),
      byKind: roundAll(rep.byKind),
      byState: roundAll(rep.byState),
      standbyShare: round(rep.standbyShare),
      loads: rep.loads,
      kWhPerLoad: rep.kWhPerLoad === null ? null : round(rep.kWhPerLoad),
      lines: rep.lines,
      kWhPerLine: rep.kWhPerLine === null ? null : round(rep.kWhPerLine),
      peak: rep.peak && roundAll(rep.peak),
      interval: rep.interval,
      curve: rep.curve.map(roundAll),
      ...(rep.co2 && { co2: roundAll(rep.co2) }),
      ...(rep.cost && { cost: roundAll(rep.cost) }),
      equipment: top.map((e) => ({ id: e.id, kind: e.kind, kWh: round(e.kWh), ...(e.fromBatteryKWh !== undefined && { fromBatteryKWh: round(e.fromBatteryKWh), batteryDrainKWh: round(e.batteryDrainKWh) }) })),
      ...(rep.warnings.length && { warnings: rep.warnings }),
      equipmentCount: rep.equipment.length,
      defaults: rep.defaults,
      ...(rep.defaults.length && { note: `Generic default figures were used for: ${rep.defaults.join(', ')}. They are assumptions, not measurements: give your own figures in \`energy\` for figures to rely on.` }),
      kpis: roundAll(r.kpis),
    };
  },
  stock_scan: (a) => {
    const operations = loadOperations(a) ?? { operations: 1 };
    const spec = checked(load(a), undefined, operations);
    const now = a.now ?? 0;
    const sim = new Simulation({ seed: a.seed ?? spec.seed, dt: spec.dt, streams: spec.streams });
    const site = buildOperations(sim, spec, operations);
    if (now > 0) sim.run(now);
    const r = checkStockScan(site, a.scan, { ...(a.map !== undefined && { map: a.map }), ...(a.book !== undefined && { book: a.book }), ...(a.minConfidence !== undefined && { minConfidence: a.minConfidence }) });
    const top = a.top ?? 25;
    const share = (x) => (x === null ? null : round(x));
    const place = (l) => ({ location: l.location, aisle: l.aisle, slot: l.slot, status: l.status, text: l.text, items: l.items, ...(l.confidence !== undefined && { confidence: l.confidence }), ...(l.time !== undefined && { time: l.time }), ...(l.images.length && { images: l.images }), ...(l.lpnDiffers && { lpnDiffers: true }), lines: l.lines });
    return {
      book: a.book === undefined ? { source: 'site', now, seed: sim.seed } : { source: 'book' },
      readings: r.readings,
      ...(r.from !== undefined && { from: r.from, to: r.to }),
      aisles: r.aisles.map((x) => x.id),
      notScanned: r.notScanned,
      counts: r.counts,
      accuracy: { locations: { ...r.accuracy.locations, share: share(r.accuracy.locations.share) }, items: { ...r.accuracy.items, share: share(r.accuracy.items.share) }, units: { ...r.accuracy.units, share: share(r.accuracy.units.share) } },
      minConfidence: r.minConfidence,
      coverage: r.coverage,
      exceptions: r.exceptions.slice(0, top).map(place),
      exceptionCount: r.exceptions.length,
      issues: r.issues.slice(0, top),
      issueCount: r.issues.length,
      [RUN]: { seed: sim.seed, duration: now, streams: spec.streams ?? 'separate' },
    };
  },
  delay_impact: (a) => {
    const operations = loadOperations(a);
    const spec = checked(load(a), undefined, operations);
    const duration = endOf(a.duration, spec);
    const r = delayImpact(spec, operations, {
      truck: a.truck,
      ...(a.delay !== undefined ? { delay: a.delay } : { arrives: a.arrives }),
      ...(a.seeds !== undefined && { seeds: a.seeds }),
      duration,
      fixes: a.fixes !== false,
    });
    const top = a.top ?? 20;
    const sum = (s) => ({ mean: round(s.mean), half: Number.isFinite(s.half) ? round(s.half) : null });
    const pair = (d) => ({ before: round(d.base.mean), after: round(d.variant.mean), diff: sum(d.diff), significant: d.significant });
    const ba = (x) => ({ before: round(x.before.mean), after: round(x.after.mean), diff: sum(x.diff) });
    const ch = (c) => ({ share: round(c.share), low: round(c.low), high: round(c.high) });
    const cut = (list, name) => (list.length > top ? { [name]: list.slice(0, top), [`${name}More`]: list.length - top } : { [name]: list });
    const used = { seeds: r.seeds, duration: r.duration, streams: 'separate' };
    return {
      truck: r.truck,
      change: r.change,
      ...used,
      summary: r.summary,
      delayed: { ...r.delayed, arrived: ba(r.delayed.arrived), left: ba(r.delayed.left), late: { before: ch(r.delayed.late.before), after: ch(r.delayed.late.after) } },
      doors: r.doors.map((d) => ({ door: d.door, busy: pair(d.busy), delayed: d.delayed })),
      ...cut(r.waited.map((w) => ({ ...w, before: { runs: w.before.runs, mean: round(w.before.mean) }, after: { runs: w.after.runs, mean: round(w.after.mean) } })), 'waited'),
      teams: r.teams.map((t) => ({ team: t.team, kind: t.kind, wait: pair(t.wait) })),
      ...(r.orders && { orders: { late: pair(r.orders.late), lines: pair(r.orders.lines), missed: pair(r.orders.missed), ...cut(r.orders.slipped, 'slipped') } }),
      ...cut(r.departures.map((d) => ({ ...d, left: ba(d.left), late: { before: ch(d.late.before), after: ch(d.late.after) } })), 'departures'),
      pushed: r.pushed,
      chain: r.chain.map((c) => ({ ...c, later: round(c.later) })),
      ...(r.fix && { fix: r.fix }),
      fixes: r.fixes,
      tried: r.tried.length,
      note: 'Figures are from simulated runs of the files given, not measured at a real site.',
      [RUN]: used,
    };
  },
  capacity_curve: async (a) => {
    const operations = loadOperations(a);
    const spec = checked(load(a), a.streams, operations);
    const duration = endOf(a.duration, spec);
    const curve = await capacityCurve(operations === undefined ? spec : { scenario: spec, operations }, {
      volumes: a.volumes,
      staffing: { ...(a.staff !== undefined && { target: a.staff }), levels: a.levels },
      targetTime: a.targetTime,
      duration,
      ...(a.shifts !== undefined && { shifts: a.shifts }),
      ...(a.serviceLevel !== undefined && { serviceLevel: a.serviceLevel }),
      ...(a.costs !== undefined && { costs: a.costs }),
      ...(a.mix !== undefined && { mix: a.mix }),
      ...(a.seeds !== undefined && { seeds: a.seeds }),
      ...(a.warmup !== undefined && { warmup: a.warmup }),
    });
    const file = capacityCurveFile(curve);
    const used = { seeds: a.seeds ?? [1, 2, 3], duration, warmup: a.warmup ?? 0, streams: spec.streams ?? 'separate' };
    const r = (x) => (x === null ? null : round(x));
    return {
      ...used,
      [RUN]: used,
      unit: file.metadata.unit,
      options: curve.options.map((o) => ({ option: o.option, knee: o.knee, capacity: round(o.capacity), binding: o.binding, maxFeasible: o.maxFeasible })),
      byVolume: curve.byVolume,
      rows: file.rows.map((x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, typeof v === 'number' ? r(v) : v]))),
      bands: file.bands,
      metadata: file.metadata,
      ...(file.metadata.costs && { note: 'Costs are inputs given by the caller, not figures of the model.' }),
    };
  },
  camera_coverage: (a) => {
    const { scenario, path, cameras, camerasPath, ...rest } = a;
    const file = camerasPath === undefined ? cameras : readJsonUnderRoot(camerasPath);
    // As for a scenario: only a file shaped like one goes further, as errors would reveal what another holds.
    if (camerasPath !== undefined && (!file || typeof file !== 'object' || Array.isArray(file) || !Object.hasOwn(file, 'cameras'))) throw new Error(`camerasPath "${camerasPath}": the file does not hold cameras (an object with "cameras": 1).`);
    const spec = load({ scenario, path });
    let answer;
    try {
      answer = cameraCoverageAnswer(rest, { scenario: spec, cameras: file, includeSensitive: sensitiveCamerasAllowed() });
    } catch (e) {
      if (e?.issues) throw new Error(`The scenario with its cameras has problems:\n${e.issues.map((i) => `${i.path}: ${i.message}`).join('\n')}`);
      throw e;
    }
    return { ...answer, note: 'Figures are from the scenario and cameras file given, not measured at a real site.' };
  },
  tracks_summary: (a) => {
    const { recording, recordingPath, areas, areasPath, ...rest } = a;
    const rec = recordingPath === undefined ? recording : readJsonUnderRoot(recordingPath);
    // Only a file shaped like a recording goes further, as errors would reveal what another holds.
    if (recordingPath !== undefined && (!rec || typeof rec !== 'object' || Array.isArray(rec) || !Object.hasOwn(rec, 'tracks'))) throw new Error(`recordingPath "${recordingPath}": the file does not hold a tracks recording (an object with "tracks": 1).`);
    const ar = areasPath === undefined ? areas : readJsonUnderRoot(areasPath);
    if (areasPath !== undefined && (!ar || typeof ar !== 'object' || Array.isArray(ar) || !Object.hasOwn(ar, 'areas'))) throw new Error(`areasPath "${areasPath}": the file does not hold areas (an object with "areas": 1).`);
    return { ...tracksSummaryAnswer(rest, { recording: rec, ...(ar !== undefined && { areas: ar }) }), note: 'Figures are from the recording given, not measured here.' };
  },
  area_status: (a) => {
    const { areas, areasPath, messages, ...rest } = a;
    const ar = areasPath === undefined ? areas : readJsonUnderRoot(areasPath);
    if (areasPath !== undefined && (!ar || typeof ar !== 'object' || Array.isArray(ar) || !Object.hasOwn(ar, 'areas'))) throw new Error(`areasPath "${areasPath}": the file does not hold areas (an object with "areas": 1).`);
    return areaStatusAnswer(rest, { areas: ar, ...(messages !== undefined && { messages }) });
  },
  agent_step: (a) => {
    const operations = loadOperations(a);
    const spec = checked(load(a), undefined, operations);
    const opts = { drive: a.drive, horizon: a.horizon ?? 3600 };
    const env = operations === undefined ? new ScenarioEnv(spec, opts) : new SiteEnv({ scenario: spec, operations }, opts);
    let s = env.reset(a.seed ?? 1);
    let reward = s.reward;
    const actions = a.actions ?? [];
    for (const [i, act] of actions.entries()) {
      if (!s.decisions.length) throw new Error(`actions[${i}]: the run had already ended`);
      const n = s.decisions[0].choices.length;
      if (!(act >= 0 && act < n)) throw new Error(`actions[${i}]: ${act} is out of range: that decision had ${n} choice${n === 1 ? '' : 's'} (0 to ${n - 1})`);
      s = env.step({ [s.decisions[0].id]: act });
      reward += s.reward;
    }
    const d = s.decisions[0];
    return {
      t: round(s.t),
      done: s.terminated || s.truncated,
      reward: round(reward),
      step: actions.length,
      decision: d ? { owner: d.owner, point: d.point, choices: d.choices.length, available: d.available, options: d.choices.map((c, i) => ({ index: i, choice: c, features: d.features[i].map(round) })) } : null,
      kpis: Object.fromEntries(env.kpis().map((k) => [k.name, round(k.value)])),
      [RUN]: { seed: a.seed ?? 1, duration: opts.horizon, streams: spec.streams ?? 'separate' },
    };
  },
};

/**
 * Provenance for a result: the engine version, and the hash of each scenario
 * the call used: `scenarioHash` for tools that take one scenario,
 * `scenarioHashes` (by variant name, or before/after) for compare_scenarios
 * and diff_scenarios, and none for tools without a scenario.
 */
export function provenance(name, args) {
  const p = { engine: VERSION, tool: name };
  const operationsHash = (x) => {
    try {
      return hashOf(loadOperations(x));
    } catch {
      return null;
    }
  };
  const hasOperations = (x) => x?.operations !== undefined || x?.operationsPath !== undefined;
  if (hasOperations(args)) p.operationsHash = operationsHash(args);
  if (name === 'camera_coverage' && (args.cameras !== undefined || args.camerasPath !== undefined)) {
    try {
      p.camerasHash = hashOf(args.camerasPath === undefined ? args.cameras : readJsonUnderRoot(args.camerasPath));
    } catch {
      p.camerasHash = null;
    }
  }
  for (const [key, inline, path] of [['recordingHash', 'recording', 'recordingPath'], ['areasHash', 'areas', 'areasPath']]) {
    if ((name === 'tracks_summary' || name === 'area_status') && (args[inline] !== undefined || args[path] !== undefined)) {
      try {
        p[key] = hashOf(args[path] === undefined ? args[inline] : readJsonUnderRoot(args[path]));
      } catch {
        p[key] = null;
      }
    }
  }
  if (name === 'energy_report' && (args.energy !== undefined || args.energyPath !== undefined)) {
    try {
      p.energyHash = hashOf(args.energyPath === undefined ? args.energy : readJsonUnderRoot(args.energyPath));
    } catch {
      p.energyHash = null;
    }
  }
  if (name === 'compare_scenarios' && Array.isArray(args.variants)) {
    const named = args.variants.map((v, i) => [v?.name ?? `variant ${i + 1}`, v ?? {}]);
    p.scenarioHashes = Object.fromEntries(named.map(([n, v]) => [n, scenarioHash(v)]));
    if (args.variants.some(hasOperations)) p.operationsHashes = Object.fromEntries(named.filter(([, v]) => hasOperations(v)).map(([n, v]) => [n, operationsHash(v)]));
  } else if (name === 'diff_scenarios') {
    const one = (x) => (x && typeof x === 'object' && x.path !== undefined ? scenarioHash({ path: x.path }) : x && typeof x === 'object' && x.scenario !== undefined ? scenarioHash({ scenario: x.scenario }) : hashOf(x));
    p.scenarioHashes = { before: one(args.before), after: one(args.after) };
  } else if (name === 'merge_scenarios') {
    const one = (x) => (x && typeof x === 'object' && x.path !== undefined ? scenarioHash({ path: x.path }) : x && typeof x === 'object' && x.scenario !== undefined ? scenarioHash({ scenario: x.scenario }) : hashOf(x));
    p.scenarioHashes = { base: one(args.base), ours: one(args.ours), theirs: one(args.theirs) };
  } else if (name === 'compose_scenario') {
    try {
      p.siteHash = hashOf(args.sitePath !== undefined ? readComposeFile(args.sitePath, 'site') : args.site);
    } catch {
      p.siteHash = null;
    }
  } else if (args.scenario !== undefined || args.path !== undefined) p.scenarioHash = scenarioHash(args);
  return p;
}

/** The tool handlers, each checking its arguments first; an object result gets `provenance`. */
export const handlers = Object.fromEntries(
  Object.entries(toolHandlers).map(([name, run]) => [
    name,
    async (args) => {
      const out = await run(checkArguments(name, args));
      if (!out || typeof out !== 'object' || Array.isArray(out)) return out;
      // The seed(s), duration, warm-up and random streams a run used go in its provenance too.
      const { [RUN]: used, ...rest } = out;
      return { ...rest, provenance: { ...provenance(name, args), ...used } };
    },
  ]),
);

/** FNV-1a hash of a value's canonical JSON (keys sorted at every depth), so the order keys are written in doesn't change it. */
function hashOf(v) {
  if (v === undefined) return null;
  const text = canonicalJson(v);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

/** FNV-1a hash of a scenario's JSON, so a result can be tied to the exact scenario that produced it. */
export function scenarioHash(args) {
  try {
    return hashOf(load(args));
  } catch {
    return null;
  }
}
