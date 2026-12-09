// The MCP server's resource budgets (wall clock, request size and depth, task
// cap) and round-3 tool fixes (KPI wiring in check_scenario, a misspelt
// capacity_sweep counter, provenance on every result).
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
const mod = (m: string) => import(m) as Promise<any>;
const { spawn } = await mod('node:child_process');
const { createInterface } = await mod('node:readline');
const proc = (globalThis as any).process;

const built = distFresh();

function server(env: Record<string, string> = {}) {
  const p = spawn(proc.execPath, [new URL('../bin/openflow3d-mcp.mjs', import.meta.url).pathname], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...proc.env, ...env } });
  let stderr = '';
  p.stderr.on('data', (d: unknown) => (stderr += String(d)));
  const lines: any[] = [];
  const waiting = new Map<unknown, (m: unknown) => void>();
  createInterface({ input: p.stdout, crlfDelay: Infinity }).on('line', (l: string) => {
    const m = JSON.parse(l);
    lines.push(m);
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  });
  let next = 1;
  const raw = (line: string) => p.stdin.write(`${line}\n`);
  const wait = (id: unknown) => new Promise<any>((resolve) => waiting.set(id, resolve));
  const call = (method: string, params: unknown = {}) => {
    const id = next++;
    const r = wait(id);
    raw(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    return r;
  };
  const tool = async (name: string, args: unknown, meta?: object) => (await call('tools/call', { name, arguments: args, ...(meta ? { _meta: meta } : {}) })).result;
  return { raw, wait, call, tool, lines, stderr: () => stderr, close: () => p.kill() };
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
const variables = [{ name: 'servers', path: 'nodes[id=servers].capacity', type: 'int', min: 1, max: 8 }];

describe('MCP budgets', () => {
  it.skipIf(!built)('a message nested 100 000 deep gets -32600 with its id, and the server carries on', async () => {
    const s = server();
    try {
      const deep = `${'['.repeat(100_000)}${']'.repeat(100_000)}`;
      const a = s.wait('deep');
      s.raw(`{"jsonrpc":"2.0","id":"deep","method":"tools/call","params":{"name":"validate_scenario","arguments":{"scenario":{"x":${deep}}}}}`);
      const r = await a;
      expect(r.error.code).toBe(-32600);
      expect(r.error.message).toMatch(/nested more than 64 levels/);
      // A notification nested too deep is dropped silently.
      s.raw(`{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"x":${deep}}}`);
      expect((await s.call('ping')).result).toBeDefined();
      expect(s.stderr()).toBe('');
    } finally {
      s.close();
    }
  }, 60_000);

  it.skipIf(!built)('a bad limit stops the server at start with one line naming the variable, not a stack trace', async () => {
    const { spawnSync } = await mod('node:child_process');
    const bin = new URL('../bin/openflow3d-mcp.mjs', import.meta.url).pathname;
    for (const [k, v, msg] of [
      ['OPENFLOW3D_MCP_MAX_PAGES', '2.5', /^openflow3d-mcp: OPENFLOW3D_MCP_MAX_PAGES is a count and must be a whole number, not "2\.5"\n$/],
      ['OPENFLOW3D_MCP_MAX_SEEDS', 'abc', /^openflow3d-mcp: OPENFLOW3D_MCP_MAX_SEEDS must be a positive number, not "abc"\n$/],
    ] as const) {
      const r = spawnSync(proc.execPath, [bin], { input: '', encoding: 'utf8', env: { ...proc.env, [k]: v } });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(msg);
    }
  }, 60_000);

  it.skipIf(!built)('a request over the size limit gets -32600 naming the limit', async () => {
    const s = server({ OPENFLOW3D_MCP_MAX_REQUEST_MB: '1' });
    try {
      s.raw(JSON.stringify({ jsonrpc: '2.0', id: 'big', method: 'tools/call', params: { name: 'validate_scenario', arguments: { scenario: { name: 'x'.repeat(2 * 1024 * 1024) } } } }));
      expect((await s.call('ping')).result).toBeDefined();
      const big = s.lines.find((m) => m.error?.code === -32600);
      expect(big.error.message).toMatch(/over this server's limit of 1 MB \(set OPENFLOW3D_MCP_MAX_REQUEST_MB/);
    } finally {
      s.close();
    }
  }, 60_000);

  it.skipIf(!built)('a run over the wall-clock limit is stopped with a clear error; the server and its workers carry on', async () => {
    // 5 s: room for the ping below to be answered first even on a loaded machine.
    const s = server({ OPENFLOW3D_MCP_MAX_SECONDS: '5' });
    try {
      // A finest time step for a week: hundreds of millions of steps, far over 5 s.
      const slow = { ...queue, dt: 0.0001 };
      const t0 = Date.now();
      const pending = s.tool('run_scenario', { scenario: slow, duration: 7 * 86400 });
      // The protocol answers while it runs: the ping's answer comes before the run is stopped.
      // An order, not a time (a 1 s limit on the ping could fail under load); were the run
      // holding the server, the ping would be answered only after it.
      let stopped = false;
      void pending.then(() => (stopped = true));
      expect((await s.call('ping')).result).toBeDefined();
      expect(stopped).toBe(false);
      const r = await pending;
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toMatch(/run_scenario was stopped: it ran over this server's limit of 5 s of wall-clock time per call \(set OPENFLOW3D_MCP_MAX_SECONDS/);
      expect(Date.now() - t0).toBeLessThan(60_000);
      // The same as a task: the task fails with that message.
      const created = await s.tool('run_scenario', { scenario: slow, duration: 7 * 86400 }, TASKS);
      let got;
      do {
        await new Promise((res) => setTimeout(res, 200));
        got = (await s.call('tasks/get', { taskId: created.taskId, _meta: TASKS })).result;
      } while (got.status === 'working');
      expect(got.status).toBe('failed');
      expect(got.statusMessage).toMatch(/wall-clock/);
      // Workers were replaced: an ordinary run still works.
      expect((await s.tool('run_scenario', { scenario: queue, duration: 600 })).isError).toBeUndefined();
    } finally {
      s.close();
    }
  }, 180_000);

  it.skipIf(!built)('a huge show_scenario does not block ping', async () => {
    const s = server();
    try {
      const nodes: unknown[] = [...queue.nodes];
      for (let i = 0; i < 200_000; i++) nodes.push({ type: 'sink', id: `s${i}` });
      const big = { ...queue, nodes };
      // Send the huge call and a ping back to back. Answered on the main thread, the
      // ping would wait for the whole scenario to be read; on a worker it overtakes it.
      // Reply order proves it, with no wall-clock threshold to trip on a loaded machine.
      const shown = s.tool('show_scenario', { scenario: big });
      const ping = await s.call('ping');
      const r = await shown;
      const at = (pred: (m: any) => boolean) => s.lines.findIndex(pred);
      const pingAt = at((m) => m.id === ping.id);
      const showAt = at((m) => !!m.result?.structuredContent?.scene);
      expect(ping.result).toBeDefined();
      expect(pingAt).toBeGreaterThanOrEqual(0);
      expect(showAt).toBeGreaterThan(pingAt);
      expect(r.isError).toBeUndefined();
      expect(r.structuredContent.summary).toMatch(/200001 sinks/);
    } finally {
      s.close();
    }
  }, 90_000);

  it.skipIf(!built)('caps tasks working at once, lists them, and frees a slot on cancel', async () => {
    const s = server({ OPENFLOW3D_MCP_MAX_TASKS: '2' });
    try {
      const args = (seed: number) => ({ scenario: queue, variables, duration: 160 * 3600, budget: 300, seed });
      const a = await s.tool('optimize', args(1), TASKS);
      const b = await s.tool('optimize', args(2), TASKS);
      expect([a.status, b.status]).toEqual(['working', 'working']);
      const c = await s.tool('optimize', args(3), TASKS);
      expect(c.taskId).toBeUndefined();
      expect(c.isError).toBe(true);
      expect(c.content[0].text).toMatch(/already has 2 tasks working, its limit \(set OPENFLOW3D_MCP_MAX_TASKS/);
      const list = (await s.call('tasks/list', { _meta: TASKS })).result;
      expect(list.tasks.map((t: { taskId: string }) => t.taskId).sort()).toEqual([a.taskId, b.taskId].sort());
      expect((await s.call('tasks/list', {})).error.code).toBe(-32021);
      expect((await s.call('tasks/cancel', { taskId: a.taskId, _meta: TASKS })).result.status).toBe('cancelled');
      const d = await s.tool('optimize', args(4), TASKS);
      expect(d.status).toBe('working');
      for (const t of [b, d]) await s.call('tasks/cancel', { taskId: t.taskId, _meta: TASKS });
    } finally {
      s.close();
    }
  }, 60_000);
});

describe('MCP tools: round-3 fixes', () => {
  it.skipIf(!built)('check_scenario warns on a KPI that reads a counter nothing records, as the CLI does', async () => {
    const s = server();
    try {
      const typo = { ...queue, kpis: [{ name: 'Throughput', rate: 'typo.consumed' }] };
      const r = (await s.tool('check_scenario', { scenario: typo, duration: 3600 })).structuredContent;
      expect(r.status).toBe('warn');
      const k = r.checks.find((c: { name: string }) => c.name === 'KPI names');
      expect(k.status).toBe('warn');
      expect(k.detail).toMatch(/kpis\[0\]\.rate: KPI "Throughput" reads "typo\.consumed", but there is no node "typo"/);
      const ok = (await s.tool('check_scenario', { scenario: queue, duration: 3600 })).structuredContent;
      expect(ok.checks.find((c: { name: string }) => c.name === 'KPI names').status).toBe('pass');
    } finally {
      s.close();
    }
  }, 60_000);

  it.skipIf(!built)('capacity_sweep with a misspelt counter is an error with a suggestion, not capacity 0', async () => {
    const s = server();
    try {
      const path = 'examples/scenarios/goods-to-person.json';
      const r = await s.tool('capacity_sweep', { path, rates: [300, 600], seeds: [1], duration: 600, counter: 'orders.complete' });
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toMatch(/counter: counter "orders\.complete", which nothing records \(did you mean "orders\.completed"\?\); the sweep would read 0 at every rate/);
      const typo = await s.tool('capacity_sweep', { path, rates: [300], seeds: [1], duration: 600, counter: 'orders.complted' });
      expect(typo.content[0].text).toMatch(/did you mean "orders\.completed"\?/);
      const ok = await s.tool('capacity_sweep', { path, rates: [300], seeds: [1], duration: 600 });
      expect(ok.isError).toBeUndefined();
      expect(ok.structuredContent.capacity).toBeGreaterThan(0);
      expect(ok.structuredContent.warning).toBeUndefined();
      // Orders created follow demand whether or not the system keeps up: the sweep says so.
      const created = await s.tool('capacity_sweep', { path, rates: [300], seeds: [1], duration: 600, counter: 'orders.created' });
      expect(created.isError).toBeUndefined();
      expect(created.structuredContent.warning).toMatch(/"orders\.created" counts what the demand creates, not what is finished.*"orders\.completed"/);
    } finally {
      s.close();
    }
  }, 60_000);

  it.skipIf(!built)('every result carries provenance; list_policies is an object', async () => {
    const s = server();
    try {
      const four = { ...queue, nodes: queue.nodes.map((n) => (n.id === 'servers' ? { ...n, capacity: 4 } : n)) };
      const lp = (await s.tool('list_policies', { kind: 'fleet' })).structuredContent;
      expect(Array.isArray(lp)).toBe(false);
      expect(lp.kind).toBe('fleet');
      expect(lp.policies.length).toBeGreaterThan(0);
      expect(lp.provenance.engine).toMatch(/^\d+\.\d+\.\d+/);
      const cmp = (await s.tool('compare_scenarios', { variants: [{ name: 'three', scenario: queue }, { name: 'four', scenario: four }], duration: 600 })).structuredContent;
      expect(Object.keys(cmp.provenance.scenarioHashes)).toEqual(['three', 'four']);
      expect(cmp.provenance.scenarioHashes.three).toMatch(/^[0-9a-f]{8}$/);
      expect(cmp.provenance.scenarioHashes.three).not.toBe(cmp.provenance.scenarioHashes.four);
      const diff = (await s.tool('diff_scenarios', { before: queue, after: four })).structuredContent;
      expect(diff.provenance.scenarioHashes.before).toBe(cmp.provenance.scenarioHashes.three);
      expect(diff.provenance.scenarioHashes.after).toBe(cmp.provenance.scenarioHashes.four);
      const run = (await s.tool('run_scenario', { scenario: queue, duration: 600 })).structuredContent;
      expect(run.provenance.scenarioHash).toBe(cmp.provenance.scenarioHashes.three);
      expect(run.provenance.tool).toBe('run_scenario');
    } finally {
      s.close();
    }
  }, 60_000);
});
