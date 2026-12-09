// Round-3 gap fixes: scenario diff, event logs, fitting, calibration, observed
// state, shadow mode, live VDA 5050 / MQTT and the assistant benchmark's inputs.
import { describe, expect, it, vi } from 'vitest';
import { runYielding } from './helpers/yielding.js';
import { LiveFleet, Simulation, connectMqtt, connectWebSocket, mqttConnect, vda5050Report } from '../src/core/index.js';
import { diffScenarios } from '../src/ai/diff.js';
import { readEventLog, toOcel } from '../src/data/eventlog.js';
import { fitDistribution } from '../src/data/fit.js';
import { calibrate } from '../src/data/calibrate.js';
import { startFromState } from '../src/data/state.js';
import { ShadowTwin, type Forecast } from '../src/data/shadow.js';
import { runBench } from '../bench/agents/runner.js';
import { mockProvider } from '../bench/agents/providers/mock.js';
import { TASKS } from '../bench/agents/tasks.js';

const mod = (m: string) => import(m) as Promise<any>;
const { spawnSync } = await mod('node:child_process');
const { existsSync, mkdtempSync, readdirSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const proc = (globalThis as any).process;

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

describe('diffScenarios: keys named like Object.prototype members', () => {
  it('a removed toString or constructor key is "removed", an added one "added"', () => {
    const d = diffScenarios({ nodes: [{ id: 'in', load: { data: { toString: 'red' } } }] }, { nodes: [{ id: 'in', load: { data: {} } }] });
    expect(d).toEqual([{ path: 'nodes[id=in].load.data.toString', kind: 'removed', before: 'red' }]);
    const e = diffScenarios({ meta: {} }, { meta: { constructor: 1, hasOwnProperty: 2 } });
    expect(e.map((c) => [c.path, c.kind])).toEqual([
      ['meta.constructor', 'added'],
      ['meta.hasOwnProperty', 'added'],
    ]);
  });
});

describe('readEventLog: JSON that is not OCEL', () => {
  it('is an error naming what was found, not an empty log', () => {
    expect(() => readEventLog('{"foo":1}')).toThrow(/not an OCEL 2\.0 log.*"foo": number/);
    expect(() => readEventLog('{"events":{}}')).toThrow(/not an OCEL 2\.0 log.*"events": object/);
    expect(() => readEventLog('[1]'.replace('[', '{"x":[').concat('}'))).toThrow(/not an OCEL 2\.0 log/);
    expect(readEventLog('{"events":[]}')).toEqual([]);
    expect(() => readEventLog('{"events":')).toThrow(/not valid JSON/);
    expect(() => readEventLog('{"objects":[],"events":[null]}')).toThrow(/events\[0\] is not an event/);
    expect(readEventLog('{"objects":[],"events":[]}')).toEqual([]);
    expect(() => toOcel([], { start: 'not a date' })).toThrow(/start "not a date" is not a date/);
  });
});

describe('fitDistribution: overflow', () => {
  it('samples near the largest number are an error, not {exp: null}', () => {
    expect(() => fitDistribution([1e308, 1e308, 1e308, 1])).toThrow(/too large to fit/);
    expect(() => fitDistribution([-1e308, 1e308])).toThrow(/too large to fit/);
    expect(fitDistribution([1, 2, 3, 4]).dist).toBeDefined();
  });
});

describe('calibrate: targets are checked first', () => {
  it('a NaN observed value is refused naming the target', () => {
    const vars = [{ name: 'servers', path: 'nodes[id=servers].capacity', type: 'int' as const, min: 1, max: 5 }];
    expect(() => calibrate(queue, vars, [{ kpi: 'Time in system', observed: NaN }], { budget: 4, duration: 600 })).toThrow(/targets\[0\] \("Time in system"\): observed must be a finite number, got NaN/);
    expect(() => calibrate(queue, vars, [{ kpi: 'Time in system', observed: 5, weight: -1 }], { budget: 4, duration: 600 })).toThrow(/weight must be a number greater than 0/);
    expect(() => calibrate(queue, vars, [{ kpi: '', observed: 5 }])).toThrow(/targets\[0\]\.kpi/);
  });
});

describe('startFromState: unknown keys', () => {
  it('a misspelt top-level key is an error, not an empty start', () => {
    expect(() => startFromState(queue, { storge: {} } as never)).toThrow(/unknown key "storge" in state/);
    expect(() => startFromState(queue, { tracks: [] } as never)).toThrow(/state\.tracks must be an object/);
    expect(() => startFromState(queue, { down: 'servers' } as never)).toThrow(/state\.down must be a list/);
    expect(startFromState(queue, {}).sim).toBeDefined();
  });
});

describe('ShadowTwin: bad readings', () => {
  const forecast: Forecast = { every: 600, counters: ['out.consumed'], windows: Array.from({ length: 30 }, (_, w) => ({ t: (w + 1) * 600, mean: { 'out.consumed': 20 }, sd: { 'out.consumed': 4 } })) };
  /** Cumulative counts: healthy (20 per window) for 10 windows, then stopped. */
  const run = (bad: (w: number) => number | undefined) => {
    const sh = new ShadowTwin(forecast);
    let total = 0;
    const raised: number[] = [];
    for (let w = 0; w < 20; w++) {
      if (w < 10) total += 20;
      const v = bad(w) ?? total;
      if (sh.observe({ 'out.consumed': v }).length) raised.push(w);
    }
    return { sh, raised };
  };

  it('one NaN reading is skipped and counted; the stoppage still alarms', () => {
    const clean = run(() => undefined);
    expect(clean.raised.length).toBeGreaterThan(0);
    const withNaN = run((w) => (w === 3 ? NaN : undefined));
    expect(withNaN.sh.skipped).toEqual({ 'out.consumed': 1 });
    // The same alarms as without the bad reading: no false alarm at the next good one, and the stoppage is caught.
    expect(withNaN.raised).toEqual(clean.raised);
    expect(withNaN.sh.alarms.every((a) => a.direction === 'low' && a.t > 10 * 600)).toBe(true);
    const withString = run((w) => (w === 12 ? ('x' as never) : undefined));
    expect(withString.raised.length).toBeGreaterThan(0);
  });

  it('checks h, k and the start counts', () => {
    expect(() => new ShadowTwin(forecast, { h: 0 })).toThrow(/h \(the CUSUM threshold\) must be a number greater than 0/);
    expect(() => new ShadowTwin(forecast, { k: NaN })).toThrow(/k \(the CUSUM allowance\)/);
    expect(() => new ShadowTwin(forecast, {}, { 'out.consumed': NaN })).toThrow(/start\.out\.consumed must be a finite number/);
  });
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

describe('live: bad input is dropped and counted, options are checked', () => {
  it('LiveFleet.report(null) and reports without an id are counted as invalid, never thrown', () => {
    const sim = new Simulation({ seed: 1 });
    const fleet = new LiveFleet(sim, { id: 'f' });
    for (const r of [null, undefined, 5, 'x', {}, { id: '' }, { id: {}, x: 0, z: 0, yaw: 0 }]) expect(() => fleet.report(r as never)).not.toThrow();
    expect(sim.metrics.count('f.invalid')).toBe(7);
    fleet.report({ id: 'a', x: 1, z: 2, yaw: 0 });
    expect(fleet.vehicles).toHaveLength(1);
  });

  it('vda5050Report ignores malformed errors, loads and battery instead of throwing', () => {
    const msg = { manufacturer: 'm', serialNumber: '1', agvPosition: { x: 1, y: 2, theta: 0 }, errors: 'boom', loads: 'many', batteryState: { batteryCharge: 'full' } };
    const r = vda5050Report(msg as never)!;
    expect(r).toMatchObject({ id: 'm/1', error: null, loaded: false, battery: null });
    expect(vda5050Report({ ...msg, errors: [null, { errorLevel: 'FATAL', errorType: 'estop' }] } as never)!.error).toBe('estop');
    expect(() => vda5050Report(msg as never, { origin: { x: NaN } })).toThrow(/origin\.x must be a finite number/);
    expect(() => vda5050Report(msg as never, { mapId: 3 as never })).toThrow(/mapId must be a string/);
  });

  it('LiveFleet options are checked, naming the option', () => {
    const sim = new Simulation({ seed: 1 });
    expect(() => new LiveFleet(sim, null as never)).toThrow(/options must be an object/);
    expect(() => new LiveFleet(sim, { id: '' })).toThrow(/id must be a non-empty string/);
    expect(() => new LiveFleet(sim, { id: 'f', max: 2.5 })).toThrow(/LiveFleet "f": max must be a whole number greater than 0/);
    expect(() => new LiveFleet(sim, { id: 'f', staleAfter: -1 })).toThrow(/staleAfter must be a number greater than 0/);
    expect(() => new LiveFleet(sim, { id: 'f', smoothing: NaN })).toThrow(/smoothing/);
    expect(() => new LiveFleet(sim, { id: 'f', kind: 'drone' as never })).toThrow(/kind must be "amr", "agv" or "forklift"/);
  });

  it('keepAlive 0 turns pings off (no PINGREQ flood); bad keepAlive and options throw', () => {
    vi.useFakeTimers();
    try {
      const { sockets, FakeSocket } = fakeSocket();
      const conn = connectMqtt('ws://b', { topics: ['#'], keepAlive: 0, onMessage: () => {}, WebSocket: FakeSocket, reconnect: 0 });
      sockets[0].onopen();
      sockets[0].onmessage({ data: new Uint8Array([0x20, 2, 0, 0]).buffer });
      vi.advanceTimersByTime(200);
      const pings = sockets[0].sent.filter((p: Uint8Array) => p[0] === 0xc0);
      expect(pings).toHaveLength(0);
      conn.close();
    } finally {
      vi.useRealTimers();
    }
    const { FakeSocket } = fakeSocket();
    const opts = { topics: ['#'], onMessage: () => {}, WebSocket: FakeSocket };
    for (const keepAlive of [-1, 1.5, NaN, 70000]) expect(() => connectMqtt('ws://b', { ...opts, keepAlive })).toThrow(/keepAlive must be whole seconds from 0 \(off\) to 65535/);
    expect(() => mqttConnect('c', -5)).toThrow(/keepAlive/);
    expect(() => connectMqtt('ws://b', { ...opts, topics: [] })).toThrow(/topics must be a non-empty list/);
    expect(() => connectMqtt('ws://b', { ...opts, reconnect: -1 })).toThrow(/reconnect must be 0/);
    expect(() => connectMqtt('', opts)).toThrow(/url must be a non-empty string/);
    expect(() => connectWebSocket('ws://b', { onMessage: 'x' as never, WebSocket: FakeSocket })).toThrow(/onMessage must be a function/);
  });
});

describe('assistant benchmark: counts are whole numbers', () => {
  it('runBench refuses a fractional or zero tries', async () => {
    await expect(runBench(TASKS.slice(0, 1), mockProvider(), { tries: 0.4, maxUsd: 1 })).rejects.toThrow(/tries must be a whole number 1 or more, got 0.4/);
    await expect(runBench(TASKS.slice(0, 1), mockProvider(), { tries: 1, maxUsd: 1, concurrency: 0 })).rejects.toThrow(/concurrency must be a whole number/);
  });

  const tsx = new URL('../node_modules/tsx/dist/esm/index.mjs', import.meta.url);
  it.skipIf(!existsSync(tsx))('the CLI exits 1 on --tries 0.4 and writes no report', () => {
    const out = mkdtempSync(join(tmpdir(), 'of3d-bench-'));
    const r = spawnSync(proc.execPath, ['--import', tsx.href, 'bench/agents/cli.ts', '--tries', '0.4', '--tasks', 'conveyors', '--out', out], { encoding: 'utf8', cwd: new URL('..', import.meta.url).pathname });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/--tries must be a whole number 1 or more, not "0.4"/);
    expect(readdirSync(out)).toEqual([]);
  }, 60_000);
});

describe('sanity checks: a reject sink that received nothing', () => {
  it('is not a warning (nothing was rejected), and says so; another idle sink still warns', async () => {
    const { buildScenario } = await import('../src/scenario/index.js');
    const { FlowMonitor, sanityChecks } = await import('../src/ai/checks.js');
    const { readFileSync } = await mod('node:fs');
    const spec = JSON.parse(readFileSync(new URL('../examples/scenarios/fulfilment-centre.json', import.meta.url), 'utf8'));
    const checkOf = async (s: unknown) => {
      const sim = new Simulation({ seed: 3, dt: 0.05 });
      const built = buildScenario(sim, s as never);
      const mon = new FlowMonitor(sim);
      await runYielding(sim, 600); // sim.run, letting the test worker answer: 12 000 steps of the fulfilment centre
      const kpis = Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)]));
      return sanityChecks(sim, mon, kpis).find((c) => c.name === 'sinks reached')!;
    };
    const c = await checkOf(spec);
    expect(c.status).toBe('pass');
    expect(c.detail).toMatch(/reject \(fed only by a sorter's reject chute\) received nothing: no load was rejected/);
    // A plain sink nothing feeds is still a warning (and the reject note comes with it).
    const extra = { ...spec, nodes: [...spec.nodes, { type: 'sink', id: 'lonely' }] };
    const w = await checkOf(extra);
    expect(w.status).toBe('warn');
    expect(w.detail).toMatch(/^Nothing reached lonely:/);
  }, 120_000);
});
