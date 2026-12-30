// The scenario `lift` node (since 1.4): a VerticalLift between conveyor levels,
// with named ends "<lift>.L<k>.in", routing by dest or by a level's `to`, and
// the aisle's feed fields (inSide, feedX, frontCrosswise).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/core/index.js';
import { VerticalLift } from '../src/core/equipment/lift.js';
import { StorageAisle } from '../src/core/equipment/storage.js';
import { buildScenario, scenarioJsonSchema, staticChecks, validateScenario, type ScenarioSpec } from '../src/scenario/index.js';
import { describeScenarioSchema } from '../src/scenario/schema-help.js';
import { composeScenario } from '../src/compose/index.js';
import { workerScriptFor } from '../src/worker/scripts.js';
import { advanceYielding, runScenarioYielding, seekYielding } from './helpers/yielding.js';
import { scenarioTimeline } from '../src/scenario/build.js';

// Four levels: 3 m between L1, L2 and L3, then 1 m up to L4.
const H = [0.8, 3.8, 6.8, 7.8];
const lift = (extra: Record<string, unknown> = {}, levels: Record<string, unknown>[] = []) => ({
  type: 'lift',
  id: 'vl',
  position: [0, 0, 0],
  levels: H.map((height, k) => ({ height, output: ['g', 'f2', 'f3', 'f4'][k], ...levels[k] })),
  speed: 2,
  accel: 2,
  transferTime: 1.5,
  ...extra,
});
const sinks = ['g', 'f2', 'f3', 'f4'].map((id) => ({ type: 'sink', id }));
const spec = (l = lift()): ScenarioSpec => ({ version: 1, name: 'lift', seed: 1, nodes: [l, ...sinks] }) as unknown as ScenarioSpec;

// Trapezoid travel at 2 m/s and 2 m/s²: full speed after 1 m, so a move of d ≥ 2 m takes
// d / 2 + 1 s (3 m: 2.5 s, 6 m: 4 s); a shorter one never reaches it: 2√(d / 2) (1 m: 1.414 s).
const travel = (d: number) => (d >= 2 ? d / 2 + 2 / 2 : 2 * Math.sqrt(d / 2));
const T = 1.5;

describe('scenario lift node', () => {
  it('validates, with clear paths for each mistake', () => {
    expect(validateScenario(spec())).toEqual([]);
    const bad = (l: Record<string, unknown>) => validateScenario(spec(l as ReturnType<typeof lift>)).map((i) => `${i.path}: ${i.message}`);
    expect(bad(lift({}, [{}, { height: 0.8 }]))).toEqual(['nodes[0].levels[1].height: is 0.8 m, as levels[0] is; each level needs its own height']);
    expect(bad(lift({}, [{ to: 'L9' }]))[0]).toBe('nodes[0].levels[0].to: "L9" is not a level of "vl": it has L1 to L4');
    expect(bad(lift({}, [{ to: 'top' }]))[0]).toMatch(/levels\[0\]\.to: must name a level of this lift, "L1" to "L4"/);
    expect(bad({ ...lift({}, [{}, { output: undefined }]), levels: [{ height: 0.8, output: 'g', to: 'L2' }, { height: 3.8 }] })[0]).toBe('nodes[0].levels[0].to: L2 has no output, so loads sent there could never leave');
    expect(bad(lift({ carriage: { loads: 4 } }))[0]).toBe('nodes[0].carriage.loads: must be ≤ 3 (got 4); is there a typo?');
    expect(bad(lift({ speed: 0 }))[0]).toMatch(/^nodes\[0\]\.speed: must be a number > 0/);
    expect(bad(lift({ boardingWait: 90000 }))[0]).toMatch(/^nodes\[0\]\.boardingWait: must be ≤ 86,400/);
    expect(bad(lift({ levels: [] }))[0]).toMatch(/^nodes\[0\]\.levels: must be a non-empty list/);
    expect(bad(lift({}, [{ hieght: 1 }]))[0]).toMatch(/levels\[0\]\.hieght: unknown field \(did you mean "height"\?\)/);
    // A track can't lead into the lift itself, only into a level's end.
    const s = spec();
    (s.nodes as unknown[]).push({ type: 'track', id: 't', path: { start: [-5, 0.8, 0], segments: [{ straight: 4 }] }, exits: ['vl'] });
    expect(validateScenario(s).map((i) => i.message)).toEqual(['"vl" is a lift; expected track or station or aisle or sink or induct or port or pickup or palletizer or depalletizer or dock (a lift is fed at a level: "vl.L1.in")']);
  });

  it('is in the JSON Schema (bare and described), and the compact schema stays under 40,000 characters', () => {
    const one = (scenarioJsonSchema as unknown as { properties: { nodes: { items: { oneOf: { properties: Record<string, { const?: string }> }[] } } } }).properties.nodes.items.oneOf;
    expect(one.some((n) => n.properties.type?.const === 'lift')).toBe(true);
    const aisle = one.find((n) => n.properties.type?.const === 'aisle')!;
    expect(Object.keys(aisle.properties)).toEqual(expect.arrayContaining(['inSide', 'feedX', 'frontCrosswise']));
    expect(JSON.stringify(scenarioJsonSchema).length).toBeLessThan(40_000);
    const d = describeScenarioSchema(scenarioJsonSchema) as unknown as { properties: { nodes: { items: { oneOf: { description?: string; properties: Record<string, { const?: string; description?: string; items?: { properties: Record<string, { description?: string }> } }> }[] } } } };
    const l = d.properties.nodes.items.oneOf.find((n) => n.properties.type?.const === 'lift')!;
    expect(l.description).toMatch(/"<lift id>\.L<k>\.in"/);
    for (const [k, p] of Object.entries(l.properties)) expect(p.description, k).toBeTruthy();
    for (const [k, p] of Object.entries(l.properties.levels!.items!.properties)) expect(p.description, k).toBeTruthy();
  });

  it('moves loads between any two of four levels in the hand-computed times', async () => {
    const sim = new Simulation({ seed: 1, recordHistory: true });
    const b = buildScenario(sim, spec(lift({}, [{}, { to: 'L3' }])));
    const vl = b.nodes.get('vl') as VerticalLift;
    expect(vl).toBeInstanceOf(VerticalLift);
    expect(vl.levels).toEqual(H);
    const inlet = (k: number) => b.nodes.get(`vl.L${k}.in`)!;
    expect(inlet(3)).toBe(vl.inlet(2));
    // [time in, level in, dest (null: the level's `to`), expected seconds to the sink]
    const trips: [number, number, string | null, number][] = [
      [10, 1, 'f3', T + travel(6) + T], // L1 → L3, carriage waiting at L1: 7 s
      [30, 3, 'f2', T + travel(3) + T], // L3 → L2, carriage at L3: 5.5 s
      [50, 2, 'g', T + travel(3) + T], // L2 → L1, carriage at L2: 5.5 s
      [70, 2, null, travel(3) + T + travel(3) + T], // L2 → L3 by `to`, carriage fetched from L1: 8 s
      [90, 3, 'f4', T + travel(1) + T], // L3 → L4, 1 m, never at full speed: 4.414 s
      [110, 4, 'g', T + travel(7) + T], // L4 → L1, 7 m: 7.5 s
    ];
    const ids: number[] = [];
    for (const [t, k, dest] of trips)
      sim.at(t, () => {
        const load = sim.createLoad(dest ? { dest } : {});
        ids.push(load.id);
        inlet(k).accept(load);
      });
    await advanceYielding(sim, 130);
    const sinkOf = ['g', 'f2', 'f3', 'f4'];
    trips.forEach(([t, k, dest, want], i) => {
      const at = dest ?? 'f3';
      const row = sim.historyLog.find((r) => r.load === ids[i] && sinkOf.includes(r.at));
      expect(row?.at, `trip ${i} from L${k}`).toBe(at);
      expect(row!.t - t, `trip ${i} from L${k}`).toBeCloseTo(want, 6);
    });
    expect(sim.metrics.count('vl.moved')).toBe(6);
  });

  it('keeps to its queue and carriage capacity, and two loads for one level ride together', async () => {
    const s = spec(lift({ carriage: { loads: 2 }, queueCapacity: 3 }));
    (s.nodes as unknown[]).push({ type: 'source', id: 'src', output: 'vl.L1.in', interval: 1, load: { dest: 'f3' } });
    const sim = new Simulation({ seed: 1 });
    const b = buildScenario(sim, s);
    const vl = b.nodes.get('vl') as VerticalLift;
    let queue = 0;
    let aboard = 0;
    for (let t = 0.5; t <= 600; t += 0.5) {
      await advanceYielding(sim, t);
      queue = Math.max(queue, vl.queueLength(0));
      aboard = Math.max(aboard, vl.onCarriage.length);
    }
    expect(queue).toBe(3);
    expect(aboard).toBe(2);
    // Saturated, 2 loads a trip over 6 m: 2 × 3600 / (2 × 4 + 2 × 2 × 1.5) = 514 an hour.
    const perHour = (sim.metrics.count('f3.consumed') * 3600) / 600;
    expect(perHour).toBeGreaterThan(514 * 0.95);
    expect(perHour).toBeLessThan(514 * 1.05);
    expect(vl.utilisation()).toBeGreaterThan(0.95);
  });

  it('is deterministic, reports utilisation as a KPI, and seeks to the same state', async () => {
    const ex = JSON.parse(readFileSync(new URL('../examples/scenarios/lift-three-levels.json', import.meta.url), 'utf8'));
    expect(validateScenario(ex)).toEqual([]);
    const a = await runScenarioYielding(ex, { duration: 900 });
    const b = await runScenarioYielding(ex, { duration: 900 });
    const figures = (r: typeof a) => ({ counters: r.sim.metrics.snapshot(), kpis: r.built.kpis.map((k) => k.value(r.sim)) });
    expect(figures(a)).toEqual(figures(b));
    const busy = a.built.kpis.find((k) => k.name === 'Lift busy')!.value(a.sim);
    expect(busy).toBeCloseTo((a.built.nodes.get('vl') as VerticalLift).utilisation(), 12);
    expect(busy).toBeGreaterThan(0.1);
    for (const sink of ['floor-2', 'floor-3', 'ground']) expect(a.sim.metrics.count(`${sink}.consumed`)).toBeGreaterThan(0);
    // Seek forward, back, forward again: the lift is where a straight run puts it.
    const tl = scenarioTimeline(ex, { checkpoints: { every: 120 } });
    const at = async (t: number) => {
      const sim = await seekYielding(tl, t);
      const vl = sim.node('vl') as VerticalLift;
      return { y: vl.carriageY(), moved: sim.metrics.count('vl.moved'), aboard: vl.onCarriage.map((l) => l.id), queues: [0, 1, 2].map((k) => vl.queueLength(k)) };
    };
    const first = await at(700);
    await at(250);
    expect(await at(700)).toEqual(first);
    const straight = new Simulation({ seed: ex.seed });
    buildScenario(straight, ex);
    await advanceYielding(straight, 700);
    expect(first.moved).toBe(straight.metrics.count('vl.moved'));
    expect(first.y).toBe((straight.node('vl') as VerticalLift).carriageY());
  });

  it('static checks: levels out of order, a level not connected, no output at all', () => {
    const warn = (l: Record<string, unknown>) => staticChecks(spec(l as ReturnType<typeof lift>)).filter((c) => c.name === 'settings').map((c) => c.detail);
    expect(warn(lift())).toEqual([]);
    expect(warn({ ...lift(), levels: [{ height: 3, output: 'g' }, { height: 1, output: 'f2' }] })).toEqual(['vl: its levels are not in order of height (L2 at 1 m is below L1 at 3 m); a lift takes them in any order, but L1 is usually the lowest.']);
    expect(warn({ ...lift(), levels: [{ height: 1, output: 'g' }, { height: 3 }, { height: 5 }] })).toEqual(['vl: levels L2, L3 are not connected: nothing feeds "vl.L2.in", "vl.L3.in" and they have no output.']);
    expect(warn({ ...lift(), levels: [{ height: 1 }, { height: 3 }] })[1]).toBe('vl: no level has an output, so loads that board the lift can never leave it.');
  });

  it('a live worker for a scenario with a lift is worker-extra.js', () => {
    expect(workerScriptFor(spec(), 'live')).toBe('worker-extra.js');
    expect(workerScriptFor(spec(), 'run')).toBe('worker.js');
  });
});

describe('lift ends as compose ports', () => {
  // A brick: a lift with three levels, its ends named as ports.
  const brick = {
    compose: 1,
    kind: 'fragment',
    nodes: [{ type: 'lift', id: 'vl', position: [0, 0, 0], levels: [{ height: 0.8 }, { height: 3.8 }, { height: 6.8 }] }],
    ports: { in1: { direction: 'in', track: 'vl.L1.in' }, out3: { direction: 'out', track: 'vl.L3.out', position: [0, 6.8, 0] } },
  };
  const feed = {
    compose: 1,
    kind: 'fragment',
    nodes: [{ type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ straight: 4 }] } }],
    ports: { out: { direction: 'out', track: 'belt' } },
  };
  const take = {
    compose: 1,
    kind: 'fragment',
    nodes: [
      { type: 'track', id: 'belt', path: { start: [0, 6.8, 0], segments: [{ straight: 4 }] }, exits: ['end'] },
      { type: 'sink', id: 'end' },
    ],
    ports: { in: { direction: 'in', track: 'belt' } },
  };
  const site = (over: Record<string, unknown> = {}) => ({
    compose: 1,
    kind: 'site',
    fragments: { brick, feed, take },
    use: [
      { id: 'a', fragment: 'feed', at: [-5, 0, 0] },
      { id: 'up', fragment: 'brick', at: [0, 0, 0] },
      { id: 'b', fragment: 'take', at: [1, 0, 0] },
    ],
    connect: [
      { from: 'a.out', to: 'up.in1' },
      { from: 'up.out3', to: 'b.in' },
    ],
    nodes: [{ type: 'source', id: 'src', output: 'a:belt', interval: 30, limit: 3 }],
    ...over,
  });

  it('joins tracks to a lift level: exits into "<lift>.L<k>.in", and the level\'s output', async () => {
    const s = composeScenario(site());
    const nodes = s.nodes as unknown as Record<string, unknown>[];
    expect(nodes.find((n) => n.id === 'a:belt')!.exits).toEqual(['up:vl.L1.in']);
    expect((nodes.find((n) => n.id === 'up:vl')!.levels as { output?: string }[])[2]!.output).toBe('b:belt');
    const { sim } = await runScenarioYielding(s, { duration: 200 });
    expect(sim.metrics.count('b:end.consumed')).toBe(3);
  });

  it('checks heights and directions at a lift end', () => {
    const low = { ...take, nodes: [{ ...take.nodes[0], path: { start: [0, 5, 0], segments: [{ straight: 4 }] } }, take.nodes[1]] };
    expect(() => composeScenario(site({ fragments: { brick, feed, take: low } }))).toThrow(/connect\[1\]: port mismatch: "up\.out3" is at height 6\.8 m, "b\.in" at 5 m/);
    const wrong = { ...brick, ports: { in1: { direction: 'out', track: 'vl.L1.in' } } };
    expect(() => composeScenario(site({ fragments: { brick: wrong, feed, take } }))).toThrow(/ports\.in1\.direction: "vl\.L1\.in" is the lift's in end at L1; the port's direction must be "in"/);
    const high = { ...brick, ports: { ...brick.ports, in1: { direction: 'in', track: 'vl.L5.in' } } };
    expect(() => composeScenario(site({ fragments: { brick: high, feed, take } }))).toThrow(/lift "vl" has levels L1 to L3, not L5/);
  });

  it('a placed lift rises with its fragment', () => {
    const s = composeScenario(site({ use: [{ id: 'a', fragment: 'feed', at: [-5, 2, 0] }, { id: 'up', fragment: 'brick', at: [0, 2, 0] }, { id: 'b', fragment: 'take', at: [1, 2, 0] }] }));
    const vl = (s.nodes as unknown as Record<string, unknown>[]).find((n) => n.id === 'up:vl')!;
    expect((vl.levels as { height: number }[]).map((l) => l.height)).toEqual([2.8, 5.8, 8.8]);
  });
});

describe('aisle feed fields in a scenario', () => {
  const aisle = (extra: Record<string, unknown> = {}) => ({ type: 'aisle', id: 'a', position: [0, 0, 0], levels: 2, bays: 4, output: 'out', fill: { count: 4 }, ...extra });
  const scen = (a: Record<string, unknown>) =>
    ({
      version: 1,
      seed: 2,
      nodes: [
        { type: 'source', id: 'src', output: 'a', interval: 20, limit: 3 },
        a,
        { type: 'sink', id: 'out' },
      ],
    }) as unknown as ScenarioSpec;

  it('builds the aisle with the feed where it is told and runs', async () => {
    expect(validateScenario(scen(aisle({ inSide: 1, feedX: -1.5, frontCrosswise: true })))).toEqual([]);
    const sim = new Simulation({ seed: 2 });
    const b = buildScenario(sim, scen(aisle({ inSide: 1, feedX: -1.5, frontCrosswise: true })));
    const a = b.aisles[0]!;
    expect(a).toBeInstanceOf(StorageAisle);
    expect(a.liftX).toBe(-1.5);
    const plain = buildScenario(new Simulation({ seed: 2 }), scen(aisle())).aisles[0]!;
    expect(plain.liftX).toBe(0);
    // The in side: the in-feed is on +z now, on −z by default.
    const inZ = (x: StorageAisle) => (x as unknown as { inZ: number }).inZ;
    expect(Math.sign(inZ(a))).toBe(1);
    expect(Math.sign(inZ(plain))).toBe(-1);
    // the feeds' first place: behind the lift's carriage, 0.7 m before feedX (since the release after 1.7.0)
    expect((a as unknown as { feedX: number }).feedX).toBeCloseTo(-2.2);
    await advanceYielding(sim, 300);
    expect(sim.metrics.count('a.stored')).toBe(3);
  });

  it('refuses bad values with paths', () => {
    const msgs = validateScenario(scen(aisle({ inSide: 0, feedX: 'x', frontCrosswise: 1 }))).map((i) => `${i.path}: ${i.message}`);
    expect(msgs).toEqual([
      'nodes[1].inSide: must be 1 or -1 (the side of the aisle, on its local z, the in-feed is on)',
      "nodes[1].feedX: must be metres along the front from the aisle's start, within ±100000 m",
      'nodes[1].frontCrosswise: must be true or false',
    ]);
  });
});
