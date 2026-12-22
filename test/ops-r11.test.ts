// Round 11, site operations findings 1 to 4.
import { describe, expect, it } from 'vitest';
import { Simulation, Sink, vec3 } from '../src/core/index.js';
import { ManagedFleet, findProblems, handover, importOperations } from '../src/operations/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const { readFileSync } = await ((m: string) => import(m) as Promise<Loose>)('node:fs');
const read = (f: string): Loose => JSON.parse(readFileSync(new URL(`../examples/operations/${f}.json`, import.meta.url), 'utf8'));

describe('finding 1: battery drain', () => {
  // One forklift round a loop, along the axes or turned 45° (where x + z stays the same along two of its lanes).
  const drained = (turned: boolean) => {
    const c = Math.SQRT1_2;
    const P = (x: number, z: number) => (turned ? vec3(x * c + z * c, 0, -x * c + z * c) : vec3(x, 0, z));
    const sim = new Simulation({ seed: 1, dt: 0.1 });
    const runtime = 100_000;
    const f = new ManagedFleet(sim, {
      id: 'f', kind: 'forklift', vehicles: 1, speed: 2, handlingTime: 10,
      waypoints: { a: P(0, 0), n: P(15, 0), b: P(30, 0), s: P(15, 6), p0: P(12, -5), c0: P(12, 12) },
      lanes: [['a', 'n', 'one-way'], ['n', 'b', 'one-way'], ['b', 's', 'one-way'], ['s', 'a', 'one-way'], ['n', 'p0'], ['s', 'c0'], ['n', 's']],
      homes: ['p0'],
      battery: { runtime, chargeTime: 300, chargers: ['c0'] },
    });
    const out = new Sink(sim, { id: 'out' });
    const pickup = f.addPickup({ id: 'pick', at: 'a', capacity: 1000 });
    f.addDropoff({ id: 'drop', at: 'b', output: out });
    for (let i = 0; i < 200; i++) pickup.accept(sim.createLoad({ kind: 'pallet', length: 1.2, width: 0.8, height: 1, dest: 'out' }, 't'));
    // Seconds moving, loading or unloading, counted from the vehicle's own position.
    let working = 0;
    for (let i = 0; i < 18_000; i++) {
      const v = f.vehicles[0]!;
      const [x, z, st] = [v.pos.x, v.pos.z, v.state];
      sim.step();
      if (Math.hypot(v.pos.x - x, v.pos.z - z) > 1e-9 || st === 'loading' || st === 'unloading') working += sim.dt;
    }
    return { working, drained: (1 - f.charge(0)) * runtime };
  };
  it('drains a second of runtime for every second of work, whichever way the lanes run', () => {
    for (const turned of [false, true]) {
      const { working, drained: d } = drained(turned);
      expect(working).toBeGreaterThan(1000);
      expect(d, turned ? 'turned 45°' : 'along the axes').toBeCloseTo(working, -1);
    }
  });
});

describe('finding 2: times of day with a start that has an offset', () => {
  const doors = { D1: 'door-1', D2: 'door-2' };
  const trucks = 'Trailer,Dock Door,ETA,Cutoff\nA,D1,07:00,08:00\nB,D2,2026-03-02 07:00+01:00,2026-03-02 08:00+01:00\nC,D1,2026-03-02 07:30,2026-03-02 09:00\n';
  const at = (start: string) => {
    const r = importOperations(read('ship-waves'), read('ship-waves-operations'), { doors, trucks, start });
    const d = r.operations.docks as Loose;
    const all = [...d['door-1'].appointments, ...d['door-2'].appointments];
    return { at: Object.fromEntries(all.map((a: Loose) => [a.id, a.at])), start: r.start, issues: r.issues.map((i: Loose) => i.message) };
  };
  it("are read on the start's own clock, as are dates written without an offset", () => {
    expect(at('2026-03-02 06:00').at).toEqual({ A: 3600, B: 0, C: 5400 });
    const plus = at('2026-03-02 06:00+01:00');
    expect(plus.at).toEqual({ A: 3600, B: 3600, C: 5400 });
    expect(plus.start).toBe('2026-03-02 06:00:00+01:00');
    const minus = at('2026-03-02T06:00-05:00');
    expect([minus.at.A, minus.at.C]).toEqual([3600, 5400]);
    expect(minus.issues.join(' ')).toMatch(/2026-03-02 07:00\+01:00 is before the start \(2026-03-02 06:00-05:00\)/);
  });
});

describe('finding 3: the handover lists what to do first in the documented order', () => {
  const tasks = (pickers: number, now: number) => {
    const s = read('ship-waves');
    s.dt = 0.5;
    for (const n of s.nodes) if (n.type === 'crew') n.size = pickers;
    s.failures = [{ target: 'door-2', at: now - 1800, duration: 7200 }];
    // Set up with a 20 s setup at the pick desk (the default until it became 180 s), so a truck's chance is exactly 20% below.
    const o = read('ship-waves-operations');
    for (const p of o.pickAreas) p.setupTime = 20;
    return handover(s, o, { now, ahead: 7200, seeds: [1, 2, 3, 4, 5] }).tasks;
  };
  it('down, late, orders, at risk (from a chance of 20%), short', () => {
    // At 10800 one truck has a chance of exactly 0.2 to leave late: listed, as from 20%.
    const a = tasks(1, 10_800);
    expect(a.map((t) => t.kind)).toEqual(['down', 'late', 'at risk', 'short']);
    expect(a.find((t) => t.kind === 'at risk')!.chance).toBeCloseTo(0.2, 9);
    expect(tasks(1, 16_200).map((t) => t.kind)).toEqual(['down', 'orders', 'at risk', 'short', 'short']);
  }, 120_000);
});

describe('finding 4: a fleet held up for a small share of its work', () => {
  it('is congested from 5% of its working time', () => {
    const n = 12;
    const waypoints = Object.fromEntries(Array.from({ length: n }, (_, i) => [`w${i}`, [10 * Math.cos((2 * Math.PI * i) / n), 0, 10 * Math.sin((2 * Math.PI * i) / n)]]));
    const lanes = Array.from({ length: n }, (_, i) => [`w${i}`, `w${(i + 1) % n}`, 'one-way']);
    const { problems } = findProblems({
      version: 1,
      duration: 3600,
      nodes: [
        { type: 'source', id: 's', output: 'in', interval: 20 },
        { type: 'fleet', id: 'f', waypoints, lanes, vehicles: 4, speed: 1, handlingTime: 5, pickups: [{ id: 'in', at: 'w0' }], dropoffs: [{ id: 'off', at: 'w6', output: 'out' }] },
        { type: 'sink', id: 'out' },
      ],
    });
    const jam = problems.find((p) => p.kind === 'congested');
    expect(jam?.evidence.share).toBeGreaterThanOrEqual(0.05);
    expect(jam!.evidence.share).toBeLessThan(0.1);
  }, 60_000);
});

describe('finding 6: the operations schema is as strict as the validator', () => {
  it('refuses a fixed late below 0, and staging numbers above 100000', async () => {
    const { operationsJsonSchema } = await import('../src/operations/index.js');
    const sch = JSON.parse(JSON.stringify(operationsJsonSchema)) as Loose;
    const door = sch.properties.docks.additionalProperties.properties;
    const late = door.appointments.items.properties.late.oneOf as Loose[];
    expect(late[0]).toMatchObject({ type: 'number', minimum: 0 });
    expect(late.find((x) => x.properties?.const).properties.const.minimum).toBe(0);
    expect(late.some((x) => x.properties?.uniform)).toBe(true);
    const staging = door.staging.properties;
    expect([staging.capacity.maximum, staging.columns.maximum]).toEqual([100_000, 100_000]);
  });
});
