// The assistant's simulation tools against the MCP server's (bin/mcp-tools.mjs):
// the same names and the same results, so the two can't drift apart. The MCP
// side needs `npm run build` (skipped before it).
import { describe, expect, it } from 'vitest';
import { SIMULATION_TOOLS, SIMULATION_TOOL_DEFS, checkToolArguments, runSimulationTool } from '../src/assistant/index.js';
import { distFresh } from './helpers/dist.js';
import { line } from './helpers/assistant.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const mod = (m: string): Promise<Loose> => import(/* @vite-ignore */ m);
const { readFileSync } = await mod('node:fs');
const built = distFresh();
const mcp: Loose = built ? await mod(new URL('../bin/mcp-tools.mjs', import.meta.url).pathname) : null;
const limits = { maxDuration: 14_400, maxRunMs: 60_000 };
const json = (f: string) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));

/** A result without what only the server adds (provenance) or what differs run to run (wall-clock time). */
const comparable = (r: Loose) => {
  const { provenance, wallMs, ...rest } = r;
  void provenance;
  void wallMs;
  return rest;
};

describe('assistant tools: the MCP server tools, in a page', () => {
  it.runIf(built)('are tools of the MCP server, with the same names', () => {
    const names = mcp.TOOLS.map((t: Loose) => t.name);
    for (const n of SIMULATION_TOOLS) expect(names).toContain(n);
    expect(SIMULATION_TOOL_DEFS.map((t) => t.name)).toEqual([...SIMULATION_TOOLS]);
  });

  const cases: [string, Loose, Loose][] = [
    ['a small line', line(), { duration: 1800 }],
    ['the spur cookbook', json('docs/cookbook/spur-station.json'), { duration: 1200, warmup: 300, seed: 3 }],
    ['an AMR fleet', json('docs/cookbook/amr-fleet.json'), { duration: 1200, streams: 'shared' }],
    ['goods-to-person', json('examples/scenarios/goods-to-person.json'), { duration: 900, warmup: 120 }],
    ['a fleet that locks up', json('test/fixtures/agents-bench/round2/H-amr-shuttle-run-3.json'), { duration: 3600 }],
  ];
  // Round 2 of the assistant benchmark: a model whose fleet locked up never saw it, as the tools returned
  // only build-time warnings. run_scenario and check_scenario now return what the run warned about too.
  it.runIf(built)('return the warnings a run raises, not only those from building the scenario', async () => {
    const scenario = json('test/fixtures/agents-bench/round2/H-amr-shuttle-run-3.json'); // two-way lanes in a loop
    for (const run of [(n: string, a: Loose) => mcp.handlers[n](a), (n: string, a: Loose) => runSimulationTool(n as never, a, limits)]) {
      const r: Loose = await run('run_scenario', { scenario, duration: 3600 });
      expect(r.warnings.some((w: string) => /"amrs": vehicles locked up/.test(w))).toBe(true);
      const c: Loose = await run('check_scenario', { scenario, duration: 3600 });
      expect(c.status).toBe('warn');
      expect(c.checks.find((x: Loose) => x.name === 'fleet lockups')).toMatchObject({ status: 'warn' });
      expect(c.checks.some((x: Loose) => x.name === 'run warning' && x.status === 'warn' && /vehicles locked up/.test(x.detail))).toBe(true);
      // A run that warns about nothing adds nothing.
      const quiet: Loose = await run('run_scenario', { scenario: line(), duration: 1800 });
      expect(quiet.warnings).toBeUndefined();
      expect((await run('check_scenario', { scenario: line(), duration: 1800 })).checks.some((x: Loose) => x.name === 'run warning')).toBe(false);
    }
  }, 120_000);

  // check_scenario gives the run's KPIs beside its checks, so an assistant can quote them without a second run:
  // the same names and values as run_scenario with no warm-up, on the same seed and duration.
  it.runIf(built)('check_scenario returns the KPIs run_scenario gives for the same run', async () => {
    const scenarios = [line(), json('docs/cookbook/spur-station.json'), json('examples/scenarios/goods-to-person.json')];
    for (const run of [(n: string, a: Loose) => mcp.handlers[n](a), (n: string, a: Loose) => runSimulationTool(n as never, a, limits)]) {
      for (const scenario of scenarios) {
        const a = { scenario, duration: 900, seed: 3 };
        const c: Loose = await run('check_scenario', a);
        const r: Loose = await run('run_scenario', a);
        expect(Object.keys(c.kpis)).toEqual(scenario.kpis.map((k: Loose) => k.name));
        expect(c.kpis).toEqual(r.kpis);
        for (const v of Object.values(c.kpis)) expect(Number.isFinite(v)).toBe(true);
        expect(c.checks.length).toBeGreaterThan(0);
      }
    }
    // The descriptions say so, on both sides.
    for (const d of [SIMULATION_TOOL_DEFS.find((t) => t.name === 'check_scenario')!.description, mcp.TOOLS.find((t: Loose) => t.name === 'check_scenario').description]) expect(d).toMatch(/returns `kpis`/);
  }, 60_000);

  for (const [label, scenario, args] of cases) {
    it.runIf(built)(`give the same results as the MCP handlers: ${label}`, async () => {
      for (const name of ['validate_scenario', 'run_scenario', 'check_scenario', 'explain_bottleneck'] as const) {
        const a: Loose = { scenario, ...args };
        if (name === 'validate_scenario') {
          delete a.duration;
          delete a.warmup;
          delete a.seed;
          delete a.streams;
        }
        if (name === 'check_scenario') {
          delete a.warmup;
          delete a.streams;
        }
        const ours = runSimulationTool(name, a, limits);
        const theirs = await mcp.handlers[name](a);
        expect(comparable(ours), `${name} on ${label}`).toEqual(comparable(theirs));
      }
      const after = { ...scenario, name: 'changed', duration: 999, nodes: [...scenario.nodes].reverse() };
      const d = { before: scenario, after };
      expect(runSimulationTool('diff_scenarios', d, limits)).toMatchObject({ changes: 3 });
      expect(comparable(runSimulationTool('diff_scenarios', d, limits))).toEqual(comparable(await mcp.handlers.diff_scenarios(d)));
      expect(runSimulationTool('scenario_schema', {}, limits)).toEqual(comparable(await mcp.handlers.scenario_schema({})));
    }, 120_000);
  }

  it('are deterministic', () => {
    const a = runSimulationTool('explain_bottleneck', { scenario: line(1, 150), duration: 1800 }, limits) as Loose;
    const b = runSimulationTool('explain_bottleneck', { scenario: line(1, 150), duration: 1800 }, limits) as Loose;
    expect(a).toEqual(b);
    expect(a.explanation).toMatch(/^pack was the bottleneck/);
  });

  it('check their arguments', () => {
    expect(() => checkToolArguments('run_scenaro', {})).toThrow(/unknown tool "run_scenaro" \(did you mean "run_scenario"\?\)/);
    expect(() => checkToolArguments('run_scenario', { top: -1, duration: 0, interval: 3 })).toThrow(/unknown argument "interval"[\s\S]*duration must be more than 0[\s\S]*top must be 0 or more/);
    expect(() => runSimulationTool('validate_scenario', {}, limits)).toThrow(/no scenario given and none on the page/);
    expect(() => runSimulationTool('diff_scenarios', { after: line() }, limits)).toThrow(/before: no scenario given/);
    expect(() => runSimulationTool('run_scenario', { scenario: line(), duration: 20_000 }, limits)).toThrow(/over this assistant's limit of 14400 s/);
    expect(() => runSimulationTool('run_scenario', { scenario: { ...line(), duration: 20_000 } }, limits)).toThrow(/limit/);
    expect(() => runSimulationTool('run_scenario', { scenario: line(), warmup: 4000, duration: 1800 }, limits)).toThrow(/warmup \(4000 s\) must be 0 or more and less than the duration/);
    // As the MCP server: seeds past 2^32 − 1 or below 0 would be another seed's run under another name.
    for (const seed of [-1, 2 ** 32, 1.5e300]) for (const tool of ['run_scenario', 'check_scenario', 'explain_bottleneck']) expect(() => checkToolArguments(tool, { seed })).toThrow(/seed must be a whole number from 0 to 4294967295/);
    expect(checkToolArguments('run_scenario', { seed: 4294967295 })).toEqual({ seed: 4294967295 });
  });

  it('a run cut short by the wall-clock limit does not change a run that finishes', () => {
    const plain = runSimulationTool('run_scenario', { scenario: line(), duration: 1800 }, limits) as Loose;
    const tight = runSimulationTool('run_scenario', { scenario: line(), duration: 1800 }, { ...limits, maxRunMs: 30_000 }) as Loose;
    expect(comparable(tight)).toEqual(comparable(plain));
    expect(() => runSimulationTool('run_scenario', { scenario: { ...line(), dt: 0.0005 }, duration: 3600 }, { ...limits, maxRunMs: 50 })).toThrow(/stopped after 50 ms of wall-clock time/);
  }, 30_000);
});
