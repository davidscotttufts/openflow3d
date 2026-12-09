// Round-4 fixes: MCP, sanity checks, scenario diff, live data and shadow mode.
import { describe, expect, it, vi } from 'vitest';
import { LiveFleet, Simulation, connectMqtt, mqttConnect, mqttSubscribe, vda5050Report } from '../src/core/index.js';
import { buildScenario } from '../src/scenario/build.js';
import { FlowMonitor, sanityChecks } from '../src/ai/checks.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';
import { distFresh } from './helpers/dist.js';
import { inChild } from './helpers/child.js';
import { runYielding } from './helpers/yielding.js';

const built = distFresh();
const mcp = () => import('../bin/mcp-tools.mjs' as string) as Promise<any>;

/** Runs `spec` and its sanity checks, yielding to the test worker as it runs (seconds of work under load). */
async function check(spec: any, duration: number) {
  const sim = new Simulation({ seed: spec.seed, dt: spec.dt });
  const b = buildScenario(sim, spec);
  const monitor = new FlowMonitor(sim);
  await runYielding(sim, duration);
  return { checks: sanityChecks(sim, monitor, Object.fromEntries(b.kpis.map((k) => [k.name, k.value(sim)]))), sim };
}

describe('sanity checks: keeping up counts open orders', () => {
  it('goods-to-person far over capacity warns; well under capacity it passes', async () => {
    const g = goodsToPersonSpec();
    const over = await check({ ...g, demand: [{ ...g.demand![0]!, rate: 5000 }] }, 3600);
    const keep = over.checks.find((c) => c.name === 'keeping up')!;
    expect(over.sim.metrics.count('orders.created')).toBeGreaterThan(4000);
    expect(keep.status).toBe('warn');
    expect(keep.detail).toMatch(/open orders/);
    expect(keep.values!.ordersLastThird).toBeGreaterThan(keep.values!.ordersMiddleThird!);
    const ok = (await check({ ...g, demand: [{ ...g.demand![0]!, rate: 350 }] }, 3600)).checks.find((c) => c.name === 'keeping up')!;
    expect(ok.status).toBe('pass');
  }, 120_000);

  it.skipIf(!built)('MCP check_scenario: status is not pass for the overloaded system', async () => {
    // The server's own handler, in a child process (test/helpers/jobs/mcp-check.ts): the run is seconds of work.
    const r = await inChild<{ status: string; keepingUp?: string }>(new URL('./helpers/jobs/mcp-check.ts', import.meta.url), 'checkOverloaded');
    expect(r.status).not.toBe('pass');
    expect(r.keepingUp).toBe('warn');
  }, 120_000);
});

describe.skipIf(!built)('MCP: unknown names inside costs, variants and variables are errors', () => {
  const g = goodsToPersonSpec();
  const v = { name: 'r', path: 'demand[0].rate', type: 'float', min: 100, max: 900 };
  it('costs naming no variable, a variant seed and a variable "mni" are refused, naming each', async () => {
    const { checkArguments } = await mcp();
    expect(() => checkArguments('optimize', { scenario: g, variables: [v], costs: { rr: 5 } })).toThrow(/costs\.rr: no variable is named "rr" \(variables: r\)/);
    expect(() => checkArguments('optimize', { scenario: g, variables: [v], costs: { r: 5 } })).not.toThrow();
    expect(() => checkArguments('compare_scenarios', { variants: [{ name: 'a', scenario: g, seed: 5 }, { name: 'b', scenario: g }] })).toThrow(/variants\[0\]\.seed: unknown key/);
    expect(() => checkArguments('sweep_parameters', { scenario: g, variables: [{ ...v, min: undefined, mni: 100 }], candidates: [[500]] })).toThrow(/variables\[0\]\.mni: unknown key .*did you mean "min"/);
    expect(() => checkArguments('optimize', { scenario: g, variables: [{ name: 'c', path: 'x', type: 'choice', choices: ['a', 'b'] }], costs: { c: 1 } })).toThrow(/costs\.c: "c" is a choice of non-numbers/);
  }, 60_000); // about a second alone, past the 5 s default under load
  it('compare_scenarios: two variants with one name are refused (results and hashes would merge)', async () => {
    const { checkArguments } = await mcp();
    expect(() => checkArguments('compare_scenarios', { variants: [{ name: 'a', scenario: g }, { name: 'a', scenario: g }] })).toThrow(/variants\[1\]\.name: "a" is already the name of variants\[0\]/);
    expect(() => checkArguments('compare_scenarios', { variants: [{ scenario: g }, { name: 'variant 1', scenario: g }] })).toThrow(/already the name/);
  });
});

describe.skipIf(!built)('MCP diff_scenarios: only scenarios', () => {
  const g = goodsToPersonSpec();
  it('refuses non-scenarios, by value or by path, and never returns a file it read', async () => {
    const { handlers } = await mcp();
    await expect(handlers.diff_scenarios({ before: { a: 1 }, after: { b: [1, 2] } })).rejects.toThrow(/^before: The scenario has problems/);
    await expect(handlers.diff_scenarios({ before: {}, after: g })).rejects.toThrow(/before: The scenario has problems/);
    // package.json is a .json file under the working directory, not a scenario.
    const e = await handlers.diff_scenarios({ before: { path: 'package.json' }, after: g }).catch((x: Error) => x);
    expect(e.message).toMatch(/does not hold a scenario/);
    expect(e.message).not.toMatch(/openflow3d|devDependencies|scripts/);
    await expect(handlers.validate_scenario({ path: 'package.json' })).rejects.toThrow(/does not hold a scenario/);
    await expect(handlers.diff_scenarios({ before: { path: 'x.json', nodes: [] }, after: g })).rejects.toThrow(/"nodes" cannot go with "path"/);
    const ok = await handlers.diff_scenarios({ before: g, after: { scenario: { ...g, duration: 60 } } });
    expect(ok.diff).toEqual([{ path: 'duration', kind: 'changed', before: g.duration, after: 60 }]);
  }, 60_000);
});

describe('MCP limits: counts are whole numbers', () => {
  it.skipIf(!built)('OPENFLOW3D_MCP_MAX_SEEDS=0.5 stops the server at start', async () => {
    const { spawnSync } = await (import('node:child_process' as string) as Promise<any>);
    const node = (globalThis as any).process.execPath;
    const root = new URL('..', import.meta.url).pathname;
    for (const [k, v] of [['SEEDS', '0.5'], ['RUNS', '10.5'], ['TASKS', '1.5'], ['DEPTH', '20.5']]) {
      const r = spawnSync(node, ['-e', "import('./bin/mcp-tools.mjs').then(() => console.log('loaded'))"], { encoding: 'utf8', cwd: root, env: { ...(globalThis as any).process.env, [`OPENFLOW3D_MCP_MAX_${k}`]: v } });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(new RegExp(`OPENFLOW3D_MCP_MAX_${k} is a count and must be a whole number, not "${v}"`));
    }
  }, 60_000);
});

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

describe('MQTT: refused subscriptions and over-long strings', () => {
  it('SUBACK 0x80 for every topic is an error, and the connection stops (no reconnect loop)', () => {
    vi.useFakeTimers();
    try {
      const { sockets, FakeSocket } = fakeSocket();
      const st: string[] = [];
      const conn = connectMqtt('ws://b', { topics: ['uagv/v2/+/+/state'], onMessage: () => {}, onStatus: (s, d) => st.push(`${s}${d ? `: ${d}` : ''}`), WebSocket: FakeSocket, reconnect: 1 });
      sockets[0].onopen();
      sockets[0].onmessage(buf([0x20, 2, 0, 0]));
      sockets[0].onmessage(buf([0x90, 3, 0, 1, 0x80]));
      expect(st).toContain('error: broker refused the subscription to "uagv/v2/+/+/state": nothing will arrive (check the topic and this client\'s permissions)');
      expect(st.at(-1)).toBe('closed');
      vi.advanceTimersByTime(10_000);
      expect(sockets).toHaveLength(1);
      conn.close();
    } finally {
      vi.useRealTimers();
    }
  });
  it('one refused topic of two is an error naming it; the other keeps delivering', () => {
    const { sockets, FakeSocket } = fakeSocket();
    const st: string[] = [];
    const got: unknown[] = [];
    const conn = connectMqtt('ws://b', { topics: ['a', 'b'], onMessage: (_t, p) => got.push(p), onStatus: (s, d) => st.push(`${s}${d ? `: ${d}` : ''}`), WebSocket: FakeSocket, reconnect: 0 });
    sockets[0].onopen();
    sockets[0].onmessage(buf([0x20, 2, 0, 0]));
    sockets[0].onmessage(buf([0x90, 4, 0, 1, 0, 0x80]));
    expect(st.at(-1)).toBe('error: broker refused the subscription to "b" (check the topic and this client\'s permissions)');
    const body = [0, 1, 97, ...new TextEncoder().encode('{"a":1}')];
    sockets[0].onmessage(buf([0x30, body.length, ...body]));
    expect(got).toEqual([{ a: 1 }]);
    sockets[0].onmessage(buf([0x90, 4, 0, 1, 0, 0])); // all granted: no new status
    expect(st.filter((x) => x.startsWith('error'))).toHaveLength(1);
    conn.close();
  });
  it('a string over 65535 bytes throws instead of writing a wrapped length', () => {
    expect(() => mqttSubscribe(1, ['t'.repeat(70000)])).toThrow(/topics\[0\] is 70000 bytes of UTF-8, over the 65535/);
    expect(() => mqttConnect('c'.repeat(70000), 30)).toThrow(/clientId is 70000 bytes/);
    expect(mqttSubscribe(1, ['t'.repeat(65535)]).length).toBeGreaterThan(65535);
    expect(() => mqttSubscribe(0, ['a'])).toThrow(/packet id/);
    const { FakeSocket } = fakeSocket();
    expect(() => connectMqtt('ws://b', { topics: ['é'.repeat(40000)], onMessage: () => {}, WebSocket: FakeSocket })).toThrow(/topics\[0\] is 80000 bytes/);
  });
});

describe('VDA 5050 and LiveFleet: ids and battery', () => {
  const pos = { agvPosition: { x: 1, y: 2, theta: 0, positionInitialized: true } };
  it('a message without a serial number is not a vehicle (it would merge with every other)', () => {
    expect(vda5050Report({ ...pos } as any)).toBeNull();
    expect(vda5050Report({ ...pos, manufacturer: 'acme' } as any)).toBeNull();
    expect(vda5050Report({ ...pos, serialNumber: '7' } as any)!.id).toBe('7');
    expect(vda5050Report({ ...pos, manufacturer: 'acme', serialNumber: '7' } as any)!.id).toBe('acme/7');
  });
  it('a battery charge outside 0–100 is unknown, not 900%', () => {
    expect(vda5050Report({ ...pos, serialNumber: '1', batteryState: { batteryCharge: 900 } } as any)!.battery).toBeNull();
    expect(vda5050Report({ ...pos, serialNumber: '1', batteryState: { batteryCharge: 55 } } as any)!.battery).toBe(55);
    const sim = new Simulation();
    const f = new LiveFleet(sim, { id: 'amrs' } as any);
    f.report({ id: 'c', x: 0, z: 0, yaw: 0, battery: 900 });
    f.report({ id: 'd', x: 0, z: 0, yaw: 0, battery: 40 });
    f.report({ id: 'e', x: 0, z: 0, yaw: 0, battery: -1 });
    expect(f.vehicles.map((v) => v.battery)).toEqual([null, 40, null]);
  });
});

describe('shadow mode: names are checked', () => {
  const queue = {
    version: 1,
    dt: 0.5,
    nodes: [
      { type: 'source', id: 'in', output: 'q', interval: { exp: 60 } },
      { type: 'track', id: 'q', path: { start: [0, 0.8, 0], segments: [{ straight: 30 }] }, speed: 1, exits: ['servers'] },
      { type: 'station', id: 'servers', position: [31, 0.8, 0], capacity: 3, processTime: { exp: 150 }, output: 'out' },
      { type: 'sink', id: 'out' },
    ],
    kpis: [{ name: 'Processed', count: 'servers.processed' }],
  };
  it('forecast: a counter nothing records, an unknown option and a non-scenario are errors', async () => {
    const { forecast } = await import('../src/data/shadow.js');
    expect(() => forecast(queue, {}, { counters: ['out.consumd'], horizon: 600, every: 300, seeds: [1] })).toThrow(/counters\[0\]: counter "out\.consumd", which nothing records \(did you mean "out\.consumed"\?\)/);
    expect(() => forecast(queue, {}, { horizn: 600 } as any)).toThrow(/unknown option "horizn"/);
    expect(() => forecast(null)).toThrow(/scenario must be a scenario object .*got null/);
    expect(() => forecast(queue, {}, { seeds: [1, 1], horizon: 600, every: 300 })).toThrow(/seed 1 is listed twice/);
    expect(() => forecast(queue, {}, { seeds: [1.5], horizon: 600, every: 300 })).toThrow(/seeds\[0\] must be a whole number/);
  });
  it('the default watches KPI counters as well as sinks', async () => {
    const { forecast } = await import('../src/data/shadow.js');
    expect(forecast(queue, {}, { horizon: 600, every: 300, seeds: [1, 2] }).counters).toEqual(['out.consumed', 'servers.processed']);
  });
  it('ShadowTwin.observe: a name that is not a forecast counter throws, naming the near one', async () => {
    const { forecast, ShadowTwin } = await import('../src/data/shadow.js');
    const f = forecast(queue, {}, { counters: ['out.consumed'], horizon: 3600, every: 600, seeds: [1, 2] });
    const twin = new ShadowTwin(f);
    expect(() => twin.observe({ 'reject.consumedx': 0 })).toThrow(/"reject\.consumedx" is not a forecast counter.*the forecast has out\.consumed/);
    expect(() => twin.observe({ 'out.consumd': 3 })).toThrow(/did you mean "out\.consumed"/);
    expect(() => new ShadowTwin(f, {}, { 'out.consumd': 0 })).toThrow(/start\.out\.consumd is not a forecast counter/);
    expect(() => new ShadowTwin(f, { kk: 1 } as any)).toThrow(/unknown option "kk"/);
    expect(twin.observe({ 'out.consumed': 9 })).toEqual([]);
  });
});

describe('event logs: edge cases', () => {
  it('a timestamp too large to be a time, an OCEL event without type and a null relationship are errors', async () => {
    const { readEventLog } = await import('../src/data/eventlog.js');
    expect(() => readEventLog('case,activity,timestamp\na,x,1\nb,y,1e400')).toThrow(/line 3: timestamp "1e400" is too large/);
    const ocel = (e: unknown) => JSON.stringify({ objects: [{ id: 'load-1', type: 'tote' }], events: [e] });
    expect(() => readEventLog(ocel({ id: 'e1', time: '2026-01-01T00:00:00Z', relationships: [null] }))).toThrow(/events\[0\] \(e1\) has no "type"/);
    expect(() => readEventLog(ocel({ id: 'e1', type: 'x', time: '2026-01-01T00:00:00Z', relationships: [null] }))).toThrow(/events\[0\] \(e1\): relationships\[0\] must be an object \{ objectId, qualifier \} with two strings, got null/);
    expect(() => readEventLog(ocel({ id: 'e1', type: 'x', time: '2026-01-01T00:00:00Z', relationships: 5 }))).toThrow(/"relationships" must be a list/);
    expect(readEventLog(ocel({ id: 'e1', type: 'x', time: '2026-01-01T00:00:00Z', relationships: [{ objectId: 'load-1', qualifier: 'load' }] }))).toEqual([{ t: 0, load: '1', kind: 'tote', at: '', event: 'x' }]);
  });
  it('XES: characters XML 1.0 forbids become U+FFFD; tab and newline are kept as references', async () => {
    const { toXes } = await import('../src/data/eventlog.js');
    const x = toXes([{ t: 0, load: 'a\u0001b', kind: 'tote', at: 'x\ty', event: 'line\nnext￿' }]);
    expect(x).toContain('value="load-a�b"');
    expect(x).toContain('value="x&#9;y"');
    expect(x).toContain('value="line&#10;next�"');
    // eslint-disable-next-line no-control-regex
    expect(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(x)).toBe(false);
  });
});

describe('calibrate: options are checked before the search', () => {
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
  const v = [{ name: 'i', path: 'nodes[id=in].interval.exp', min: 30, max: 150 }];
  const t = [{ kpi: 'Served / h', observed: 60 }];
  it('a misspelt option, a target key, repeated seeds and holdout seeds equal to fit seeds are errors', async () => {
    const { calibrate } = await import('../src/data/calibrate.js');
    expect(() => calibrate(queue, v, t, { budjet: 4 } as any)).toThrow(/unknown option "budjet"/);
    expect(() => calibrate(queue, v, [{ kpi: 'Served / h', observed: 60, wieght: 2 } as any])).toThrow(/targets\[0\] \("Served \/ h"\): unknown key "wieght"/);
    expect(() => calibrate(queue, v, t, { seeds: [1, 2], holdoutSeeds: [1, 2] })).toThrow(/holdoutSeeds must differ from seeds \(both have 1, 2\)/);
    expect(() => calibrate(queue, v, t, { seeds: [1, 1] })).toThrow(/seeds\[1\]: seed 1 is listed twice/);
    expect(() => calibrate(queue, v, t, { holdoutSeeds: [] })).toThrow(/holdoutSeeds must be a non-empty list/);
  });
});

describe('startFromState: slots and load fields', () => {
  it('a fractional or out-of-range slot is named; a misspelt load field is an error', async () => {
    const { startFromState } = await import('../src/data/state.js');
    const g = goodsToPersonSpec();
    const aisle = g.nodes.find((n: any) => n.type === 'aisle')!.id;
    expect(() => startFromState(g, { storage: { [aisle]: [{ slot: 1.5 }] } })).toThrow(new RegExp(`storage\\.${aisle}\\[0\\]\\.slot must be a whole slot index from 0 to \\d+, got 1\\.5`));
    expect(() => startFromState(g, { storage: { [aisle]: [{ slot: 1e9 }] } })).toThrow(/must be a whole slot index/);
    expect(() => startFromState(g, { storage: { [aisle]: [{ dset: 'x' } as any] } })).toThrow(new RegExp(`storage\\.${aisle}\\[0\\]: unknown key "dset"`));
    expect(() => startFromState(g, { tracks: { x: [{ s: 1, slot: 2 } as any] } })).toThrow(/unknown key "slot"/);
    const { sim } = startFromState(g, { storage: { [aisle]: [{ slot: 3, id: 'T1' }] } });
    expect(sim.loadCount).toBe(1);
  });
});

describe('trajectories and synthetic data: inputs are checked', () => {
  it('labelFaults(null) names what it needs; idColour refuses fractions; cocoDataset checks the image size', async () => {
    const { labelFaults } = await import('../src/data/trajectories.js');
    const { idColour, cocoDataset } = await import('../src/synth/labels.js');
    expect(() => labelFaults(null as any, [])).toThrow(/labelFaults: events must be a list of log events/);
    expect(() => labelFaults([], null as any)).toThrow(/labelFaults: intervals must be a list/);
    expect(() => labelFaults([{ t: 1 } as any], [{ target: 'a', from: 'x' } as any])).toThrow(/intervals\[0\] must be \{ target, from, to \}/);
    expect(labelFaults([{ t: 1, load: '1', kind: 'tote', at: 'a', event: 'x' }], [{ target: 'a', from: 0, to: null }])[0]!.faults).toEqual(['a']);
    expect(() => idColour(1.5)).toThrow(/must be a whole number/);
    expect(() => cocoDataset([{ file: 'f.png', width: 0, height: 2, objects: [] }])).toThrow(/frames\[0\]\.width must be a whole number of pixels/);
    expect(() => cocoDataset([{ file: 'f.png', width: 2, height: NaN, objects: [] }])).toThrow(/frames\[0\]\.height/);
  });
});

describe('diffScenarios: order of id lists', () => {
  it('reversed nodes are a change (they change results), reported once with the ids in order', async () => {
    const { diffScenarios } = await import('../src/ai/diff.js');
    const g = goodsToPersonSpec();
    const rev = { ...g, nodes: [...g.nodes].reverse() };
    const d = diffScenarios(g, rev);
    expect(d).toEqual([{ path: 'nodes', kind: 'changed', before: g.nodes.map((n) => n.id), after: rev.nodes.map((n) => n.id), order: true }]);
    // ...and it does change results, so it must not be reported as "no change".
    const lines = async (spec: any) => {
      const sim = new Simulation({ seed: spec.seed, dt: spec.dt });
      const built = buildScenario(sim, spec);
      await runYielding(sim, 1800); // sim.run, letting the test worker answer as it runs
      // Lines picked: orders completed come out the same since the pick stations' totes keep apart (886 and 884 lines/h).
      return built.kpis.find((k) => k.name === 'Lines picked / h')!.value(sim);
    };
    expect(await lines(rev)).not.toBe(await lines(g));
    expect(diffScenarios(g, structuredClone(g))).toEqual([]);
  }, 60_000);
  it('an added item alone is not an order change; a swap among kept items is', async () => {
    const { diffScenarios } = await import('../src/ai/diff.js');
    const a = { nodes: [{ id: 'x' }, { id: 'y' }] };
    expect(diffScenarios(a, { nodes: [{ id: 'x' }, { id: 'n' }, { id: 'y' }] })).toEqual([{ path: 'nodes[id=n]', kind: 'added', after: { id: 'n' } }]);
    expect(diffScenarios(a, { nodes: [{ id: 'y' }, { id: 'x' }, { id: 'n' }] }).map((c) => [c.path, c.kind, c.order])).toEqual([
      ['nodes', 'changed', true],
      ['nodes[id=n]', 'added', undefined],
    ]);
  });
  it('a very deep value is a clear error, not a stack overflow', async () => {
    const { diffScenarios } = await import('../src/ai/diff.js');
    let deep: any = 1;
    for (let i = 0; i < 20_000; i++) deep = { d: deep };
    expect(() => diffScenarios({ x: deep }, { x: deep })).toThrow(/nested more than 1000 levels deep/);
    const arr = () => {
      let x: any = 1;
      for (let i = 0; i < 20_000; i++) x = [x, 0];
      return x;
    };
    expect(() => diffScenarios({ x: arr() }, { x: arr() })).toThrow(/nested more than 1000 levels deep/);
  });
});

describe.skipIf(!built)('MCP server: request size in bytes, batches', () => {
  it('a line under the limit in characters but over it in UTF-8 bytes is refused, sized with decimals; a batch says why', async () => {
    const { spawn } = await (import('node:child_process' as string) as Promise<any>);
    const { createInterface } = await (import('node:readline' as string) as Promise<any>);
    const proc = (globalThis as any).process;
    const p = spawn(proc.execPath, [new URL('../bin/openflow3d-mcp.mjs', import.meta.url).pathname], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...proc.env, OPENFLOW3D_MCP_MAX_REQUEST_MB: '0.001' } });
    const lines: any[] = [];
    createInterface({ input: p.stdout }).on('line', (l: string) => lines.push(JSON.parse(l)));
    const next = (n: number) =>
      new Promise<void>((res) => {
        const t = setInterval(() => lines.length >= n && (clearInterval(t), res()), 10);
      });
    try {
      // 400 euro signs: about 420 characters, about 1220 bytes; the limit is 1048 bytes.
      p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { x: '€'.repeat(400) } })}\n`);
      await next(1);
      expect(lines[0].error.code).toBe(-32600);
      expect(lines[0].error.message).toMatch(/the message is 0\.0012 MB, over this server's limit of 0\.001 MB/);
      p.stdin.write(`${JSON.stringify([{ jsonrpc: '2.0', id: 2, method: 'ping' }])}\n`);
      await next(2);
      expect(lines[1].error.message).toMatch(/batches .* are not supported/);
      p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' })}\n`);
      await next(3);
      expect(lines[2].result).toBeDefined();
    } finally {
      p.kill();
    }
  }, 60_000);
});
