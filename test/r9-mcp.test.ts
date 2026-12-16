// Round-9 fixes from the ninth grading of the MCP server, data and live
// modules: nested argument schemas are enforced (a prove_scenario reference
// without its source is refused), resources/read refuses a written page that
// has been replaced by a link, a repeated MQTT CONNACK starts no second
// keep-alive timer, LiveFleet checks `error` and `seq`, and the triangular fit
// covers the true range. Also tests for checks no test held before: the "does
// not hold a scenario" refusal, keepAlive 0, fitDistribution's checkDist
// filter and LiveFleet's 5 m relocation rule.
import { describe, expect, it, vi } from 'vitest';
import { LiveFleet, Simulation, connectMqtt } from '../src/core/index.js';
import { checkDist } from '../src/core/dist.js';
import { fitDistribution } from '../src/data/index.js';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const { spawn } = await mod('node:child_process');
const { createInterface } = await mod('node:readline');
const fs = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const proc = (globalThis as any).process;
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');

const built = distFresh();
const mcp = () => import('../bin/mcp-tools.mjs' as string) as Promise<any>;

function server(cwd: string) {
  const p = spawn(proc.execPath, [`${root}/bin/openflow3d-mcp.mjs`], { cwd, stdio: ['pipe', 'pipe', 'inherit'] });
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
const text = (r: any) => (r.result?.content ?? []).map((c: { text?: string }) => c.text ?? '').join('\n') + (r.error?.message ?? '');

describe.skipIf(!built)('MCP arguments: nested schemas are enforced at every depth', () => {
  const base = { path: 'g.json', duration: 600, seeds: [1] };
  const refused = async (references: unknown) => {
    const { checkArguments } = await mcp();
    try {
      checkArguments('prove_scenario', { ...base, references });
    } catch (e) {
      return (e as Error).message;
    }
    return '';
  };

  it('a prove_scenario reference without its source, with a numeric kpi or an extra key is refused', async () => {
    expect(await refused([{ kpi: 'Lines picked / h', value: 1 }])).toMatch(/references\[0\]\.source: required/);
    expect(await refused([{ kpi: 5, value: 1, source: 'x' }])).toMatch(/references\[0\]\.kpi: expected a string, got integer/);
    expect(await refused([{ kpi: 'a', value: 1, source: 'x', extra: 1 }])).toMatch(/references\[0\]\.extra: unknown key \(it takes kpi, value, tolerance, source\)/);
    expect(await refused([{ kpi: 'a', value: 1, source: 'x', tolerence: 0.1 }])).toMatch(/references\[0\]\.tolerence: unknown key .*did you mean "tolerance"/);
    expect(await refused([{ kpi: 'a', value: '1', source: 'x' }])).toMatch(/references\[0\]\.value: expected a number, got string/);
    // Every problem is listed, at its own index.
    const all = await refused([{ kpi: 'a', value: 1, source: 'x' }, { value: 1 }]);
    expect(all).toMatch(/references\[1\]\.kpi: required/);
    expect(all).toMatch(/references\[1\]\.source: required/);
    expect(all).not.toMatch(/references\[0\]/);
  });

  it("every tool's documented argument shapes are still accepted", async () => {
    const { checkArguments } = await mcp();
    const ok = (name: string, args: object) => expect(() => checkArguments(name, args)).not.toThrow();
    ok('prove_scenario', { ...base, references: [{ kpi: 'Lines picked / h', value: 800, source: 'spreadsheet' }, { kpi: 'x', value: 1, tolerance: 0.1, source: 'measured' }] });
    ok('apply_equipment', { path: 'g.json', uses: { 'pack*': 'generic.station.manual-pack' } });
    expect(() => checkArguments('apply_equipment', { path: 'g.json', uses: { pack: 3 } })).toThrow(/uses\.pack: expected a string, got integer/);
    ok('compare_scenarios', { variants: [{ name: 'a', path: 'g.json' }, { name: 'b', scenario: { version: 1, nodes: [] } }] });
    ok('sweep_parameters', { path: 'g.json', variables: [{ name: 'n', path: 'nodes[id=s].capacity', type: 'int', min: 1, max: 4 }], candidates: [[1], { n: 2 }] });
    ok('optimize', { path: 'g.json', variables: [{ name: 'n', path: 'nodes[id=s].capacity', type: 'int', min: 1, max: 4 }], costs: { n: 40 } });
    ok('diff_scenarios', { before: { path: 'a.json' }, after: { version: 1, nodes: [] } });
    ok('size_line', { demandPerHour: 300, processTime: { triangular: [25, 40, 70] } });
    ok('build_scene_page', { path: 'g.json', proof: { anything: 1 } });
    ok('run_scenario', { scenario: { version: 1, nodes: [], anything: { deep: [1] } } });
    // A schema without `properties` keeps an object open; only a declared `additionalProperties: false` closes it.
    const { TOOLS } = await mcp();
    const closed: string[] = [];
    const walk = (s: any, at: string) => {
      if (!s || typeof s !== 'object') return;
      if (s.additionalProperties === false) closed.push(at);
      for (const [k, v] of Object.entries(s.properties ?? {})) walk(v, `${at}.${k}`);
      walk(s.items, `${at}[]`);
    };
    for (const t of TOOLS) for (const [k, v] of Object.entries(t.inputSchema.properties ?? {})) walk(v, `${t.name}.${k}`);
    expect(closed).toEqual(['prove_scenario.references[]']);
  });
});

describe.skipIf(!built)('MCP files: refusals that had no test', () => {
  it('a .json file that does not hold a scenario is refused without listing its keys', async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'of3d-r9-')));
    const s = server(dir);
    try {
      fs.writeFileSync(join(dir, 'keys.json'), '{"password":"hunter2","apiKey":"sk-123"}');
      fs.writeFileSync(join(dir, 'list.json'), '[{"version":1,"nodes":[]}]');
      await s.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
      for (const [tool, args] of [
        ['validate_scenario', { path: 'keys.json' }],
        ['run_scenario', { path: 'keys.json', duration: 60 }],
        ['validate_scenario', { path: 'list.json' }],
      ] as const) {
        const r = await s.call('tools/call', { name: tool, arguments: args });
        expect(r.result.isError).toBe(true);
        expect(text(r)).toMatch(/the file does not hold a scenario \(an object with "version" and a "nodes" list\)/);
        expect(text(r)).not.toMatch(/password|apiKey|hunter2|sk-123/);
      }
    } finally {
      s.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('resources/read refuses a written page replaced by a link, and serves it again once it is a plain file', async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'of3d-r9-')));
    const outside = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'of3d-r9-out-')));
    const s = server(dir);
    try {
      fs.copyFileSync(`${root}/examples/scenarios/goods-to-person.json`, join(dir, 'g.json'));
      fs.writeFileSync(join(outside, 'dotenv'), 'SECRET=1\n');
      fs.writeFileSync(join(dir, 'dotenv'), 'SECRET=2\n');
      await s.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
      const r = await s.call('tools/call', { name: 'build_scene_page', arguments: { path: 'g.json', name: 'p1' } });
      const { path, uri } = r.result.structuredContent;
      const page = fs.readFileSync(path, 'utf8');
      expect((await s.call('resources/read', { uri })).result.contents[0].text).toBe(page);

      // A link to a file outside the working folder, and one to a file inside it: both refused, nothing quoted.
      for (const target of [join(outside, 'dotenv'), join(dir, 'dotenv')]) {
        fs.rmSync(path);
        fs.symlinkSync(target, path);
        const m = await s.call('resources/read', { uri });
        expect(m.result).toBeUndefined();
        expect(m.error.code).toBe(-32002);
        expect(m.error.message).toMatch(/the page is gone, or is no longer a plain file in the scenes folder/);
        expect(JSON.stringify(m)).not.toMatch(/SECRET/);
      }
      // A folder in its place.
      fs.rmSync(path);
      fs.mkdirSync(path);
      expect((await s.call('resources/read', { uri })).error.code).toBe(-32002);
      fs.rmdirSync(path);
      // The scenes folder itself swapped for a link to a folder holding a file of that name.
      fs.mkdirSync(join(outside, 'scenes'));
      fs.writeFileSync(join(outside, 'scenes', 'p1.html'), 'SECRET=3');
      fs.renameSync(join(dir, 'scenes'), join(dir, 'scenes-old'));
      fs.symlinkSync(join(outside, 'scenes'), join(dir, 'scenes'));
      const f = await s.call('resources/read', { uri });
      expect(f.error.code).toBe(-32002);
      expect(JSON.stringify(f)).not.toMatch(/SECRET/);
      // Put back as a plain file in a plain folder: served again.
      fs.rmSync(join(dir, 'scenes'));
      fs.renameSync(join(dir, 'scenes-old'), join(dir, 'scenes'));
      fs.writeFileSync(path, page);
      expect((await s.call('resources/read', { uri })).result.contents[0].text).toBe(page);
    } finally {
      s.close();
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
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
const CONNACK = new Uint8Array([0x20, 2, 0, 0]).buffer;
const pings = (s: any) => s.sent.filter((p: Uint8Array) => p[0] === 0xc0).length;
const subscribes = (s: any) => s.sent.filter((p: Uint8Array) => p[0] === 0x82).length;

describe('connectMqtt keep-alive timers', () => {
  it('keepAlive 0 starts no timer at all, so no PINGREQ is ever sent', () => {
    vi.useFakeTimers();
    try {
      const { sockets, FakeSocket } = fakeSocket();
      const conn = connectMqtt('ws://b', { topics: ['#'], keepAlive: 0, onMessage: () => {}, WebSocket: FakeSocket, reconnect: 0 });
      sockets[0].onopen();
      sockets[0].onmessage({ data: CONNACK });
      expect(conn.open).toBe(true);
      // Counted before any time passes: an interval of 0 ms would flood (and hang the test).
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(120_000);
      expect(pings(sockets[0])).toBe(0);
      conn.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a repeated CONNACK neither subscribes again nor stacks timers, and close() leaves no timer running', () => {
    vi.useFakeTimers();
    try {
      const { sockets, FakeSocket } = fakeSocket();
      const statuses: string[] = [];
      const conn = connectMqtt('ws://b', { topics: ['#'], keepAlive: 2, onMessage: () => {}, onStatus: (st) => statuses.push(st), WebSocket: FakeSocket, reconnect: 0 });
      sockets[0].onopen();
      for (let i = 0; i < 10; i++) sockets[0].onmessage({ data: CONNACK });
      expect(vi.getTimerCount()).toBe(1);
      expect(subscribes(sockets[0])).toBe(1);
      expect(statuses.filter((st) => st === 'open')).toHaveLength(1);
      vi.advanceTimersByTime(1050); // a PINGREQ every keepAlive / 2 = 1 s
      sockets[0].onmessage({ data: new Uint8Array([0xd0, 0]).buffer }); // PINGRESP: without it the link counts as dead
      vi.advanceTimersByTime(1050);
      expect(pings(sockets[0])).toBe(2);
      conn.close();
      expect(vi.getTimerCount()).toBe(0);
      // Two CONNACKs in one frame are one CONNACK too.
      const b = fakeSocket();
      const c2 = connectMqtt('ws://b', { topics: ['#'], keepAlive: 2, onMessage: () => {}, WebSocket: b.FakeSocket, reconnect: 0 });
      b.sockets[0].onopen();
      b.sockets[0].onmessage({ data: new Uint8Array([0x20, 2, 0, 0, 0x20, 2, 0, 0]).buffer });
      expect(vi.getTimerCount()).toBe(1);
      expect(subscribes(b.sockets[0])).toBe(1);
      c2.close();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('after a reconnect, the new connection gets its own CONNACK and one timer', () => {
    vi.useFakeTimers();
    try {
      const { sockets, FakeSocket } = fakeSocket();
      const conn = connectMqtt('ws://b', { topics: ['#'], keepAlive: 2, onMessage: () => {}, WebSocket: FakeSocket, reconnect: 1 });
      sockets[0].onopen();
      sockets[0].onmessage({ data: CONNACK });
      sockets[0].close(); // the broker drops it: the ping timer goes, a reconnect timer comes
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(1000);
      sockets[1].onopen();
      sockets[1].onmessage({ data: CONNACK });
      expect(subscribes(sockets[1])).toBe(1);
      expect(vi.getTimerCount()).toBe(1);
      conn.close();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('LiveFleet: error and seq are type-checked; a jump over 5 m is a relocation', () => {
  it('an error that is not a string or null, and a seq that is not a finite number, are invalid', () => {
    const sim = new Simulation({ seed: 1 });
    const fleet = new LiveFleet(sim, { id: 'f' });
    const at = { id: 'a', x: 0, z: 0, yaw: 0 };
    for (const bad of [{ error: { a: 1 } }, { error: 5 }, { error: false }, { seq: '2' }, { seq: NaN }, { seq: Infinity }, { seq: null }])
      fleet.report({ ...at, ...bad } as never);
    expect(sim.metrics.count('f.invalid')).toBe(7);
    expect(sim.metrics.count('f.reports')).toBe(0);
    expect(sim.metrics.count('f.errors')).toBe(0);
    expect(sim.metrics.count('f.outOfOrder')).toBe(0);
    expect(fleet.vehicles).toHaveLength(0);
    // Good values still go through: a string fault, null to clear it, a numeric seq.
    fleet.report({ ...at, error: 'estop', seq: 1 });
    fleet.report({ ...at, error: null, seq: 2 });
    fleet.report({ ...at, seq: 2 });
    expect(sim.metrics.count('f.reports')).toBe(2);
    expect(sim.metrics.count('f.errors')).toBe(1);
    expect(sim.metrics.count('f.outOfOrder')).toBe(1);
    expect(fleet.vehicles[0]!.error).toBeNull();
  });

  it('a report more than 5 m away is shown there at once; 5 m or less is eased', () => {
    const sim = new Simulation({ seed: 1 });
    const fleet = new LiveFleet(sim, { id: 'f' });
    fleet.report({ id: 'a', x: 0, z: 0, yaw: 0 });
    fleet.report({ id: 'a', x: 5.01, z: 0, yaw: 1 });
    fleet.step();
    expect(fleet.vehicles[0]!.pos.x).toBe(5.01);
    expect(fleet.vehicles[0]!.yaw).toBe(1);
    fleet.report({ id: 'a', x: 5.01, z: 3, yaw: 1 }); // 3 m: motion, eased
    fleet.step();
    const z = fleet.vehicles[0]!.pos.z;
    expect(z).toBeGreaterThan(0);
    expect(z).toBeLessThan(3);
    expect(z).toBeCloseTo(3 * (1 - Math.exp(-6 * sim.dt)), 9);
  });
});

describe('fitDistribution', () => {
  it('leaves out a candidate a scenario would not accept (a lognormal whose mean overflows)', () => {
    // Logs from about -345 to 345: the lognormal's mean is exp(345² / 2), Infinity.
    const xs = [1e-150, 1e-100, 1e-50, 1, 1e50, 1e100, 1e150];
    const f = fitDistribution(xs);
    expect(f.candidates.map((c) => Object.keys(c.dist)[0])).not.toContain('lognormal');
    for (const c of f.candidates) expect(checkDist(c.dist, { nonNegative: true })).toBeNull();
    expect(checkDist(f.dist, { nonNegative: true })).toBeNull();
  });

  it('a triangular fit covers the sample and settles near the true ends', () => {
    let seed = 7919;
    const u = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) + 0.5) / 2147483648;
    const tri = (a: number, c: number, b: number) => () => {
      const x = u();
      return x < (c - a) / (b - a) ? a + Math.sqrt(x * (b - a) * (c - a)) : b - Math.sqrt((1 - x) * (b - a) * (b - c));
    };
    let low = 0;
    let inside = 0;
    let sum = 0;
    let worst = 0;
    for (let rep = 0; rep < 6; rep++)
      for (const [a, c, b] of [
        [10, 12, 30],
        [0, 50, 100],
        [20, 40, 45],
      ] as const) {
        const draw = tri(a, c, b);
        const xs = Array.from({ length: 2000 }, draw);
        const f = fitDistribution(xs);
        const k = f.candidates.find((x) => typeof x.dist === 'object' && 'triangular' in x.dist)!;
        const t = (k.dist as { triangular: [number, number, number] }).triangular;
        expect(t[0]).toBeLessThanOrEqual(Math.min(...xs));
        expect(t[2]).toBeGreaterThanOrEqual(Math.max(...xs));
        expect(Object.keys(f.dist)[0]).toBe('triangular');
        // Each end's error as a share of the true range; positive is inside it.
        for (const e of [(t[0] - a) / (b - a), (b - t[2]) / (b - a)]) {
          if (e > 0) inside++;
          sum += Math.abs(e);
          worst = Math.max(worst, Math.abs(e));
        }
        if (k.p < 0.05) low++;
      }
    // Widening by one spacing left all 36 ends inside the true range (mean error 1.0%, worst 4.0%).
    expect(inside).toBeLessThan(18);
    expect(sum / 36).toBeLessThan(0.008);
    expect(worst).toBeLessThan(0.025);
    expect(low).toBeLessThanOrEqual(1);
  });
});
