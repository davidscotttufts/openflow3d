// The simulation tools called from a backend: `provenance: true` gives each
// result the block the MCP server attaches (one builder, src/assistant/provenance.ts,
// for both), the server's own output is unchanged byte for byte, and the tools
// run off the event loop in a worker thread with the provenance option intact.
import { describe, expect, it } from 'vitest';
import { VERSION } from '../src/core/index.js';
import { runSimulationTool, workerToolRunner } from '../src/assistant/index.js';
import { toolProvenance } from '../src/assistant/provenance.js';
import { nodeWorker } from '../src/worker/index.js';
import { distFresh } from './helpers/dist.js';
import { line } from './helpers/assistant.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const built = distFresh();
const mcp: Loose = built ? await import(/* @vite-ignore */ new URL('../bin/mcp-tools.mjs', import.meta.url).pathname) : null;
const limits = { maxDuration: 14_400, maxRunMs: 60_000 };
const signal = () => new AbortController().signal;

const calls: [string, Loose][] = [
  ['run_scenario', { scenario: line(), duration: 600, warmup: 60 }],
  ['check_scenario', { scenario: line(), duration: 600 }],
  ['explain_bottleneck', { scenario: line(2), duration: 600 }],
  ['validate_scenario', { scenario: line() }],
  ['diff_scenarios', { before: line(), after: line(2) }],
  ['scenario_schema', {}],
];

// What the 1.2.0 server attached to these calls, before the builder moved into src: the move changes nothing.
const BEFORE: Record<string, string> = {
  run_scenario: '{"engine":"V","tool":"run_scenario","scenarioHash":"0141bc50","seed":1,"duration":600,"warmup":60,"streams":"separate"}',
  check_scenario: '{"engine":"V","tool":"check_scenario","scenarioHash":"0141bc50","seed":1,"duration":600,"streams":"separate"}',
  explain_bottleneck: '{"engine":"V","tool":"explain_bottleneck","scenarioHash":"c65e956d","seed":1,"duration":600,"warmup":0,"streams":"separate"}',
  validate_scenario: '{"engine":"V","tool":"validate_scenario","scenarioHash":"0141bc50"}',
  diff_scenarios: '{"engine":"V","tool":"diff_scenarios","scenarioHashes":{"before":"0141bc50","after":"c65e956d"}}',
  scenario_schema: '{"engine":"V","tool":"scenario_schema"}',
  compare_scenarios: '{"engine":"V","tool":"compare_scenarios","scenarioHashes":{"variant 1":"0141bc50","two":"c65e956d"},"operationsHashes":{"two":"e1cab0fc"},"seed":1,"duration":600,"warmup":0,"streams":"separate"}',
};
const before = (name: string) => BEFORE[name]!.replace('"V"', JSON.stringify(VERSION));

describe('runSimulationTool with provenance', () => {
  it('leaves results as they were without the option', () => {
    for (const [name, args] of calls) {
      const r: Loose = runSimulationTool(name, args, limits);
      expect(r.provenance, name).toBeUndefined();
      expect(runSimulationTool(name, args, { ...limits, provenance: false })).toEqual({ ...r, ...(r.wallMs === undefined ? {} : { wallMs: expect.any(Number) }) });
    }
  });

  it('adds the block the MCP server attaches, the same bytes', () => {
    for (const [name, args] of calls) {
      const r: Loose = runSimulationTool(name, args, { ...limits, provenance: true });
      expect(JSON.stringify(r.provenance), name).toBe(before(name));
    }
  });

  it.runIf(built)('matches the MCP handlers', async () => {
    for (const [name, args] of calls) {
      const ours: Loose = runSimulationTool(name, args, { ...limits, provenance: true });
      const theirs: Loose = await mcp.handlers[name](args);
      expect(JSON.stringify(ours.provenance), name).toBe(JSON.stringify(theirs.provenance));
    }
  });
});

describe('the MCP server provenance, built in src', () => {
  it.runIf(built)('is byte-identical to the 1.2.0 server', async () => {
    for (const [name, args] of calls) expect(JSON.stringify((await mcp.handlers[name](args)).provenance), name).toBe(before(name));
    const compare = { variants: [{ scenario: line() }, { name: 'two', scenario: line(2), operations: { operations: 1 } }], duration: 600 };
    expect(JSON.stringify((await mcp.handlers.compare_scenarios(compare)).provenance)).toBe(before('compare_scenarios'));
  }, 60_000);

  it.runIf(built)('gives the library builder its file readers: the same block for files as for inline values', () => {
    const path = 'docs/cookbook/spur-station.json';
    for (const [name, args] of [
      ['run_scenario', { path }],
      ['run_scenario', { path: 'not-there.json' }],
      ['diff_scenarios', { before: { path }, after: { scenario: line() } }],
      ['merge_scenarios', { base: line(), ours: { scenario: line(2) }, theirs: { path: 'nope.json' } }],
      ['camera_coverage', { scenario: line(), cameras: { cameras: 1, list: [] } }],
      ['tracks_summary', { recording: { a: 1 } }],
      ['energy_report', { scenario: line(), energy: { x: 1 } }],
      ['compose_scenario', { site: { a: 1 } }],
    ] as [string, Loose][]) {
      const p = mcp.provenance(name, args);
      expect(p.engine).toBe(VERSION);
      // Inline values hash the same in the library's default readers.
      if (!JSON.stringify(args).includes('"path"')) expect(toolProvenance(name, args), name).toEqual(p);
    }
    expect(mcp.provenance('run_scenario', { path }).scenarioHash).toMatch(/^[0-9a-f]{8}$/);
    expect(mcp.provenance('run_scenario', { path: 'not-there.json' }).scenarioHash).toBeNull();
    // Without readers, a path is not read: its hash is null, never a guess.
    expect(toolProvenance('run_scenario', { path }).scenarioHash).toBeNull();
  });
});

describe('the tools off the event loop, in a worker thread', () => {
  const file = new URL('./fixtures/assistant-worker.mjs', import.meta.url);

  it.runIf(built)('workerToolRunner(nodeWorker(file)) carries provenance with the limits', async () => {
    const run = workerToolRunner(nodeWorker(file));
    try {
      const args = { scenario: line(), duration: 600, warmup: 60 };
      const out: Loose = await run('run_scenario', args, { limits: { ...limits, provenance: true }, signal: signal() });
      expect(JSON.stringify(out.provenance)).toBe(before('run_scenario'));
      const here: Loose = runSimulationTool('run_scenario', args, { ...limits, provenance: true });
      expect({ ...out, wallMs: 0 }).toEqual({ ...here, wallMs: 0 });
      // The event loop stays free while the worker runs.
      let ticks = 0;
      const timer = setInterval(() => ticks++, 1);
      await run('check_scenario', { scenario: line(), duration: 1800 }, { limits, signal: signal() });
      clearInterval(timer);
      expect(ticks).toBeGreaterThan(0);
    } finally {
      run.close();
    }
  }, 60_000);
});
