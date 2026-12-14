// Core engine: bugs and gaps found by the eighth independent review (regrade 8).
// Every test here failed before its fix.
import { describe, expect, it } from 'vitest';
import { Metrics, Path, Rng, SCENARIO_LIMITS, Simulation, Timeline, buildScenario, replicateScenario, streamSeed, validateScenario } from '../src/core/index.js';
import { FlowMonitor, sanityChecks } from '../src/ai/index.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';

type Obj = Record<string, any>;
const g2p = (): Obj => JSON.parse(JSON.stringify(goodsToPersonSpec()));
const paths = (spec: unknown) => validateScenario(spec).map((i) => `${i.path}: ${i.message}`);
const line = (extra: Obj = {}, load?: Obj): Obj => ({
  version: 1,
  nodes: [
    { type: 'source', id: 'src', output: 't', interval: 5, ...(load ? { load } : {}) },
    { type: 'track', id: 't', path: { start: [0, 0, 0], segments: [{ straight: 5 }] }, exits: ['out'] },
    { type: 'sink', id: 'out' },
  ],
  ...extra,
});

describe('validator: order sizes are bounded (finding 1)', () => {
  it('refuses lines with a number above maxOrderLines (a choice\'s weights aside)', () => {
    for (const lines of [1e8, { const: 1e8 }, { exp: 1e6 }, { uniform: [1, 1e6] }, { triangular: [1, 2, 1e6] }, { choice: [[1, 1], [1e6, 0.001]] }]) {
      const s = g2p();
      s.demand[0].lines = lines;
      expect(paths(s), JSON.stringify(lines)).toEqual(['demand[0].lines: must be at most 10000 lines an order (SCENARIO_LIMITS.maxOrderLines)']);
    }
    const s = g2p();
    for (const lines of [{ exp: 5 }, 10000, { choice: [[1, 50000], [3, 50000]] }]) {
      s.demand[0].lines = lines;
      expect(paths(s), JSON.stringify(lines)).toEqual([]);
    }
  });

  it('refuses skus.count above maxSkus', () => {
    const s = g2p();
    s.demand[0].skus.count = 1e10;
    expect(paths(s)).toEqual(['demand[0].skus.count: must be ≤ 10,000,000 (got 10,000,000,000); is there a typo?']);
    s.demand[0].skus.count = SCENARIO_LIMITS.maxSkus;
    expect(paths(s)).toEqual([]);
  });
});

describe('validator: field types (findings 2, 4)', () => {
  it('load.kind must be a string and load.data an object, for sources, docks and aisle fills', () => {
    for (const kind of [null, 5, {}]) expect(paths(line({}, { kind }))).toEqual(['nodes[0].load.kind: must be a string']);
    for (const data of ['x', [1]]) expect(paths(line({}, { data }))).toEqual(['nodes[0].load.data: must be an object']);
    expect(paths(line({}, { kind: 'tote', data: { a: 1 } }))).toEqual([]);
    const s = g2p();
    const aisle = s.nodes.findIndex((n: Obj) => n.type === 'aisle');
    s.nodes[aisle].fill = { share: 0.5, load: { kind: 0 } };
    expect(paths(s)).toContain(`nodes[${aisle}].fill.load.kind: must be a string`);
  });

  it('station and aisle yaw must be a number; crew returnHome a boolean', () => {
    const s = g2p();
    const st = s.nodes.findIndex((n: Obj) => n.type === 'station');
    const ai = s.nodes.findIndex((n: Obj) => n.type === 'aisle');
    s.nodes[st].yaw = '90';
    s.nodes[ai].yaw = null;
    expect(paths(s).sort()).toEqual([`nodes[${st}].yaw: must be degrees`, `nodes[${ai}].yaw: must be degrees`].sort());
    const c = line();
    c.nodes.push({ type: 'crew', id: 'crew', home: [0, 0, 0], returnHome: 'yes' });
    expect(paths(c)).toEqual(['nodes[3].returnHome: must be true or false']);
    c.nodes[3].returnHome = false;
    expect(paths(c)).toEqual([]);
  });

  it('a station capacity of 0 is refused with its path (finding 9)', () => {
    const s = g2p();
    const st = s.nodes.findIndex((n: Obj) => n.type === 'station');
    s.nodes[st].capacity = 0;
    expect(paths(s)).toEqual([`nodes[${st}].capacity: must be a whole number ≥ 1 and ≤ 100,000`]);
  });

  it('layout lengths beyond maxExtent are refused (finding 15)', () => {
    const s = g2p();
    const st = s.nodes.findIndex((n: Obj) => n.type === 'station');
    const ai = s.nodes.findIndex((n: Obj) => n.type === 'aisle');
    s.nodes[ai].bayPitch = 1e12;
    s.nodes[ai].levelHeight = 1e12;
    s.nodes[st].slotPitch = 1e9;
    const p = paths(s);
    expect(p.map((x) => x.split(':')[0]).sort()).toEqual([`nodes[${ai}].bayPitch`, `nodes[${ai}].levelHeight`, `nodes[${st}].slotPitch`].sort());
    expect(p.find((x) => x.startsWith(`nodes[${st}]`))).toMatch(/slotPitch: makes it \d+ m long; at most 100000 m \(SCENARIO_LIMITS\.maxExtent\)/);
  });
});

describe('validator: utilisation KPI parts (finding 3)', () => {
  const check = (target: string) => {
    const s = g2p();
    s.kpis = [{ name: 'u', utilisation: target }];
    return paths(s);
  };
  it('refuses a part that does not exist', () => {
    expect(check('aisle/shuttle/99')).toEqual(['kpis[0].utilisation: "aisle" has shuttles 0–7']);
    expect(check('aisle/lift/7')).toEqual(['kpis[0].utilisation: "aisle" has lifts 0–1']);
    for (const t of ['aisle/shuttle/x', 'aisle/shuttle/1.5', 'aisle/shuttle/-1', 'aisle/shuttle/', 'aisle/shuttle']) expect(check(t), t).toEqual(['kpis[0].utilisation: "aisle" has shuttles 0–7']);
    expect(check('aisle/foo')).toEqual(['kpis[0].utilisation: aisle "aisle" has no part "foo"']);
    expect(check('aisle/lift/0/x')).toEqual(['kpis[0].utilisation: aisle "aisle" has no part "lift/0/x"']);
    expect(check('pick1/whatever')).toEqual(['kpis[0].utilisation: station "pick1" has no part "whatever"']);
  });
  it('accepts the parts that exist', () => {
    for (const t of ['aisle', 'aisle/shuttle/0', 'aisle/shuttle/7', 'aisle/lift/1', 'pick1']) expect(check(t), t).toEqual([]);
    const c = line();
    c.nodes.push({ type: 'crew', id: 'crew', home: [0, 0, 0], size: 2 });
    c.kpis = [{ name: 'a', utilisation: 'crew/person/1' }, { name: 'b', utilisation: 'crew/person/2' }];
    expect(paths(c)).toEqual(['kpis[1].utilisation: "crew" has persons 0–1']);
  });
});

describe('warm-up that is not a whole number of steps (finding 5)', () => {
  it('ends where the run without a warm-up ends', () => {
    const end = (warmup: number, dt: number, duration: number) => {
      const spec = { ...line(), dt };
      const r = replicateScenario(spec, { seeds: [1], duration, warmup, kpis: () => [{ name: 'end', value: (s: Simulation) => s.time }] });
      return r.values[0]![0]!;
    };
    expect(end(0.5, 0.3, 10)).toBeCloseTo(end(0, 0.3, 10), 9);
    expect(end(7, 2, 20)).toBe(end(0, 2, 20));
    expect(end(100.01, 0.02, 3600)).toBeCloseTo(3600, 9);
  });
});

describe('track exits that start far from the track (finding 7)', () => {
  it('sanityChecks warns "connected"', () => {
    const spec = {
      version: 1,
      nodes: [
        { type: 'source', id: 'src', output: 'a', interval: 5 },
        { type: 'track', id: 'a', path: { start: [0, 0, 0], segments: [{ straight: 5 }] }, exits: ['b'] },
        { type: 'track', id: 'b', path: { start: [50, 3, 50], segments: [{ straight: 5 }] }, exits: ['out'] },
        { type: 'sink', id: 'out' },
      ],
    };
    const run = (s: Obj) => {
      const sim = new Simulation({ seed: 1 });
      buildScenario(sim, s as never);
      const mon = new FlowMonitor(sim);
      sim.run(60);
      return sanityChecks(sim, mon).find((c) => c.name === 'connected');
    };
    const c = run(spec);
    expect(c?.status).toBe('warn');
    expect(c?.detail).toMatch(/^b starts 67\.3 m from the end of a/);
    spec.nodes[2]!.path!.start = [5, 0, 0];
    expect(run(spec)?.status).toBe('pass');
  });
});

describe('Metrics.mark out of time order with a large n (finding 8)', () => {
  it('gives the same series as in-order marks', () => {
    const a = new Metrics();
    a.mark('x', 10);
    a.mark('x', 5, 200000);
    const b = new Metrics();
    b.mark('x', 5, 200000);
    b.mark('x', 10);
    expect(a.count('x')).toBe(200001);
    expect(a.ratePerHour('x', 10, 3600)).toBe(b.ratePerHour('x', 10, 3600));
    expect(a.ratePerHour('x', 7, 3600)).toBe(b.ratePerHour('x', 7, 3600));
  });
});

describe('streams (findings 10, 12)', () => {
  it('names of the same length give different streams', () => {
    expect(streamSeed(1, 'demand:a')).not.toBe(streamSeed(1, 'demand:b'));
    const a = Rng.derive(7, 'src1');
    const b = Rng.derive(7, 'src2');
    expect([a.next(), a.next()]).not.toEqual([b.next(), b.next()]);
  });
  it('a name that is not a string is refused', () => {
    expect(() => Rng.derive(1, 5 as never)).toThrow(/stream name must be a string, got number/);
    expect(() => streamSeed(1, undefined as never)).toThrow(TypeError);
  });
});

describe('small API checks (findings 11, 13)', () => {
  it('Path.from(undefined) names the field', () => {
    expect(() => Path.from(undefined as never)).toThrow(/^Path\.from: start must be a point/);
  });
  it('offBuild drops spare runs built with the hook', () => {
    const hooked = new WeakSet<Simulation>();
    const tl = new Timeline((sim) => sim.schedule(1, () => sim.rng.next()), { checkpoints: { every: 10 } });
    const f = (sim: Simulation) => hooked.add(sim);
    tl.onBuild(f);
    tl.seek(50);
    tl.warmAll();
    expect(tl.offBuild(f)).toBe(true);
    tl.seek(25);
    expect(hooked.has(tl.sim)).toBe(false);
  });
});
