// Tugger (milk-run) trains (openflow3d/equipment-extra) against the milk-run relations in
// docs/equipment-extra.md: round time = route length / speed + stops × dwell, lead time = half the
// departure interval + the ride to the stop, Little's law over the route, and the capacity of a
// timetable or a fill-and-go train; its scenario node, checks and 3D.
import { describe, expect, it } from 'vitest';
import { Simulation, buildScenario, validateKpis, validateScenario } from '../src/core/index.js';
import { FlowMonitor, sanityChecks } from '../src/ai/index.js';
import { TuggerTrain, type TuggerOptions } from '../src/equipment-extra/index.js';
import { defaultRenderers, defaultTheme, materialCache } from '../src/three/index.js';
import { tuggerRenderer } from '../src/equipment-extra/three.js';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const { spawnSync } = await mod('node:child_process');

// A 200 m loop: legs of 60, 40, 60 and 40 m; stops at 60, 100 and 160 m.
const ROUTE: [number, number][] = [
  [0, 0],
  [60, 0],
  [60, 40],
  [0, 40],
];

/** A tugger fed loads at random (mean `every` seconds apart), run for `duration` seconds. */
function milkRun(every: number, opts: Partial<TuggerOptions> = {}, duration = 100_000, seed = 3) {
  const sim = new Simulation({ seed });
  const t = new TuggerTrain(sim, { id: 't', route: ROUTE, speed: 1.5, dwell: () => 30, interval: 600, stops: [{ at: 1 }, { at: 2 }, { at: 3 }], ...opts });
  const rng = sim.rngFor('arrivals');
  const next = () =>
    sim.schedule(-Math.log(1 - rng.next()) * every, () => {
      const load = sim.createLoad({ kind: 'tote' }, 'test');
      if (t.canAccept()) t.accept(load);
      else sim.removeLoad(load);
      next();
    });
  next();
  sim.run(duration);
  const st = (n: string) => sim.metrics.stat(`t.${n}`);
  const count = (n: string) => sim.metrics.count(`t.${n}`);
  return { sim, t, st, count, duration };
}

describe('TuggerTrain against the milk-run relations', () => {
  it('a round takes route length / speed + stops × dwell, every time', () => {
    const { t, st } = milkRun(60);
    expect(t.length).toBeCloseTo(200, 9);
    const want = 200 / 1.5 + 3 * 30;
    expect(t.roundTime(30)).toBeCloseTo(want, 9);
    expect(st('cycle').count).toBeGreaterThan(150);
    expect(st('cycle').min).toBeCloseTo(want, 6);
    expect(st('cycle').max).toBeCloseTo(want, 6);
    // A different speed and dwell change it as the formula says.
    const b = milkRun(60, { speed: 2, dwell: () => 45, stops: [{ at: 1 }, { at: 3 }] }, 20_000).st('cycle');
    expect(b.mean).toBeCloseTo(200 / 2 + 2 * 45, 6);
  });

  it('lead time on a timetable is half the interval plus the ride to the stop', () => {
    // Four loads per departure on average, twelve places: every load leaves on the next train.
    const { st, count } = milkRun(150, {}, 400_000);
    const lead = st('leadTime');
    // Ride to each stop (dropped on arrival, before its dwell), stops alike.
    const ride = (60 / 1.5 + (100 / 1.5 + 30) + (160 / 1.5 + 60)) / 3;
    const want = 600 / 2 + ride;
    expect(lead.count).toBeGreaterThan(2500);
    const se = lead.stdev / Math.sqrt(lead.count);
    expect(Math.abs(lead.mean - want), `${lead.mean} vs ${want} (SE ${se})`).toBeLessThan(3 * se);
    expect(count('late')).toBe(0);
  }, 60_000);

  it("Little's law over the route: loads aboard = loads carried per second × time aboard", () => {
    for (const opts of [{}, { trains: 2, interval: 300 }, { departure: 'full' as const }, { stops: [{ at: 1, pickInterval: () => 200 }, { at: 2 }, { at: 3, pickInterval: () => 300 }] }]) {
      const { t, st, count, duration } = milkRun(60, opts);
      const carried = (count('delivered') + count('returned')) / duration;
      const L = t.meanAboard();
      expect(L).toBeGreaterThan(1);
      // Loads aboard at the end are the only difference: well under 1%.
      expect(Math.abs(L - carried * st('ride').mean) / L, JSON.stringify(opts)).toBeLessThan(0.01);
    }
  }, 60_000);

  it('capacity: trailers × capacity per departure, departures every max(interval, round / trains)', () => {
    const round = 200 / 1.5 + 3 * 30;
    // Far more loads than it can carry.
    for (const [opts, interval] of [
      [{ interval: 600 }, 600],
      [{ trains: 2, interval: 120 }, 120],
      [{ trains: 1, interval: 120 }, round],
      [{ trains: 3, interval: 60 }, round / 3],
    ] as [Partial<TuggerOptions>, number][]) {
      const { count, duration } = milkRun(2, opts, 50_000);
      const perHour = (count('delivered') * 3600) / duration;
      const bound = (12 * 3600) / Math.max(interval, round / (opts.trains ?? 1));
      expect(perHour, JSON.stringify(opts)).toBeLessThanOrEqual(bound * 1.001);
      expect(perHour, JSON.stringify(opts)).toBeGreaterThan(bound * 0.98);
      if (interval > (opts.interval ?? 600)) expect(count('late')).toBeGreaterThan(0);
    }
    // Leaving when full: one round per twelve loads.
    const full = milkRun(2, { departure: 'full' }, 50_000);
    expect((full.count('delivered') * 3600) / full.duration).toBeGreaterThan(0.98 * ((12 * 3600) / round));
    expect(full.st('load').mean).toBe(12);
  }, 60_000);

  it('drops each load at its stop and brings what waits there back to the depot', () => {
    const sim = new Simulation({ seed: 1 });
    const t = new TuggerTrain(sim, { id: 't', route: ROUTE, interval: 300, stops: [{ id: 'a', at: 1 }, { id: 'b', at: 2, pickInterval: () => 100 }] });
    const where: string[] = [];
    for (const s of t.stops) s.output = { id: `out-${s.id}`, canAccept: () => true, accept: (l) => where.push(`${l.data.stop}@${s.id}`), poseOf: (_l, o) => o };
    for (const stop of ['b', 'a', 'b']) t.accept(sim.createLoad({ kind: 'tote', data: { stop } }, 'test'));
    sim.run(1000);
    expect(where.sort()).toEqual(['a@a', 'b@b', 'b@b']);
    expect(sim.metrics.count('t.picked')).toBeGreaterThan(3);
    expect(sim.metrics.count('t.returned')).toBe(sim.metrics.count('t.picked') - t.trains[0]!.trailers.flat().length);
  });

  it('runs the same twice for a seed, and differently for another', () => {
    const a = milkRun(100, {}, 20_000, 5).st('leadTime').mean;
    expect(milkRun(100, {}, 20_000, 5).st('leadTime').mean).toBe(a);
    expect(milkRun(100, {}, 20_000, 6).st('leadTime').mean).not.toBe(a);
  });

  it('a failed train finishes its round and stays at the depot until repaired', () => {
    const sim = new Simulation({ seed: 1 });
    const t = new TuggerTrain(sim, { id: 't', route: ROUTE, interval: 300, stops: [{ at: 1 }] });
    sim.run(310);
    t.setPartDown('train', 0, true);
    sim.run(2000);
    expect(sim.metrics.count('t.departures')).toBe(1);
    expect(sim.metrics.count('t.late')).toBeGreaterThan(3);
    // sim.run(d) runs d seconds more: down from 310 to 2310, then the 2400 departure leaves.
    t.setPartDown('train', 0, false);
    sim.run(150);
    expect(sim.metrics.count('t.departures')).toBe(2);
  });
});

const example = () => JSON.parse(readFileSync(new URL('../examples/equipment-extra/tugger-milk-run.json', import.meta.url), 'utf8'));

describe('the "tugger" scenario node', () => {
  it('the example is valid, runs and passes every sanity check', () => {
    const spec = example();
    expect(validateScenario(spec)).toEqual([]);
    const sim = new Simulation({ seed: spec.seed });
    const built = buildScenario(sim, spec);
    expect(validateKpis(sim, built)).toEqual([]);
    const monitor = new FlowMonitor(sim);
    sim.run(spec.duration);
    const kpis = Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)]));
    const checks = sanityChecks(sim, monitor, kpis);
    expect(checks.filter((c) => c.status !== 'pass' && c.status !== 'skip').map((c) => `${c.name}: ${c.detail}`)).toEqual([]);
    expect(kpis['Round trip (s)']).toBeCloseTo(200 / 1.5 + 90, 6);
    expect(sim.metrics.count('line.consumed')).toBeGreaterThan(100);
    expect(sim.metrics.count('returned.consumed')).toBeGreaterThan(50);
  }, 60_000);

  it('reports bad values with the JSON path of each', () => {
    const spec = example();
    const n = spec.nodes[2];
    Object.assign(n, { route: [[0, 0]], departure: 'hourly', trailers: 0, speed: 0, returnTo: 'nowhere', colour: 'red' });
    n.stops = [{ at: 0 }, { id: 'x', at: 1, output: 'nope', pickCapacity: 1.5, pickInterval: { exp: -1 }, foo: 1 }, { id: 'x', at: 2 }, 7];
    const issues = validateScenario(spec).map((i) => `${i.path}: ${i.message}`);
    for (const want of ['nodes[2].route: must be at least two', 'nodes[2].departure', 'nodes[2].trailers', 'nodes[2].speed', 'nodes[2].returnTo: unknown node "nowhere"', 'nodes[2].colour: unknown field', 'nodes[2].stops[0].at: must be a route point', 'nodes[2].stops[1].output: unknown node "nope"', 'nodes[2].stops[1].pickCapacity', 'nodes[2].stops[1].pickInterval', 'nodes[2].stops[1].foo: unknown field', 'nodes[2].stops[2].id: another stop is already called "x"', 'nodes[2].stops[3]: must be'])
      expect(issues.some((i) => i.startsWith(want)), `${want} in ${issues.join('\n')}`).toBe(true);
    const flat = example();
    flat.nodes[2].route = [[0, 0], [0, 0]];
    expect(validateScenario(flat).map((i) => `${i.path}: ${i.message}`)).toContain('nodes[2].route: has no length: every point is the depot');
  });

  it("\"connected\" warns when a stop's output track starts away from its stop", () => {
    const spec = example();
    spec.nodes[3].path.start = [70, 0.8, 10];
    const sim = new Simulation({ seed: 1 });
    const built = buildScenario(sim, spec);
    const monitor = new FlowMonitor(sim);
    sim.run(3600);
    const checks = sanityChecks(sim, monitor, Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)])));
    expect(checks.find((c) => c.name === 'connected')?.detail).toMatch(/use1 starts .* m from where milkrun puts loads on it/);
  }, 60_000);

  it('"requests waiting" warns when loads pile up at the depot', () => {
    const spec = example();
    spec.nodes[0].interval = 10;
    const sim = new Simulation({ seed: 1 });
    const built = buildScenario(sim, spec);
    const monitor = new FlowMonitor(sim);
    sim.run(spec.duration);
    const checks = sanityChecks(sim, monitor, Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)])));
    expect(checks.find((c) => c.name === 'requests waiting')?.detail).toMatch(/^milkrun has \d+ loads waiting at the depot/);
  }, 60_000);
});

describe('tuggerRenderer', () => {
  it('draws the route and moves the tug and its trailers along it', () => {
    expect(defaultRenderers).toContain(tuggerRenderer);
    const sim = new Simulation({ seed: 1 });
    const t = new TuggerTrain(sim, { id: 't', route: ROUTE, interval: 100, stops: [{ at: 1 }, { at: 2 }] });
    const v = tuggerRenderer(t, { theme: defaultTheme, material: materialCache() })!;
    const tug = v.object.getObjectByName('tugger:t:train:0')!;
    const last = v.object.getObjectByName('tugger:t:train:0:trailer:2')!;
    let moved = 0;
    for (let s = 1; s < 400; s += 7) {
      sim.advanceTo(s);
      v.update!(t, sim);
      const [x, z] = t.pointAt(t.trainAt(0));
      expect(tug.position.x).toBeCloseTo(x, 6);
      expect(tug.position.z).toBeCloseTo(z, 6);
      const [bx, bz] = t.pointAt(t.trainAt(0) - t.trailerOffset(2));
      expect(last.position.x).toBeCloseTo(bx, 6);
      expect(last.position.z).toBeCloseTo(bz, 6);
      if (Math.hypot(x, z) > 1) moved++;
    }
    expect(moved).toBeGreaterThan(10);
  });
});

describe.skipIf(!distFresh())('the built library: CLI and pages', () => {
  const root = new URL('../', import.meta.url).pathname;
  it('openflow3d check passes the example, and its page gets scene-extra.js', async () => {
    const r = spawnSync(process.execPath, [`${root}bin/openflow3d.mjs`, 'check', `${root}examples/equipment-extra/tugger-milk-run.json`], { encoding: 'utf8' });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/: pass \(14400 s, seed 1\)/);
    const runtime = readFileSync(`${root}dist/standalone/scene-extra.js`, 'utf8').replace(/<\/script/gi, '<\\/script');
    expect(runtime).toContain('tugger');
    const { buildScenePage } = await import(`${root}bin/build-scene.mjs`);
    expect(buildScenePage({ scenario: example() }).html).toContain(runtime);
  }, 120_000);
});
