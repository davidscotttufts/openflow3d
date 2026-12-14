// Round-8 fixes from the eighth grading of the MCP server, data and live
// modules: the sandbox checks the file a link leads to (a link "a.json" to
// ".env" is refused), the kpi_series default interval never exceeds the run,
// and fail-closed checks in vda5050Topic (unknown keys), vda5050Report (an
// empty mapId), LiveFleet.report (driving, loaded and info of the wrong type)
// and ShadowTwin (null options). Also a second MQTT QoS 1 PUBACK test, on two
// PUBLISH packets joined in one frame.
import { describe, expect, it } from 'vitest';
import { LiveFleet, Simulation, connectMqtt, vda5050Report, vda5050Topic } from '../src/core/index.js';
import { ShadowTwin, forecast } from '../src/data/index.js';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const { spawn } = await mod('node:child_process');
const { createInterface } = await mod('node:readline');
const { mkdtempSync, writeFileSync, rmSync, symlinkSync, mkdirSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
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

describe('path sandbox: the rules hold for the file a link leads to', () => {
  it.skipIf(!built)('a .json link to .env, to a folder or to a .txt file is refused; a .json link to a scenario still works', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'of3d-r8-'));
    try {
      writeFileSync(join(dir, '.env'), 'SECRET=topsecret\n');
      writeFileSync(join(dir, 'notes.txt'), '{"version":1,"nodes":[]}');
      writeFileSync(join(dir, 'real.json'), JSON.stringify(queue));
      mkdirSync(join(dir, 'sub.json'));
      symlinkSync(join(dir, '.env'), join(dir, 'env-link.json'));
      symlinkSync(join(dir, 'notes.txt'), join(dir, 'txt-link.json'));
      symlinkSync(join(dir, 'real.json'), join(dir, 'good-link.json'));
      const s = server(dir);
      try {
        for (const path of ['env-link.json', 'txt-link.json']) {
          const r = await s.call('tools/call', { name: 'validate_scenario', arguments: { path } });
          const t = text(r);
          expect(t).toMatch(/only \.json files can be read \(a link must lead to a \.json file\)/);
          expect(t).not.toMatch(/not valid JSON|topsecret/);
        }
        // A folder named .json is not a file.
        expect(text(await s.call('tools/call', { name: 'validate_scenario', arguments: { path: 'sub.json' } }))).toMatch(/no such \.json file under the server's working directory/);
        // The library argument goes through the same reader.
        expect(text(await s.call('tools/call', { name: 'list_equipment', arguments: { library: 'env-link.json' } }))).toMatch(/only \.json files can be read/);
        const ok = await s.call('tools/call', { name: 'validate_scenario', arguments: { path: 'good-link.json' } });
        expect(ok.result.isError).toBeFalsy();
      } finally {
        s.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('kpi_series default interval', () => {
  it.skipIf(!built)('is never longer than the run', async () => {
    const { handlers } = await mcp();
    const short = await handlers.kpi_series({ scenario: queue, duration: 30 });
    expect(short.every).toBe(30);
    expect(short.rows.map((x: { t: number }) => x.t)).toEqual([30]);
    // Unchanged for runs of 60 s and more.
    expect((await handlers.kpi_series({ scenario: queue, duration: 3600 })).every).toBe(60);
    expect((await handlers.kpi_series({ scenario: queue, duration: 60 })).every).toBe(60);
  }, 60_000);
});

describe('VDA 5050 helpers fail closed', () => {
  it('vda5050Topic refuses an unknown key instead of subscribing to every vehicle', () => {
    expect(() => vda5050Topic({ serial: 'x' } as any)).toThrow(/vda5050Topic: unknown option "serial".*serialNumber/);
    expect(() => vda5050Topic(null as any)).toThrow(/options must be an object/);
    expect(vda5050Topic({ serialNumber: 'x' })).toBe('uagv/v2/+/x/state');
    expect(vda5050Topic()).toBe('uagv/v2/+/+/state');
  });

  it("vda5050Report refuses mapId '' instead of turning the map filter off", () => {
    const msg = { serialNumber: 's', agvPosition: { x: 1, y: 2, theta: 0, mapId: 'other', positionInitialized: true } };
    expect(() => vda5050Report(msg as any, { mapId: '' })).toThrow(/vda5050Report: mapId must be a string, and not empty: got ""/);
    expect(vda5050Report(msg as any, { mapId: 'hall' })).toBeNull();
    expect(vda5050Report(msg as any, { mapId: 'other' })).not.toBeNull();
  });
});

describe('LiveFleet.report counts wrongly typed fields as invalid', () => {
  it('driving or loaded not true/false, or info not an object, is dropped and counted', () => {
    const sim = new Simulation({ dt: 0.1 });
    const fleet = new LiveFleet(sim, { id: 'f' });
    const base = { id: 'a', x: 0, z: 0, yaw: 0 };
    fleet.report({ ...base, driving: 'no' } as any);
    fleet.report({ ...base, loaded: 1 } as any);
    fleet.report({ ...base, info: 5 } as any);
    fleet.report({ ...base, info: [1] } as any);
    fleet.report({ ...base, info: null } as any);
    expect(sim.metrics.count('f.invalid')).toBe(5);
    expect(fleet.vehicles).toHaveLength(0);
    fleet.report({ ...base, driving: true, loaded: false, info: { orderId: 'o1' } });
    expect(sim.metrics.count('f.invalid')).toBe(5);
    expect(fleet.vehicles[0]!.driving).toBe(true);
    expect(fleet.vehicles[0]!.info).toEqual({ orderId: 'o1' });
  });
});

describe('ShadowTwin options', () => {
  it('null options give a clear error, not a TypeError', () => {
    const f = forecast(queue as any, {}, { horizon: 3600, every: 600, seeds: [1, 2] });
    expect(() => new ShadowTwin(f, null as any)).toThrow(/^ShadowTwin: options must be an object \{ k, h \}$/);
    expect(() => new ShadowTwin(f, [] as any)).toThrow(/options must be an object/);
    expect(() => new ShadowTwin(f, {})).not.toThrow();
  });
});

describe('MQTT QoS 1', () => {
  it('acknowledges each of two QoS 1 PUBLISH packets joined in one frame', () => {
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
    const got: unknown[] = [];
    const conn = connectMqtt('ws://b', { topics: ['#'], onMessage: (_t, p) => got.push(p), WebSocket: FakeSocket as any, reconnect: 0, keepAlive: 0 });
    sockets[0].onopen();
    sockets[0].onmessage({ data: new Uint8Array([0x20, 2, 0, 0]).buffer });
    const before = sockets[0].sent.length;
    const pub = (id: number, json: string) => {
      const body = [0, 1, 116, id >> 8, id & 255, ...new TextEncoder().encode(json)];
      return [0x32, body.length, ...body];
    };
    sockets[0].onmessage({ data: new Uint8Array([...pub(77, '{"a":1}'), ...pub(0x0102, '{"a":2}')]).buffer });
    expect(got).toEqual([{ a: 1 }, { a: 2 }]);
    expect(sockets[0].sent.slice(before).map((d: Uint8Array) => [...d])).toEqual([
      [0x40, 2, 0, 77],
      [0x40, 2, 1, 2],
    ]);
    conn.close();
  });
});
