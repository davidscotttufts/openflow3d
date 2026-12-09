// Gaps found in grading: sanity checks on broken models, scenario diffs, event
// log parsing, distribution fitting, observed state, forecasts, fault labels and
// synthetic masks.
import { describe, expect, it } from 'vitest';
import { FlowMonitor, diffScenarios, sanityChecks } from '../src/ai/index.js';
import { Simulation } from '../src/core/index.js';
import { ShadowTwin, TrajectoryRecorder, eventLog, faultIntervals, fitDistribution, forecast, labelFaults, readEventLog, startFromState } from '../src/data/index.js';
import { ksP } from '../src/data/fit.js';
import { buildScenario } from '../src/scenario/index.js';
import { idColour, regionsFromIds } from '../src/synth/index.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';
import { inChild } from './helpers/child.js';
import { runYielding } from './helpers/yielding.js';

const queue = (servers = 2) => ({
  version: 1 as const,
  dt: 0.5,
  nodes: [
    { type: 'source', id: 'in', output: 'q', interval: { exp: 60 } },
    { type: 'track', id: 'q', path: { start: [-40, 0.8, 0], segments: [{ straight: 39.4 }] }, speed: 2, exits: ['servers'] },
    { type: 'station', id: 'servers', position: [0, 0.8, 0], capacity: servers, processTime: { exp: 100 }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
});

function run(spec: unknown, seconds: number, tamper?: (sim: Simulation) => void) {
  const sim = new Simulation({ seed: 1, dt: 0.5 });
  buildScenario(sim, spec as never);
  const monitor = new FlowMonitor(sim);
  tamper?.(sim);
  sim.run(seconds);
  return { sim, monitor, by: Object.fromEntries(sanityChecks(sim, monitor).map((c) => [c.name, c])) };
}

/** run, yielding to the test worker as it runs (for the long runs). */
async function runLong(spec: unknown, seconds: number) {
  const sim = new Simulation({ seed: 1, dt: 0.5 });
  buildScenario(sim, spec as never);
  const monitor = new FlowMonitor(sim);
  await runYielding(sim, seconds);
  return { sim, monitor, by: Object.fromEntries(sanityChecks(sim, monitor).map((c) => [c.name, c])) };
}

describe('sanity checks catch broken models', () => {
  it('a healthy queue passes everything', () => {
    const { by } = run(queue(), 3600);
    for (const c of Object.values(by)) expect(c.status, c.name).toBe('pass');
  });

  it("Little's law runs on a model with loads created at build time (not skipped)", () => {
    // goods-to-person fills its storage while building, before the monitor.
    const { by } = run(goodsToPersonSpec({ stations: 2 }), 900);
    expect(by["Little's law"]!.status).toBe('pass');
  });

  it("Little's law is skipped only when the monitor starts after time 0", () => {
    const sim = new Simulation({ seed: 1, dt: 0.5 });
    buildScenario(sim, queue() as never);
    sim.run(60);
    const m = new FlowMonitor(sim);
    sim.run(600);
    const c = sanityChecks(sim, m).find((x) => x.name === "Little's law")!;
    expect(c.status).toBe('skip');
    expect(c.detail).toMatch(/started at 60 s/);
  });

  it('conservation fails when a sink counts more loads than were created', () => {
    const { sim, monitor } = run(queue(), 1800);
    sim.metrics.inc('out.consumed', sim.loadsCreated + 5);
    expect(sanityChecks(sim, monitor).find((c) => c.name === 'conservation')!.status).toBe('fail');
  });

  it("Little's law fails when loads' recorded times disagree with time in the system", () => {
    const { sim, monitor } = run(queue(), 1800);
    // A load whose recorded creation time is an hour before it entered the system.
    const l = sim.createLoad();
    (l as { createdAt: number }).createdAt -= 3600;
    sim.run(10);
    expect(sanityChecks(sim, monitor).find((c) => c.name === "Little's law")!.status).toBe('fail');
  });

  it('utilisation fails when a part reports more busy time than the run', () => {
    const { by } = run(queue(), 600, (sim) => sim.add({ step() {}, busyTimes: (now: number) => [['broken', now * 1.5]] } as never));
    expect(by.utilisation!.status).toBe('fail');
    expect(by.utilisation!.detail).toMatch(/broken/);
  });

  it('KPIs fail when not finite', () => {
    const { sim, monitor } = run(queue(), 600);
    expect(sanityChecks(sim, monitor, { bad: Number.NaN }).find((c) => c.name === 'KPIs')!.status).toBe('fail');
  });
});

describe('diffScenarios', () => {
  it('quotes keys that contain dots', () => {
    const d = diffScenarios({ a: { 'b.c': 1 } }, { a: { 'b.c': 2 } });
    expect(d).toEqual([{ path: 'a["b.c"]', kind: 'changed', before: 1, after: 2 }]);
    expect(diffScenarios({ 'x y': 1 }, {})[0]!.path).toBe('["x y"]');
  });

  it('matches an empty list against a list with ids by id', () => {
    expect(diffScenarios({ failures: [] }, { failures: [{ id: 'f1', target: 'a' }] })).toEqual([{ path: 'failures[id=f1]', kind: 'added', after: { id: 'f1', target: 'a' } }]);
    expect(diffScenarios({ failures: [{ id: 'f1' }] }, { failures: [] })).toEqual([{ path: 'failures[id=f1]', kind: 'removed', before: { id: 'f1' } }]);
  });

  it('reordering nodes is one order change (order can change results); renaming an id is a remove and an add', () => {
    const a = { nodes: [{ id: 'x', v: 1 }, { id: 'y', v: 2 }] };
    expect(diffScenarios(a, { nodes: [a.nodes[1], a.nodes[0]] })).toEqual([{ path: 'nodes', kind: 'changed', before: ['x', 'y'], after: ['y', 'x'], order: true }]);
    const d = diffScenarios(a, { nodes: [{ id: 'x', v: 1 }, { id: 'z', v: 2 }] });
    expect(d.map((c) => `${c.kind} ${c.path}`)).toEqual(['removed nodes[id=y]', 'added nodes[id=z]']);
  });

  it('lists of plain values change as a whole; lists without ids by index', () => {
    expect(diffScenarios({ seeds: [1, 2] }, { seeds: [1, 3] })).toEqual([{ path: 'seeds', kind: 'changed', before: [1, 2], after: [1, 3] }]);
    expect(diffScenarios({ demand: [{ rate: 1 }] }, { demand: [{ rate: 2 }, { rate: 3 }] }).map((c) => c.path)).toEqual(['demand[0].rate', 'demand[1]']);
  });

  it('identical scenarios have no changes', () => {
    const s = goodsToPersonSpec({ stations: 2 });
    expect(diffScenarios(s, structuredClone(s))).toEqual([]);
  });
});

describe('readEventLog', () => {
  it('reads 500k rows without overflowing the stack', async () => {
    // In a child process (test/helpers/jobs/event-log.ts): seconds of solid work under load.
    const ev = await inChild<{ length: number; first: number; last: number }>(new URL('./helpers/jobs/event-log.ts', import.meta.url), 'read500k');
    expect(ev.length).toBe(500_000);
    expect(ev.first).toBe(0);
    expect(ev.last).toBe(499_999);
  }, 120_000);

  it('reads 300k OCEL events', async () => {
    // In a child process, as above.
    expect(await inChild<number>(new URL('./helpers/jobs/event-log.ts', import.meta.url), 'readOcel300k')).toBe(300_000);
  }, 120_000);

  it('gives the line number of a short row or an unclosed quote', () => {
    expect(() => readEventLog('case,activity,timestamp\n1,a,0\n2,b\n')).toThrow(/line 3/);
    expect(() => readEventLog('case,activity,timestamp\n1,a,0\n2,"b,5\n3,c,6\n')).toThrow(/line 3.*never closed/);
  });

  it('rejects mixed timestamp formats', () => {
    expect(() => readEventLog('case,activity,timestamp\n1,a,5\n1,b,2026-01-01T00:00:10Z\n')).toThrow(/mix seconds \(line 2\) and dates \(line 3\)/);
  });

  it('rebases epoch seconds like dates and keeps small seconds', () => {
    expect(readEventLog('case,activity,timestamp\n1,a,1767225610\n1,b,1767225670\n').map((e) => e.t)).toEqual([0, 60]);
    expect(readEventLog('case,activity,timestamp\n1,a,10\n1,b,70\n').map((e) => e.t)).toEqual([10, 70]);
  });

  it('accepts exponents and detects semicolons and tabs', () => {
    expect(readEventLog('case;activity;timestamp\n1;a;1e3\n1;b;1.5E3\n').map((e) => [e.event, e.t])).toEqual([['a', 1000], ['b', 1500]]);
    expect(readEventLog('case\tactivity\ttimestamp\n1\ta,x\t.5\n')).toEqual([{ t: 0.5, load: '1', kind: 'load', at: '', event: 'a,x' }]);
  });

  it('reads OCEL without objects or events', () => {
    expect(readEventLog(JSON.stringify({ objectTypes: [], eventTypes: [] }))).toEqual([]);
    expect(readEventLog(JSON.stringify({ events: [{ id: 'e1', type: 'a', time: '2026-01-01T00:00:00Z' }] }))).toEqual([{ t: 0, load: '', kind: 'load', at: '', event: 'a' }]);
  });
});

describe('fitDistribution', () => {
  it('the KS p-value is near 1 for a near-perfect fit (small λ)', () => {
    expect(ksP(0.001, 40_000)).toBeGreaterThan(0.99);
    expect(ksP(0.0001, 100)).toBe(1);
    // Exact uniform quantiles fit the uniform perfectly.
    const xs = Array.from({ length: 40_000 }, (_, i) => (i + 0.5) / 40_000);
    const u = fitDistribution(xs).candidates.find((c) => 'uniform' in (c.dist as object))!;
    expect(u.p).toBeGreaterThan(0.99);
  });

  it('the KS p-value matches the Kolmogorov distribution on both sides of the series switch', () => {
    // Q(λ) at λ = 1.0, 1.36 (5%) and 0.5.
    const n = 1e8; // Stephens' factor ≈ √n
    expect(ksP(1.0 / Math.sqrt(n), n)).toBeCloseTo(0.27, 2);
    expect(ksP(1.36 / Math.sqrt(n), n)).toBeCloseTo(0.0495, 3);
    expect(ksP(0.5 / Math.sqrt(n), n)).toBeCloseTo(0.9639, 3);
  });

  it('scores the parameters it reports', () => {
    // Non-negative data whose padded range would start below 0: reported uniform starts at 0.
    const xs = [0.1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];
    const f = fitDistribution(xs);
    const u = f.candidates.find((c) => 'uniform' in (c.dist as object))!;
    const [a, b] = (u.dist as { uniform: [number, number] }).uniform;
    expect(a).toBe(0);
    expect(u.aic).toBeCloseTo(2 * 2 + 2 * xs.length * Math.log(b - a), 6);
    const nrm = f.candidates.find((c) => 'normal' in (c.dist as object))!;
    const [m, sd] = (nrm.dist as { normal: [number, number] }).normal;
    const ll = xs.reduce((s, x) => s - Math.log(sd * Math.sqrt(2 * Math.PI)) - ((x - m) / sd) ** 2 / 2, 0);
    expect(nrm.aic).toBeCloseTo(4 - 2 * ll, 2);
  });

  it('warns below 20 samples', () => {
    expect(fitDistribution([1, 2, 3, 4, 5]).warnings[0]).toMatch(/5 samples/);
    expect(fitDistribution(Array.from({ length: 30 }, (_, i) => i + 1)).warnings).toEqual([]);
  });
});

describe('startFromState and forecast', () => {
  const spec = queue();
  it('rejects a node of the wrong kind', () => {
    expect(() => startFromState(spec, { tracks: { servers: [{ s: 1 }] } })).toThrow(/"servers" is not a track/);
    expect(() => startFromState(spec, { storage: { q: [{}] } })).toThrow(/"q" is not a storage aisle/);
    expect(() => startFromState(spec, { vehicles: { q: [{ index: 0, at: 'a' }] } })).toThrow(/"q" is not a fleet/);
  });

  it('rejects positions that are not finite or off the track', () => {
    expect(() => startFromState(spec, { tracks: { q: [{ s: Number.NaN }] } })).toThrow(/tracks\.q\[0\]\.s = NaN/);
    expect(() => startFromState(spec, { tracks: { q: [{ s: 1 }, { s: 100 }] } })).toThrow(/tracks\.q\[1\]\.s = 100 is outside/);
    expect(() => startFromState(spec, { tracks: { q: [{ s: -1 }] } })).toThrow(/outside/);
    expect(() => startFromState(spec, { tracks: { q: [{ s: 5 }] } })).not.toThrow();
  });

  it('forecast rejects a non-positive window or a horizon shorter than one', () => {
    expect(() => forecast(spec, {}, { every: 0, horizon: 600 })).toThrow(/every must be a positive/);
    expect(() => forecast(spec, {}, { every: -5, horizon: 600 })).toThrow(/every/);
    expect(() => forecast(spec, {}, { every: 600, horizon: 300 })).toThrow(/at least one window/);
    const f = forecast(spec, {}, { every: 300, horizon: 600, seeds: [1, 2] });
    expect(f.windows).toHaveLength(2);
    expect(new ShadowTwin(f).observe({ 'out.consumed': 3 })).toEqual([]);
  });
});

describe('labelFaults', () => {
  it('matches the brute-force labelling, also for unsorted events and open intervals', () => {
    const intervals = [
      { target: 'b', from: 5, to: 20 },
      { target: 'a/lift/0', from: 0, to: 10 },
      { target: 'c', from: 15, to: null },
      { target: 'a', from: 30, to: 31 },
    ];
    const events = [35, 0, 10, 4.9, 15, 30, 19.99, 20, 100].map((t, i) => ({ t, load: String(i), kind: 'tote', at: i % 2 ? 'a' : 'b', event: 'x' }));
    const brute = events.map((e) => {
      const faults = intervals.filter((f) => e.t >= f.from && (f.to === null || e.t < f.to)).map((f) => f.target);
      return { ...e, faults, atFault: faults.some((f) => f === e.at || f.startsWith(`${e.at}/`)) };
    });
    expect(labelFaults(events, intervals)).toEqual(brute);
  });

  it('labels 200k events against 20k intervals quickly', () => {
    const intervals = Array.from({ length: 20_000 }, (_, i) => ({ target: `p${i % 50}`, from: i * 10, to: i * 10 + 5 }));
    const events = Array.from({ length: 200_000 }, (_, i) => ({ t: i, load: '1', kind: 'tote', at: 'p1', event: 'x' }));
    const t0 = performance.now();
    const out = labelFaults(events, intervals);
    expect(performance.now() - t0).toBeLessThan(5000);
    expect(out.filter((e) => e.faults.length).length).toBe(100_000);
  }, 60_000);

  it('the docs export example runs: trajectories as CSV, labelled events as JSON Lines', () => {
    const sim = new Simulation({ seed: 1, dt: 0.5, recordHistory: true });
    buildScenario(sim, goodsToPersonSpec({ stations: 2 }) as never);
    const rec = new TrajectoryRecorder(sim, 1);
    sim.run(60);
    const cols = ['t', 'agent', 'kind', 'x', 'y', 'z', 'yaw', 'state', 'load'] as const;
    const csv = [cols.join(','), ...rec.points.map((p) => cols.map((c) => p[c] ?? '').join(','))].join('\n');
    expect(csv.split('\n')[0]).toBe(cols.join(','));
    const jsonl = labelFaults(eventLog(sim), faultIntervals(sim)).map((e) => JSON.stringify(e)).join('\n');
    expect(JSON.parse(jsonl.split('\n')[0]!)).toHaveProperty('faults');
  });
});

describe('regionsFromIds', () => {
  /** The previous per-id implementation, as a reference. */
  function reference(ids: Int32Array, width: number, height: number, id: number): number[] {
    const counts: number[] = [];
    let inside = false;
    let run = 0;
    for (let x = 0; x < width; x++)
      for (let y = 0; y < height; y++) {
        const on = ids[y * width + x] === id;
        if (on !== inside) (counts.push(run), (run = 0), (inside = on));
        run++;
      }
    counts.push(run);
    return counts;
  }

  it('one column pass gives the same RLE as one pass per id', () => {
    const width = 37;
    const height = 23;
    const px = new Uint8Array(width * height * 4);
    const ids = new Int32Array(width * height).fill(-1);
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < width * height; i++) {
      const id = rnd() < 0.4 ? -1 : Math.floor(rnd() * 6);
      if (id < 0) continue;
      ids[i] = id;
      px.set(idColour(id), i * 4);
    }
    // The last pixel in column-major order (bottom-right) belongs to an id: its run ends at the image's end.
    ids[width * height - 1] = 2;
    px.set(idColour(2), (width * height - 1) * 4);
    const regions = regionsFromIds(px, width, height);
    expect(regions.length).toBeGreaterThan(3);
    for (const r of regions) {
      expect(r.rle.counts).toEqual(reference(ids, width, height, r.id));
      expect(r.rle.counts.reduce((a, b) => a + b, 0)).toBe(width * height);
    }
  });
});

describe("Little's law with loads leaving through other equipment", () => {
  it('counts loads removed by any equipment, with their time in the system', async () => {
    const { fulfilmentCentreSpec } = await import('../examples/scenarios/fulfilment-centre.js');
    const { sim, by } = await runLong(fulfilmentCentreSpec(), 1800);
    const sinks = [...sim.nodes].filter((n) => n.constructor.name === 'Sink').reduce((a, n) => a + sim.metrics.count(`${n.id}.consumed`), 0);
    expect(sim.loadsRemoved).toBe(sim.loadsCreated - sim.loadCount);
    expect(sim.loadsRemoved).toBeGreaterThan(sinks);
    expect(sim.removedLoadSeconds).toBeGreaterThan(0);
    expect(by["Little's law"]!.status).toBe('pass');
    expect(by["Little's law"]!.detail).toMatch(/other than sinks/);
  }, 60_000);

  it('removing a load twice counts it once', () => {
    const sim = new Simulation({ seed: 1, dt: 0.5 });
    const l = sim.createLoad();
    sim.run(10);
    sim.removeLoad(l);
    sim.removeLoad(l);
    expect(sim.loadsRemoved).toBe(1);
    expect(sim.removedLoadSeconds).toBe(10);
  });
});

describe('diff paths round-trip through applyVariables', () => {
  it('quoted keys and quoted ids', async () => {
    const { applyVariables } = await import('../src/ai/index.js');
    const before = { version: 1, meta: { 'b.c': 1, 'x[0]': 2, plain: 3 }, nodes: [{ id: 'a]b', capacity: 1 }, { id: 'q"r', capacity: 2 }, { id: 'ok', capacity: 3 }] };
    const after = { version: 1, meta: { 'b.c': 10, 'x[0]': 20, plain: 30 }, nodes: [{ id: 'a]b', capacity: 11 }, { id: 'q"r', capacity: 12 }, { id: 'ok', capacity: 13 }] };
    const changes = diffScenarios(before, after);
    expect(changes.map((c) => c.path)).toEqual(['meta["b.c"]', 'meta["x[0]"]', 'meta.plain', 'nodes[id="a]b"].capacity', 'nodes[id="q\\"r"].capacity', 'nodes[id=ok].capacity']);
    const vars = changes.map((c, i) => ({ name: `v${i}`, path: c.path, type: 'float' as const, min: -1e9, max: 1e9 }));
    const applied = applyVariables(before, vars, changes.map((c) => c.after as number));
    expect(applied).toEqual(after);
    expect(diffScenarios(applied, after)).toEqual([]);
    // A top-level quoted key, and a malformed quote is still an error.
    expect(applyVariables({ 'a.b': 1 }, [{ name: 'x', path: '["a.b"]', type: 'float', min: 0, max: 9 }], [5])).toEqual({ 'a.b': 5 });
    expect(() => applyVariables({ a: 1 }, [{ name: 'x', path: 'a["b', type: 'float', min: 0, max: 9 }], [5])).toThrow(/Bad path/);
  });
});
