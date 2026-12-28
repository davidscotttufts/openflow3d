// Front lanes at several heights on a storage aisle (docs/equipment.md, "Front lanes at several heights").
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { type Load, Simulation, Sink, StorageAisle, type StoragePolicy, Timeline, vec3 } from '../src/core/index.js';
import { composeScenario } from '../src/compose/index.js';
import { buildScenario, type ScenarioSpec, validateScenario } from '../src/scenario/index.js';
import { staticChecks } from '../src/scenario/static-checks.js';
import { nodeTypeSchema, describeScenarioSchema } from '../src/scenario/schema-help.js';
import { scenarioJsonSchema } from '../src/scenario/schema.js';
import { runScenarioYielding } from './helpers/yielding.js';

// One lift, speed 1 m/s and accel 1 m/s² (so a trip of d ≥ 1 m takes d + 1 s), 1 s to hand loads over; it waits at
// transferHeight 0.8 m. Lanes F1 to F3 are in lanes at 0.8, 2.8 and 4.8 m; F4 is an out lane at 4.8 m.
const build = (policy?: StoragePolicy) => {
  const sim = new Simulation({ seed: 1 });
  const ship = new Sink(sim, { id: 'ship' });
  const aisle = new StorageAisle(sim, {
    id: 'a', position: vec3(0, 0, 0), levels: 10, bays: 8, lifts: 1, lift: { speed: 1, accel: 1, handlingTime: 1 }, policy,
    front: [{ height: 0.8, role: 'in' }, { height: 2.8, role: 'in' }, { height: 4.8, role: 'in' }, { height: 4.8, role: 'out', output: ship, inSide: 1 }],
  });
  return { sim, aisle };
};
const tote = (sim: Simulation, dest?: string) => sim.createLoad({ kind: 'tote', length: 0.6, width: 0.4, height: 0.25, dest });
/** The time load `l` leaves its lane's in-feed, stepping the simulation's dt (0.02 s). */
const boarded = (sim: Simulation, aisle: StorageAisle, l: Load) => {
  while (sim.time < 30) {
    sim.advanceTo(sim.time + sim.dt);
    if (aisle.locate(l)?.at !== 'infeed') return sim.time;
  }
  return NaN;
};

describe('front lanes: lift trips', () => {
  it('times the lift to each lane height by hand', () => {
    // 0.8 m: no travel, 1 s handling; 2.8 m: 2 m in 3 s + 1 s; 4.8 m: 4 m in 5 s + 1 s.
    const want = [1, 4, 6];
    for (const k of [0, 1, 2]) {
      const { sim, aisle } = build();
      const l = tote(sim);
      const port = sim.node(`a.F${k + 1}.in`)!;
      expect(port.canAccept(l)).toBe(true);
      port.accept(l);
      expect(aisle.locate(l)).toEqual({ at: 'infeed', index: 0 });
      expect(aisle.laneOf(l)).toBe(`F${k + 1}`);
      expect(boarded(sim, aisle, l)).toBeCloseTo(want[k]!, 2);
    }
  });

  it('passes a load in at F2 out at F3 without storing it, in lift time only', () => {
    const sim = new Simulation({ seed: 1 });
    const ship = new Sink(sim, { id: 'ship' });
    const aisle = new StorageAisle(sim, {
      id: 'a', position: vec3(0, 0, 0), levels: 10, bays: 8, lifts: 1, lift: { speed: 1, accel: 1, handlingTime: 1 },
      front: [{ height: 0.8, role: 'in' }, { height: 2.8, role: 'in' }, { height: 4.8, role: 'out', output: ship }],
    });
    const l = tote(sim, 'ship');
    sim.node('a.F2.in')!.accept(l);
    let at = NaN;
    while (sim.time < 20 && Number.isNaN(at)) {
      sim.advanceTo(sim.time + sim.dt);
      if (sim.metrics.count('ship.consumed')) at = sim.time;
    }
    // up 2 m to F2 (3 s) + 1 s, up 2 m to F3 (3 s) + 1 s
    expect(at).toBeCloseTo(8, 2);
    expect(sim.metrics.count('a.passThrough')).toBe(1);
    expect(sim.metrics.count('a.passThrough.F2-F3')).toBe(1);
    expect(sim.metrics.count('a.stored')).toBe(0);
    expect(aisle.front![1]!.passedTo).toEqual({ F3: 1 });
    expect(aisle.limits().passThrough).toEqual({ 'F2-F3': 1 });
    expect(l.history.map((h) => h.event)).toContain('passed');
  });

  it('StoragePolicy.passThrough can store a load instead', () => {
    const seen: unknown[] = [];
    const { sim, aisle } = build({ passThrough: (o) => (seen.push([o.from, o.to]), false) });
    sim.node('a.F2.in')!.accept(tote(sim, 'ship'));
    sim.advanceTo(30);
    expect(seen).toEqual([['F2', 'F4']]);
    expect(sim.metrics.count('a.passThrough')).toBe(0);
    expect(aisle.stored).toBe(1);
  });

  it('a load sent to the aisle is stored, and a retrieved load leaves at the out lane', () => {
    const { sim, aisle } = build();
    const [l] = aisle.fill(1, () => ({ kind: 'tote', length: 0.6, width: 0.4, height: 0.25 }));
    aisle.retrieve(l!);
    sim.advanceTo(60);
    expect(sim.metrics.count('ship.consumed')).toBe(1);
    expect(sim.metrics.count('a.retrieved')).toBe(1);
    expect(aisle.limits().groups.front.members.map((m) => m.id)).toEqual(['F1.in', 'F2.in', 'F3.in', 'F4.out']);
  });

  it('an aisle without front has no lanes and no lane ports', () => {
    const sim = new Simulation({ seed: 1 });
    const a = new StorageAisle(sim, { id: 'p', position: vec3(0, 0, 0), levels: 2 });
    expect(a.front).toBeUndefined();
    expect(() => sim.node('p.F1.in')).toThrow(/Unknown node/);
  });

  it('refuses a lane outside the rack and a wrong lift in the core too', () => {
    const sim = new Simulation({ seed: 1 });
    expect(() => new StorageAisle(sim, { id: 'x', position: vec3(0, 0, 0), levels: 2, front: [{ height: 9, role: 'in' }] })).toThrow(/"x": front\[0\]\.height is 9: it must be a height within the rack, 0 to 1\.6 m/);
    expect(() => new StorageAisle(sim, { id: 'y', position: vec3(0, 0, 0), levels: 2, lifts: 2, front: [{ height: 0.8, role: 'in', lift: 1 }] })).toThrow(/front\[0\]\.lift lift 1 is the out lift and F1 is an in lane/);
  });
});

// ------------------------------------------------------------------ scenarios
const aisleNode = (front: unknown, extra: Record<string, unknown> = {}) => ({ type: 'aisle', id: 'a', position: [0, 0, 0], levels: 10, bays: 8, lifts: 2, fill: { count: 10 }, front, ...extra });
const scen = (front: unknown, more: unknown[] = []) => ({
  version: 1,
  seed: 1,
  duration: 300,
  nodes: [aisleNode(front), { type: 'track', id: 'in', path: { start: [-6, 2.8, -0.4], segments: [{ straight: 4 }] }, exits: ['a.F2.in'] }, { type: 'sink', id: 'ship' }, ...more],
});
const lanes = [{ height: 0.8, role: 'in' }, { height: 2.8, role: 'in' }, { height: 4.8, role: 'out', output: 'ship' }];

describe('front lanes in a scenario', () => {
  it('refuses a named lift on a both lane of an aisle with two lifts: one direction would never work', () => {
    const both = (lift: number | undefined, lifts: number) =>
      validateScenario({ version: 1, seed: 1, duration: 300, nodes: [aisleNode([{ height: 0.8, role: 'both', ...(lift === undefined ? {} : { lift }), output: 'ship' }], { lifts }), { type: 'track', id: 'in', path: { start: [-6, 0.8, -0.4], segments: [{ straight: 4 }] }, exits: ['a.F1.in'] }, { type: 'sink', id: 'ship' }] }).map((i) => `${i.path}: ${i.message}`);
    expect(both(0, 2)).toEqual(["nodes[0].front[0].lift: lift 0 is the in lift and can't take loads out at F1, a both lane; leave lift out"]);
    expect(both(1, 2)).toEqual(["nodes[0].front[0].lift: lift 1 is the out lift and can't bring loads in at F1, a both lane; leave lift out"]);
    expect(both(undefined, 2)).toEqual([]);
    expect(both(0, 1)).toEqual([]);
    expect(() => new StorageAisle(new Simulation({ seed: 1 }), { id: 'z', position: vec3(0, 0, 0), levels: 2, lifts: 2, front: [{ height: 0.8, role: 'both', lift: 0 }] })).toThrow(/front\[0\]\.lift lift 0 is the in lift and can't take loads out at F1/);
  });

  it.each([false, true])('an order release to a workstation passes the reachable check when its source port is reached (front lanes: %s)', (front) => {
    const release = (entry: string) => {
      const tote = { kind: 'tote', length: 0.6, width: 0.4, height: 0.25 };
      return {
        version: 1, seed: 1, duration: 900,
        nodes: [
          { type: 'aisle', id: 'a', position: [0, 0, 0], levels: 4, bays: 20, lifts: 2, fill: { share: 0.5, skus: 20, load: tote }, ...(front ? { front: [{ height: 0.8, role: 'in' }, { height: 0.8, role: 'out', output: 'out' }] } : { output: 'out' }) },
          { type: 'track', id: 'out', path: { start: [-1, 0.8, 0.4], heading: 180, segments: [{ straight: 6 }] }, exits: [entry] },
          { type: 'track', id: 'back', path: { start: [-9, 0.8, -0.4], segments: [{ straight: 6 }] }, exits: [front ? 'a.F1.in' : 'a'] },
          { type: 'workstation', id: 'w', position: [-8, 0.8, 0], pickTime: 5, sourceOutput: 'back', orderOutput: 'done' },
          { type: 'source', id: 'o', output: 'w.order', rate: 100, load: tote },
          { type: 'sink', id: 'done' },
        ],
        demand: [{ type: 'orders', rate: 100, lines: 1, skus: { count: 20 }, release: { from: ['a'], to: ['w'], wip: 4, returnTo: 'origin' } }],
      } as unknown as ScenarioSpec;
    };
    const status = (s: ScenarioSpec) => staticChecks(s).find((c) => c.name === 'reachable')!;
    const sim = new Simulation({ seed: 1 });
    buildScenario(sim, release('w.source'));
    sim.run(900);
    expect(sim.metrics.count('w.picks')).toBeGreaterThan(5);
    expect(status(release('w.source')).status).toBe('pass');
    // only the order port reached: the totes can't get to the source port
    expect(status(release('w.order'))).toMatchObject({ status: 'fail', values: { 'a->w': 1 } });
  });

  it('validates roles, lifts and heights with paths', () => {
    const bad = [
      { height: 0.8, role: 'up' },
      { height: 2.8, role: 'in', lift: 1 },
      { height: 4.8, role: 'out', lift: 3 },
      { height: 7, role: 'out' },
      { height: 0.9, role: 'in' },
      { role: 'in', output: 'ship' },
    ];
    const issues = validateScenario(scen(bad)).map((i) => `${i.path}: ${i.message}`);
    expect(issues).toEqual([
      'nodes[0].front[0].role: must be "in", "out" or "both"',
      'nodes[0].front[1].lift: lift 1 is the out lift and F2 is an in lane; name lift 0 or leave lift out',
      'nodes[0].front[2].lift: F3 can\'t be reached: the aisle has lifts 0 (in) and 1 (out), not 3',
      'nodes[0].front[3].height: is 7: it must be a height within the rack, 0 to 5.6 m, where the aisle\'s lifts reach',
      'nodes[0].front[4].height: is 0.9 m, within 0.3 m of F1 (0.8 m) on the same side; lanes on one side need a tote\'s height between them',
      'nodes[0].front[5].height: is required (metres, as transferHeight)',
      'nodes[0].front[5].output: F6 is an in lane: loads leave at out and both lanes, so give the output there',
    ]);
    expect(validateScenario(scen(lanes))).toEqual([]);
    expect(validateScenario(scen([{ height: 4.8, role: 'out', output: 'nope' }])).map((i) => i.path)).toContain('nodes[0].front[0].output');
  });

  it('warns of lanes nothing feeds, lanes with no output, and a lift counted twice', () => {
    const warns = (s: unknown) => staticChecks(s).filter((c) => c.name === 'settings').map((c) => c.detail);
    const w = warns(scen([...lanes, { height: 4, role: 'in' }, { height: 2, role: 'out' }]));
    expect(w).toEqual([
      'a: lane F1 is an in lane, but nothing feeds "a.F1.in"; loads can\'t enter there.',
      'a: lane F4 is an in lane, but nothing feeds "a.F4.in"; loads can\'t enter there.',
      'a: lane F5 is an out lane with no output (and the aisle has none), so loads set down there stay on it.',
    ]);
    const lift = { type: 'lift', id: 'vl', position: [-3, 0, 0], levels: [{ height: 0.8 }, { height: 2.8, output: 'a.F2.in' }] };
    const twice = warns({ ...scen(lanes), nodes: [aisleNode(lanes), { type: 'sink', id: 'ship' }, lift, { type: 'track', id: 'in', path: { start: [-6, 0.8, -0.4], segments: [{ straight: 2 }] }, exits: ['vl.L1.in'] }] });
    expect(twice.some((m) => /counted twice/.test(m))).toBe(true);
  });

  it('runs the same twice, and a seek lands where a run does', async () => {
    const spec = scen(lanes, [{ type: 'source', id: 'src', output: 'in', interval: 7, load: { dest: 'ship' } }]);
    const a = await runScenarioYielding(spec, { duration: 300 });
    const b = await runScenarioYielding(spec, { duration: 300 });
    expect(a.sim.metrics.count('a.passThrough.F2-F3')).toBeGreaterThan(20);
    expect(b.sim.metrics.count('a.passThrough.F2-F3')).toBe(a.sim.metrics.count('a.passThrough.F2-F3'));
    expect(b.sim.metrics.snapshot()).toEqual(a.sim.metrics.snapshot());
    // a timeline seeking forward then back shows what a straight run to that time does
    const tl = new Timeline((sim) => void buildScenario(sim, spec), { seed: 1 });
    tl.seek(250);
    const back = tl.seek(120).metrics.snapshot();
    const straight = new Simulation({ seed: 1 });
    buildScenario(straight, spec);
    straight.advanceTo(120);
    expect(back).toEqual(straight.metrics.snapshot());
    expect(back['a.passThrough']).toBeGreaterThan(5);
  });

  it('compose joins tracks to lane ports by height', async () => {
    const brick = {
      compose: 1,
      kind: 'fragment',
      nodes: [aisleNode([{ height: 0.8, role: 'in' }, { height: 2.8, role: 'in' }, { height: 4.8, role: 'out' }], { fill: { count: 0 } })],
      ports: { in2: { direction: 'in', track: 'a.F2.in' }, out3: { direction: 'out', track: 'a.F3.out', position: [0, 4.8, 0] } },
    };
    const feed = { compose: 1, kind: 'fragment', nodes: [{ type: 'track', id: 'belt', path: { start: [0, 2.8, -0.4], segments: [{ straight: 4 }] } }], ports: { out: { direction: 'out', track: 'belt' } } };
    const take = { compose: 1, kind: 'fragment', nodes: [{ type: 'track', id: 'belt', path: { start: [0, 4.8, 0.4], segments: [{ straight: 4 }] }, exits: ['end'] }, { type: 'sink', id: 'end' }], ports: { in: { direction: 'in', track: 'belt' } } };
    const site = {
      compose: 1,
      kind: 'site',
      fragments: { brick, feed, take },
      use: [{ id: 'f', fragment: 'feed', at: [-6, 0, 0] }, { id: 'st', fragment: 'brick', at: [0, 0, 0] }, { id: 't', fragment: 'take', at: [-6, 0, 2] }],
      connect: [{ from: 'f.out', to: 'st.in2' }, { from: 'st.out3', to: 't.in' }],
      nodes: [{ type: 'source', id: 'src', output: 'f:belt', interval: 20, limit: 3, load: { dest: 't:end' } }],
    };
    const s = composeScenario(site);
    const nodes = s.nodes as unknown as Record<string, unknown>[];
    expect(nodes.find((n) => n.id === 'f:belt')!.exits).toEqual(['st:a.F2.in']);
    expect((nodes.find((n) => n.id === 'st:a')!.front as { output?: string }[])[2]!.output).toBe('t:belt');
    const { sim } = await runScenarioYielding(s, { duration: 200 });
    expect(sim.metrics.count('t:end.consumed')).toBe(3);
    expect(sim.metrics.count('st:a.passThrough.F2-F3')).toBe(3);
    const wrong = { ...brick, ports: { in2: { direction: 'out', track: 'a.F2.in' } } };
    expect(() => composeScenario({ ...site, fragments: { brick: wrong, feed, take } })).toThrow(/direction/);
  });

  it('runs the cookbook example: three lanes a side, two lifts, a crossdock passing through', async () => {
    const spec = JSON.parse(readFileSync(new URL('../docs/cookbook/storage-aisle-lanes.json', import.meta.url), 'utf8'));
    expect(validateScenario(spec)).toEqual([]);
    const { sim } = await runScenarioYielding(spec, { duration: 900 });
    expect(sim.metrics.count('aisle.passThrough.F3-F6')).toBeGreaterThan(5);
    expect(sim.metrics.count('aisle.retrieved')).toBeGreaterThan(20);
  });
});

describe('per-type schema', () => {
  it('keeps the compact schema under 39,500 characters and serves aisle and lift fields in full', () => {
    expect(JSON.stringify(scenarioJsonSchema).length).toBeLessThan(39_500);
    const all = describeScenarioSchema(scenarioJsonSchema) as never;
    const aisle = JSON.stringify(nodeTypeSchema(all, 'aisle'));
    for (const k of ['front', 'queueCapacity', 'inSide', 'distance', 'liftLoads', 'slotDepth', 'bufferCapacity']) expect(aisle).toContain(`"${k}"`);
    expect(JSON.stringify(nodeTypeSchema(all, 'lift'))).toContain('"carriage"');
    expect(() => nodeTypeSchema(all, 'nope')).toThrow(/type must be a node type/);
  });
});
