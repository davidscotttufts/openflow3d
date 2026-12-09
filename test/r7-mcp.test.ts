// Round-7 fixes from the sixth independent grading of the MCP server, data and
// live modules: explain_bottleneck no longer says "set by demand" on a run that
// falls behind, fitDistribution only offers dists a scenario accepts, kpi_series
// always ends at the end of the run, stricter tool arguments (path and scenario
// together, a fractional int candidate, a repeated rate), an accurate
// list_scenarios `truncated`, OCEL qualifiers and a load kind named
// "equipment", unknown options refused (startFromState, connections,
// LiveFleet), and tests for mutants that survived the grader's mutation runs
// (finished-task cap, two-sided KS, XES escaping, OCEL qualifiers, MQTT PUBACK,
// calibration holdout seeds, CRLF at the request-size limit).
import { describe, expect, it } from 'vitest';
import { LiveFleet, Simulation, checkDist, connectMqtt, connectWebSocket, validateScenario } from '../src/core/index.js';
import { calibrate, fitDistribution, labelFaults, readEventLog, startFromState, toOcel, toXes, type LogEvent } from '../src/data/index.js';
import { evaluateBatch } from '../src/ai/index.js';
import { distFresh } from './helpers/dist.js';
import { inChild } from './helpers/child.js';

const mod = (m: string) => import(m) as Promise<any>;
const { spawn } = await mod('node:child_process');
const { createInterface } = await mod('node:readline');
const { mkdtempSync, writeFileSync, mkdirSync, rmSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const { PassThrough } = await mod('node:stream');
const proc = (globalThis as any).process;
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');

const built = distFresh();
const mcp = () => import('../bin/mcp-tools.mjs' as string) as Promise<any>;

const queue = {
  version: 1,
  dt: 0.5,
  nodes: [
    { type: 'source', id: 'in', output: 'servers', interval: { exp: 60 } },
    { type: 'station', id: 'servers', position: [0, 0.8, 0], capacity: 3, processTime: { exp: 100 }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Served / h', rate: 'out.consumed' }],
};
const servers = { name: 'servers', path: 'nodes[id=servers].capacity', type: 'int', min: 1, max: 8 };

function server(cwd: string, env: Record<string, string> = {}) {
  const p = spawn(proc.execPath, [`${root}/bin/openflow3d-mcp.mjs`], { cwd, stdio: ['pipe', 'pipe', 'inherit'], env: { ...proc.env, ...env } });
  const waiting = new Map<unknown, (m: unknown) => void>();
  createInterface({ input: p.stdout, crlfDelay: Infinity }).on('line', (l: string) => {
    const m = JSON.parse(l);
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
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
const TASKS = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': { extensions: { 'io.modelcontextprotocol/tasks': {} } } };

describe('explain_bottleneck agrees with check_scenario', () => {
  it.skipIf(!built)('never says "set by demand" on a run that falls far behind; still says it on one that keeps up', async () => {
    const r = await inChild<any>(new URL('./helpers/jobs/mcp-r7.ts', import.meta.url), 'explainOverloaded');
    // The grader's case: 1237 orders created, 120 completed, and check_scenario warns.
    expect(r.over.completed).toBeLessThan(r.over.created / 4);
    expect(r.over.check).toBe('warn');
    expect(r.over.keepingUp).toBe(false);
    expect(r.over.explanation).not.toMatch(/set by demand/);
    expect(r.over.explanation).toMatch(/not keeping up/);
    expect(r.over.explanation).toMatch(/orders are still open at the end against \d+ completed/);
    expect(r.over.explanation).toMatch(/release rule or WIP cap/);
    // As it is, the aisle keeps up and nothing is saturated: demand sets throughput.
    expect(r.calm.check).toBe('pass');
    expect(r.calm.keepingUp).toBe(true);
    expect(r.calm.explanation).toMatch(/keeps up with demand, so throughput is set by demand/);
  }, 180_000);
});

describe('kpi_series rows', () => {
  it.skipIf(!built)('an every longer than the run is an error; the end of the run is always the last row', async () => {
    const { handlers } = await mcp();
    await expect(handlers.kpi_series({ scenario: queue, duration: 3600, every: 5000 })).rejects.toThrow(/every: 5000 s is longer than the run \(3600 s\), so there would be no row; give at most 3600 s/);
    const r = await handlers.kpi_series({ scenario: queue, duration: 3600, every: 1000 });
    expect(r.rows.map((x: { t: number }) => x.t)).toEqual([1000, 2000, 3000, 3600]);
    expect(Object.keys(r.rows[3])).toEqual(r.columns);
    const one = await handlers.kpi_series({ scenario: queue, duration: 3600, every: 3600 });
    expect(one.rows.map((x: { t: number }) => x.t)).toEqual([3600]);
    // When every divides the run, no extra row.
    const even = await handlers.kpi_series({ scenario: queue, duration: 3600, every: 900 });
    expect(even.rows.map((x: { t: number }) => x.t)).toEqual([900, 1800, 2700, 3600]);
  }, 60_000);
});

describe('tool arguments', () => {
  it.skipIf(!built)('path and scenario together are an error, not scenario used silently', async () => {
    const { checkArguments } = await mcp();
    for (const tool of ['run_scenario', 'check_scenario', 'explain_bottleneck', 'kpi_series', 'validate_scenario', 'show_scenario'])
      expect(() => checkArguments(tool, { scenario: queue, path: 'examples/scenarios/goods-to-person.json' })).toThrow(/Give `scenario` or `path`, not both/);
    expect(() => checkArguments('run_scenario', { scenario: queue })).not.toThrow();
  });

  it.skipIf(!built)('an int candidate of 1.5 is refused, not rounded (list and by-name candidates)', async () => {
    const { checkArguments } = await mcp();
    expect(() => checkArguments('sweep_parameters', { scenario: queue, variables: [servers], candidates: [[2], [1.5]] })).toThrow(/candidates\[1\]\[0\]: 1\.5 is not a whole number, and "servers" is an int variable/);
    expect(() => checkArguments('sweep_parameters', { scenario: queue, variables: [servers], candidates: [{ servers: 2.5 }] })).toThrow(/candidates\[0\]\.servers: 2\.5 is not a whole number/);
    expect(() => checkArguments('sweep_parameters', { scenario: queue, variables: [servers], candidates: [[2], { servers: 3 }] })).not.toThrow();
    // A float variable takes fractions.
    expect(() => checkArguments('sweep_parameters', { scenario: queue, variables: [{ ...servers, type: 'float' }], candidates: [[1.5]] })).not.toThrow();
  });

  it.skipIf(!built)('a repeated capacity_sweep rate names rates, not the library option load', async () => {
    const { checkArguments } = await mcp();
    expect(() => checkArguments('capacity_sweep', { scenario: queue, rates: [100, 200, 100] })).toThrow(/rates\[2\]: rate 100 is listed twice/);
  });
});

describe('list_scenarios', () => {
  it.skipIf(!built)('truncated is false at exactly the cap with only other files after it, true one past it; skipped counts invalid ones', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'of3d-list-'));
    try {
      for (let i = 0; i < 200; i++) writeFileSync(join(dir, `s${String(i).padStart(3, '0')}.json`), JSON.stringify(queue));
      writeFileSync(join(dir, 'z.json'), '{"not":"a scenario"}');
      writeFileSync(join(dir, 'bad.json'), JSON.stringify({ ...queue, nodes: [{ type: 'sink' }] }));
      let s = server(dir);
      try {
        const r = (await s.call('tools/call', { name: 'list_scenarios', arguments: {} })).result.structuredContent;
        expect(r.scenarios).toHaveLength(200);
        expect(r.truncated).toBe(false);
        expect(r.skipped).toBe(1);
      } finally {
        s.close();
      }
      mkdirSync(join(dir, 'zz'));
      writeFileSync(join(dir, 'zz', 'one-more.json'), JSON.stringify(queue));
      s = server(dir);
      try {
        const r = (await s.call('tools/call', { name: 'list_scenarios', arguments: {} })).result.structuredContent;
        expect(r.scenarios).toHaveLength(200);
        expect(r.scenarios).not.toContain('zz/one-more.json');
        expect(r.truncated).toBe(true);
      } finally {
        s.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('tasks', () => {
  it.skipIf(!built)('keeps at most the newest 256 finished tasks: the oldest go first', async () => {
    const s = server(root);
    try {
      await s.call('initialize', { protocolVersion: '2026-07-28', capabilities: { extensions: { 'io.modelcontextprotocol/tasks': {} } }, clientInfo: { name: 't', version: '0' } });
      const ids: string[] = [];
      // Batches under the 32 working at once, each left to finish before the next.
      for (let b = 0; b < 9; b++) {
        const batch = await Promise.all(Array.from({ length: 30 }, () => s.call('tools/call', { name: 'run_scenario', arguments: { scenario: queue, duration: 60 }, _meta: TASKS })));
        for (const r of batch) {
          expect(r.result.status).toBe('working');
          ids.push(r.result.taskId);
        }
        for (let i = 0; i < 400; i++) {
          const list = (await s.call('tasks/list', { _meta: TASKS })).result.tasks;
          if (!list.some((t: { status: string }) => t.status === 'working')) break;
          await new Promise((r) => setTimeout(r, 25));
        }
      }
      expect(ids).toHaveLength(270);
      const list = (await s.call('tasks/list', { _meta: TASKS })).result.tasks.map((t: { taskId: string }) => t.taskId);
      expect(list).toHaveLength(256);
      expect(list).toEqual(ids.slice(-256));
      const gone = await s.call('tasks/get', { taskId: ids[0], _meta: TASKS });
      expect(gone.error.message).toMatch(/Unknown or expired task/);
      const kept = await s.call('tasks/get', { taskId: ids.at(-1), _meta: TASKS });
      expect(kept.result.status).toBe('completed');
    } finally {
      s.close();
    }
  }, 120_000);
});

describe('fitDistribution only offers dists a scenario accepts', () => {
  const lcg = (seed: number) => {
    let s = seed;
    return () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296;
  };
  const accepts = (dist: unknown) => validateScenario({ ...queue, nodes: queue.nodes.map((n) => (n.id === 'servers' ? { ...n, processTime: dist } : n)) });

  it("the grader's case: a triangular whose mode fell below its reported minimum", () => {
    // 10·(1−√(1−U))^1.5: skewed towards 0, so 3·mean − a − b lands below the minimum clamped at 0.
    const u = lcg(1);
    let checked = 0;
    for (let trial = 0; trial < 400; trial++) {
      const n = 20 + (trial % 200);
      const xs = Array.from({ length: n }, () => 10 * (1 - Math.sqrt(1 - u())) ** 1.5);
      const f = fitDistribution(xs);
      expect(accepts(f.dist)).toEqual([]);
      for (const c of f.candidates) {
        expect(checkDist(c.dist, { nonNegative: true })).toBeNull();
        const tri = (c.dist as { triangular?: [number, number, number] }).triangular;
        if (tri) {
          const [a, m, b] = tri;
          expect(a).toBeLessThanOrEqual(m);
          expect(m).toBeLessThanOrEqual(b);
          checked++;
        }
      }
    }
    expect(checked).toBe(400);
  });

  it('the winner validates for many shapes and scales, also tiny ones', () => {
    const u = lcg(7);
    const shapes = [() => -Math.log(1 - u()), () => u(), () => Math.max(u(), u()), () => Math.exp(u() * 3), () => (1 - Math.sqrt(1 - u())) ** 3];
    for (const scale of [1e-6, 1e-3, 1, 100, 1e5])
      for (const shape of shapes) {
        const f = fitDistribution(Array.from({ length: 60 }, () => scale * shape()));
        expect(accepts(f.dist)).toEqual([]);
        for (const c of f.candidates) expect(checkDist(c.dist, { nonNegative: true })).toBeNull();
      }
  });

  it('the KS statistic is two-sided: it is the larger gap on either side of each step', () => {
    const xs = [1, 25, 26, 27, 28, 29, 30, 31, 32, 33]; // the fitted uniform lies above the sample's steps
    const f = fitDistribution(xs);
    const n = xs.length;
    const uni = f.candidates.find((c) => typeof c.dist === 'object' && 'uniform' in c.dist)!;
    const [a, b] = (uni.dist as { uniform: [number, number] }).uniform;
    const F = (x: number) => Math.min(1, Math.max(0, (x - a) / (b - a)));
    let d = 0;
    xs.forEach((x, i) => (d = Math.max(d, F(x) - i / n, (i + 1) / n - F(x))));
    expect(uni.ks).toBeCloseTo(d, 3);
    // The gap before the step (F − i/n) decides here, so a statistic on one side only would be smaller.
    let above = 0;
    xs.forEach((x, i) => (above = Math.max(above, Math.abs(F(x) - (i + 1) / n))));
    expect(uni.ks).toBeGreaterThan(above + 0.01);
  });
});

describe('OCEL and XES', () => {
  const events: LogEvent[] = [
    { t: 0, load: '7', kind: 'equipment', at: 'in', event: 'created' },
    { t: 5, load: '7', kind: 'equipment', at: 'pick&pack', event: 'enter' },
    { t: 9, load: '8', kind: 'tote', at: 'pick&pack', event: 'enter' },
  ];

  it('each event relates to its load ("load") and where it happened ("at")', () => {
    const o = toOcel(events);
    expect(o.events[1]!.relationships).toEqual([
      { objectId: 'load-7', qualifier: 'load' },
      { objectId: 'eq-pick&pack', qualifier: 'at' },
    ]);
  });

  it('a load kind named "equipment" survives a round trip, with one object type of that name', () => {
    const o = toOcel(events);
    expect(o.objectTypes.filter((t) => t.name === 'equipment')).toHaveLength(1);
    expect(readEventLog(JSON.stringify(o))).toEqual(events);
  });

  it('a relationship without a string qualifier throws naming the event, as documented', () => {
    const log = (rel: unknown) => JSON.stringify({ events: [{ id: 'e1', type: 'a', time: '2026-01-01T00:00:00Z', relationships: [rel] }] });
    expect(() => readEventLog(log({ objectId: 'x' }))).toThrow(/events\[0\] \(e1\): relationships\[0\] must be an object \{ objectId, qualifier \} with two strings/);
    expect(() => readEventLog(log({ objectId: 'x', qualifier: 5 }))).toThrow(/relationships\[0\] must be an object \{ objectId, qualifier \}/);
    expect(readEventLog(log({ objectId: 'x', qualifier: 'q' }))).toEqual([{ t: 0, load: 'x', kind: 'load', at: '', event: 'a' }]);
  });

  it('XES escapes markup in values', () => {
    const x = toXes(events);
    expect(x).toContain('<string key="org:resource" value="pick&amp;pack"/>');
    expect(x).not.toMatch(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;)/);
  });

  it('a time too large to be a date throws naming the event, not a bare RangeError', () => {
    const far = [{ t: 1e20, load: '1', kind: 'tote', at: 'a', event: 'x' }];
    expect(() => toOcel(far)).toThrow(/toOcel: events\[0\]: t = 100000000000000000000 s is outside the range of dates/);
    expect(() => toXes(far)).toThrow(/toXes: load 1: t = 1\d+ s is outside the range of dates/);
  });
});

describe('data: options and intervals', () => {
  it('startFromState refuses an unknown option', () => {
    expect(() => startFromState(queue, {}, { sed: 1 } as any)).toThrow(/startFromState: unknown option "sed" \(did you mean "seed"\?\)/);
    expect(() => startFromState(queue, {}, null as any)).toThrow(/startFromState: options must be an object \{ seed \}/);
    expect(startFromState(queue, {}, { seed: 4 }).sim.seed).toBe(4);
  });

  it('labelFaults refuses an interval that ends before it starts', () => {
    const ev: LogEvent[] = [{ t: 5, load: '1', kind: 'tote', at: 'pick', event: 'enter' }];
    expect(() => labelFaults(ev, [{ target: 'pick', from: 10, to: 2 }])).toThrow(/labelFaults: intervals\[0\] \(pick\) ends before it starts \(from 10, to 2\)/);
    expect(labelFaults(ev, [{ target: 'pick', from: 2, to: 10 }])[0]!.faults).toEqual(['pick']);
  });

  it('calibrate reports the holdout error on the holdout seeds, not the fit seeds', () => {
    const vars = [{ name: 'i', path: 'nodes[id=in].interval.exp', min: 30, max: 150 }];
    const r = calibrate(queue, vars, [{ kpi: 'Served / h', observed: 60 }], { budget: 4, duration: 1800, seeds: [1], holdoutSeeds: [7] });
    const on = (seeds: number[]) => evaluateBatch(queue, vars, [r.values], { seeds, duration: 1800 })[0]!.kpis['Served / h']!.mean;
    expect(r.targets[0]!.fitted).toBe(on([1]));
    expect(r.targets[0]!.holdout).toBe(on([7]));
    expect(r.targets[0]!.holdout).not.toBe(r.targets[0]!.fitted);
  });
});

describe('live: options and MQTT', () => {
  function fakeSocket() {
    const sockets: any[] = [];
    class FakeSocket {
      binaryType = '';
      readyState = 1;
      onopen: any = null;
      onmessage: any = null;
      onclose: any = null;
      onerror: any = null;
      sent: Uint8Array[] = [];
      constructor(readonly url: string) {
        sockets.push(this);
      }
      send(d: Uint8Array) {
        this.sent.push(d);
      }
      close() {
        this.readyState = 3;
        this.onclose?.({});
      }
    }
    return { sockets, FakeSocket: FakeSocket as any };
  }
  const buf = (b: number[]) => ({ data: new Uint8Array(b).buffer });

  it('a misspelt option throws naming it (connectMqtt, connectWebSocket, LiveFleet)', () => {
    const { FakeSocket } = fakeSocket();
    expect(() => connectMqtt('ws://b', { topics: ['a'], onMessage: () => {}, WebSocket: FakeSocket, reconect: 0 } as any)).toThrow(/connectMqtt: unknown option "reconect" \(did you mean "reconnect"\?\)/);
    expect(() => connectMqtt('ws://b', { topics: ['a'], onMessage: () => {}, WebSocket: FakeSocket, keepalive: 3 } as any)).toThrow(/connectMqtt: unknown option "keepalive" \(did you mean "keepAlive"\?\)/);
    expect(() => connectWebSocket('ws://b', { onMessage: () => {}, WebSocket: FakeSocket, topics: ['a'] } as any)).toThrow(/connectWebSocket: unknown option "topics"/);
    expect(() => new LiveFleet(new Simulation({ seed: 1 }), { id: 'f', stalAfter: 5 } as any)).toThrow(/LiveFleet "f": unknown option "stalAfter" \(did you mean "staleAfter"\?\)/);
  });

  it('acknowledges a QoS 1 PUBLISH with a PUBACK carrying its packet id', () => {
    const { sockets, FakeSocket } = fakeSocket();
    const got: unknown[] = [];
    const conn = connectMqtt('ws://b', { topics: ['#'], onMessage: (_t, p) => got.push(p), WebSocket: FakeSocket, reconnect: 0, keepAlive: 0 });
    sockets[0].onopen();
    sockets[0].onmessage(buf([0x20, 2, 0, 0]));
    const sent = sockets[0].sent.length;
    const payload = [...new TextEncoder().encode('{"a":1}')];
    const body = [0, 1, 116, 0x12, 0x34, ...payload]; // topic "t", packet id 0x1234
    sockets[0].onmessage(buf([0x32, body.length, ...body])); // PUBLISH, QoS 1
    expect(got).toEqual([{ a: 1 }]);
    expect([...sockets[0].sent[sent]]).toEqual([0x40, 2, 0x12, 0x34]);
    // QoS 0: nothing to acknowledge.
    const body0 = [0, 1, 116, ...payload];
    sockets[0].onmessage(buf([0x30, body0.length, ...body0]));
    expect(sockets[0].sent.length).toBe(sent + 1);
    conn.close();
  });

  it('a packet declaring more than 16 MiB is reported and the connection closed, not buffered', () => {
    const { sockets, FakeSocket } = fakeSocket();
    const statuses: string[] = [];
    const conn = connectMqtt('ws://b', { topics: ['#'], onMessage: () => {}, onStatus: (s, d) => statuses.push(`${s}${d ? `: ${d}` : ''}`), WebSocket: FakeSocket, reconnect: 0, keepAlive: 0 });
    sockets[0].onopen();
    sockets[0].onmessage(buf([0x20, 2, 0, 0]));
    sockets[0].onmessage(buf([0x30, 0xff, 0xff, 0xff, 0x7f, 1, 2, 3])); // 268435455 bytes declared
    expect(statuses.some((s) => /error: MQTT packet of 268435455 bytes is over the 16777216 bytes \(16 MiB\)/.test(s))).toBe(true);
    expect(statuses.at(-1)).toBe('closed');
    expect(sockets[0].readyState).toBe(3);
    conn.close();
  });
});

describe('request-size limit and CRLF', () => {
  it('a CRLF line of exactly the limit is accepted; one byte more is refused', async () => {
    const { readLines } = await mod(`${root}/bin/line-reader.mjs`);
    const input = new PassThrough();
    const got: unknown[] = [];
    readLines(input, { maxBytes: 10, onLine: (l: string) => got.push(l), onTooLong: (b: number) => got.push(['TOO LONG', b]) });
    input.write('x'.repeat(10) + '\r\n');
    input.write('y'.repeat(11) + '\r\n');
    input.write('z'.repeat(10) + '\n');
    input.write('w'.repeat(11) + '\n');
    input.end();
    await new Promise((r) => setTimeout(r, 0));
    expect(got).toEqual(['x'.repeat(10), ['TOO LONG', 12], 'z'.repeat(10), ['TOO LONG', 11]]);
  });
});
