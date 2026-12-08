import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
// Node modules through variables: the project has no Node type declarations.
const mod = (m: string) => import(m) as Promise<any>;
const { spawn } = await mod('node:child_process');
const { mkdirSync, mkdtempSync, writeFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const { createInterface } = await mod('node:readline');
const node = (globalThis as any).process.execPath as string;
const cwd = (globalThis as any).process.cwd() as string;

const built = distFresh(); // the built library, up to date (see helpers/dist.ts)

/** The server over stdio; `raw` writes a line as is, `call` a request; `lines` holds every reply. */
function server(dir = cwd, env: Record<string, string> = {}) {
  const p = spawn(node, [new URL('../bin/openflow3d-mcp.mjs', import.meta.url).pathname], { stdio: ['pipe', 'pipe', 'pipe'], cwd: dir, env: { ...(globalThis as any).process.env, ...env } });
  let stderr = '';
  p.stderr.on('data', (d: unknown) => (stderr += String(d)));
  const lines: any[] = [];
  const waiting = new Map<unknown, (m: unknown) => void>();
  createInterface({ input: p.stdout }).on('line', (l: string) => {
    const m = JSON.parse(l);
    lines.push(m);
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  });
  let next = 1;
  const raw = (line: string) => p.stdin.write(`${line}\n`);
  const call = (method: string, params: unknown = {}) =>
    new Promise<any>((resolve) => {
      const id = next++;
      waiting.set(id, resolve);
      raw(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  const tool = async (name: string, args: unknown, meta?: object) => (await call('tools/call', { name, arguments: args, ...(meta ? { _meta: meta } : {}) })).result;
  return { raw, call, tool, lines, stderr: () => stderr, close: () => p.kill() };
}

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
const TASKS = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': { extensions: { 'io.modelcontextprotocol/tasks': {} } } };

describe('MCP server: malformed messages', () => {
  it.skipIf(!built)('survives null params and invalid requests, answering each with the right error', async () => {
    const s = server();
    try {
      // These used to crash the process (TypeError on params null).
      s.raw(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: null }));
      const ping = await s.call('ping', null);
      expect(ping.result).toBeDefined();
      expect((await s.call('tools/call', null)).error.code).toBe(-32602);
      expect((await s.call('tools/list', null)).result.tools.length).toBeGreaterThan(0);
      // id present but jsonrpc or method invalid: -32600 with the id.
      s.raw(JSON.stringify({ jsonrpc: '1.0', id: 'a', method: 'ping' }));
      s.raw(JSON.stringify({ id: 'b', method: 'ping' }));
      s.raw(JSON.stringify({ jsonrpc: '2.0', id: 'c' }));
      s.raw(JSON.stringify({ jsonrpc: '2.0', id: 'd', method: 42 }));
      s.raw('[1, 2]');
      s.raw('{not json');
      s.raw(JSON.stringify({ jsonrpc: '2.0', id: 'e', method: 'tools/call', params: 'x' }));
      s.raw(JSON.stringify({ jsonrpc: '2.0', id: 'f', method: 'tools/call', params: { name: 'validate_scenario', arguments: [1] } }));
      s.raw(JSON.stringify({ jsonrpc: '2.0', id: 'g', method: 'tools/call', params: { name: 'constructor' } }));
      // An invalid notification gets no reply.
      s.raw(JSON.stringify({ jsonrpc: '1.0', method: 'ping' }));
      expect((await s.call('ping')).result).toBeDefined();
      const byId = (id: unknown) => s.lines.filter((m) => m.id === id).map((m) => m.error?.code);
      expect(byId('a')).toEqual([-32600]);
      expect(byId('b')).toEqual([-32600]);
      expect(byId('c')).toEqual([-32600]);
      expect(byId('d')).toEqual([-32600]);
      expect(byId(null)).toEqual([-32600, -32700]);
      expect(byId('e')).toEqual([-32602]);
      expect(byId('f')).toEqual([-32602]);
      expect(byId('g')).toEqual([-32602]);
      expect(s.stderr()).toBe('');
      // Still serving.
      expect((await s.tool('list_policies', { kind: 'fleet' })).isError).toBeUndefined();
    } finally {
      s.close();
    }
  }, 60_000);
});

describe('MCP server: tool arguments', () => {
  it.skipIf(!built)('checks arguments against each schema and ranges, naming the argument', async () => {
    const s = server();
    try {
      const err = async (name: string, args: unknown, pattern: RegExp) => {
        const r = await s.tool(name, args);
        expect(r.isError, `${name} ${JSON.stringify(args)}`).toBe(true);
        expect(r.content[0].text).toMatch(pattern);
      };
      await err('run_scenario', { scenario: queue, duration: -5 }, /duration: must be greater than 0/);
      await err('run_scenario', { scenario: queue, duration: 0 }, /duration: must be greater than 0/);
      await err('run_scenario', { scenario: queue, duration: 600, warmup: 600 }, /warmup: must be less than duration/);
      await err('run_scenario', { scenario: queue, warmup: -1 }, /warmup: must be 0 or more/);
      await err('run_scenario', { scenario: { ...queue, duration: 300 }, warmup: 400 }, /warmup \(400 s\) must be .* less than the duration \(300 s\)/);
      await err('run_scenario', { scenario: queue, duration: '600' }, /duration: expected a number, got string/);
      await err('run_scenario', { scenario: queue, seed: 1.5 }, /seed: expected an integer/);
      await err('run_scenario', { scenario: queue, durration: 60 }, /durration: unknown argument/);
      await err('validate_scenario', { scenario: 'abc' }, /scenario: expected an object, got string/);
      await err('validate_scenario', {}, /Give `scenario`/);
      await err('list_policies', { kind: 'robots' }, /kind: must be one of "fleet"/);
      await err('capacity_sweep', { scenario: queue }, /rates: required/);
      await err('capacity_sweep', { scenario: queue, rates: [] }, /rates: must not be empty/);
      await err('capacity_sweep', { scenario: queue, rates: [100, 'x'] }, /rates\[1\]: expected a number/);
      await err('compare_scenarios', { variants: [{ scenario: queue }] }, /variants: needs at least 2 items/);
      await err('compare_scenarios', { variants: [{ scenario: queue }, { name: 'b' }] }, /variants\[1\]: give `scenario` or `path`/);
      await err('kpi_series', { scenario: queue, every: 0 }, /every: must be greater than 0/);
      await err('agent_step', { scenario: queue, drive: [] }, /drive: must not be empty/);
      await err('optimize', { scenario: queue, variables: [], budget: 10 }, /variables: must not be empty/);
      // agent_step: an action index outside the decision's choices.
      const dc = 'examples/scenarios/distribution-centre.json';
      const ok = await s.tool('agent_step', { path: dc, drive: ['forklifts'], actions: [], horizon: 1800 });
      const n = ok.structuredContent.decision.choices;
      await err('agent_step', { path: dc, drive: ['forklifts'], actions: [n], horizon: 1800 }, new RegExp(`actions\\[0\\]: ${n} is out of range`));
      await err('agent_step', { path: dc, drive: ['forklifts'], actions: [-1], horizon: 1800 }, /actions\[0\]: must be 0 or more/);
    } finally {
      s.close();
    }
  }, 120_000);

  it.skipIf(!built)('reads only .json files under its working directory, without quoting them', async () => {
    const root = mkdtempSync(join(tmpdir(), 'of3d-mcp-'));
    const work = join(root, 'work');
    mkdirSync(work);
    writeFileSync(join(root, 'outside.json'), JSON.stringify(queue));
    writeFileSync(join(work, 'broken.json'), '{"password": "hunter2"');
    writeFileSync(join(work, 'queue.json'), JSON.stringify(queue));
    writeFileSync(join(work, 'queue.txt'), JSON.stringify(queue));
    const s = server(work);
    try {
      const text = async (args: unknown) => {
        const r = await s.tool('validate_scenario', args);
        expect(r.isError, JSON.stringify(args)).toBe(true);
        return r.content[0].text as string;
      };
      expect(await text({ path: '../outside.json' })).toMatch(/no such \.json file under the server's working directory/);
      expect(await text({ path: join(root, 'outside.json') })).toMatch(/no such \.json file under the server's working directory/);
      expect(await text({ path: '/etc/passwd' })).toMatch(/only \.json files/);
      expect(await text({ path: join(root, 'not-there.json') })).toMatch(/no such \.json file under the server's working directory/);
      expect(await text({ path: 'queue.txt' })).toMatch(/only \.json files/);
      expect(await text({ path: 'missing.json' })).toMatch(/no such \.json file/);
      const broken = await text({ path: 'broken.json' });
      expect(broken).toMatch(/not valid JSON/);
      expect(broken).not.toMatch(/hunter2|password/);
      expect((await s.tool('validate_scenario', { path: 'queue.json' })).structuredContent.valid).toBe(true);
      expect((await s.tool('validate_scenario', { path: join(work, 'queue.json') })).structuredContent.valid).toBe(true);
      const d = await s.tool('diff_scenarios', { before: { path: 'broken.json' }, after: queue });
      expect(d.isError).toBe(true);
      expect(d.content[0].text).not.toMatch(/hunter2/);
    } finally {
      s.close();
    }
  }, 60_000);

  it.skipIf(!built)('compares scenarios and sweeps parameters', async () => {
    const s = server();
    try {
      const four = { ...queue, nodes: queue.nodes.map((n) => (n.id === 'servers' ? { ...n, capacity: 4 } : n)) };
      const cmp = (await s.tool('compare_scenarios', { variants: [{ name: 'three', scenario: queue }, { name: 'four', scenario: four }], seed: 3, duration: 4 * 3600 })).structuredContent;
      expect(cmp.kpis).toEqual(['Time in system']);
      expect(cmp.runs.map((r: { name: string }) => r.name)).toEqual(['three', 'four']);
      expect(cmp.runs[1].values[0]).toBeLessThan(cmp.runs[0].values[0]);
      expect(cmp.table).toContain('four');
      const variables = [{ name: 'servers', path: 'nodes[id=servers].capacity', type: 'int', min: 1, max: 8 }];
      const sw = (await s.tool('sweep_parameters', { scenario: queue, variables, candidates: [[3], { servers: 5 }], seeds: [1, 2], duration: 4 * 3600 })).structuredContent;
      expect(sw.seeds).toEqual([1, 2]);
      expect(sw.results).toHaveLength(2);
      expect(sw.results[0].perSeed).toHaveLength(2);
      expect(sw.results[1].objective.mean).toBeLessThan(sw.results[0].objective.mean);
      expect(sw.results[1].kpis['Time in system'].n).toBe(2);
      // Same inputs, same numbers.
      const again = (await s.tool('sweep_parameters', { scenario: queue, variables, candidates: [[3], { servers: 5 }], seeds: [1, 2], duration: 4 * 3600 })).structuredContent;
      expect(again.results).toEqual(sw.results);
    } finally {
      s.close();
    }
  }, 120_000);
});

describe('MCP server: tasks', () => {
  it.skipIf(!built)('refuses bad arguments for a task at once, instead of a task that fails when a worker gets to it', async () => {
    const s = server();
    try {
      const variables = [{ name: 'servers', path: 'nodes[id=servers].capacity', type: 'int', min: 1, max: 8 }];
      const r = await s.tool('optimize', { scenario: queue, variables, duration: 500 * 3600, budget: 300 }, TASKS);
      expect(r.taskId).toBeUndefined();
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toMatch(/duration: 1800000 s is over this server's limit of 604800/);
    } finally {
      s.close();
    }
  }, 60_000);

  it.skipIf(!built)('answers cheap tools at once while every worker is busy', async () => {
    // The long tasks run 500 h per evaluation, over the default 7-day limit (raised here to the 30-day ceiling): without raising it they
    // failed validation at once (so no worker was busy) and only timing hid it.
    const s = server(cwd, { OPENFLOW3D_MCP_MAX_DURATION: String(30 * 86400) });
    try {
      const variables = [{ name: 'servers', path: 'nodes[id=servers].capacity', type: 'int', min: 1, max: 8 }];
      const long = [];
      for (let i = 0; i < 6; i++) long.push((await s.tool('optimize', { scenario: queue, variables, duration: 160 * 3600, budget: 300, seed: i + 1 }, TASKS)).taskId);
      const t0 = performance.now();
      const [v, p, d, sh, sc] = await Promise.all([
        s.tool('validate_scenario', { scenario: queue }, TASKS),
        s.tool('list_policies', {}, TASKS),
        s.tool('diff_scenarios', { before: queue, after: { ...queue, dt: 1 } }, TASKS),
        s.tool('show_scenario', { scenario: queue }, TASKS),
        s.tool('scenario_schema', {}, TASKS),
      ]);
      const ms = performance.now() - t0;
      expect(v.structuredContent.valid).toBe(true);
      expect(p.structuredContent.length).toBeGreaterThan(0);
      expect(d.structuredContent.changes).toBe(1);
      expect(sh.structuredContent.scene).toBeDefined();
      expect(sc.structuredContent).toBeDefined();
      expect(ms).toBeLessThan(3000);
      for (const id of long) expect((await s.call('tasks/get', { taskId: id, _meta: TASKS })).result.status).toBe('working');
      for (const id of long) expect((await s.call('tasks/cancel', { taskId: id, _meta: TASKS })).result.status).toBe('cancelled');
    } finally {
      s.close();
    }
  }, 120_000);

  it.skipIf(!built)('marks a task whose tool reported an error as failed, and refuses to cancel a finished task', async () => {
    const s = server();
    try {
      const created = await s.tool('check_scenario', { scenario: { ...queue, nodes: [] } }, TASKS);
      expect(created.resultType).toBe('task');
      let got;
      do {
        await new Promise((r) => setTimeout(r, 100));
        got = (await s.call('tasks/get', { taskId: created.taskId, _meta: TASKS })).result;
      } while (got.status === 'working');
      expect(got.status).toBe('failed');
      expect(got.result.isError).toBe(true);
      expect(got.statusMessage).toMatch(/problems/);
      const again = await s.call('tasks/cancel', { taskId: created.taskId, _meta: TASKS });
      expect(again.error.code).toBe(-32602);
      expect(again.error.message).toMatch(/already failed/);
    } finally {
      s.close();
    }
  }, 60_000);
});
