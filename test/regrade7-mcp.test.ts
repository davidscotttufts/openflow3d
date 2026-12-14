// Fixes from the seventh independent grading of the MCP server, data and live
// modules: prove_scenario held to the duration limit, a cap on plain tool calls
// waiting or running, list_equipment refusing an unknown class and answering on
// the quick worker, a link title cut with notice, list_scenarios saying when a
// deep folder was left out, the __proto__ check at any depth, fits of
// small-scale samples, a byte-order mark and a JSON list in readEventLog, the
// shadow-mode figures re-measured, MQTT `open` only after CONNACK and its
// receive buffer, and LiveFleet ids 1 and "1" as one vehicle.
import { describe, expect, it } from 'vitest';
import { LiveFleet, Simulation, buildScenario, connectMqtt } from '../src/core/index.js';
import { ShadowTwin, fitDistribution, forecast, readEventLog } from '../src/data/index.js';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const { spawn } = await mod('node:child_process');
const { createInterface } = await mod('node:readline');
const { mkdtempSync, writeFileSync, mkdirSync, rmSync } = await mod('node:fs');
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
const variables = [{ name: 'servers', path: 'nodes[id=servers].capacity', type: 'int', min: 1, max: 8 }];
/** A call that runs for minutes (the track steps every 0.5 s): cancelled at the end of each test. */
const tracked = {
  ...queue,
  nodes: [
    { type: 'source', id: 'in', output: 'q', interval: { exp: 60 } },
    { type: 'track', id: 'q', path: { start: [0, 0.8, 0], segments: [{ straight: 30 }] }, speed: 1, exits: ['servers'] },
    { type: 'station', id: 'servers', position: [31, 0.8, 0], capacity: 3, processTime: { exp: 150 }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
};
const slow = (seed: number) => ({ name: 'optimize', arguments: { scenario: tracked, variables, duration: 160 * 3600, budget: 300, seeds: [1, 2, 3], seed } });

function server(cwd: string = root, env: Record<string, string> = {}) {
  const p = spawn(proc.execPath, [`${root}/bin/openflow3d-mcp.mjs`], { cwd, stdio: ['pipe', 'pipe', 'inherit'], env: { ...proc.env, ...env } });
  const waiting = new Map<unknown, (m: unknown) => void>();
  createInterface({ input: p.stdout, crlfDelay: Infinity }).on('line', (l: string) => {
    const m = JSON.parse(l);
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  });
  let next = 1;
  const send = (method: string, params: unknown = {}) => {
    const id = next++;
    const reply = new Promise<any>((resolve) => waiting.set(id, resolve));
    p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return { id, reply };
  };
  const call = (method: string, params: unknown = {}) => send(method, params).reply;
  const cancel = (requestId: number) => p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } })}\n`);
  return { send, call, cancel, close: () => p.kill() };
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('MCP: limits', () => {
  it.skipIf(!built)("prove_scenario refuses a scenario whose own duration is over the server's limit, as run_scenario does", async () => {
    const s = server(root, { OPENFLOW3D_MCP_MAX_DURATION: '500' });
    try {
      const long = { ...queue, duration: 1000 };
      for (const name of ['run_scenario', 'prove_scenario']) {
        const r = (await s.call('tools/call', { name, arguments: { scenario: long, ...(name === 'prove_scenario' ? { seeds: [1, 2] } : {}) } })).result;
        expect(r.isError, name).toBe(true);
        expect(r.content[0].text).toMatch(/The scenario's duration \(1000 s\) is over this server's limit of 500 s/);
      }
      // Within the limit it runs, with the scenario's duration.
      const ok = (await s.call('tools/call', { name: 'prove_scenario', arguments: { scenario: { ...queue, duration: 400 }, seeds: [1, 2] } })).result;
      expect(ok.isError).toBeUndefined();
      expect(ok.structuredContent.settings.duration).toBe(400);
    } finally {
      s.close();
    }
  }, 120_000);

  it.skipIf(!built)('caps plain tool calls waiting or running with a JSON-RPC error naming the limit; main-thread tools still answer', async () => {
    const s = server(root, { OPENFLOW3D_MCP_MAX_CALLS: '2' });
    try {
      const a = s.send('tools/call', slow(1));
      const b = s.send('tools/call', slow(2));
      const c = await s.call('tools/call', slow(3));
      expect(c.error.code).toBe(-32000);
      expect(c.error.message).toMatch(/Server busy: 2 tool calls are already waiting or running, this server's limit \(set OPENFLOW3D_MCP_MAX_CALLS/);
      // A quick tool counts too; tools on the main thread don't.
      expect((await s.call('tools/call', { name: 'validate_scenario', arguments: { scenario: queue } })).error.code).toBe(-32000);
      expect((await s.call('tools/call', { name: 'list_policies', arguments: {} })).result.isError).toBeUndefined();
      // A cancel frees a slot.
      s.cancel(a.id);
      let v: any;
      for (let i = 0; i < 50; i++) {
        v = await s.call('tools/call', { name: 'validate_scenario', arguments: { scenario: queue } });
        if (!v.error) break;
        await pause(100);
      }
      expect(v.result.structuredContent.valid).toBe(true);
      s.cancel(b.id);
    } finally {
      s.close();
    }
  }, 60_000);

  it.skipIf(!built)('a bad OPENFLOW3D_MCP_MAX_CALLS stops the server at start, naming it', async () => {
    const { spawnSync } = await mod('node:child_process');
    const r = spawnSync(proc.execPath, [`${root}/bin/openflow3d-mcp.mjs`], { input: '', encoding: 'utf8', env: { ...proc.env, OPENFLOW3D_MCP_MAX_CALLS: '1.5' } });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/^openflow3d-mcp: OPENFLOW3D_MCP_MAX_CALLS is a count and must be a whole number, not "1\.5"\n$/);
  });

  it.skipIf(!built)('finds __proto__ in the arguments at any depth (the depth limit may be raised to 10000)', async () => {
    const { checkArguments } = await mcp();
    let deep: any = JSON.parse('{"__proto__": 1}');
    for (let i = 0; i < 200; i++) deep = { a: deep };
    expect(() => checkArguments('run_scenario', { scenario: { ...queue, extra: deep } })).toThrow(/scenario\.extra(\.a){200}\.__proto__: this key is not allowed/);
    // A list 20 000 deep is walked without recursion.
    let list: any = [];
    for (let i = 0; i < 20_000; i++) list = [list];
    expect(() => checkArguments('validate_scenario', { scenario: { ...queue, list } })).not.toThrow();
  });
});

describe('MCP: equipment tools', () => {
  it.skipIf(!built)('list_equipment refuses an unknown class with "did you mean"; a known class filters', async () => {
    const { handlers } = await mcp();
    await expect(handlers.list_equipment({ class: 'conveyer' })).rejects.toThrow(/class: unknown OpenEBF class "conveyer" \(did you mean "conveyor"\?\) \(classes: conveyor, station, /);
    const r = await handlers.list_equipment({ class: 'conveyor' });
    expect(r.records.length).toBeGreaterThan(0);
  });

  it.skipIf(!built)('list_equipment answers while every long-run worker is busy (it and apply_equipment run on the quick worker)', async () => {
    const s = server();
    try {
      const busy = [1, 2, 3, 4, 5].map((seed) => s.send('tools/call', slow(seed)));
      await pause(300);
      const t0 = Date.now();
      const r = (await s.call('tools/call', { name: 'list_equipment', arguments: {} })).result;
      expect(r.structuredContent.records.length).toBeGreaterThan(0);
      expect(Date.now() - t0).toBeLessThan(10_000);
      for (const b of busy) s.cancel(b.id);
    } finally {
      s.close();
    }
  }, 30_000);
});

describe('MCP: show_scenario and list_scenarios', () => {
  it.skipIf(!built)('says when the link cuts a long title', async () => {
    const s = server();
    try {
      const long = 'T'.repeat(250);
      const r = (await s.call('tools/call', { name: 'show_scenario', arguments: { scenario: queue, title: long } })).result;
      expect(r.structuredContent.link).toMatch(/^https:/);
      expect(r.structuredContent.scene.title).toBe(long);
      expect(r.structuredContent.linkTitleCut).toBe("The link shows only the first 200 of the title's 250 characters; the view in the chat shows all of it.");
      expect(r.content[0].text).toContain('first 200 of the title');
      const short = (await s.call('tools/call', { name: 'show_scenario', arguments: { scenario: queue, title: 'Short' } })).result;
      expect(short.structuredContent.linkTitleCut).toBeUndefined();
    } finally {
      s.close();
    }
  }, 60_000);

  it.skipIf(!built)('list_scenarios sets truncated when a folder past 8 levels holds something to look at', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'of3d-deep-'));
    try {
      writeFileSync(join(dir, 'top.json'), JSON.stringify(queue));
      const deep = join(dir, ...'abcdefghij'.split(''));
      mkdirSync(deep, { recursive: true });
      writeFileSync(join(deep, 'deep.json'), JSON.stringify(queue));
      const s = server(dir);
      try {
        const r = (await s.call('tools/call', { name: 'list_scenarios', arguments: {} })).result.structuredContent;
        expect(r.scenarios).toEqual(['top.json']);
        expect(r.truncated).toBe(true);
      } finally {
        s.close();
      }
      // Nothing to look at down there (a text file only, 9 levels down): not truncated.
      rmSync(deep, { recursive: true });
      writeFileSync(join(dir, ...'abcdefghi'.split(''), 'notes.txt'), 'x');
      const s2 = server(dir);
      try {
        const r = (await s2.call('tools/call', { name: 'list_scenarios', arguments: {} })).result.structuredContent;
        expect(r.scenarios).toEqual(['top.json']);
        expect(r.truncated).toBe(false);
      } finally {
        s2.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('fitDistribution keeps small-scale fits', () => {
  it('fits samples of about 4e-5 with four significant figures, never { exp: 0 }', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const xs = Array.from({ length: 2000 }, () => -Math.log(rnd()) * 40 * 1e-6);
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    const f = fitDistribution(xs);
    expect(Object.keys(f.dist)).toEqual(['exp']);
    const m = (f.dist as { exp: number }).exp;
    expect(Math.abs(m - mean) / mean).toBeLessThan(1e-3);
    // Every parameter of every candidate keeps its scale (none rounds to 0 unless it is 0).
    for (const c of f.candidates) for (const v of Object.values(c.dist).flat() as number[]) if (v !== 0) expect(Math.abs(v)).toBeGreaterThan(1e-7);
    // At ordinary scales the rounding is four decimals, as before.
    const n = fitDistribution(Array.from({ length: 50 }, (_, i) => 100 + (i % 7) * 1.23456789));
    for (const c of n.candidates) for (const v of Object.values(c.dist).flat() as number[]) expect(Math.round(v * 1e4) / 1e4).toBe(v);
  });
});

describe('readEventLog', () => {
  it('drops a byte-order mark before parsing the CSV', () => {
    // A BOM, then a blank line before the header: the BOM alone used to be read as the header.
    expect(readEventLog('﻿\nt,load,at,event\n0,1,a,enter\n')).toEqual([{ t: 0, load: '1', kind: 'load', at: 'a', event: 'enter' }]);
    expect(readEventLog('﻿t;load;at;event\n0;1;a;enter\n')).toEqual([{ t: 0, load: '1', kind: 'load', at: 'a', event: 'enter' }]);
  });

  it('a JSON list is an error saying so, not "no t column"', () => {
    expect(() => readEventLog('[1, 2]')).toThrow(/this JSON is a list, not an OCEL 2\.0 log/);
    // A CSV whose first header starts with "[" is still a CSV.
    expect(readEventLog('[t],t,load,event\nx,0,1,enter\n')).toEqual([{ t: 0, load: '1', kind: 'load', at: '', event: 'enter' }]);
  });
});

describe('shadow mode: the documented figures', () => {
  it('one false alarm in 120 healthy six-hour runs; every stoppage of 60 caught within 30 minutes', () => {
    const spec = {
      version: 1 as const,
      dt: 0.5,
      nodes: [
        { type: 'source', id: 'in', output: 'q', interval: { exp: 60 } },
        { type: 'track', id: 'q', path: { start: [-40, 0.8, 0], segments: [{ straight: 39.4 }] }, speed: 2, exits: ['servers'] },
        { type: 'station', id: 'servers', position: [0, 0.8, 0], capacity: 3, processTime: { exp: 150 }, output: 'out' },
        { type: 'sink', id: 'out' },
      ],
      kpis: [{ name: 'Served / h', rate: 'out.consumed' }],
    };
    const fc = forecast(spec as never, {}, { horizon: 6 * 3600, every: 600 });
    const live = (seed: number, fault?: number) => {
      const s = fault === undefined ? spec : { ...spec, failures: [{ target: 'servers', at: fault, duration: 6 * 3600 }] };
      const sim = new Simulation({ seed, dt: 0.5 });
      buildScenario(sim, s as never);
      const twin = new ShadowTwin(fc);
      for (let w = 0; w < fc.windows.length; w++) {
        sim.run(fc.every);
        twin.observe({ 'out.consumed': sim.metrics.count('out.consumed') });
      }
      return twin.alarms;
    };
    const sets = [1, 301, 1001];
    const falseAlarms: number[] = [];
    const delays: number[] = [];
    for (const start of sets) {
      for (let seed = start; seed < start + 40; seed++) if (live(seed).length) falseAlarms.push(seed);
      for (let seed = start + 1000; seed < start + 1020; seed++) {
        const first = live(seed, 3 * 3600).find((a) => a.t > 3 * 3600 && a.direction === 'low');
        delays.push(first ? first.t - 3 * 3600 : Infinity);
      }
    }
    expect(falseAlarms).toEqual([36]);
    expect(delays.length).toBe(60);
    expect(Math.max(...delays)).toBeLessThanOrEqual(1800);
  }, 120_000);
});

describe('live: MQTT and LiveFleet', () => {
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
  const frame = (b: number[] | Uint8Array) => ({ data: new Uint8Array(b).buffer });

  it('open is true only once the broker accepts (CONNACK), and false when it refuses', () => {
    const { sockets, FakeSocket } = fakeSocket();
    const ok = connectMqtt('ws://b', { topics: ['a'], onMessage: () => {}, WebSocket: FakeSocket, reconnect: 0, keepAlive: 0 });
    sockets[0].onopen?.({});
    expect(ok.open).toBe(false);
    sockets[0].onmessage(frame([0x20, 2, 0, 0]));
    expect(ok.open).toBe(true);
    ok.close();
    expect(ok.open).toBe(false);
    const refused = connectMqtt('ws://b', { topics: ['a'], onMessage: () => {}, WebSocket: FakeSocket, reconnect: 0, keepAlive: 0 });
    sockets[1].onopen?.({});
    sockets[1].onmessage(frame([0x20, 2, 0, 5]));
    expect(refused.open).toBe(false);
  });

  it('a large packet in small frames arrives whole, without copying the pending bytes for every frame', () => {
    const { sockets, FakeSocket } = fakeSocket();
    const got: [string, unknown][] = [];
    const c = connectMqtt('ws://b', { topics: ['a'], onMessage: (t, p) => got.push([t, p]), WebSocket: FakeSocket, reconnect: 0, keepAlive: 0 });
    const ws = sockets[0];
    ws.onmessage(frame([0x20, 2, 0, 0]));
    // A PUBLISH of 8 MiB on topic "a" (JSON: a string), sent 256 bytes a frame, then a small one after it.
    const text = `"${'x'.repeat(8 * 1024 * 1024)}"`;
    const body = new Uint8Array(2 + 1 + text.length);
    body.set([0, 1, 97]);
    for (let i = 0; i < text.length; i++) body[3 + i] = text.charCodeAt(i);
    const len: number[] = [];
    let n = body.length;
    do {
      let b = n % 128;
      n = Math.floor(n / 128);
      if (n > 0) b |= 128;
      len.push(b);
    } while (n > 0);
    const pkt = new Uint8Array([0x30, ...len]);
    const all = new Uint8Array(pkt.length + body.length);
    all.set(pkt);
    all.set(body, pkt.length);
    const t0 = Date.now();
    for (let i = 0; i < all.length; i += 256) ws.onmessage(frame(all.subarray(i, i + 256)));
    ws.onmessage(frame([0x30, 6, 0, 1, 97, 0x31, 0x32, 0x33]));
    const ms = Date.now() - t0;
    expect(got.length).toBe(2);
    expect((got[0]![1] as string).length).toBe(8 * 1024 * 1024);
    expect(got[1]).toEqual(['a', 123]);
    // Copying the pending bytes on every frame is about 140 GB here (about 6 s on
    // a fast laptop); appending is tens of milliseconds.
    expect(ms).toBeLessThan(1500);
    c.close();
  }, 120_000);

  it('ids 1 and "1" are one vehicle, shown with the id "1"', () => {
    const sim = new Simulation({ seed: 1 });
    const fleet = new LiveFleet(sim, { id: 'amr', max: 1 });
    fleet.report({ id: 1 as never, x: 0, z: 0, yaw: 0 });
    fleet.report({ id: '1', x: 1, z: 0, yaw: 0 });
    expect(sim.metrics.count('amr.dropped')).toBe(0);
    expect(fleet.vehicles.map((v) => v.id)).toEqual(['1']);
  });
});
