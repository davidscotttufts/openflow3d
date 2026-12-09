import { describe, expect, it } from 'vitest';
import {
  Depalletizer,
  Fleet,
  type FlowNode,
  type Load,
  LoopSorter,
  Palletizer,
  Path,
  Simulation,
  Sink,
  Source,
  Station,
  TruckDock,
  Workstation,
  failures,
  monitor,
  vec3,
} from '../src/core/index.js';
import { runScenarioYielding } from './helpers/yielding.js';

/** A 40 m oval: two 10 m straights joined by half circles of radius 3.18 m. */
const oval = () => Path.from(vec3(0, 0.8, 0)).straight(10).arc(10 / Math.PI, 180).straight(10).arc(10 / Math.PI, 180).build();

function sorterLine(sim: Simulation, opts: { slowChute?: boolean } = {}) {
  const sorter = new LoopSorter(sim, { id: 'sorter', path: oval(), carriers: 40, speed: 2 });
  const induct = sorter.addInduct({ id: 'induct', at: 1 });
  const feed = sim.track({ id: 'feed', path: Path.line(vec3(-6, 0.8, -2), vec3(-0.5, 0.8, -2)) }).connect(induct);
  const got = new Map<string, string[]>();
  const sink = (id: string) => new Sink(sim, { id, onConsume: (l) => got.set(id, [...(got.get(id) ?? []), l.dest ?? '']) });
  const chuteTo = (id: string, at: number, node: ReturnType<typeof sink> | Station) => {
    const t = sim.track({ id: `chute-${id}`, path: Path.line(vec3(at, 0.6, 1), vec3(at, 0.4, 3)) }).connect(node);
    sorter.addChute({ at, node: t });
  };
  chuteTo('a', 4, sink('a'));
  chuteTo('b', 8, opts.slowChute ? new Station(sim, { id: 'b', position: vec3(8, 0, 4), processTime: 400, output: sink('b-out') }) : sink('b'));
  chuteTo('c', 24, sink('c'));
  const reject = sink('reject');
  sorter.addChute({ at: 30, node: sim.track({ id: 'chute-reject', path: Path.line(vec3(0, 0.6, 7), vec3(0, 0.4, 9)) }).connect(reject), reject: true });
  const dests = ['a', 'b', 'c'];
  new Source(sim, { id: 'src', output: feed, interval: 2, make: (s) => ({ dest: dests[s.rng.int(0, 2)] }) });
  return { sorter, got };
}

describe('LoopSorter', () => {
  it('sends every load down the chute that leads to its destination', () => {
    const sim = new Simulation({ seed: 3 });
    const { sorter, got } = sorterLine(sim);
    sim.run(600);
    for (const id of ['a', 'b', 'c']) {
      expect(got.get(id)?.length).toBeGreaterThan(50);
      expect(new Set(got.get(id))).toEqual(new Set([id]));
    }
    expect(sim.metrics.count('sorter.sorted')).toBe(sim.metrics.count('sorter.inducted') - Math.round(sorter.fill * 40));
    expect(sim.metrics.count('route.unreachable')).toBe(0);
    expect(got.get('reject')).toBeUndefined();
  });

  it('recirculates loads whose chute is full, and rejects them after the lap limit', () => {
    const sim = new Simulation({ seed: 3 });
    const { got } = sorterLine(sim, { slowChute: true });
    sim.run(900);
    expect(sim.metrics.count('sorter.recirculated')).toBeGreaterThan(0);
    expect(got.get('reject')?.length).toBeGreaterThan(0);
    expect(new Set(got.get('reject'))).toEqual(new Set(['b']));
  });

  it('a failed chute sends its loads round until it is repaired', () => {
    const sim = new Simulation({ seed: 3 });
    const { got } = sorterLine(sim);
    failures(sim).schedule('sorter/chute/0', 100, 1000);
    sim.run(300);
    const before = got.get('a')?.length ?? 0;
    sim.run(30);
    expect(got.get('a')?.length ?? 0).toBe(before);
    expect(new Set(got.get('reject'))).toEqual(new Set(['a']));
  });
});

describe('Workstation', () => {
  it('picks each order from the source totes it needs, then sends both on', () => {
    const sim = new Simulation({ seed: 1 });
    const ws = new Workstation(sim, { id: 'ws', position: vec3(), orderPorts: 2, pickTime: 3 });
    const done: Load[] = [];
    ws.orderOutput = new Sink(sim, { id: 'orders-out', onConsume: (l) => done.push(l) });
    ws.sourceOutput = new Sink(sim, { id: 'totes-out' });
    const skus = ['A', 'B', 'C'];
    new Source(sim, { id: 'orders', output: ws.orderPort, interval: 1, limit: 10, make: () => ({ kind: 'order', data: { need: { A: 2, C: 1 } } }) });
    new Source(sim, { id: 'totes', output: ws.sourcePort, interval: 1, make: (_s, i) => ({ kind: 'tote', data: { sku: skus[(i - 1) % 3] } }) });
    sim.run(600);
    expect(done).toHaveLength(10);
    for (const o of done) expect(o.data.need).toEqual({});
    expect(sim.metrics.count('ws.picks')).toBe(30);
    expect(sim.metrics.count('ws.lines')).toBe(20);
    expect(ws.utilisation()).toBeGreaterThan(0.1);
  });
});

describe('Fleet', () => {
  /** A 4 × 3 grid of waypoints 3 m apart, lanes both ways. */
  function grid() {
    const waypoints: Record<string, ReturnType<typeof vec3>> = {};
    const lanes: [string, string][] = [];
    for (let x = 0; x < 4; x++)
      for (let z = 0; z < 3; z++) {
        waypoints[`w${x}${z}`] = vec3(x * 3, 0, z * 3);
        if (x > 0) lanes.push([`w${x - 1}${z}`, `w${x}${z}`]);
        if (z > 0) lanes.push([`w${x}${z - 1}`, `w${x}${z}`]);
      }
    return { waypoints, lanes };
  }

  it('carries every load to the drop-off for its destination, never sharing a waypoint', () => {
    const sim = new Simulation({ seed: 5 });
    monitor(sim);
    const fleet = new Fleet(sim, { id: 'amr', ...grid(), vehicles: 3, homes: ['w01', 'w11', 'w21'], speed: 1.5, handlingTime: 2 });
    const got = new Map<string, string[]>();
    const sink = (id: string) => new Sink(sim, { id, onConsume: (l) => got.set(id, [...(got.get(id) ?? []), l.dest ?? '']) });
    const pick = fleet.addPickup({ id: 'in', at: 'w00' });
    fleet.addDropoff({ id: 'to-a', at: 'w32', output: sink('a') });
    fleet.addDropoff({ id: 'to-b', at: 'w30', output: sink('b') });
    new Source(sim, { id: 'src', output: pick, interval: 15, make: (s) => ({ dest: s.rng.next() < 0.5 ? 'a' : 'b' }) });
    let minGap = Infinity;
    while (sim.time < 1800) {
      sim.step();
      const v = fleet.vehicles;
      for (let a = 0; a < v.length; a++)
        for (let b = a + 1; b < v.length; b++) minGap = Math.min(minGap, Math.hypot(v[a]!.pos.x - v[b]!.pos.x, v[a]!.pos.z - v[b]!.pos.z));
    }
    expect(got.get('a')!.length + got.get('b')!.length).toBeGreaterThan(100);
    expect(new Set(got.get('a'))).toEqual(new Set(['a']));
    expect(new Set(got.get('b'))).toEqual(new Set(['b']));
    expect(minGap).toBeGreaterThan(1);
    const heat = monitor(sim).heat('utilisation');
    expect(heat.get('amr/vehicle/0')).toBeGreaterThan(0);
  });

  it('a failed vehicle stops; the others carry on', () => {
    const sim = new Simulation({ seed: 5 });
    const fleet = new Fleet(sim, { id: 'amr', ...grid(), vehicles: 2, homes: ['w01', 'w11'] });
    const pick = fleet.addPickup({ id: 'in', at: 'w00' });
    fleet.addDropoff({ id: 'out', at: 'w32', output: new Sink(sim, { id: 'sink' }) });
    new Source(sim, { id: 'src', output: pick, interval: 30 });
    failures(sim).schedule('amr/vehicle/0', 0);
    sim.run(1800);
    expect(sim.metrics.count('sink.consumed')).toBeGreaterThan(30);
    expect(fleet.vehicles[0]!.pos).toEqual(vec3(0, 0, 3));
  });
});

describe('pallets and trucks', () => {
  it('inbound trucks → depalletizer → palletizer → outbound trucks keeps every case', () => {
    const sim = new Simulation({ seed: 2 });
    const outbound = new TruckDock(sim, { id: 'out-dock', position: vec3(30, 0, 0), mode: 'outbound', interval: 1800, capacity: 10 });
    const pal = new Palletizer(sim, { id: 'pal', position: vec3(20, 0, 0), perLayer: 4, layers: 3, cycleTime: 4, output: outbound });
    const belt = sim.track({ id: 'belt', path: Path.line(vec3(5, 0.8, 0), vec3(19, 0.8, 0)) }).connect(pal);
    const depal = new Depalletizer(sim, { id: 'depal', position: vec3(3, 0, 0), cycleTime: 4, output: belt });
    new TruckDock(sim, { id: 'in-dock', position: vec3(0, 0, 0), mode: 'inbound', interval: 3600, capacity: 4, handlingTime: 20, output: depal, load: { data: { cases: Array(12).fill(0) } } });
    sim.run(4 * 3600);
    const cases = sim.metrics.count('depal.cases');
    expect(cases).toBeGreaterThan(100);
    expect(sim.metrics.count('pal.cases')).toBeLessThanOrEqual(cases);
    expect(sim.metrics.count('pal.pallets')).toBe(Math.floor(sim.metrics.count('pal.cases') / 12));
    expect(sim.metrics.count('out-dock.loads')).toBeLessThanOrEqual(sim.metrics.count('pal.pallets'));
    expect(sim.metrics.count('out-dock.trucks')).toBeGreaterThan(0);
    expect(sim.metrics.count('in-dock.loads')).toBe(4 * sim.metrics.count('in-dock.trucks') + (sim.metrics.count('in-dock.loads') % 4));
  }, 60_000); // about a second alone, past the 5 s default under load
});

describe('pallet stacks', () => {
  it('a pallet lists what is on it; the depalletizer counts it down', () => {
    const sim = new Simulation({ seed: 3 });
    const pal = new Palletizer(sim, { id: 'pal', position: vec3(20, 0, 0), perLayer: 6, layers: 2, cycleTime: 1 });
    const depal = new Depalletizer(sim, { id: 'depal', position: vec3(0, 0, 0), cycleTime: 2 });
    const shared = { cases: Array(12).fill(0) };
    const a = sim.createLoad({ kind: 'pallet', length: 1.2, width: 0.8, height: 1.2, data: shared });
    depal.accept(a);
    expect(a.data.stack).toMatchObject({ cases: 12, size: [0.4, 0.3, 0.25], cols: 4, rows: 2, turned: true }); // turned: 8 to a layer, not 6
    expect(shared).not.toHaveProperty('stack'); // the dock's shared data is left alone
    sim.run(2 * 5 + 1);
    expect((a.data.stack as { cases: number }).cases).toBe(depal.remaining);
    expect((a.data.stack as { cases: number }).cases).toBeLessThan(12);
    // A finished pallet from the palletizer: 12 cases, 6 to a layer.
    let made: Load | null = null;
    pal.output = { id: 'out', canAccept: () => true, accept: (l: Load) => (made = l), outlets: () => [], poseOf: (_l: Load, o: unknown) => o } as unknown as FlowNode;
    for (let i = 0; i < 12; i++) {
      const c = sim.createLoad({ kind: 'case', length: 0.4, width: 0.3, height: 0.25 });
      pal.accept(c);
      sim.run(1.5);
    }
    sim.run(5);
    expect((made as Load | null)?.data.stack).toMatchObject({ cases: 12, size: [0.4, 0.3, 0.25], cols: 4, rows: 2, turned: true });
  });
});

describe('determinism with the new equipment', () => {
  it('two runs with one seed give identical counters', () => {
    const run = () => {
      const sim = new Simulation({ seed: 9 });
      sorterLine(sim, { slowChute: true });
      sim.run(400);
      return JSON.stringify(sim.metrics.snapshot());
    };
    expect(run()).toBe(run());
  });
});

describe('distribution centre scenario', async () => {
  const { distributionCentreSpec } = await import('../examples/scenarios/distribution-centre.js');
  const { validateScenario, scenarioTimeline } = await import('../src/core/index.js');

  it('is valid and keeps every case, from inbound truck to outbound pallet', async () => {
    const spec = distributionCentreSpec();
    expect(validateScenario(spec)).toEqual([]);
    const { sim } = await runScenarioYielding(spec, { duration: 3 * 3600 });
    const m = (k: string) => sim.metrics.count(k);
    expect(m('depal.cases')).toBeGreaterThan(1000);
    expect(m('sorter.inducted') - m('sorter.sorted')).toBeLessThan(20); // only cases riding the loop
    const palletized = m('pal-1.cases') + m('pal-2.cases') + m('pal-3.cases');
    expect(palletized).toBeLessThanOrEqual(m('sorter.sorted'));
    expect(m('sorter.sorted') - palletized).toBeLessThan(40); // only cases still on the chutes
    expect(m('out-1.loads') + m('out-2.loads') + m('out-3.loads')).toBeGreaterThan(60);
  }, 60_000); // about a second alone, past the 5 s default under load

  it('reports field paths for mistakes in the new node types', () => {
    const spec = distributionCentreSpec() as unknown as { nodes: Record<string, unknown>[] };
    const fleet = spec.nodes.find((n) => n.type === 'fleet') as { lanes: unknown[]; dropoffs: { output: string }[] };
    fleet.lanes.push(['a0', 'zz']);
    fleet.dropoffs[0]!.output = 'out-9';
    const sorter = spec.nodes.find((n) => n.type === 'sorter') as { stlye?: string };
    sorter.stlye = 'cross-belt';
    const issues = validateScenario(spec).map((i) => `${i.path}: ${i.message}`);
    expect(issues.some((i) => /lanes\[\d+\]\[1\]: must be a waypoint name/.test(i))).toBe(true);
    expect(issues.some((i) => /dropoffs\[0\]\.output: unknown node "out-9"/.test(i))).toBe(true);
    expect(issues.some((i) => /\.stlye: unknown field for sorter \(did you mean "style"\?\)/.test(i))).toBe(true);
  });

  it('seeks backward to identical state', () => {
    const tl = scenarioTimeline(distributionCentreSpec({ failures: [{ target: 'sorter/chute/1', at: 600, duration: 300 }] }), { checkpoints: { every: 600 } });
    tl.seek(1500);
    const a = JSON.stringify(tl.sim.metrics.snapshot());
    tl.seek(200);
    tl.seek(1500);
    expect(JSON.stringify(tl.sim.metrics.snapshot())).toBe(a);
  }, 60_000); // about a second alone, past the 5 s default under load
});

describe('spiral conveyors', () => {
  it('an arc with a rise climbs evenly and has the helix length', () => {
    const p = Path.from(vec3(0, 0.5, 0)).arc(1.5, 3 * 360, 6).build();
    expect(p.end.y).toBeCloseTo(6.5, 6);
    const flat = 2 * Math.PI * 1.5 * 3;
    expect(p.length).toBeGreaterThan(Math.hypot(flat, 6) * 0.99);
    expect(p.length).toBeLessThan(Math.hypot(flat, 6) * 1.01);
  });
});

describe('fleet standoffs', () => {
  it('two vehicles meeting head-on in a corridor get past each other', () => {
    const sim = new Simulation({ seed: 1 });
    // A corridor w0–w1–w2–w3 with a side pocket p at w1.
    const fleet = new Fleet(sim, {
      id: 'agv',
      waypoints: { w0: vec3(0, 0, 0), w1: vec3(3, 0, 0), w2: vec3(6, 0, 0), w3: vec3(9, 0, 0), p: vec3(3, 0, 3) },
      lanes: [['w0', 'w1'], ['w1', 'w2'], ['w2', 'w3'], ['w1', 'p']],
      vehicles: 2,
      homes: ['w0', 'w3'],
      patience: 3,
    });
    const east = fleet.addPickup({ id: 'east-in', at: 'w3' });
    const west = fleet.addPickup({ id: 'west-in', at: 'w0' });
    fleet.addDropoff({ id: 'to-west', at: 'w0', output: new Sink(sim, { id: 'west' }) });
    fleet.addDropoff({ id: 'to-east', at: 'w3', output: new Sink(sim, { id: 'east' }) });
    new Source(sim, { id: 's1', output: west, interval: 20, make: () => ({ dest: 'east' }) });
    new Source(sim, { id: 's2', output: east, interval: 20, make: () => ({ dest: 'west' }) });
    sim.run(1200);
    expect(sim.metrics.count('east.consumed')).toBeGreaterThan(15);
    expect(sim.metrics.count('west.consumed')).toBeGreaterThan(15);
  });

  it('the distribution centre never stalls, whatever the seed', async () => {
    const { distributionCentreSpec } = await import('../examples/scenarios/distribution-centre.js');
    // runScenario, letting the test worker answer as it runs: four 3-hour runs.
    for (const seed of [1, 9, 10, 11]) {
      const { sim } = await runScenarioYielding({ ...distributionCentreSpec(), seed }, { duration: 3 * 3600 });
      expect(sim.metrics.count('sorter.rejected'), `seed ${seed}`).toBe(0);
    }
  }, 60_000); // four 3-hour runs: CI runners are slower than a laptop
});

describe('workstation failures, holding and rates', () => {
  const station = (opts: Partial<ConstructorParameters<typeof Workstation>[1]> = {}) => {
    const sim = new Simulation({ seed: 3 });
    const ws = new Workstation(sim, { id: 'ws', position: vec3(), pickTime: 2, ...opts });
    const give = (port: 'source' | 'order', data: Record<string, unknown>, dest = 'ws') => {
      const l = sim.createLoad({ data, dest });
      const p = port === 'source' ? ws.sourcePort : ws.orderPort;
      expect(p.canAccept(l)).toBe(true);
      p.accept(l);
      return l;
    };
    return { sim, ws, give };
  };

  it('a workstation is a failure target: no picks while down, picking resumes on repair', () => {
    const { sim, ws, give } = station();
    const f = failures(sim);
    const events: string[] = [];
    sim.on('availability', ({ target, down }) => events.push(`${target}:${down ? 'down' : 'up'}`));
    give('order', { need: { a: 1, b: 1 } });
    give('source', { sku: 'a' }); // first pick starts now
    f.set('ws', true);
    expect(ws.down).toBe(true);
    expect(ws.orderPort.canAccept({ length: 0.6 })).toBe(false);
    sim.run(30);
    expect(sim.metrics.count('ws.picks')).toBe(1); // the pick under way finished; nothing new started
    expect(ws.sourcePort.loads).toHaveLength(1); // a station that is down releases nothing
    f.set('ws', false);
    give('source', { sku: 'b' });
    sim.run(30);
    expect(sim.metrics.count('ws.picks')).toBe(2);
    expect(sim.metrics.count('ws.orders')).toBe(1);
    expect(f.downtime('ws')).toBeCloseTo(30, 0);
    expect(events).toEqual(['ws:down', 'ws:up']); // hosts hear about it, to move work elsewhere
    expect(sim.metrics.count('failures')).toBe(1);
    expect(f.check('ws/port/0')).toMatch(/no parts/);
  });

  it('holdSource keeps a source for an order that is on its way', () => {
    for (const hold of [false, true]) {
      const { sim, ws, give } = station({ holdSource: hold, maxHold: 60 });
      // The matching order exists already (in transit) and arrives 20 s later.
      const order = sim.createLoad({ data: { need: { a: 2 } }, dest: 'ws.order' });
      give('source', { sku: 'a' });
      sim.schedule(20, () => ws.orderPort.accept(order));
      sim.run(25);
      expect(ws.holding).toBe(false);
      sim.run(60);
      if (hold) expect(sim.metrics.count('ws.picks')).toBe(2);
      else expect(sim.metrics.count('ws.picks')).toBe(0);
    }
  });

  it('holding gives up after maxHold', () => {
    const { sim, ws, give } = station({ holdSource: true, maxHold: 10 });
    sim.createLoad({ data: { need: { a: 1 } }, dest: 'ws' }); // never arrives
    give('source', { sku: 'a' });
    sim.run(5);
    expect(ws.holding).toBe(true);
    sim.run(10);
    expect(ws.holding).toBe(false);
    expect(sim.metrics.count('ws.sources')).toBe(1);
  });

  it('sorter, dock and palletizer counts have hourly rates', async () => {
    const { distributionCentreSpec } = await import('../examples/scenarios/distribution-centre.js');
    const { runScenario } = await import('../src/core/index.js');
    const { sim } = runScenario(distributionCentreSpec(), { duration: 3600 });
    expect(sim.metrics.ratePerHour('sorter.sorted', sim.time, 1800)).toBeGreaterThan(0);
    expect(sim.metrics.ratePerHour('depal.cases', sim.time, 3600) + sim.metrics.ratePerHour('pal-1.cases', sim.time, 3600)).toBeGreaterThan(0);
  }, 60_000); // about a second alone, past the 5 s default under load
});

describe('regressions from a full-site audit', () => {
  it('a workstation port counts finished loads that cannot leave yet', () => {
    const sim = new Simulation();
    const ws = new Workstation(sim, { id: 'ws', position: vec3(), orderPorts: 3, pickTime: 1 });
    let open = false;
    const got: Load[] = [];
    const exit: FlowNode = {
      id: 'exit',
      outlets: () => [],
      canAccept: () => open,
      accept: (l: Load) => {
        got.push(l);
        sim.removeLoad(l);
      },
      poseOf: (_l: Load, out) => out,
    };
    ws.orderOutput = exit;
    ws.sourceOutput = new Sink(sim, { id: 'totes' });
    // Orders with nothing to pick finish at once, then wait for the exit.
    new Source(sim, { id: 'orders', output: ws.orderPort, interval: 1, limit: 20, make: () => ({ data: { need: {} } }) });
    sim.run(60);
    expect(ws.waitingToLeave.length + ws.orderPort.loads.length).toBe(3);
    expect(ws.orderPort.canAccept(sim.createLoad())).toBe(false);
    // Waiting loads keep the port's slots, so they don't overlap anything past it.
    const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    const zs = ws.waitingToLeave.map((l) => ws.orderPort.poseOf(l, p).z).sort((a, b) => a - b);
    expect(zs).toEqual([0.8, 1.5, 2.2].map((z) => expect.closeTo(z, 6)));
    open = true;
    sim.run(120);
    expect(got.length).toBe(20);
  });

  it('an idle vehicle on a pickup waypoint takes the job of a vehicle it blocks', () => {
    // d - a - p - b with parking spurs h0 (off a), h1 and h2 (off b). Vehicles start at a, b and
    // p; the one at p is down when two loads arrive, so the other two are sent and find it in
    // the way, with both its neighbours taken.
    const sim = new Simulation();
    const fleet = new Fleet(sim, {
      id: 'amr',
      waypoints: { a: vec3(0, 0, 0), b: vec3(6, 0, 0), p: vec3(3, 0, 0), d: vec3(-3, 0, 0), h0: vec3(0, 0, 3), h1: vec3(6, 0, 3), h2: vec3(6, 0, -3) },
      lanes: [['d', 'a'], ['a', 'p'], ['p', 'b'], ['a', 'h0'], ['b', 'h1'], ['b', 'h2']],
      vehicles: 3,
      homes: ['a', 'b', 'p'],
      handlingTime: 1,
    });
    const pick = fleet.addPickup({ id: 'in', at: 'p', capacity: 2 });
    fleet.addDropoff({ id: 'out', at: 'd', output: new Sink(sim, { id: 'sink' }) });
    failures(sim).schedule('amr/vehicle/2', 0, 5);
    sim.schedule(1, () => {
      pick.accept(sim.createLoad());
      pick.accept(sim.createLoad());
    });
    sim.run(600);
    expect(sim.metrics.count('sink.consumed')).toBe(2);
    expect(sim.metrics.count('amr.handovers')).toBeGreaterThan(0);
    // Nobody is left idle on the pickup or the drop-off.
    for (const v of fleet.vehicles) if (v.state === 'idle') expect(['p', 'd']).not.toContain(fleet.waypointIds[v.node]);
  });
});
