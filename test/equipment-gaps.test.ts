import { describe, expect, it } from 'vitest';
import {
  Buffer,
  Crew,
  Depalletizer,
  Fleet,
  type FlowNode,
  type Load,
  type LoadSize,
  LoopSorter,
  Path,
  Simulation,
  Sink,
  Source,
  Station,
  StorageAisle,
  TruckDock,
  VerticalLift,
  Workstation,
  failures,
  vec3,
} from '../src/core/index.js';
import type { Pose } from '../src/core/math.js';

const pallet = { kind: 'pallet', length: 1.2, width: 1.2, height: 1.5 };

describe('dock', () => {
  it('an outbound truck leaves full when fewer loads fit than its capacity', () => {
    const sim = new Simulation({ seed: 1 });
    const dock = new TruckDock(sim, { id: 'd', position: vec3(0, 0, 0), mode: 'outbound', interval: 3600, capacity: 26, maneuverTime: 10 });
    new Source(sim, { id: 'src', output: dock, interval: 5, make: () => pallet });
    let most = 0;
    sim.add({ step: () => void (most = Math.max(most, dock.loads.length)) });
    sim.run(4 * 3600);
    expect(most).toBe(22);
    expect(dock.fits(pallet)).toBe(22);
    expect(sim.metrics.count('d.trucks')).toBeGreaterThanOrEqual(3);
    // A full trailer is 100% full, though it holds fewer than `capacity`.
    expect(sim.metrics.stat('d.fill').mean).toBeCloseTo(1, 6);
  }, 60_000);
});

describe('source', () => {
  it('asks its output about the whole load size, not only its length', () => {
    const sim = new Simulation({ seed: 1 });
    const seen: LoadSize[] = [];
    const out: FlowNode = {
      id: 'probe',
      canAccept: (l) => (seen.push({ ...l }), true),
      accept: (l: Load) => sim.removeLoad(l),
      poseOf: (_l: Load, o: Pose) => o,
    };
    sim.add(out);
    new Source(sim, { id: 'src', output: out, interval: 10, limit: 1, make: () => pallet });
    sim.run(1);
    expect(seen[0]).toMatchObject({ length: 1.2, width: 1.2, height: 1.5 });
  });

  it('rejects a non-positive interval or limit, naming the node and field', () => {
    const sim = new Simulation();
    const k = new Sink(sim, { id: 'k' });
    expect(() => new Source(sim, { id: 's1', output: k, interval: 0 })).toThrow(/s1.*interval/);
    expect(() => new Source(sim, { id: 's2', output: k, interval: Number.NaN })).toThrow(/s2.*interval/);
    expect(() => new Source(sim, { id: 's3', output: k, interval: 1, limit: -1 })).toThrow(/s3.*limit/);
  });
});

describe('crew', () => {
  it('never gives a skilled task to an unqualified person, even without a skills list', () => {
    const sim = new Simulation({ seed: 1 });
    const crew = new Crew(sim, { id: 'crew', home: vec3(0, 0, 0), size: 1 });
    expect(() => crew.request({ at: vec3(1, 0, 0), work: 1, needs: 'pack' })).toThrow(/crew.*pack/);
  });

  it('a station needing a skill nobody in its crew has fails at build time', () => {
    const sim = new Simulation({ seed: 1 });
    const crew = new Crew(sim, { id: 'crew', home: vec3(0, 0, 0), size: 2, skills: [['pick']] });
    expect(() => new Station(sim, { id: 'st', position: vec3(5, 0.8, 0), processTime: 10, crew, crewSkill: 'pack' })).toThrow(/"st".*pack.*"crew"/);
    expect(() => new Station(sim, { id: 'st2', position: vec3(5, 0.8, 0), processTime: 10, crew, crewSkill: 'pick' })).not.toThrow();
  });

  it('a person who frees up skips tasks they are not qualified for', () => {
    const sim = new Simulation({ seed: 1 });
    // Person 0 picks only; person 1 packs only.
    const crew = new Crew(sim, { id: 'crew', home: vec3(0, 0, 0), size: 2, skills: [['pick'], ['pack']] });
    const by: Record<string, number[]> = { pick: [], pack: [] };
    const task = (needs: string) => ({ at: vec3(2, 0, 0), work: 10, needs, onDone: (_s: Simulation, p: number) => by[needs]!.push(p) });
    for (let i = 0; i < 3; i++) crew.request(task('pick'));
    for (let i = 0; i < 3; i++) crew.request(task('pack'));
    sim.run(500);
    expect(by.pick).toEqual([0, 0, 0]);
    expect(by.pack).toEqual([1, 1, 1]);
  });
});

function grid(): { wp: Record<string, ReturnType<typeof vec3>>; lanes: [string, string][] } {
  const wp: Record<string, ReturnType<typeof vec3>> = {};
  const lanes: [string, string][] = [];
  for (let x = 0; x < 4; x++)
    for (let z = 0; z < 3; z++) {
      wp[`w${x}${z}`] = vec3(x * 3, 0, z * 3);
      if (x) lanes.push([`w${x - 1}${z}`, `w${x}${z}`]);
      if (z) lanes.push([`w${x}${z - 1}`, `w${x}${z}`]);
    }
  return { wp, lanes };
}

describe('fleet', () => {
  it('spreads vehicles over distinct waypoints when homes repeat', () => {
    const sim = new Simulation({ seed: 1 });
    const f = new Fleet(sim, { id: 'f', waypoints: { a: vec3(0, 0, 0), b: vec3(3, 0, 0), c: vec3(6, 0, 0) }, lanes: [['a', 'b'], ['b', 'c']], vehicles: 2, homes: ['a', 'a'] });
    expect(new Set(f.vehicles.map((v) => v.node)).size).toBe(2);
  });

  it('a vehicle that fails on its way to a pickup releases its claim', () => {
    const sim = new Simulation({ seed: 1 });
    const { wp, lanes } = grid();
    // Vehicle 0 is nearer and gets the job; it fails between waypoints, away from the pickup.
    const f = new Fleet(sim, { id: 'f', waypoints: wp, lanes, vehicles: 2, homes: ['w30', 'w32'] });
    const pick = f.addPickup({ id: 'in', at: 'w00' });
    f.addDropoff({ id: 'out', at: 'w22', output: new Sink(sim, { id: 'sink' }) });
    new Source(sim, { id: 'src', output: pick, interval: 1e9, limit: 1 });
    sim.run(0.5);
    expect(f.vehicles[0]!.state).toBe('toPickup');
    failures(sim).set('f/vehicle/0', true);
    sim.run(600);
    expect(sim.metrics.count('sink.consumed')).toBe(1);
  }, 60_000);

  it('a pickup no vehicle can reach does not starve the others', () => {
    const sim = new Simulation({ seed: 1 });
    const f = new Fleet(sim, {
      id: 'f',
      waypoints: { a: vec3(0, 0, 0), b: vec3(3, 0, 0), c: vec3(6, 0, 0), island: vec3(20, 0, 0) },
      lanes: [['a', 'b'], ['b', 'c']],
      vehicles: 1,
      homes: ['b'],
    });
    const lost = f.addPickup({ id: 'lost', at: 'island' });
    const ok = f.addPickup({ id: 'ok', at: 'a' });
    f.addDropoff({ id: 'out', at: 'c', output: new Sink(sim, { id: 'sink' }) });
    new Source(sim, { id: 's1', output: lost, interval: 1e9, limit: 1 });
    new Source(sim, { id: 's2', output: ok, interval: 30, startAt: 1, limit: 3 });
    sim.run(600);
    expect(sim.metrics.count('sink.consumed')).toBe(3);
    expect(sim.metrics.count('f.unreachable')).toBe(1);
  }, 60_000);
});

describe('storage', () => {
  it('double-deep: a deep load waits while its front load cannot be moved, and never passes through it', () => {
    const sim = new Simulation({ seed: 1 });
    const sink = new Sink(sim, { id: 'k' });
    const a = new StorageAisle(sim, { id: 'a', position: vec3(0, 0, 0), levels: 1, bays: 1, depth: 2, output: sink });
    // One level, one bay, two sides × two deep = 4 slots, all full.
    const back = sim.createLoad({}, 'x');
    const front = sim.createLoad({}, 'x');
    a.place(back, a.slotIndex({ level: 0, side: -1, bay: 0, deep: 1 }));
    a.place(front, a.slotIndex({ level: 0, side: -1, bay: 0, deep: 0 }));
    const other = [sim.createLoad({}, 'x'), sim.createLoad({}, 'x')];
    a.place(other[0]!, a.slotIndex({ level: 0, side: 1, bay: 0, deep: 1 }));
    a.place(other[1]!, a.slotIndex({ level: 0, side: 1, bay: 0, deep: 0 }));
    a.retrieve(back);
    sim.run(120);
    // Nowhere to put the front load: the deep one stays put.
    expect(sim.metrics.count('k.consumed')).toBe(0);
    expect(a.locate(back)).toEqual({ at: 'slot', slot: a.slotIndex({ level: 0, side: -1, bay: 0, deep: 1 }) });
    expect(sim.metrics.count('a.relocationBlocked')).toBe(1);
    // Free a slot: the front load is moved aside and the deep one comes out.
    a.retrieve(other[1]!);
    sim.run(300);
    expect(sim.metrics.count('k.consumed')).toBe(2);
    expect(sim.metrics.count('a.relocations')).toBe(1);
  }, 60_000);

  it('double-deep: new loads never take the last free slot on a level, and the aisle takes no load it would have to keep', () => {
    const sim = new Simulation({ seed: 1 });
    const a = new StorageAisle(sim, { id: 'a', position: vec3(0, 0, 0), levels: 2, bays: 1, depth: 2 });
    // Level 0: 3 of 4 slots full. Level 1: empty.
    a.place(sim.createLoad({}, 'x'), a.slotIndex({ level: 0, side: -1, bay: 0, deep: 1 }));
    a.place(sim.createLoad({}, 'x'), a.slotIndex({ level: 0, side: -1, bay: 0, deep: 0 }));
    a.place(sim.createLoad({}, 'x'), a.slotIndex({ level: 0, side: 1, bay: 0, deep: 1 }));
    const buf = new Buffer(sim, { id: 'buf', output: a });
    for (let i = 0; i < 5; i++) buf.accept(sim.createLoad({}, 'x'));
    sim.run(600);
    // Level 1 takes 3 and keeps one free; level 0 keeps its one free slot.
    const onLevel = (lv: number) => a.slots.filter((l, i) => l && a.slotAddress(i).level === lv).length;
    expect([onLevel(0), onLevel(1)]).toEqual([3, 3]);
    expect(a.freePlaces).toBe(2);
    // The other two wait upstream, not in the aisle's infeed.
    expect(buf.length).toBe(2);
    expect(a.canAccept(sim.createLoad({}, 'x'))).toBe(false);
  }, 60_000);

  it('double-deep: new stores never starve a requested deep load (round 11)', () => {
    // 1 level, 1 bay, all 4 slots full, 30 loads at the infeed. The deep load B is
    // asked for at once; every 60 s the front load on the other side is asked for.
    // Each retrieval frees a slot: it must go to B's relocation, not to a new store.
    const sim = new Simulation({ seed: 1 });
    const out: string[] = [];
    const sink = new Sink(sim, { id: 'k', onConsume: (l) => out.push(String(l.data['name'])) });
    const a = new StorageAisle(sim, { id: 'a', position: vec3(0, 0, 0), levels: 1, bays: 1, depth: 2, output: sink });
    const mk = (name: string) => sim.createLoad({ data: { name } }, 'x');
    const at = (side: -1 | 1, deep: 0 | 1) => a.slotIndex({ level: 0, side, bay: 0, deep });
    const B = mk('B');
    a.place(mk('A'), at(-1, 0));
    a.place(B, at(-1, 1));
    a.place(mk('C'), at(1, 0));
    a.place(mk('D'), at(1, 1));
    const buf = new Buffer(sim, { id: 'buf', output: a });
    for (let i = 0; i < 30; i++) buf.accept(mk('N' + i));
    expect(a.retrieve(B)).toBe(true);
    const tick = (): void => {
      const l = a.slots[at(1, 0)];
      if (l && !a.pendingRetrievals().includes(l)) a.retrieve(l);
      sim.schedule(60, tick);
    };
    sim.schedule(5, tick);
    sim.run(300);
    // B comes out second, right after the first load that freed a slot.
    expect(out.slice(0, 2)).toEqual(['C', 'B']);
    expect(a.pendingRetrievals()).not.toContain(B);

    // A new store never goes in front of a requested deep load either (it would only have to be moved).
    const s2 = new Simulation({ seed: 1 });
    const k2 = new Sink(s2, { id: 'k' });
    const a2 = new StorageAisle(s2, { id: 'a', position: vec3(0, 0, 0), levels: 1, bays: 2, depth: 2, output: k2 });
    const deep = s2.createLoad({}, 'x');
    a2.place(deep, a2.slotIndex({ level: 0, side: -1, bay: 0, deep: 1 }));
    for (const bay of [0, 1]) for (const d of [0, 1] as const) a2.place(s2.createLoad({}, 'x'), a2.slotIndex({ level: 0, side: 1, bay, deep: d }));
    // The shuttle is busy with another load first, so a store comes before the deep load.
    a2.retrieve(a2.slots[a2.slotIndex({ level: 0, side: 1, bay: 1, deep: 0 })]!);
    a2.retrieve(deep);
    const b2 = new Buffer(s2, { id: 'buf', output: a2 });
    for (let i = 0; i < 5; i++) b2.accept(s2.createLoad({}, 'x'));
    s2.run(300);
    expect(s2.metrics.count('k.consumed')).toBe(2);
    // No front load was moved to get it out (a compaction afterwards is fine).
    expect(s2.metrics.count('a.relocations') - s2.metrics.count('a.compactions')).toBe(0);
  }, 60_000);
});

describe('vertical lift', () => {
  it('a route to a level with no outlet throws, naming the lift and level', () => {
    const sim = new Simulation({ seed: 1 });
    const k = new Sink(sim, { id: 'k' });
    const lift = new VerticalLift(sim, { id: 'l', position: vec3(), levels: [0, 3, 6], output: (lv) => (lv === 2 ? k : null), route: () => 1 });
    new Source(sim, { id: 's', output: lift.inlet(0), interval: 5, limit: 1 });
    expect(() => sim.run(60)).toThrow(/"l".*level 1/);
  });
});

describe('depalletizer', () => {
  it('a pallet that lists no cases sends none on', () => {
    const sim = new Simulation({ seed: 1 });
    const sink = new Sink(sim, { id: 'sink' });
    const pallets = new Sink(sim, { id: 'pallets' });
    const dp = new Depalletizer(sim, { id: 'dp', position: vec3(0, 0, 0), output: sink, palletOutput: pallets });
    new Source(sim, { id: 'src', output: dp, interval: 1e9, limit: 1, make: () => ({ kind: 'pallet', length: 1.2, width: 0.8, height: 0.2, data: { cases: [] } }) });
    sim.run(100);
    expect(sim.metrics.count('dp.cases')).toBe(0);
    expect(sim.metrics.count('sink.consumed')).toBe(0);
    expect(sim.metrics.count('pallets.consumed')).toBe(1);
  });
});

describe('workstation', () => {
  it('an order needing zero units of a SKU is complete', () => {
    const sim = new Simulation({ seed: 1 });
    const done = new Sink(sim, { id: 'done' });
    const ws = new Workstation(sim, { id: 'ws', position: vec3(), orderOutput: done });
    new Source(sim, { id: 'o', output: ws.orderPort, interval: 1e9, limit: 1, make: () => ({ data: { need: { A: 0 } } }) });
    sim.run(30);
    expect(sim.metrics.count('done.consumed')).toBe(1);
  });
});

describe('sorter', () => {
  it('without a reject chute, a load no chute can take waits at its induct instead of riding the loop', () => {
    const sim = new Simulation({ seed: 1 });
    const so = new LoopSorter(sim, { id: 'so', path: Path.from(vec3(0, 0.8, 0)).straight(10).arc(10 / Math.PI, 180).straight(10).arc(10 / Math.PI, 180).build(), carriers: 10, speed: 2 });
    const ind = so.addInduct({ id: 'in', at: 1, capacity: 5 });
    so.addChute({ at: 5, node: new Sink(sim, { id: 'a' }) });
    new Source(sim, { id: 's', output: ind, interval: 3, make: (_s, i) => ({ dest: i === 2 ? 'nowhere' : 'a' }) });
    sim.run(600);
    expect(so.fill).toBe(0);
    expect(sim.metrics.count('so.noChute')).toBe(1);
    expect(sim.metrics.count('so.sorted')).toBe(1);
  }, 60_000);

  it('with a reject chute, an unreachable load is still rejected', () => {
    const sim = new Simulation({ seed: 1 });
    const so = new LoopSorter(sim, { id: 'so', path: Path.from(vec3(0, 0.8, 0)).straight(10).arc(10 / Math.PI, 180).straight(10).arc(10 / Math.PI, 180).build(), carriers: 10, speed: 2 });
    const ind = so.addInduct({ id: 'in', at: 1, capacity: 5 });
    so.addChute({ at: 5, node: new Sink(sim, { id: 'a' }) });
    so.addChute({ at: 15, node: new Sink(sim, { id: 'r' }), reject: true });
    new Source(sim, { id: 's', output: ind, interval: 3, limit: 4, make: (_s, i) => ({ dest: i === 2 ? 'nowhere' : 'a' }) });
    sim.run(600);
    expect(sim.metrics.count('so.rejected')).toBe(1);
    expect(sim.metrics.count('so.sorted')).toBe(3);
    expect(sim.metrics.count('so.noChute')).toBe(0);
  }, 60_000);
});

describe('buffer', () => {
  it('poses waiting loads in order and stays fast with a long queue', () => {
    const queue = (n: number) => {
      const sim = new Simulation({ seed: 1 });
      const st = new Station(sim, { id: 'st', position: vec3(), processTime: 1e9 });
      const b = new Buffer(sim, { id: 'b', output: st });
      const loads: Load[] = [];
      for (let i = 0; i < n; i++) {
        const l = sim.createLoad({}, 'x');
        loads.push(l);
        b.accept(l);
      }
      return { b, loads };
    };
    const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    const long = queue(20000);
    // The first went straight on to the station; the rest line up from the origin.
    expect(long.b.poseOf(long.loads[1]!, p).x).toBeCloseTo(0);
    expect(long.b.poseOf(long.loads[11]!, p).x).toBeCloseTo(7);
    // A pose must not scan the queue (it did: 20 000 poses took seconds). Count the
    // queue reads poseOf makes, instead of timing it: a timed ratio failed under load.
    let reads = 0;
    const counted = (long.b as unknown as { queue: unknown[] }).queue;
    (long.b as unknown as { queue: unknown[] }).queue = new Proxy(counted, {
      get(target, key, receiver) {
        if ((typeof key === 'string' && /^\d+$/.test(key)) || key === Symbol.iterator || key === 'indexOf' || key === 'findIndex' || key === 'find' || key === 'some' || key === 'forEach') reads++;
        return Reflect.get(target, key, receiver);
      },
    });
    for (const l of long.loads) long.b.poseOf(l, p);
    expect(reads).toBe(0);
    expect(long.b.poseOf(long.loads[19999]!, p).x).toBeCloseTo(long.b.poseOf(long.loads[2]!, p).x + 19997 * 0.7, 3);
  }, 60_000);

  it('rejects a non-positive capacity', () => {
    const sim = new Simulation();
    expect(() => new Buffer(sim, { id: 'b', output: new Sink(sim, { id: 'k' }), capacity: 0 })).toThrow(/"b".*capacity/);
  });
});

describe('constructor checks', () => {
  it('equipment rejects nonsense numbers, naming the node and field', () => {
    const sim = new Simulation();
    const k = new Sink(sim, { id: 'k' });
    expect(() => new Station(sim, { id: 'st', position: vec3(), processTime: -1 })).toThrow(/"st".*processTime/);
    expect(() => new Station(sim, { id: 'st2', position: vec3(), processTime: 1, capacity: 0 })).toThrow(/"st2".*capacity/);
    expect(() => new TruckDock(sim, { id: 'd', position: vec3(), mode: 'outbound', interval: 10, capacity: 0 })).toThrow(/"d".*capacity/);
    expect(() => new Fleet(sim, { id: 'f', waypoints: { a: vec3() }, lanes: [], vehicles: 1, speed: 0 })).toThrow(/"f".*speed/);
    expect(() => new VerticalLift(sim, { id: 'l', position: vec3(), levels: [0, Number.NaN] })).toThrow(/"l".*levels/);
    expect(() => new StorageAisle(sim, { id: 'a', position: vec3(), bays: 0 })).toThrow(/"a".*bays/);
    expect(() => new Crew(sim, { id: 'c', home: vec3(), speed: -1 })).toThrow(/"c".*speed/);
    expect(() => new Depalletizer(sim, { id: 'dp', position: vec3(), cycleTime: Number.POSITIVE_INFINITY, output: k })).toThrow(/"dp".*cycleTime/);
  });
});

describe('scenario: aisle fields', () => {
  it('passes slotDepth, frontLength, bufferCapacity and queueCapacity to the aisle, and validates them', async () => {
    const { buildScenario, validateScenario } = await import('../src/scenario/index.js');
    const spec = {
      version: 1,
      nodes: [
        { type: 'sink', id: 'k' },
        { type: 'aisle', id: 'a', position: [0, 0, 0], levels: 2, bays: 4, slotDepth: 0.8, frontLength: 5, bufferCapacity: 4, queueCapacity: 6, output: 'k' },
      ],
    };
    expect(validateScenario(spec)).toEqual([]);
    const b = buildScenario(new Simulation(), spec as never);
    const a = b.aisles[0]!;
    expect([a.slotDepth, a.frontLength, a.bufferCapacity, a.queueCapacity]).toEqual([0.8, 5, 4, 6]);
    const bad = { ...spec, nodes: [spec.nodes[0], { ...spec.nodes[1], bufferCapacity: 0, slotDepth: -1 }] };
    expect(validateScenario(bad).map((i) => i.path)).toEqual(expect.arrayContaining(['nodes[1].bufferCapacity', 'nodes[1].slotDepth']));
  });
});
