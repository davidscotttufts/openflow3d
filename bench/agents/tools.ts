// The tools the model gets: five tools of the openflow3d MCP server
// (bin/mcp-tools.mjs), called through the server's own handlers in-process, so
// their names, descriptions, argument checks and results are the server's and
// cannot drift from it. Two differences: scenarios are passed inline (the
// `path` argument is left out), and runs are capped at MAX_DURATION. Two more
// tools end an attempt: submit_scenario and give_up.
//
// The MCP handlers run the built library (dist/), so the benchmark needs
// `npm run build` first; the grader (measure.ts) runs the sources.
import type { ScenarioSpec } from '../../src/core/index.js';

export interface ToolDef {
  name: string;
  description: string;
  input_schema: { type: 'object'; properties: Record<string, unknown>; required?: string[] };
}

/** Longest run a tool (or the grader) will simulate, seconds. */
export const MAX_DURATION = 2 * 86400;

/** The MCP server's tools the model gets, by name. */
export const SIM_TOOLS = ['scenario_schema', 'validate_scenario', 'run_scenario', 'check_scenario', 'explain_bottleneck'] as const;

export const SUBMIT = 'submit_scenario';
export const GIVE_UP = 'give_up';

const scenarioArg = { scenario: { type: 'object', description: 'A scenario (openflow3d scenario JSON, version 1).' } };

const END_TOOLS: ToolDef[] = [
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

/** The MCP tools module, typed loosely: it is JavaScript. */
interface McpTools {
  TOOLS: { name: string; description: string; inputSchema: { properties?: Record<string, unknown> } }[];
  handlers: Record<string, (args: unknown) => Promise<unknown>>;
}

export interface BenchTools {
  /** What the model is given: the five MCP tools, then submit_scenario and give_up. */
  tools: ToolDef[];
  /** Run one of the MCP tools. Errors become an error result, as the MCP server returns them. */
  call(name: string, args: unknown): Promise<{ text: string; isError: boolean }>;
}

/** Longest tool result passed back to the model, characters. */
const MAX_RESULT = 40_000;

let loaded: Promise<BenchTools> | null = null;

/** Load the MCP server's tools (once). Needs the built library: run `npm run build` first. */
export function loadTools(): Promise<BenchTools> {
  loaded ??= load();
  return loaded;
}

async function load(): Promise<BenchTools> {
  // Through a variable: the module is JavaScript with no type declarations.
  const url = new URL('../../bin/mcp-tools.mjs', import.meta.url).href;
  let mcp: McpTools;
  try {
    mcp = (await import(url)) as McpTools;
  } catch (e) {
    loaded = null;
    const why = e instanceof Error ? e.message : String(e);
    throw new Error(`The benchmark's tools are the MCP server's (bin/mcp-tools.mjs), which run the built library: run \`npm run build\` first. (${why})`);
  }
  const tools: ToolDef[] = SIM_TOOLS.map((name) => {
    const t = mcp.TOOLS.find((x) => x.name === name);
    if (!t) throw new Error(`bin/mcp-tools.mjs has no tool ${name}`);
    const properties: Record<string, unknown> = { ...(t.inputSchema.properties ?? {}) };
    const inline = 'scenario' in properties;
    delete properties.path;
    if (inline) properties.scenario = scenarioArg.scenario;
    return { name, description: t.description, input_schema: { type: 'object', properties, ...(inline ? { required: ['scenario'] } : {}) } };
  });
  const call = async (name: string, args: unknown): Promise<{ text: string; isError: boolean }> => {
    if (!(SIM_TOOLS as readonly string[]).includes(name)) return { text: `Unknown tool "${name}".`, isError: true };
    try {
      const a = (args ?? {}) as Record<string, unknown>;
      if (a && typeof a === 'object' && !Array.isArray(a)) {
        if (Object.hasOwn(a, 'path')) throw new Error('path: not available here; give the scenario inline as `scenario`.');
        const s = a.scenario as { duration?: unknown } | undefined;
        const d = typeof a.duration === 'number' ? a.duration : s && typeof s === 'object' && typeof s.duration === 'number' ? s.duration : 3600;
        if (!(d <= MAX_DURATION)) throw new Error(`Runs longer than ${MAX_DURATION} s are not available here.`);
      }
      const out = await mcp.handlers[name]!(a);
      let text = JSON.stringify(out);
      if (text.length > MAX_RESULT) text = `${text.slice(0, MAX_RESULT)}… (cut at ${MAX_RESULT} characters)`;
      return { text, isError: false };
    } catch (e) {
      return { text: e instanceof Error ? e.message : String(e), isError: true };
    }
  };
  return { tools: [...tools, ...END_TOOLS], call };
}

export const SYSTEM_PROMPT = [
  'openflow3d simulates material flow (conveyors, storage aisles, shuttles, lifts, stations, sorters, AMR fleets, people). Read scenario_schema before writing a scenario; validate it; run check_scenario before quoting results; then run or explain_bottleneck. Runs are deterministic: quote the seed and duration with any figure.',
  '',
  'You are building a simulation scenario from a user request. Build exactly what is asked, with the run length asked for. When the scenario does what was asked, hand it in with submit_scenario. If you cannot, call give_up and say why. You have a limited number of tool calls, so do not repeat calls needlessly.',
].join('\n');

/** Parse submit_scenario's argument: an object, or JSON text of one. */
export function scenarioOf(args: Record<string, unknown>): ScenarioSpec {
  let s = args.scenario;
  if (typeof s === 'string') s = JSON.parse(s);
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error('Give `scenario` as an object.');
  return s as ScenarioSpec;
}
