// explainBottleneck (openflow3d/operations): the MCP server's explain_bottleneck with an operations file, as a
// library function, so a host needs no import of bin/mcp-tools.mjs. Same result as the server's (needs
// `npm run build`), and as the assistant's tool for a scenario alone.
import { describe, expect, it } from 'vitest';
import { runSimulationTool } from '../src/assistant/index.js';
import { explainBottleneck } from '../src/operations/index.js';
import { distFresh } from './helpers/dist.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const mod = (m: string): Promise<Loose> => import(/* @vite-ignore */ m);
const { readFileSync } = await mod('node:fs');
const built = distFresh();
const mcp: Loose = built ? await mod(new URL('../bin/mcp-tools.mjs', import.meta.url).pathname) : null;
const json = (f: string) => JSON.parse(readFileSync(new URL(`../examples/operations/${f}`, import.meta.url), 'utf8'));
const scenario = json('forklift-dock.json');
const operations = json('forklift-dock-operations.json');
const args = { duration: 3600, warmup: 600, seed: 4, interval: 30 };
const plain = (r: Loose) => {
  const { provenance, ...rest } = r;
  void provenance;
  return rest;
};

describe('explainBottleneck', () => {
  it('runs the operations: their KPIs are reported, and the figures differ from the scenario alone', () => {
    const r = explainBottleneck(scenario, operations, args);
    const alone = explainBottleneck(scenario, undefined, args);
    expect(Object.keys(r.kpis)).toEqual(expect.arrayContaining(operations.kpis.map((k: Loose) => k.name)));
    expect(Object.keys(alone.kpis)).not.toContain(operations.kpis[0].name);
    expect(r).toMatchObject({ seed: 4, duration: 3600, warmup: 600, measured: 3000 });
    expect(r.explanation).toBeTypeOf('string');
    expect(explainBottleneck(scenario, operations, args)).toEqual(r);
    // Without operations, what the assistant's tool gives.
    expect(alone).toEqual(runSimulationTool('explain_bottleneck', { scenario, ...args }, { maxDuration: 1e5, maxRunMs: 6e4 }));
  });

  it.runIf(built)('gives what the MCP server gives with operations', async () => {
    expect(explainBottleneck(scenario, operations, args)).toEqual(plain(await mcp.handlers.explain_bottleneck({ scenario, operations, ...args })));
  }, 60_000);

  it('checks its options and both files', () => {
    expect(() => explainBottleneck(scenario, operations, { intervl: 5 } as never)).toThrow(/explainBottleneck: unknown option "intervl"/);
    expect(() => explainBottleneck(scenario, operations, { warmup: 4000, duration: 3600 })).toThrow('warmup (4000 s) must be 0 or more and less than the duration (3600 s).');
    expect(() => explainBottleneck(scenario, { ...operations, yards: 3 })).toThrow(/yards: must be a list/);
  });
});
