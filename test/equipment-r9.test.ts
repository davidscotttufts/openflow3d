// Round 9 equipment fixes. Each test failed before its fix, or (for the tests that were missing)
// fails with the mutation named in it.
import { describe, expect, it } from 'vitest';
import { Crew, Fleet, type Load, Path, Simulation, Sink, Source, TruckDock, VerticalLift, failures, loadOverlaps, vec3 } from '../src/core/index.js';
import { validateScenario } from '../src/scenario/index.js';

/** A ring a-b-c-d-e-a with spurs h (off a) and g (off e). Vehicle 0 starts on b and fails for good. */
function ring(traffic: 'reserve' | 'pibt', opts: { vehicles?: number; homes?: string[]; untangleAfter?: number; handlingTime?: number; interval?: number; limit?: number } = {}) {
  const sim = new Simulation({ seed: 1 });
  const warnings: string[] = [];
  sim.on('warning', (w) => warnings.push(w.message));
  const waypoints = { a: vec3(0, 0, 0), b: vec3(3, 0, 0), c: vec3(6, 0, 0), d: vec3(6, 0, 6), e: vec3(0, 0, 6), h: vec3(-3, 0, 0), g: vec3(-3, 0, 6) };
  const lanes: [string, string][] = [['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'e'], ['e', 'a'], ['h', 'a'], ['g', 'e']];
  const fleet = new Fleet(sim, { id: 'f', waypoints, lanes, vehicles: opts.vehicles ?? 2, homes: opts.homes ?? ['b', 'h'], traffic, handlingTime: opts.handlingTime ?? 1, untangleAfter: opts.untangleAfter });
  const sink = new Sink(sim, { id: 'k' });
  const p = fleet.addPickup({ id: 'p', at: 'a', capacity: 4 });
  fleet.addDropoff({ id: 'd', at: 'c', output: sink });
  failures(sim).set('f/vehicle/0', true);
  new Source(sim, { id: 's', interval: opts.interval ?? 30, limit: opts.limit ?? 3, output: p });
  return { sim, warnings };
}

describe('fleet: a vehicle behind a failed vehicle', () => {
  it('goes round it under PIBT when there is another way, with no "only way" warning', () => {
    // Before: 0 of 3 delivered in 600 s, and a warning that b was its only way to c.
    const { sim, warnings } = ring('pibt');
    sim.run(600);
    expect(sim.metrics.count('k.consumed')).toBe(3);
    expect(sim.metrics.count('f.blockedByFailure')).toBe(0);
    expect(warnings.filter((w) => w.includes('only way'))).toEqual([]);
  });

  it('still goes round it with "reserve" traffic', () => {
    const { sim, warnings } = ring('reserve');
    sim.run(600);
    expect(sim.metrics.count('k.consumed')).toBe(3);
    expect(sim.metrics.count('f.detours')).toBeGreaterThan(0);
    expect(warnings.filter((w) => w.includes('only way'))).toEqual([]);
  });

  it('is not left waiting by an untangle in a "reserve" fleet', () => {
    // Before: during the untangle (PIBT) no vehicle was rerouted; two "only way" warnings were false
    // (h is one lane from a), and vehicle 2 stood at a from 17 s until after the untangle ended (35 s).
    const { sim, warnings } = ring('reserve', { vehicles: 3, homes: ['b', 'a', 'h'], untangleAfter: 1, handlingTime: 5, interval: 1, limit: 2 });
    sim.run(1800);
    expect(sim.metrics.count('f.untangles')).toBeGreaterThan(0);
    expect(sim.metrics.count('k.consumed')).toBe(2);
    expect(sim.metrics.count('f.blockedByFailure')).toBe(0);
    expect(warnings.filter((w) => w.includes('only way'))).toEqual([]);
  });

  for (const traffic of ['pibt', 'reserve'] as const)
    it(`warns, and waits, when the failed vehicle is on the only way (${traffic})`, () => {
      const sim = new Simulation({ seed: 1 });
      const warnings: string[] = [];
      sim.on('warning', (w) => warnings.push(w.message));
      // The only way from a to c is through b; y, off b, is somewhere for the repaired vehicle to park.
      const waypoints = { a: vec3(0, 0, 0), b: vec3(3, 0, 0), c: vec3(6, 0, 0), h: vec3(0, 0, 3), y: vec3(3, 0, 3) };
      const fleet = new Fleet(sim, { id: 'f', waypoints, lanes: [['a', 'b'], ['b', 'c'], ['h', 'a'], ['b', 'y']], vehicles: 2, homes: ['b', 'h'], traffic, handlingTime: 1 });
      const sink = new Sink(sim, { id: 'k' });
      const p = fleet.addPickup({ id: 'p', at: 'a' });
      fleet.addDropoff({ id: 'd', at: 'c', output: sink });
      failures(sim).set('f/vehicle/0', true);
      new Source(sim, { id: 's', interval: 30, limit: 1, output: p });
      sim.run(300);
      expect(sim.metrics.count('k.consumed')).toBe(0);
      expect(sim.metrics.count('f.blockedByFailure')).toBe(1);
      expect(warnings.filter((w) => w.includes('only way'))).toHaveLength(1);
      // Repaired: it goes on.
      failures(sim).set('f/vehicle/0', false);
      sim.run(600);
      expect(sim.metrics.count('k.consumed')).toBe(1);
    });
});

describe('truck dock', () => {
  it('counts an outbound truck of mixed sizes as full, and packs it without overlaps', () => {
    // Five cases, then pallets. Before: the truck took 26 loads, refused every further pallet, and
    // never left (its room was sized by the first load, a case: 200).
    const sim = new Simulation({ seed: 1 });
    const warnings: string[] = [];
    sim.on('warning', (w) => warnings.push(w.message));
    const dock = new TruckDock(sim, { id: 'd', position: vec3(0, 0, 0), mode: 'outbound', interval: 100000, capacity: 200, maneuverTime: 0 });
    let n = 0;
    new Source(sim, { id: 's', interval: 1, output: dock, make: () => (n++ < 5 ? { length: 0.6, width: 0.4, height: 0.4 } : { length: 1.2, width: 1.0, height: 1.5 }) });
    let most = 0;
    for (let t = 2; t <= 600; t += 2) {
      sim.run(t);
      most = Math.max(most, dock.loads.length);
      expect(loadOverlaps(sim)).toEqual([]);
    }
    // One row of cases (0.4 m deep), then 13 rows of two pallets turned (1.0 m deep each): 13.4 of 13.6 m.
    expect(most).toBe(31);
    expect(sim.metrics.count('d.trucks')).toBe(1);
    // Mixed sizes: fill is the share of the trailer's length the rows take up.
    expect(sim.metrics.stat('d.fill').mean).toBeCloseTo(13.4 / 13.6, 9);
    expect(warnings).toEqual([]);
  });

  it('keeps single-size counts and fill', () => {
    const sim = new Simulation({ seed: 1 });
    const dock = new TruckDock(sim, { id: 'd', position: vec3(0, 0, 0), mode: 'outbound', interval: 100000, capacity: 30, maneuverTime: 0 });
    new Source(sim, { id: 's', interval: 1, output: dock, make: () => ({ length: 1.2, width: 1.2, height: 1.5 }) });
    sim.run(200);
    expect(dock.fits({ length: 1.2, width: 1.2, height: 1.5 })).toBe(22);
    expect(sim.metrics.count('d.trucks')).toBe(1);
    expect(sim.metrics.count('d.loads')).toBe(22);
    expect(sim.metrics.stat('d.fill').mean).toBe(1);
  });

  it('turns 1.2 × 0.8 pallets across the trailer when more fit that way', () => {
    // Fails with `const turned = false` in packing(): lengthwise, 3 across × 11 deep × 2 up = 66.
    const sim = new Simulation({ seed: 1 });
    const dock = new TruckDock(sim, { id: 'd', position: vec3(0, 0, 0), mode: 'outbound', interval: 100000, capacity: 100, maneuverTime: 0 });
    const size = { length: 1.2, width: 0.8, height: 1.2 };
    expect(dock.packing(size).turned).toBe(true);
    // Turned: 2 across × 17 deep × 2 up.
    expect(dock.fits(size)).toBe(68);
    new Source(sim, { id: 's', interval: 1, output: dock, make: () => size });
    sim.run(200);
    expect(sim.metrics.count('d.loads')).toBe(68);
    expect(sim.metrics.count('d.trucks')).toBe(1);
  });

  it('warns once when a truck with no maxDwell takes no load for an hour and is not full', () => {
    const sim = new Simulation({ seed: 1 });
    const warnings: string[] = [];
    sim.on('warning', (w) => warnings.push(w.message));
    const dock = new TruckDock(sim, { id: 'd', position: vec3(0, 0, 0), mode: 'outbound', interval: 100000, maneuverTime: 0 });
    new Source(sim, { id: 's', interval: 1, limit: 3, output: dock });
    sim.run(3000);
    expect(warnings).toEqual([]);
    sim.run(8000);
    expect(warnings.filter((w) => w.includes('maxDwell'))).toHaveLength(1);
    expect(warnings[0]).toBe('"d": a truck has waited an hour at the door for a load; set maxDwell to let it leave part-full');
    // With maxDwell it just leaves.
    const sim2 = new Simulation({ seed: 1 });
    const w2: string[] = [];
    sim2.on('warning', (w) => w2.push(w.message));
    new Source(sim2, { id: 's', interval: 1, limit: 3, output: new TruckDock(sim2, { id: 'd', position: vec3(0, 0, 0), mode: 'outbound', interval: 100000, maneuverTime: 0, maxDwell: 7200 }) });
    sim2.run(8000);
    expect(w2).toEqual([]);
    expect(sim2.metrics.count('d.trucks')).toBe(1);
  });

  it('fits() throws for a size without a width or height, as the docs say', () => {
    const sim = new Simulation({ seed: 1 });
    const dock = new TruckDock(sim, { id: 'd', position: vec3(0, 0, 0), mode: 'outbound', interval: 100 });
    expect(() => dock.fits({ length: 1 })).toThrow('"d": fits needs a length, width and height');
    expect(() => dock.fits({ length: 1, width: 1 })).toThrow('"d": fits needs a length, width and height');
    expect(() => dock.fits({ length: 1, width: 1, height: 0 })).toThrow(/fits: load\.height/);
    expect(dock.fits({ length: 1.2, width: 0.8, height: 1.2 })).toBe(68);
  });
});

describe('crew with returnHome', () => {
  it('takes new work on the way home, from where they are', () => {
    // Before: the person walked all the way home (110 s) and back, arriving at 160 s; taskWait 49 s.
    const sim = new Simulation({ seed: 1 });
    const crew = new Crew(sim, { id: 'c', home: vec3(0, 0, 0), size: 1, speed: 1, route: 'straight', returnHome: true });
    const log: [string, number][] = [];
    crew.request({ at: vec3(50, 0, 0), work: 10, onDone: () => log.push(['done1', sim.time]) });
    sim.at(61, () => crew.request({ at: vec3(50, 0, 0), work: 10, onArrive: () => log.push(['arrive2', sim.time]), onDone: () => log.push(['done2', sim.time]) }));
    sim.run(72);
    expect(log[0]).toEqual(['done1', 60]);
    expect(log[1]![0]).toBe('arrive2');
    expect(log[1]![1]).toBeCloseTo(62, 6);
    expect(sim.metrics.stat('c.taskWait').count).toBe(0);
    // Walked: 50 out, 1 toward home, 1 back.
    expect(crew.members[0]!.walked).toBeCloseTo(52, 6);
    sim.run(200);
    // Then home: 50 more, once.
    expect(crew.members[0]!.walked).toBeCloseTo(102, 6);
    expect(crew.members[0]!.state).toBe('idle');
    expect(crew.members[0]!.pos.x).toBeCloseTo(0, 9);
  });

  it('does not take a task on the way home once off shift', () => {
    const sim = new Simulation({ seed: 1 });
    const crew = new Crew(sim, { id: 'c', home: vec3(0, 0, 0), size: 1, speed: 1, route: 'straight', returnHome: true, shifts: [[0, 65]] });
    let arrived = -1;
    crew.request({ at: vec3(50, 0, 0), work: 10 });
    sim.at(70, () => crew.request({ at: vec3(50, 0, 0), work: 1, onArrive: () => (arrived = sim.time) }));
    sim.run(200);
    expect(arrived).toBe(-1);
  });
});

describe('vertical lift', () => {
  it('serves the inlet whose front load has waited longest', () => {
    // Fails if the lift serves the newest front load (`t > since` from -Infinity) or the first inlet in level order.
    const sim = new Simulation({ seed: 1 });
    const order: string[] = [];
    const lift = new VerticalLift(sim, { id: 'lift', position: vec3(0, 0, 0), levels: [0.8, 4, 8], carriage: { loads: 1 } });
    lift.setOutput(2, new Sink(sim, { id: 'top', onConsume: (l: Load) => order.push(l.kind) }));
    const put = (at: number, level: number, kind: string) => sim.at(at, () => lift.inlet(level).accept(sim.createLoad({ kind }, 'test')));
    put(0, 0, 'W'); // takes the carriage up
    put(1, 1, 'X'); // waits first
    put(2, 0, 'Y'); // waits second, at a lower level
    sim.run(300);
    expect(order).toEqual(['W', 'X', 'Y']);
  });
});

describe('track', () => {
  it('queues loads 0.05 m apart by default', () => {
    // Fails with the default spacing changed (to 0, say) in track.ts.
    const sim = new Simulation({ seed: 1 });
    const track = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(6, 0.8, 0)) });
    expect(track.spacing).toBe(0.05);
    new Source(sim, { id: 's', interval: 1, limit: 3, output: track, make: () => ({ length: 0.6, width: 0.4 }) });
    sim.run(60);
    const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    const xs = track.loads.map((l) => track.poseOf(l, p).x).sort((a, b) => b - a);
    expect(xs).toHaveLength(3);
    expect(xs[0]! - xs[1]!).toBeCloseTo(0.65, 6);
    expect(xs[1]! - xs[2]!).toBeCloseTo(0.65, 6);
  });
});

describe('validateScenario', () => {
  const fleet = (waypoints: Record<string, number[]>, lanes: string[][]) => ({
    nodes: [{ type: 'sink', id: 'k' }, { type: 'fleet', id: 'f', vehicles: 1, waypoints, lanes, pickups: [], dropoffs: [] }],
  });

  it('refuses two fleet waypoints in one place, with the path to the waypoint', () => {
    const issues = validateScenario(fleet({ a: [0, 0, 0], b: [3, 0, 0], c: [3, 0, 0.0001] }, [['a', 'b'], ['b', 'c']]));
    expect(issues).toContainEqual({ path: 'nodes[1].waypoints.c', message: 'is in the same place as waypoint "b"; merge them or move one' });
  });

  it('refuses a lane from a waypoint to itself', () => {
    const issues = validateScenario(fleet({ a: [0, 0, 0], b: [3, 0, 0] }, [['a', 'b'], ['b', 'b']]));
    expect(issues).toContainEqual({ path: 'nodes[1].lanes[1]', message: 'goes from waypoint "b" to itself' });
  });

  it('refuses a sorter loop that does not close', () => {
    const issues = validateScenario({
      nodes: [
        { type: 'sink', id: 'k' },
        { type: 'sorter', id: 's', path: { start: [0, 1, 0], segments: [{ straight: 10 }] }, carriers: 10, inducts: [], chutes: [{ at: 5, output: 'k' }] },
      ],
    });
    expect(issues.find((i) => i.path === 'nodes[1].path')?.message).toBe('must be a closed loop, but it ends 10.00 m from where it starts (at most 0.05 m)');
  });

  it('gives the right reason for a failure target naming a crew person', () => {
    const issues = validateScenario({ nodes: [{ type: 'crew', id: 'c', home: [0, 0, 0], size: 2 }], failures: [{ target: 'c/person/0', at: 10, duration: 5 }] });
    const m = issues.find((i) => i.path === 'failures[0].target')?.message;
    expect(m).toBe('"c" has no part "person" that can fail');
    expect(m).not.toContain('not an aisle');
  });
});

describe('truck dock, inbound with mixed sizes', () => {
  it('brings no more than the trailer holds, packed without overlaps', () => {
    // A case first, then pallets: the truck's room was counted by the case (816), so it brought 200 loads
    // and, with the slots placed in rows, drew pallets beyond the trailer.
    const sim = new Simulation({ seed: 1 });
    let n = 0;
    const dock = new TruckDock(sim, { id: 'd', position: vec3(0, 0, 0), mode: 'inbound', interval: 100000, capacity: 200, maneuverTime: 0, make: () => (n++ === 0 ? { length: 0.6, width: 0.4, height: 0.4 } : { length: 1.2, width: 1.0, height: 1.5 }) });
    sim.run(1);
    // One row with the case (0.4 m), then 13 rows of two pallets (1.0 m each).
    expect(dock.loads).toHaveLength(27);
    const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    for (const l of dock.loads) expect(dock.poseOf(l, p).x).toBeLessThan(0);
    expect(loadOverlaps(sim)).toEqual([]);
  });
});
