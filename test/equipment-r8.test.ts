// Round 8 equipment fixes. Each test failed before its fix (or, for the crew tests that were missing,
// fails with the mutation named in it).
import { describe, expect, it } from 'vitest';
import { Crew, Depalletizer, LoopSorter, Path, Simulation, Sink, StorageAisle, Station, TruckDock, Workstation, failures, vec3 } from '../src/core/index.js';
import { validateEquipment } from '../src/data/index.js';
import { buildScenario, validateScenario } from '../src/scenario/index.js';

// Loaded at run time, so the typecheck doesn't need Node's types.
const { readFileSync } = (await import('node:fs' as string)) as { readFileSync: (u: URL, e: 'utf8') => string };

// Loaded by path, so the typecheck doesn't take in the bench script (it uses Node's globals).
const { fuzzCase } = (await import(['..', 'bench', 'lockup-fuzz.js'].join('/'))) as { fuzzCase: (n: number) => unknown };

const quiet = (sim: Simulation) => {
  sim.on('warning', () => {});
  return sim;
};

describe('lockup watch with a vehicle waiting for a repair', () => {
  // bench/lockup-fuzz.ts case 5 (97 deliveries in 2 h), plus a separate 3-waypoint spur x1–x2–x3 with a
  // pickup at x1, a drop-off at x3 and two vehicles, homed at x2 and x1. The x2 vehicle fails for good, so
  // the x1 vehicle waits for its repair. Before the fix that one waiting vehicle switched the lockup watch
  // off for the whole fleet: 0 lockups seen, no rescue, and 4 deliveries in 2 h.
  it('still finds and untangles lockups among the other vehicles', () => {
    const spec = fuzzCase(5) as any;
    const fleet = spec.nodes.find((x: any) => x.type === 'fleet');
    const failed = fleet.vehicles;
    Object.assign(fleet.waypoints, { x1: [-200, 0, -200], x2: [-195, 0, -200], x3: [-190, 0, -200] });
    fleet.lanes.push(['x1', 'x2'], ['x2', 'x3']);
    fleet.homes = [...fleet.homes, 'x2', 'x1'];
    fleet.vehicles += 2;
    fleet.pickups.push({ id: 'pi', at: 'x1', capacity: 2 });
    fleet.dropoffs.push({ id: 'di', at: 'x3', output: 'out2' });
    spec.nodes.push({ type: 'source', id: 'in-iso', output: 'pi', interval: 300 }, { type: 'sink', id: 'out2' });
    const sim = quiet(new Simulation({ seed: 1, dt: 0.1 }));
    buildScenario(sim, spec);
    failures(sim).set(`amr/vehicle/${failed}`, true);
    sim.run(7200);
    expect(sim.metrics.count('amr.blockedByFailure')).toBe(1);
    expect(sim.metrics.count('amr.deadlocks')).toBeGreaterThan(0);
    expect(sim.metrics.count('out.consumed')).toBeGreaterThan(80);
  }, 60_000);
});

describe('random failures', () => {
  it('called mid-run, the first up-time counts from now', () => {
    const sim = new Simulation({ seed: 1 });
    new Station(sim, { id: 'st', position: vec3(0, 0, 0), processTime: 1, output: new Sink(sim, { id: 'k' }) });
    sim.run(10000);
    const f = failures(sim);
    f.random('st', { mtbf: 500, mttr: 10 });
    sim.run(10600);
    expect(f.log[0]).toEqual({ t: 10500, target: 'st', down: true });
  });

  it('startAfter is a time from 0: later than now, it still delays the first failure', () => {
    const sim = new Simulation({ seed: 1 });
    new Sink(sim, { id: 's' });
    sim.run(100);
    const f = failures(sim);
    f.random('s', { mtbf: 50, mttr: 10, startAfter: 1000 });
    sim.run(2000);
    expect(f.log[0]!.t).toBe(1050);
  });

  it('a negative startAfter throws', () => {
    const sim = new Simulation();
    new Sink(sim, { id: 's' });
    expect(() => failures(sim).random('s', { mtbf: 10, mttr: 1, startAfter: -100 })).toThrow(/startAfter must be a finite time ≥ 0/);
  });
});

describe('one spelling per failure target', () => {
  const aisle = () => {
    const sim = new Simulation({ seed: 1 });
    new StorageAisle(sim, { id: 'a', position: vec3(0, 0, 0), levels: 3, bays: 5, output: new Sink(sim, { id: 'k' }) } as never);
    return failures(sim);
  };

  it('refuses an index written another way, a missing index and extra parts', () => {
    const f = aisle();
    expect(f.check('a/shuttle/1')).toBeNull();
    for (const t of ['a/shuttle/01', 'a/shuttle/0x1', 'a/shuttle/ 1', 'a/shuttle/1.0', 'a/shuttle/', 'a/shuttle/1/extra', 'a/lift/-0', 'a/shuttle']) expect(f.check(t), t).toMatch(/written plainly/);
    expect(() => f.set('a/shuttle/01', true)).toThrow(/written plainly/);
  });

  it('the scenario validator refuses them too, with a whole message', () => {
    const spec = (target: string) => ({ version: 1, duration: 10, nodes: [{ type: 'sink', id: 'st' }], failures: [{ target, at: 1, duration: 1 }] });
    for (const t of ['st/', 'st/x/01', 'st/x/1/2']) expect(validateScenario(spec(t)), t).toEqual([{ path: 'failures[0].target', message: expect.stringMatching(/written plainly/) }]);
    expect(validateScenario(spec('st//1'))).toEqual([{ path: 'failures[0].target', message: '"st" is not an aisle, so it has no part ""' }]);
  });
});

describe('crew', () => {
  it('a walk graph with no waypoints is refused, by the validator and by the crew', () => {
    const spec = { version: 1, duration: 10, nodes: [{ type: 'crew', id: 'c', home: [0, 0, 0], walkGraph: { waypoints: {}, lanes: [] } }] };
    expect(validateScenario(spec)).toEqual([{ path: 'nodes[0].walkGraph.waypoints', message: 'needs at least one waypoint' }]);
    expect(() => new Crew(new Simulation(), { id: 'c', home: vec3(0, 0, 0), walkGraph: { waypoints: {}, lanes: [] } })).toThrow(/walkGraph\.waypoints must be an object of named points, at least one/);
  });

  // Mutation: drop the step() line that sends idle people off at the end of a shift. The task is then done at 5010.
  it('people with nothing to do go off at the end of a shift, and a task asked for off shift waits for the next one', () => {
    const sim = quiet(new Simulation());
    const c = new Crew(sim, { id: 'c', home: vec3(0, 0, 0), size: 1, shifts: [[0, 3600]] });
    let doneAt = -1;
    sim.at(5000, () => c.request({ at: vec3(0, 0, 0), work: 10, onDone: (s) => void (doneAt = s.time) }));
    sim.run(4000);
    expect(c.members[0]!.state).toBe('off');
    sim.run(90000);
    expect(doneAt).toBeCloseTo(86410, 0);
  });

  // Mutation: drop the "not connected: walk straight" branch in graphRoute. The walk then goes by the
  // waypoint nearest the goal, in the other part (3 m to the side): about 13.4 m, not 10 m.
  it('a walk between unconnected parts of the walk graph goes in a straight line', () => {
    const sim = quiet(new Simulation({ dt: 0.05 }));
    const walkGraph = { waypoints: { w1: vec3(0, 0, 0), w2: vec3(1, 0, 0), w3: vec3(10, 0, 3), w4: vec3(10, 0, 20) }, lanes: [['w1', 'w2'], ['w3', 'w4']] as [string, string][] };
    const c = new Crew(sim, { id: 'c', home: vec3(0, 0, 0), size: 1, speed: 1, walkGraph });
    let doneAt = -1;
    c.request({ at: vec3(10, 0, 0), work: 0, onDone: (s) => void (doneAt = s.time) });
    sim.run(30);
    expect(Math.abs(doneAt - 10)).toBeLessThan(0.2);
  });
});

describe('workstation', () => {
  it('an order that arrives complete leaves at once while a source is held', () => {
    const sim = quiet(new Simulation());
    const ws = new Workstation(sim, { id: 'ws', position: vec3(0, 0.9, 0), holdSource: true, sourceOutput: new Sink(sim, { id: 'so' }), orderOutput: new Sink(sim, { id: 'oo' }), pickTime: 2 });
    sim.createLoad({ dest: 'ws', data: { need: { A: 1 } } }); // on its way, never arrives: the source is held for it
    (ws as any).sourcePort.accept(sim.createLoad({ data: { sku: 'A' } }));
    sim.run(5);
    (ws as any).orderPort.accept(sim.createLoad({ data: { need: {} } }));
    sim.run(10);
    expect(ws.holding).toBe(true);
    expect(sim.metrics.count('ws.orders')).toBe(1);
  });
});

describe('depalletizer', () => {
  it('calls make once per case, however long the output is full', () => {
    const sim = quiet(new Simulation());
    let calls = 0;
    let open = false;
    const out = new Sink(sim, { id: 'b' });
    out.canAccept = () => open;
    const d = new Depalletizer(sim, { id: 'd', position: vec3(0, 0, 0), cycleTime: 1, cases: 2, output: out, make: () => ({ data: { n: ++calls } }) });
    d.accept(sim.createLoad({ kind: 'pallet' }));
    sim.run(100);
    expect(calls).toBe(1);
    open = true;
    sim.run(110);
    expect(calls).toBe(2);
    expect(sim.metrics.count('d.cases')).toBe(2);
  });
});

describe('validateEquipment checks values', () => {
  const rec = (over: Record<string, unknown> = {}) => ({ openebf: '0.1', id: 'my.conv.a', version: '1.0.0', name: 'A', class: 'conveyor', behaviour: { speed: 0.5 }, basis: { source: 'x', confidence: 'estimate' }, ...over });
  it('refuses values the reader cannot use, naming the field', () => {
    expect(validateEquipment(rec())).toEqual([]);
    expect(validateEquipment(rec({ failures: [{ mtbf: { distribution: 'exponential', mean: -5 }, mttr: 10 }] }))).toEqual([{ path: '$.failures[0].mtbf', message: 'exp must be a non-negative finite number' }]);
    expect(validateEquipment(rec({ behaviour: { speed: 'fast' } }))).toEqual([{ path: '$.behaviour.speed', message: 'must be a number > 0' }]);
    expect(validateEquipment(rec({ behaviour: { speed: -1 } }))).toEqual([{ path: '$.behaviour.speed', message: 'must be a number > 0' }]);
    expect(validateEquipment(rec({ validity: { speed: [0.1, 0.2] } }))).toEqual([{ path: '$.behaviour.speed', message: "is 0.5, outside the record's own validity range [0.1, 0.2]" }]);
    expect(validateEquipment(rec({ class: 'shuttle-aisle', behaviour: { shuttle: { speed: -1 } } }))).toEqual([{ path: '$.behaviour.shuttle.speed', message: 'must be a number > 0' }]);
    expect(validateEquipment(rec({ class: 'station', behaviour: { cycleTime: { distribution: 'exponential', mean: -3 } } }))).toEqual([{ path: '$.behaviour.cycleTime', message: 'exp must be a non-negative finite number' }]);
  });
  it('a crew record may give one of the breaks keys, but not a bad one', () => {
    expect(validateEquipment(rec({ class: 'crew', behaviour: { breaks: { after: 7200 } } }))).toEqual([]);
    expect(validateEquipment(rec({ class: 'crew', behaviour: { breaks: { after: -1 } } }))).toEqual([{ path: '$.behaviour.breaks.after', message: expect.stringMatching(/after > 0/) }]);
  });
  it('every record in the generic library is still valid', async () => {
    const lib = JSON.parse(readFileSync(new URL('../equipment/generic.json', import.meta.url), 'utf8'));
    const records = lib.records ?? lib;
    expect(records.length).toBeGreaterThan(10);
    for (const r of records) expect(validateEquipment(r), r.id).toEqual([]);
  });
});

describe('nits', () => {
  it('a sorter induct or chute position must be a number', () => {
    const sim = quiet(new Simulation());
    const s = new LoopSorter(sim, { id: 's', path: Path.from(vec3(0, 0.8, 0)).straight(10).arc(2, 180).straight(10).arc(2, 180).build() });
    expect(() => s.addInduct({ id: 'i', at: '5' as never })).toThrow(/outside the loop/);
  });

  it('dock intervals under 1 s count as 1 s, as the docs now say', () => {
    const sim = quiet(new Simulation());
    new TruckDock(sim, { id: 'k', position: vec3(0, 0, 0), mode: 'outbound', interval: 0.5, maneuverTime: 0, maxDwell: 0 });
    sim.run(100);
    expect(sim.metrics.count('k.arrivals')).toBe(101);
    const docs = readFileSync(new URL('../docs/equipment.md', import.meta.url), 'utf8');
    expect(docs).toContain('Each interval counts as at least 1 s');
  });

  it('docs/equipment.md counts the hooks in its table', () => {
    const docs = readFileSync(new URL('../docs/equipment.md', import.meta.url), 'utf8');
    const section = docs.slice(docs.indexOf('## Writing your own'));
    const rows = section.slice(section.indexOf('| Hook |')).split('\n\n')[0]!.split('\n').length - 2;
    expect(rows).toBe(4);
    expect(section).toContain('Four optional hooks');
  });
});
