import { describe, expect, it } from 'vitest';
// Node modules through variables: the project has no Node type declarations.
const mod = (m: string) => import(m) as Promise<any>;
const { spawn } = await mod('node:child_process');
const { existsSync } = await mod('node:fs');
const { createInterface } = await mod('node:readline');
const node = (globalThis as any).process.execPath as string;
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';

const built = existsSync(new URL('../dist/core/index.js', import.meta.url));

function server() {
  const p = spawn(node, [new URL('../bin/openflow3d-mcp.mjs', import.meta.url).pathname], { stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map<number, (m: unknown) => void>();
  createInterface({ input: p.stdout }).on('line', (l: string) => {
    const m = JSON.parse(l) as { id: number };
    waiting.get(m.id)?.(m);
  });
  let next = 1;
  const call = (method: string, params: unknown = {}) =>
    new Promise<any>((resolve) => {
      const id = next++;
      waiting.set(id, resolve);
      p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  return { call, close: () => p.kill() };
}

describe('MCP server', () => {
  it.skipIf(!built)('lists tools, runs a scenario deterministically and sweeps capacity', async () => {
    const s = server();
    try {
      const init = await s.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
      expect(init.result.serverInfo.name).toBe('openflow3d');
      const tools = (await s.call('tools/list')).result.tools.map((t: { name: string }) => t.name);
      expect(tools).toEqual(['scenario_schema', 'validate_scenario', 'run_scenario', 'compare_scenarios', 'capacity_sweep']);
      const scenario = goodsToPersonSpec({ stations: 2 });
      const bad = await s.call('tools/call', { name: 'validate_scenario', arguments: { scenario: { ...scenario, nodes: [] } } });
      expect(bad.result.structuredContent.valid).toBe(false);
      const a = await s.call('tools/call', { name: 'run_scenario', arguments: { scenario, duration: 900, warmup: 300 } });
      const b = await s.call('tools/call', { name: 'run_scenario', arguments: { scenario, duration: 900, warmup: 300 } });
      expect(a.result.isError).toBeUndefined();
      expect(a.result.structuredContent.kpis).toEqual(b.result.structuredContent.kpis);
      expect(a.result.structuredContent.busiest.length).toBeGreaterThan(0);
      const sweep = await s.call('tools/call', { name: 'capacity_sweep', arguments: { scenario, rates: [60, 3000], seeds: [1], duration: 1200, warmup: 300 } });
      const r = sweep.result.structuredContent;
      expect(r.points).toHaveLength(2);
      expect(r.points[1].keepsUp).toBe(false);
      expect(typeof r.binding).toBe('string');
      const err = await s.call('tools/call', { name: 'run_scenario', arguments: {} });
      expect(err.result.isError).toBe(true);
    } finally {
      s.close();
    }
  }, 120_000);
});
