// Phase 5 of the AI roadmap: event logs, fitting, calibration, observed state, shadow mode.
import { describe, expect, it } from 'vitest';
import { Rng, Simulation, historyCSV } from '../src/core/index.js';
import { buildScenario } from '../src/scenario/index.js';
import { ShadowTwin, calibrate, durations, eventLog, fitDistribution, forecast, interarrivals, readEventLog, startFromState, toOcel, toXes } from '../src/data/index.js';

import { distributionCentreSpec } from '../examples/scenarios/distribution-centre.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';

/** Poisson arrivals (mean `interval` s) through a buffer conveyor to `servers` exponential servers (mean 150 s). */
const queue = (interval = 60, servers = 3) => ({
  version: 1 as const,
  dt: 0.5,
  nodes: [
    { type: 'source', id: 'in', output: 'q', interval: { exp: interval } },
    { type: 'track', id: 'q', path: { start: [-40, 0.8, 0], segments: [{ straight: 39.4 }] }, speed: 2, exits: ['servers'] },
    { type: 'station', id: 'servers', position: [0, 0.8, 0], capacity: servers, processTime: { exp: 150 }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [
    { name: 'Served / h', rate: 'out.consumed' },
    { name: 'Time in system', mean: 'out.timeInSystem' },
  ],
});

function recorded(spec: unknown, seconds: number, seed = 1) {
  const sim = new Simulation({ seed, dt: 0.5, recordHistory: true });
  buildScenario(sim, spec as never);
  sim.run(seconds);
  return sim;
}

describe('event logs', () => {
  it('OCEL 2.0 and XES exports, and reading logs back', () => {
    const sim = recorded(goodsToPersonSpec({ stations: 2 }), 600);
    const log = eventLog(sim);
    expect(log.length).toBeGreaterThan(500);
    const ocel = toOcel(log, { start: '2026-03-02T06:00:00Z' });
    expect(ocel.events).toHaveLength(log.length);
    expect(new Set(ocel.objects.map((o) => o.id)).size).toBe(ocel.objects.length);
    expect(ocel.events.every((e) => e.relationships.length === 2 && e.time.startsWith('2026-03-02T0'))).toBe(true);
    expect(ocel.objectTypes.map((t) => t.name)).toContain('equipment');
    // Round trip through JSON: same events, times to the millisecond.
    const back = readEventLog(JSON.stringify(ocel));
    const t0 = Math.min(...log.map((e) => e.t));
    expect(back.map((e) => [e.load, e.at, e.event])).toEqual(log.map((e) => [e.load, e.at, e.event]));
    back.forEach((e, i) => expect(e.t).toBeCloseTo(log[i]!.t - t0, 3));
    const xes = toXes(log);
    expect(xes.match(/<trace>/g)!.length).toBe(new Set(log.map((e) => e.load)).size);
    expect(xes.match(/<event>/g)!.length).toBe(log.length);
    // CSV from historyCSV reads back too.
    expect(readEventLog(historyCSV(sim))).toHaveLength(log.length);
    expect(readEventLog('case,activity,timestamp,resource\n7,arrive,2026-01-01T00:00:10Z,in\n7,leave,2026-01-01T00:01:10Z,out\n')).toEqual([
      { t: 0, load: '7', kind: 'load', at: 'in', event: 'arrive' },
      { t: 60, load: '7', kind: 'load', at: 'out', event: 'leave' },
    ]);
  });

  it('inter-arrival and process times from a log fit the distributions that made them', () => {
    const log = eventLog(recorded(queue(60, 3), 24 * 3600));
    const arrivals = fitDistribution(interarrivals(log, { at: 'in', event: 'created' }));
    expect(arrivals.dist).toHaveProperty('exp');
    expect((arrivals.dist as { exp: number }).exp).toBeGreaterThan(57);
    expect((arrivals.dist as { exp: number }).exp).toBeLessThan(63);
    const service = fitDistribution(durations(log, { at: 'servers', event: 'enter' }, { at: 'servers', event: 'processed' }));
    expect(service.dist).toHaveProperty('exp');
    expect(Math.abs((service.dist as { exp: number }).exp - 150) / 150).toBeLessThan(0.06);
  }, 60_000);
});

describe('distribution fitting', () => {
  const rng = new Rng(5);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rng.next())) * Math.cos(2 * Math.PI * rng.next());
  it('picks the family that made the data', () => {
    const n = 3000;
    expect(Object.keys(fitDistribution(Array.from({ length: n }, () => 100 + 10 * gauss())).dist)).toEqual(['normal']);
    expect(Object.keys(fitDistribution(Array.from({ length: n }, () => rng.range(20, 40))).dist)).toEqual(['uniform']);
    expect(Object.keys(fitDistribution(Array.from({ length: n }, () => Math.exp(3 + 0.6 * gauss()))).dist)).toEqual(['lognormal']);
    const e = fitDistribution(Array.from({ length: n }, () => rng.exp(42)));
    expect(Object.keys(e.dist)).toEqual(['exp']);
    expect(e.p).toBeGreaterThan(0.01);
    expect(fitDistribution([5, 5, 5]).dist).toEqual({ const: 5 });
  });
});

describe('calibration', () => {
  it('recovers a known arrival rate from observed KPIs, and reports holdout error', () => {
    // "Observed": the true system (one arrival a minute) over different seeds.
    const truth = queue(60);
    const obs: Record<string, number> = { 'Served / h': 0, 'Time in system': 0 };
    for (const seed of [201, 202, 203, 204]) {
      const sim = new Simulation({ seed, dt: 0.5 });
      const b = buildScenario(sim, truth);
      sim.run(8 * 3600);
      for (const k of b.kpis) obs[k.name]! += k.value(sim) / 4;
    }
    const r = calibrate(queue(100), [{ name: 'interval', path: 'nodes[id=in].interval.exp', min: 30, max: 150 }], [{ kpi: 'Served / h', observed: obs['Served / h']! }], { duration: 8 * 3600, budget: 120 });
    expect(Math.abs((r.values.interval as number) - 60) / 60).toBeLessThan(0.08);
    expect(Math.abs(r.targets[0]!.holdoutError)).toBeLessThan(0.05);
  }, 120_000);
});

describe('starting from observed state', () => {
  it('places loads on conveyors and in storage, moves vehicles, and sets failures', () => {
    const q = startFromState(queue(), { tracks: { q: [{ s: 39 }, { s: 30 }, { s: 20 }] }, down: ['servers'] });
    expect(q.sim.loadCount).toBe(3);
    q.sim.run(600);
    expect(q.sim.metrics.count('out.consumed')).toBe(0);
    expect(() => startFromState(queue(), { tracks: { q: [{ s: 10 }, { s: 10.2 }] } })).toThrow(/overlap/);
    expect(() => startFromState(queue(), { down: ['nope'] })).toThrow();

    const g = startFromState(goodsToPersonSpec({ stations: 2 }), { storage: { aisle: [{ kind: 'tote', data: { sku: 'A' } }, { kind: 'tote', slot: 3 }] } });
    const aisle = g.built.nodes.get('aisle') as unknown as { stored: number };
    expect(aisle.stored).toBe(2);

    const dc = startFromState(distributionCentreSpec(), { vehicles: { forklifts: [{ index: 0, at: 'a3' }] } });
    const fl = dc.built.nodes.get('forklifts') as unknown as { vehicles: { node: number }[]; waypointIndex(w: string): number };
    expect(fl.vehicles[0]!.node).toBe(fl.waypointIndex('a3'));
    expect(() => startFromState(distributionCentreSpec(), { vehicles: { forklifts: [{ index: 0, at: 'b0' }] } })).toThrow(/taken/);
  }, 60_000);

  it('a run started from a snapshot of queue contents matches the continuous run', () => {
    // Snapshot each running system's buffer at 2 h, rebuild from it with another seed,
    // and compare the next half hour's output with the continuous runs, over seeds.
    const spec = queue(50, 3);
    let cont = 0;
    let rebuilt = 0;
    const seeds = [1, 2, 3, 4, 5, 6, 7, 8];
    for (const seed of seeds) {
      const sim = new Simulation({ seed, dt: 0.5 });
      buildScenario(sim, spec);
      sim.run(2 * 3600);
      const q = sim.node('q') as unknown as { loads: { s: number }[] };
      const inService = sim.loadCount - q.loads.length;
      const before = sim.metrics.count('out.consumed');
      sim.run(1800);
      cont += sim.metrics.count('out.consumed') - before;
      // Loads in service are not part of the snapshot: put them at the front of the buffer.
      const front = Array.from({ length: inService }, (_, i) => ({ s: 39.4 - 0.3 - i * 0.65 })).filter((l) => !q.loads.some((x) => Math.abs(x.s - l.s) < 0.65));
      const r = startFromState(spec, { tracks: { q: [...q.loads.map((l) => ({ s: l.s })), ...front].filter((l, i, all) => all.findIndex((m) => Math.abs(m.s - l.s) < 0.62) === i) } }, { seed: seed + 100 });
      r.sim.run(1800);
      rebuilt += r.sim.metrics.count('out.consumed');
    }
    expect(Math.abs(rebuilt - cont) / cont).toBeLessThan(0.12);
  }, 60_000);
});

describe('shadow mode', () => {
  it('raises an alarm soon after a stoppage, and rarely on a healthy system', () => {
    const spec = queue(60, 3);
    const fc = forecast(spec, {}, { horizon: 6 * 3600, every: 600 });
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
    let falseAlarms = 0;
    for (let seed = 301; seed <= 312; seed++) falseAlarms += live(seed).length ? 1 : 0;
    expect(falseAlarms).toBeLessThanOrEqual(1);
    for (const seed of [401, 402, 403]) {
      const a = live(seed, 3 * 3600);
      expect(a.length).toBeGreaterThan(0);
      expect(a[0]!.direction).toBe('low');
      expect(a[0]!.t).toBeGreaterThan(3 * 3600);
      expect(a[0]!.t - 3 * 3600).toBeLessThanOrEqual(1800);
    }
  }, 120_000);
});

describe('calibration with two variables', () => {
  it('recovers an arrival interval and a process time together, and reports how tightly each is pinned', () => {
    // Truth: one arrival a minute, 100 s mean service on 3 servers (56% busy,
    // so time in system is steady enough to pin the process time).
    const truth = queue(60);
    (truth.nodes[2] as { processTime: { exp: number } }).processTime.exp = 100;
    const obs: Record<string, number> = { 'Served / h': 0, 'Time in system': 0 };
    for (const seed of [201, 202, 203, 204]) {
      const sim = new Simulation({ seed, dt: 0.5 });
      const b = buildScenario(sim, truth);
      sim.run(8 * 3600);
      for (const k of b.kpis) obs[k.name]! += k.value(sim) / 4;
    }
    const start = queue(100);
    (start.nodes[2] as { processTime: { exp: number } }).processTime.exp = 150;
    const r = calibrate(
      start,
      [
        { name: 'interval', path: 'nodes[id=in].interval.exp', min: 30, max: 150 },
        { name: 'process', path: 'nodes[id=servers].processTime.exp', min: 50, max: 200 },
      ],
      [
        { kpi: 'Served / h', observed: obs['Served / h']! },
        { kpi: 'Time in system', observed: obs['Time in system']! },
      ],
      { duration: 8 * 3600, budget: 600 },
    );
    expect(Math.abs((r.values.interval as number) - 60) / 60).toBeLessThan(0.1);
    expect(Math.abs((r.values.process as number) - 100) / 100).toBeLessThan(0.15);
    for (const t of r.targets) expect(Math.abs(t.holdoutError)).toBeLessThan(0.1);
    // The spread covers the best candidates and contains the best values.
    const sp = r.spread.variables as Record<string, { min: number; max: number }>;
    expect(r.spread.candidates).toBeGreaterThanOrEqual(5);
    for (const name of ['interval', 'process']) {
      expect(sp[name]!.min).toBeLessThanOrEqual(r.values[name] as number);
      expect(sp[name]!.max).toBeGreaterThanOrEqual(r.values[name] as number);
    }
    // Both targets together pin both variables: the best candidates agree closely.
    expect((sp.interval!.max - sp.interval!.min) / 60).toBeLessThan(0.25);
    expect((sp.process!.max - sp.process!.min) / 100).toBeLessThan(0.25);
    expect(r.spread.worstLoss).toBeGreaterThanOrEqual(r.loss - 1e-12);
  }, 180_000);
});
