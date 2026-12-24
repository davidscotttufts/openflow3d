import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
// Node modules through variables: the project has no Node type declarations.
const mod = (m: string) => import(m) as Promise<any>;
const { spawn } = await mod('node:child_process');
const { createInterface } = await mod('node:readline');
const node = (globalThis as any).process.execPath as string;
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';

const built = distFresh(); // the built library, up to date (see helpers/dist.ts)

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
      // MCP Apps support is declared in initialize too, as in server/discover.
      expect(init.result.capabilities.extensions).toEqual({ 'io.modelcontextprotocol/ui': {} });
      const tools = (await s.call('tools/list')).result.tools.map((t: { name: string }) => t.name);
      expect(tools).toEqual(['scenario_schema', 'validate_scenario', 'run_scenario', 'compare_scenarios', 'capacity_sweep', 'show_scenario', 'list_policies', 'diff_scenarios', 'check_scenario', 'explain_bottleneck', 'kpi_series', 'sweep_parameters', 'optimize', 'list_scenarios', 'agent_step', 'prove_scenario', 'list_equipment', 'apply_equipment', 'size_line', 'build_scene_page', 'energy_report', 'delay_impact', 'compose_scenario', 'merge_scenarios', 'capacity_curve', 'camera_coverage', 'tracks_summary', 'area_status', 'stock_scan']);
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

  it.skipIf(!built)('answers stateless discovery, and the v2 tools carry provenance', async () => {
    const s = server();
    try {
      const meta = { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } };
      const d = (await s.call('server/discover', meta)).result;
      expect(d.supportedVersions).toContain('2026-07-28');
      expect(d.resultType).toBe('complete');
      expect(d._meta['io.modelcontextprotocol/serverInfo'].name).toBe('openflow3d');
      expect((await s.call('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '1999-01-01' } })).error.code).toBe(-32022);

      const queue = {
        version: 1,
        dt: 0.5,
        nodes: [
          { type: 'source', id: 'in', output: 'q', interval: { exp: 60 } },
          { type: 'track', id: 'q', path: { start: [0, 0.8, 0], segments: [{ straight: 30 }] }, speed: 1, exits: ['servers'] },
          { type: 'station', id: 'servers', position: [31, 0.8, 0], capacity: 3, processTime: { exp: 150 }, output: 'out' },
          { type: 'sink', id: 'out' },
        ],
        kpis: [{ name: 'Time in system', mean: 'out.timeInSystem' }],
      };
      const tool = async (name: string, args: unknown) => (await s.call('tools/call', { name, arguments: args, ...meta })).result;
      const check = await tool('check_scenario', { scenario: queue, duration: 8 * 3600 }); // long enough for its 83% load to settle
      expect(check.structuredContent.status).toBe('pass');
      expect(check.structuredContent.provenance.scenarioHash).toMatch(/^[0-9a-f]{8}$/);
      const why = await tool('explain_bottleneck', { scenario: { ...queue, nodes: queue.nodes.map((n) => (n.id === 'in' ? { ...n, interval: { exp: 40 } } : n)) }, duration: 7200, warmup: 600 });
      expect(why.structuredContent.bottlenecks[0].id).toBe('servers');
      const servers = { name: 'servers', path: 'nodes[id=servers].capacity', type: 'int', min: 1, max: 8 };
      const best = await tool('optimize', { scenario: queue, variables: [servers], objective: 'Time in system', costs: { servers: 40 }, duration: 4 * 3600, budget: 45, seed: 2 });
      expect(best.structuredContent.best.values.servers).toBe(4);
      const proof = await tool('prove_scenario', { scenario: queue, duration: 3600, seeds: [1, 2] });
      expect(proof.structuredContent.format).toBe('openflow3d.proof/1');
      expect(proof.structuredContent.scenario.digest).toMatch(/^[0-9a-f]{64}$/);
      expect(proof.structuredContent.determinism.status).toBe('pass');
      expect(proof.structuredContent.kpis[0].n).toBe(2);
      const listed = await tool('list_equipment', { class: 'station' });
      expect(listed.structuredContent.records.map((r: { id: string }) => r.id)).toContain('generic.station.manual-pack');
      expect(listed.structuredContent.records.every((r: { class: string }) => r.class === 'station')).toBe(true);
      const full = await tool('list_equipment', { ids: ['generic.station.manual-pack'] });
      expect(full.structuredContent.full[0].digest).toMatch(/^[0-9a-f]{64}$/);
      const line = new URL('../docs/cookbook/stations-along-line.json', import.meta.url).pathname;
      const applied = await tool('apply_equipment', { path: line, uses: { 'pack*': 'generic.station.manual-pack' } });
      expect(applied.structuredContent.equipment.map((e: { node: string }) => e.node)).toEqual(['pack1', 'pack2', 'pack3']);
      expect(applied.structuredContent.provenance.scenarioHash).toMatch(/^[0-9a-f]{8}$/);
      const proved = await tool('prove_scenario', { scenario: applied.structuredContent.scenario, duration: 900, seeds: [1, 2] });
      expect(proved.structuredContent.equipment.map((e: { node: string }) => e.node)).toEqual(['pack1', 'pack2', 'pack3']);
      const wrong = await tool('apply_equipment', { path: line, uses: { pack1: 'generic.conveyor.belt-transport' } });
      expect(wrong.isError).toBe(true);
      expect((await tool('list_equipment', { library: 'package.json' })).isError).toBe(true);
      const sized = await tool('size_line', { demandPerHour: 120, processTime: 20, hours: 0.5 });
      expect(sized.structuredContent.stations).toBeGreaterThanOrEqual(1);
      expect(sized.structuredContent.answer[0]).toMatch(/^You need/);
      const diff = await tool('diff_scenarios', { before: queue, after: { ...queue, dt: 0.25 } });
      expect(diff.structuredContent.diff).toEqual([{ path: 'dt', kind: 'changed', before: 0.5, after: 0.25 }]);
      const series = await tool('kpi_series', { scenario: queue, duration: 3600, every: 600 });
      expect(series.structuredContent.rows).toHaveLength(6);
      // Stateless agent: replaying the same actions gives the same next decision.
      const dc = new URL('../examples/scenarios/distribution-centre.json', import.meta.url).pathname;
      const a = await tool('agent_step', { path: dc, drive: ['forklifts'], actions: [0, 0], horizon: 1800 });
      const b = await tool('agent_step', { path: dc, drive: ['forklifts'], actions: [0, 0], horizon: 1800 });
      expect(a.structuredContent.decision.owner).toBe('forklifts');
      expect(b.structuredContent).toEqual(a.structuredContent);
      expect((await tool('list_policies', { kind: 'fleet' })).structuredContent.policies.map((p: { name: string }) => p.name)).toContain('fleet.nearestIdle');
    } finally {
      s.close();
    }
  }, 120_000);

  it.skipIf(!built)('runs long calls as tasks without blocking, cancels them, and serves the MCP Apps view', async () => {
    const s = server();
    try {
      const meta = { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': { extensions: { 'io.modelcontextprotocol/tasks': {} } } } };
      const d = (await s.call('server/discover', meta)).result;
      expect(Object.keys(d.capabilities.extensions)).toEqual(['io.modelcontextprotocol/tasks', 'io.modelcontextprotocol/ui']);
      const queue = {
        version: 1,
        dt: 0.5,
        nodes: [
          { type: 'source', id: 'in', output: 'q', interval: { exp: 60 } },
          { type: 'track', id: 'q', path: { start: [0, 0.8, 0], segments: [{ straight: 30 }] }, speed: 1, exits: ['servers'] },
          { type: 'station', id: 'servers', position: [31, 0.8, 0], capacity: 3, processTime: { exp: 150 }, output: 'out' },
          { type: 'sink', id: 'out' },
        ],
        kpis: [{ name: 'Time in system', mean: 'out.timeInSystem' }],
      };
      const variables = [{ name: 'servers', path: 'nodes[id=servers].capacity', type: 'int', min: 1, max: 8 }];
      const created = (await s.call('tools/call', { name: 'optimize', arguments: { scenario: queue, variables, objective: 'Time in system', costs: { servers: 40 }, duration: 24 * 3600, budget: 45, seed: 2 }, ...meta })).result;
      expect(created.resultType).toBe('task');
      expect(created.status).toBe('working');
      // Another call is answered while the task runs.
      const quick = (await s.call('tools/call', { name: 'list_policies', arguments: { kind: 'sorter' }, ...meta })).result;
      expect(quick.structuredContent.policies.length).toBeGreaterThan(0);
      let got;
      do {
        await new Promise((r) => setTimeout(r, 200));
        got = (await s.call('tasks/get', { taskId: created.taskId, ...meta })).result;
      } while (got.status === 'working');
      expect(got.status).toBe('completed');
      expect(got.result.structuredContent.best.values.servers).toBe(4);
      // Cancel a long one.
      const long = (await s.call('tools/call', { name: 'optimize', arguments: { scenario: queue, variables, duration: 160 * 3600, budget: 300 }, ...meta })).result;
      await s.call('tasks/cancel', { taskId: long.taskId, ...meta });
      expect((await s.call('tasks/get', { taskId: long.taskId, ...meta })).result.status).toBe('cancelled');
      expect((await s.call('tasks/get', { taskId: long.taskId })).error.code).toBe(-32021);
      expect((await s.call('tasks/get', { taskId: 'nope', ...meta })).error.code).toBe(-32602);
      // MCP Apps: the tool points at a ui:// resource holding the whole view.
      const tools = (await s.call('tools/list')).result.tools;
      const show = tools.find((t: { name: string }) => t.name === 'show_scenario');
      expect(show._meta.ui.resourceUri).toBe('ui://openflow3d/player.html');
      // The deprecated flat key too, for hosts built before the nested one.
      expect(show._meta['ui/resourceUri']).toBe('ui://openflow3d/player.html');
      // The listing carries the resource's UI metadata as well as resources/read.
      const listed = (await s.call('resources/list')).result.resources;
      expect(listed).toEqual([expect.objectContaining({ uri: 'ui://openflow3d/player.html', mimeType: 'text/html;profile=mcp-app', _meta: { ui: { prefersBorder: true } } })]);
      const res = (await s.call('resources/read', { uri: show._meta.ui.resourceUri })).result.contents[0];
      expect(res.mimeType).toBe('text/html;profile=mcp-app');
      expect(res.text).toContain('ui/initialize');
      expect(res.text).not.toMatch(/<script[^>]+src=/);
      expect(res._meta).toEqual({ ui: { prefersBorder: true } });
      // The view asks the host to start with the params the MCP Apps spec requires (appInfo, not clientInfo).
      expect(res.text).toContain('appInfo');
      const call = (await s.call('tools/call', { name: 'show_scenario', arguments: { scenario: queue, seed: 7 } })).result;
      const shown = call.structuredContent;
      expect(shown.scene.scenario.seed).toBe(7);
      // The text is for the assistant (a summary, a link, whether the user sees the view); the scene is for the view only.
      expect(call.content[0].text).toContain(shown.link);
      expect(call.content[0].text).not.toContain('"nodes"');
    } finally {
      s.close();
    }
  }, 120_000);
});
