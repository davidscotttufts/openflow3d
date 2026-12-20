import { describe, expect, it } from 'vitest';
import { Buffer, Crew, Fleet, type FlowNode, LoopSorter, Palletizer, Path, Simulation, Sink, Source, Station, StorageAisle, TruckDock, VerticalLift, type Vec3, failures } from '../src/core/index.js';
import { validateEquipment } from '../src/scenario/equipment.js';

/** Round 10: what the equipment grading found. */

const P = (x = 0, z = 0): Vec3 => ({ x, y: 0, z });
const warned = (sim: Simulation) => {
  const w: string[] = [];
  sim.on('warning', (x) => void w.push(x.message));
  return w;
};

describe('a load whose way on is down waits for the repair, and does not go astray', () => {
  /** Ten loads, all for B; the station before B is down from 60 s to 180 s. */
  const run = (way: 'lift' | 'fleet', dest = 'B') => {
    const sim = new Simulation({ seed: 1 });
    const warnings = warned(sim);
    const got = { A: 0, B: 0 };
    const A = new Station(sim, { id: 'checkA', position: P(9), processTime: 1, output: new Sink(sim, { id: 'A', onConsume: () => void got.A++ }) });
    const B = new Station(sim, { id: 'checkB', position: P(9, 5), processTime: 1, output: new Sink(sim, { id: 'B', onConsume: () => void got.B++ }) });
    new Sink(sim, { id: 'elsewhere' });
    let input: FlowNode;
    if (way === 'lift') input = new VerticalLift(sim, { id: 'm', position: P(), levels: [0, 3, 6], output: (k) => [undefined, A, B][k] }).inlet(0);
    else {
      const f = new Fleet(sim, { id: 'm', vehicles: 1, waypoints: { h: P(0, 5), p: P(), a: P(5), b: P(5, 5) }, lanes: [['h', 'p'], ['p', 'a'], ['a', 'b'], ['b', 'h']] });
      f.addDropoff({ id: 'da', at: 'a', output: A });
      f.addDropoff({ id: 'db', at: 'b', output: B });
      input = f.addPickup({ id: 'p1', at: 'p' });
    }
    new Source(sim, { id: 's', output: input, interval: 30, limit: 10, make: () => ({ dest }) });
    failures(sim).schedule('checkB', 60, 120);
    sim.run(1200);
    return { ...got, warnings };
  };

  it('from a lift and from a fleet', () => {
    expect(run('lift')).toEqual({ A: 0, B: 10, warnings: [] });
    expect(run('fleet')).toEqual({ A: 0, B: 10, warnings: [] });
  });

  it('warns when nothing leads there at all', () => {
    for (const way of ['lift', 'fleet'] as const) {
      const r = run(way, 'elsewhere');
      expect(r.A).toBe(10);
      expect(r.warnings).toEqual(['"m": no way out leads to destination "elsewhere", so loads for it take the first one']);
    }
  });
});

describe('a pickup in a dead end', () => {
  /** A 4 × 3 grid with the pickup and the drop-off each one waypoint off it. */
  const grid = (traffic: 'pibt' | 'reserve', vehicles: number, seed: number) => {
    const sim = new Simulation({ seed });
    const waypoints: Record<string, Vec3> = {};
    const lanes: [string, string][] = [];
    for (let i = 0; i < 4; i++)
      for (let j = 0; j < 3; j++) {
        waypoints[`w${i}${j}`] = P(i * 4, j * 4);
        if (i) lanes.push([`w${i - 1}${j}`, `w${i}${j}`]);
        if (j) lanes.push([`w${i}${j - 1}`, `w${i}${j}`]);
      }
    waypoints.dockIn = P(-4, 4);
    waypoints.dockOut = P(16, 4);
    lanes.push(['dockIn', 'w01'], ['dockOut', 'w31']);
    const f = new Fleet(sim, { id: 'f', waypoints, lanes, vehicles, traffic });
    f.addDropoff({ id: 'd', at: 'dockOut', output: new Sink(sim, { id: 's' }) });
    new Source(sim, { id: 'src', output: f.addPickup({ id: 'p', at: 'dockIn' }), interval: (_s, g) => g.exp(20) });
    sim.run(3600);
    return { done: sim.metrics.count('s.consumed'), lockups: sim.metrics.count('f.deadlocks') };
  };

  it('does not stop a fleet with either traffic rule', () => {
    // Before: every PIBT run stopped for good within ten minutes (1 to 16 loads), and reservation delivered 50 to 76.
    for (const traffic of ['pibt', 'reserve'] as const)
      for (const vehicles of [5, 6, 7])
        for (const seed of [1, 2]) {
          const r = grid(traffic, vehicles, seed);
          expect(r.done, `${traffic} ${vehicles} ${seed}`).toBeGreaterThan(120);
          expect(r.lockups, `${traffic} ${vehicles} ${seed}`).toBeLessThan(3);
        }
  }, 120_000);

  it('a lockup under PIBT is untangled one vehicle at a time', () => {
    // One aisle with side bays, too narrow for PIBT: it locks up, and the rescue gets it going again.
    const sim = new Simulation({ seed: 3 });
    const warnings = warned(sim);
    const waypoints: Record<string, Vec3> = {};
    const lanes: [string, string][] = [];
    for (let i = 0; i < 8; i++) {
      waypoints[`c${i}`] = P(i * 5);
      if (i) lanes.push([`c${i - 1}`, `c${i}`]);
    }
    Object.assign(waypoints, { h1: P(10, 5), h2: P(15, 5), h3: P(20, 5), d: P(25, 8) });
    lanes.push(['c2', 'h1'], ['c3', 'h2'], ['c4', 'h3'], ['c5', 'd']);
    const f = new Fleet(sim, { id: 'f', waypoints, lanes, vehicles: 3, traffic: 'pibt', homes: ['h1', 'h2', 'h3'] });
    f.addDropoff({ id: 'out', at: 'd', output: new Sink(sim, { id: 's' }) });
    for (const at of ['c0', 'c7']) new Source(sim, { id: `in-${at}`, output: f.addPickup({ id: `p-${at}`, at }), interval: (_s, g) => g.exp(60) });
    let last = 0;
    for (let h = 0; h < 8; h++) {
      sim.run(1800);
      const n = sim.metrics.count('s.consumed');
      expect(n, `half-hour ${h}`).toBeGreaterThan(last + 5);
      last = n;
    }
    if (sim.metrics.count('f.deadlocks')) expect(warnings.join()).toContain('untangling one vehicle at a time');
  }, 60_000);
});

describe('a truck and its time at the door', () => {
  it('takes no more loads after maxDwell, so it leaves once the last is in place', () => {
    for (const gap of [5, 8, 12]) {
      const sim = new Simulation({ seed: 1 });
      const d = new TruckDock(sim, { id: 'd', position: P(), mode: 'outbound', interval: 100_000, capacity: 26, maxDwell: 60, maneuverTime: 10 });
      new Source(sim, { id: 's', output: new Buffer(sim, { id: 'b', output: d, position: P(2), pitch: 1.3 }), interval: gap, startAt: 11, make: () => ({ length: 1.2, width: 0.8, height: 1.2 }) });
      sim.run(600);
      const dwell = sim.metrics.stat('d.dwell').mean;
      expect(dwell, `a load every ${gap} s`).toBeGreaterThanOrEqual(60);
      expect(dwell, `a load every ${gap} s`).toBeLessThan(72); // 108 to 210 s before
    }
  });

  it('leaves when its trailer has no room for another load like the last, short of its capacity', () => {
    const sim = new Simulation({ seed: 1 });
    const size = { length: 1.2, width: 1.2, height: 2 };
    const d = new TruckDock(sim, { id: 'd', position: P(), mode: 'outbound', interval: 1e6, maneuverTime: 1 });
    const n = d.fits(size);
    expect(n).toBeLessThan(d.capacity);
    new Source(sim, { id: 's', output: d, interval: 5, limit: n, make: () => size }); // exactly as many as fit: none is turned away
    sim.run(600);
    expect(sim.metrics.count('d.trucks')).toBe(1);
  });
});

describe('storage aisle with deep slots', () => {
  it('counts the free places right while a load moves between slots', () => {
    const sim = new Simulation({ seed: 1 });
    const a = new StorageAisle(sim, { id: 'a', position: P(), levels: 1, bays: 2, depth: 2, output: new Sink(sim, { id: 'out' }) });
    a.fill(7);
    const at = (l: Parameters<typeof a.locate>[0]) => a.slotAddress((a.locate(l) as { slot: number }).slot);
    a.retrieve(a.available().find((l) => at(l).deep === 1 && a.slots[a.slotIndex({ ...at(l), deep: 0 })])!);
    a.accept(sim.createLoad({}, 'x'));
    for (let t = 0; t < 120; t++) {
      sim.run(0.5);
      expect(a.freePlaces, `at ${sim.time} s`).toBeGreaterThanOrEqual(0);
    }
    expect(sim.metrics.count('a.relocations')).toBeGreaterThan(0);
    expect(a.freePlaces).toBe(a.slots.filter((s) => !s).length);
  });

  it('a load moved out of the way can still be fetched', () => {
    const sim = new Simulation({ seed: 1 });
    const a = new StorageAisle(sim, { id: 'a', position: P(), levels: 1, bays: 3, depth: 2, output: new Sink(sim, { id: 'out' }) });
    a.fill(8);
    for (let i = 0; i < 8; i++) {
      const all = a.available();
      a.retrieve(all.find((l) => a.slotAddress((a.locate(l) as { slot: number }).slot).deep === 1) ?? all[0]!);
      sim.run(120);
    }
    expect(sim.metrics.count('a.relocations')).toBeGreaterThan(0);
    expect(sim.metrics.count('out.consumed')).toBe(8);
  });
});

describe('limits that nothing checked', () => {
  const gate = (sim: Simulation, open: () => boolean, got: () => void) => {
    const g: FlowNode = { id: 'gate', canAccept: open, accept: (l) => (got(), sim.removeLoad(l)), poseOf: (_l, o) => o };
    sim.add(g);
    return g;
  };

  it('a sorter rejects a load after maxLaps laps, not one later', () => {
    const sim = new Simulation({ seed: 1 });
    const so = new LoopSorter(sim, { id: 'so', path: Path.from(P()).straight(10).arc(2, 180).straight(10).arc(2, 180).build(), speed: 1, maxLaps: 2 });
    let at = 0;
    so.addChute({ at: 8, node: gate(sim, () => false, () => {}) });
    so.addChute({ at: 12, node: new Sink(sim, { id: 'rejects', onConsume: () => void (at = sim.time) }), reject: true });
    new Source(sim, { id: 'q', output: so.addInduct({ id: 'i', at: 2 }), interval: 1e6, make: () => ({ dest: 'gate' }) });
    sim.run(500);
    expect(at).toBeGreaterThan(2 * so.length); // a 32.6 m loop at 1 m/s
    expect(at).toBeLessThan(3 * so.length);
  });

  it('a palletizer takes no cases while a finished pallet waits to leave', () => {
    const sim = new Simulation({ seed: 1 });
    let open = false;
    let pallets = 0;
    const pal = new Palletizer(sim, { id: 'pal', position: P(), perLayer: 1, layers: 2, cycleTime: 1, output: gate(sim, () => open, () => void pallets++) });
    new Source(sim, { id: 's', output: new Buffer(sim, { id: 'b', output: pal }), interval: 1, limit: 8 });
    sim.run(60);
    open = true;
    sim.run(60);
    expect([pallets, sim.metrics.count('pal.pallets')]).toEqual([4, 4]);
  });
});

describe('crew options', () => {
  const crew = (o: object, w: string[] = []) => {
    const sim = new Simulation({ seed: 1 });
    sim.on('warning', (x) => void w.push(x.message));
    return new Crew(sim, { id: 'c', home: P(), ...o });
  };

  it('a next task that needs a skill goes to someone who has it', () => {
    const c = crew({ size: 2, skills: [['a'], ['b']] });
    const who: string[] = [];
    c.request({ at: P(1), work: 5, needs: 'a', onDone: (_s, p) => void who.push(`a:${p}`), then: () => ({ at: P(2), work: 5, needs: 'b', onDone: (_s, p) => void who.push(`b:${p}`) }) });
    (c as unknown as { sim: Simulation }).sim.run(60);
    expect(who).toEqual(['a:0', 'b:1']);
    expect(c.members.map((m) => m.state)).toEqual(['idle', 'idle']);
  });

  it('says what is wrong with hours and away', () => {
    expect(() => crew({ hours: [{ person: 0, shifts: [[0, 100]] }, { person: 0, shifts: [[200, 300]] }] })).toThrow('hours[1] is a second entry for person 0');
    expect(() => crew({ hours: { person: 0, shifts: [[0, 100]] } })).toThrow('"c": hours must be a list');
    expect(() => crew({ away: { person: 0, from: 3 } })).toThrow('"c": away must be a list');
    const w: string[] = [];
    crew({ away: [{ person: 0, from: 3, till: 9 }] }, w);
    expect(w.join()).toMatch(/Crew "c" away\[0\].*"till"/);
  });
});

it('an equipment record with the name of an inherited property as its class is refused by name', () => {
  const issues = validateEquipment({ openebf: '0.1', id: 'a.b', version: '1.0.0', name: 'x', class: 'toString', behaviour: { a: 1 } });
  expect(issues.map((i) => i.path)).toContain('$.class');
  expect(issues.map((i) => i.message).join()).not.toContain('Cannot read');
});
