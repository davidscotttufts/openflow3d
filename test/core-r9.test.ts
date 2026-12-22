// Fixes from the ninth grading of the core engine.
import { describe, expect, it } from 'vitest';
import { Path, Rng, SCENARIO_LIMITS, Simulation, Sink, Source, Station, StorageAisle, Timeline, staticChecks, validateScenario, vec3 } from '../src/core/index.js';

const aisle = (extra: Record<string, unknown>) => ({
  version: 1,
  nodes: [{ type: 'aisle', id: 'a', position: [0, 0, 0], levels: 4, bays: 10, output: 's', ...extra }, { type: 'sink', id: 's' }],
});

describe('validateScenario: an aisle\'s liftLoads is bounded', () => {
  it('refuses liftLoads above SCENARIO_LIMITS.maxCapacity, naming the field', () => {
    const issues = validateScenario(aisle({ liftLoads: SCENARIO_LIMITS.maxCapacity + 1 }));
    expect(issues).toEqual([expect.objectContaining({ path: 'nodes[0].liftLoads', message: expect.stringMatching(/≤ 100,000/) })]);
    expect(validateScenario(aisle({ liftLoads: SCENARIO_LIMITS.maxCapacity }))).toEqual([]);
    expect(validateScenario(aisle({ liftLoads: 0 }))[0]?.path).toBe('nodes[0].liftLoads');
    expect(validateScenario(aisle({ liftLoads: 1.5 }))[0]?.path).toBe('nodes[0].liftLoads');
  });
});

describe('Rng gives the same numbers on every machine', () => {
  it('matches mulberry32 known answers', () => {
    // mulberry32(1) is 0.6270739405881613 in every reference implementation.
    const r = new Rng(1);
    expect([r.next(), r.next(), r.next()]).toEqual([0.6270739405881613, 0.002735721180215478, 0.5274470399599522]);
    const d = Rng.derive(1, 'x');
    expect([d.next(), d.next()]).toEqual([0.06700484664179385, 0.8825211019720882]);
    expect(new Rng(4294967295).next()).toBe(0.8964226141106337);
  });
});

describe('Timeline: a backward seek never restores a checkpoint after the target', () => {
  const build = (sim: Simulation) => {
    const done = new Sink(sim, { id: 'done' });
    const exit = sim.track({ id: 'exit', path: Path.line(vec3(6, 0, 0), vec3(9, 0, 0)) }).connect(done);
    const pick = new Station(sim, { id: 'pick', position: vec3(6, 0, 0), processTime: (_l, s) => s.rng.range(3, 6), output: exit });
    const feed = sim.track({ id: 'feed', path: Path.line(vec3(0, 0, 0), vec3(6, 0, 0)) }).connect(pick);
    new Source(sim, { id: 'arrivals', output: feed, interval: (s) => s.rng.exp(5) });
  };

  it('seeks to just before a checkpoint from the one before it', () => {
    const tl = new Timeline(build, { seed: 3, checkpoints: { every: 100, keep: 8 } });
    tl.seek(500);
    for (let i = 0; i < 1000 && !tl.warm(50); i++);
    expect(tl.checkpoints).toContain(300);
    const sim = tl.seek(299.9);
    expect(sim.time).toBeCloseTo(299.9, 6);
    expect(tl.restores).toBe(1);
    const fresh = new Timeline(build, { seed: 3 });
    fresh.seek(299.9);
    expect(sim.metrics.snapshot()).toEqual(fresh.sim.metrics.snapshot());
    expect(sim.loadCount).toBe(fresh.sim.loadCount);
  });
});

describe('the time step sanity check', () => {
  it('never advises "dt ≤ 0 s": small figures keep significant figures', () => {
    const spec = {
      version: 1,
      nodes: [
        { type: 'source', id: 'in', output: 't', rate: 100 },
        { type: 'track', id: 't', path: { start: [0, 0, 0], segments: [{ straight: 10 }] }, speed: 1e6, exits: ['s'] },
        { type: 'sink', id: 's' },
      ],
    };
    const check = staticChecks(spec).find((c) => c.name === 'time step')!;
    expect(check.status).toBe('warn');
    expect(check.detail).not.toMatch(/dt ≤ 0 s|\(0 s per pitch\)/);
    expect(check.detail).toMatch(/use dt ≤ \d\.?\d*e-\d+ s|use dt ≤ 0\.000\d+ s/);
    // Ordinary figures are still given to three decimals.
    const slow = staticChecks({ ...spec, dt: 1, nodes: spec.nodes.map((n) => (n.type === 'track' ? { ...n, speed: 0.8 } : n)) }).find((c) => c.name === 'time step')!;
    expect(slow.detail).toMatch(/\(0\.813 s per pitch\)/);
  });
});

describe('Simulation: a dt given as text says so', () => {
  it('quotes a string dt', () => {
    expect(() => new Simulation({ dt: '0.1' as unknown as number })).toThrow('dt must be a positive finite number, got "0.1"');
    expect(() => new Simulation({ dt: -1 })).toThrow('dt must be a positive finite number, got -1');
  });
});

describe('Source: intervals under 1 µs', () => {
  it('refuses a constant interval below 1 µs', () => {
    const sim = new Simulation();
    const out = new Sink(sim, { id: 'out' });
    expect(() => new Source(sim, { id: 'src', output: out, interval: 1e-7 })).toThrow('"src": interval must be at least 1e-6 s (got 1e-7)');
    expect(() => new Source(sim, { id: 'ok', output: out, interval: 1e-6, limit: 10 })).not.toThrow();
  });

  it('keeps a shorter gap from a function as 1 µs, as documented', () => {
    const sim = new Simulation({ dt: 0.001 });
    const out = new Sink(sim, { id: 'out' });
    const src = new Source(sim, { id: 'src', output: out, interval: () => 1e-7, limit: 2000 });
    sim.advanceTo(0.001);
    expect(src.count).toBeGreaterThanOrEqual(999);
    expect(src.count).toBeLessThanOrEqual(1001); // 10,000 if 1e-7 s were kept
  });
});

describe('Path: an arc\'s heading', () => {
  it('pointAt gives the chord\'s heading, within 1.5° of the tangent; the builder\'s is exact', () => {
    const b = Path.from(vec3(0, 0, 0)).arc(2, 90);
    expect(b.headingDeg).toBe(90);
    const path = b.build();
    const end = (path.pointAt(path.length).yaw * 180) / Math.PI;
    expect(end).toBeCloseTo(88.5, 6);
    expect((path.pointAt(0).yaw * 180) / Math.PI).toBeCloseTo(1.5, 6);
  });

  it('to() turns the heading toward the point, so the next straight carries on that way', () => {
    const b = Path.from(vec3(0, 0, 0)).to(vec3(0, 0, 5));
    expect(b.headingDeg).toBe(90);
    const end = b.straight(1).position;
    expect(end.x).toBeCloseTo(0, 9);
    expect(end.z).toBeCloseTo(6, 9);
  });
});

describe('double-deep relocation', () => {
  const lane = (handlingTime = 10) => {
    const sim = new Simulation({ seed: 1 });
    const k = new Sink(sim, { id: 'k' });
    const a = new StorageAisle(sim, { id: 'a', position: vec3(0, 0, 0), levels: 1, bays: 2, depth: 2, output: k, shuttle: { handlingTime } });
    const back = sim.createLoad({}, 'x');
    const front = sim.createLoad({}, 'x');
    a.place(back, a.slotIndex({ level: 0, side: -1, bay: 0, deep: 1 }));
    a.place(front, a.slotIndex({ level: 0, side: -1, bay: 0, deep: 0 }));
    return { sim, a, back, front };
  };
  const doneAt = (sim: Simulation, n: number) => {
    while (sim.metrics.count('k.consumed') < n && sim.time < 3600) sim.run(0.1);
    return sim.time;
  };

  it('takes a requested front load out first instead of moving it aside', () => {
    const { sim, a, back, front } = lane();
    // Keep the shuttle busy so both requests wait in its queue, the deep one first.
    const other = sim.createLoad({}, 'x');
    a.place(other, a.slotIndex({ level: 0, side: 1, bay: 1, deep: 0 }));
    a.retrieve(other);
    a.retrieve(back);
    a.retrieve(front);
    doneAt(sim, 3);
    expect(sim.metrics.count('k.consumed')).toBe(3);
    expect(sim.metrics.count('a.relocations')).toBe(0);
  });

  it('moving the front load aside costs two handling times', () => {
    const blocked = lane();
    blocked.a.retrieve(blocked.back);
    const tBlocked = doneAt(blocked.sim, 1);
    expect(blocked.sim.metrics.count('a.relocations')).toBe(1);
    // The same deep load with nothing in front of it.
    const sim = new Simulation({ seed: 1 });
    const k = new Sink(sim, { id: 'k' });
    const a = new StorageAisle(sim, { id: 'a', position: vec3(0, 0, 0), levels: 1, bays: 2, depth: 2, output: k, shuttle: { handlingTime: 10 } });
    const back = sim.createLoad({}, 'x');
    a.place(back, a.slotIndex({ level: 0, side: -1, bay: 0, deep: 1 }));
    a.retrieve(back);
    const tFree = doneAt(sim, 1);
    // Less a rounding error: the two runs' times can differ by exactly 20 s, give or take 1e-12.
    expect(tBlocked - tFree).toBeGreaterThanOrEqual(2 * 10 - 1e-9);
    expect(tBlocked - tFree).toBeLessThan(2 * 10 + 10);
  });
});
