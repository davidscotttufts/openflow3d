import { describe, expect, it } from 'vitest';
import { Crew, Simulation, vec3 } from '../src/core/index.js';
import { applyChanges, buildOperations, tryChanges, validateOperations, workByHour } from '../src/operations/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const { readFileSync } = await ((m: string) => import(m) as Promise<Loose>)('node:fs');
const read = (n: string) => JSON.parse(readFileSync(new URL(`../examples/operations/${n}.json`, import.meta.url), 'utf8')) as Loose;
const forklifts = () => [read('forklift-crew'), read('forklift-crew-operations')] as const;
const yard = () => [read('truck-yard'), read('truck-yard-operations')] as const;

describe('away', () => {
  it('keeps one person off for a while; they finish their task first', () => {
    const sim = new Simulation({ seed: 1, dt: 0.5 });
    const crew = new Crew(sim, { id: 'c', home: vec3(0, 0, 0), size: 2, away: [{ person: 0, from: 100, to: 200 }, { person: 0, from: 200, to: 300 }, { person: 1, from: 50 }] });
    const done: [number, number][] = [];
    const ask = (work: number) => crew.request({ at: vec3(0, 0, 0), work, onDone: (s, p) => void done.push([p, s.time]) });
    sim.at(90, () => ask(60));
    sim.at(160, () => ask(10));
    sim.run(170);
    expect(crew.members.map((m) => m.state)).toEqual(['off', 'off']);
    expect([crew.present(0), crew.waiting]).toEqual([false, 1]);
    sim.run(200);
    expect(done.map(([p]) => p)).toEqual([0, 0]);
    expect(done[0]![1]).toBeGreaterThan(149);
    expect(done[1]![1]).toBeGreaterThan(309);
    expect(crew.members.map((m) => m.state)).toEqual(['idle', 'off']);
  });

  it('goes with shifts, and is off from the start', () => {
    const sim = new Simulation({ seed: 1, dt: 1 });
    const crew = new Crew(sim, { id: 'c', home: vec3(0, 0, 0), size: 1, shifts: [[100, 200], [300, 400]], away: [{ person: 0, from: 50, to: 350 }] });
    sim.run(340);
    expect(crew.members[0]!.state).toBe('off');
    sim.run(15);
    expect(crew.members[0]!.state).toBe('idle');
    sim.run(60);
    expect(crew.members[0]!.state).toBe('off');
    expect(() => new Crew(new Simulation(), { id: 'c', home: vec3(0, 0, 0), away: [{ person: 1, from: 0 }] })).toThrow(/away\[0\]\.person/);
    expect(() => new Crew(new Simulation(), { id: 'c', home: vec3(0, 0, 0), away: [{ person: 0, from: 9, to: 9 }] })).toThrow(/after from/);
  });

  it('gives a vehicle no work, and is checked in the file', () => {
    const [s, o] = forklifts();
    o.fleets.forklifts.away = [{ vehicle: 0, from: 0 }, { vehicle: 1, from: 0, to: 3600, reason: 'check' }];
    const sim = new Simulation({ seed: 1, dt: s.dt });
    const { fleets } = buildOperations(sim, s, o);
    const moved = new Map<string, number>();
    sim.on('activity', (a) => void (a.kind === 'move' && !moved.has(a.actor) && moved.set(a.actor, a.began)));
    sim.run(600);
    expect([fleets[0]!.away(0), fleets[0]!.away(1), fleets[0]!.away(2)]).toEqual(['away', 'check', null]);
    sim.run(6600);
    expect(moved.has('forklifts/vehicle/0')).toBe(false);
    expect(moved.get('forklifts/vehicle/1')).toBeGreaterThanOrEqual(3600);
    const paths = (f: (x: Loose) => void) => {
      const [, x] = forklifts();
      f(x);
      return validateOperations(x, s).map((i) => i.path);
    };
    expect(paths((x) => (x.fleets.forklifts.away = [{ vehicle: 3, from: 0 }, { from: 1 }, { vehicle: 0, from: 5, to: 5 }]))).toEqual(['fleets.forklifts.away[0].vehicle', 'fleets.forklifts.away[1].vehicle', 'fleets.forklifts.away[2].to']);
    expect(paths((x) => (x.crews = { floor: { away: [{ person: 2, from: 0 }, { person: 3, from: 0 }] }, forklifts: {} }))).toEqual(['crews.floor.away[1].person', 'crews.forklifts']);
  }, 60_000);
});

describe('applyChanges', () => {
  it('makes each change in copies of the files', () => {
    const [s, o] = forklifts();
    const was = JSON.stringify([s, o]);
    const r = applyChanges(s, o, [{ add: 'forklifts', from: 100, to: 200 }, { add: 'floor', count: 2 }, { out: 'floor/person/0', from: 5 }, { out: 'forklifts/vehicle/1', to: 50, reason: 'x' }, { out: 'forklifts', from: 10, to: 30 }]);
    expect(JSON.stringify([s, o])).toBe(was);
    const n = Object.fromEntries(r.scenario.nodes.map((x) => [x.id, x])) as Loose;
    expect([n.forklifts.vehicles, n.floor.size]).toEqual([4, 5]);
    expect(r.operations.fleets!.forklifts!.away).toEqual([{ vehicle: 3, from: 0, to: 100 }, { vehicle: 3, from: 200 }, { vehicle: 1, from: 0, to: 50, reason: 'x' }]);
    expect(r.operations.crews).toEqual({ floor: { away: [{ person: 0, from: 5 }] } });
    expect(r.scenario.failures).toEqual([{ target: 'forklifts', at: 10, duration: 20 }]);
  });

  it('moves shifts round midnight', () => {
    const [s, o] = forklifts();
    const crew = s.nodes.find((n: Loose) => n.type === 'crew');
    const moved = (shifts: [number, number][], by: number) => {
      crew.shifts = shifts;
      return (applyChanges(s, o, [{ shift: 'floor', by }]).scenario.nodes.find((n) => n.id === 'floor') as Loose).shifts;
    };
    expect(moved([[21600, 50400]], 3600)).toEqual([[25200, 54000]]);
    expect(moved([[0, 28800]], -3600)).toEqual([[82800, 25200]]);
    expect(moved([[50400, 82800]], 3600)).toEqual([[54000, 86400]]);
    expect(moved([[0, 86400]], 3600)).toEqual([[0, 86400]]);
  });

  it('books a truck anew, or takes it off with the orders that named it', () => {
    const [s, o] = yard();
    const t = applyChanges(s, o, [{ truck: 'T05', at: 4000, leaveBy: 7000, doors: ['door1'] }, { truck: 'T06', cancel: true }]).operations.yards![0]!.appointments!;
    expect(t.find((a) => a.id === 'T05')).toMatchObject({ at: 4000, leaveBy: 7000, doors: ['door1'] });
    expect([t.length, t.some((a) => a.id === 'T06')]).toEqual([29, false]);
    const [s2, o2] = [read('ship-waves'), read('ship-waves-operations')];
    const orders = o2.orders[0];
    delete o2.docks['door-1'].appointments[1].id;
    o2.orders = [{ area: orders.area, shipping: orders.shipping, list: [{ at: 0, skus: ['A'], truck: 'north-1' }, { at: 0, skus: ['A'], truck: 'south-1' }] }];
    const x = applyChanges(s2, o2, [{ truck: 'north-1', cancel: true }]).operations;
    expect(x.docks!['door-1']!.appointments!.map((a) => a.id)).toEqual(['door-1/2', 'north-3', 'north-4']);
    expect(x.orders![0]!.list!.map((l) => l.truck)).toEqual([undefined, 'south-1']);
  });

  it('names a change that makes no sense', () => {
    const [s, o] = forklifts();
    const says = (c: Loose) => {
      try {
        applyChanges(s, o, [c]);
        return 'fine';
      } catch (e) {
        return (e as Error).message;
      }
    };
    expect(says({ add: 'nobody' })).toMatch(/changes\[0\]: there is no "nobody"/);
    expect(says({ add: 'reserve' })).toMatch(/crew or a fleet/);
    expect(says({ add: 'floor', out: 'floor' })).toMatch(/exactly one/);
    expect(says({ add: 'floor', form: 5 })).toMatch(/form/);
    expect(says({ add: 'floor', from: 10, to: 5 })).toMatch(/after from/);
    expect(says({ out: 'floor' })).toMatch(/person\/0/);
    expect(says({ out: 'forklifts/vehicle/9' })).toMatch(/at most 2/);
    expect(says({ shift: 'floor', by: 5 })).toMatch(/not a crew with shifts/);
    expect(says({ truck: 'T1', cancel: true })).toMatch(/no booked truck/);
  });
});

describe('tryChanges', () => {
  const get = (r: Loose, i: number, kpi: string) => r.results[i].differences.find((d: Loose) => d.kpi === kpi);

  it('finds no difference without a change, and only the truck that was cancelled', () => {
    const [s, o] = yard();
    const r = tryChanges(s, o, [{ name: 'same', changes: [] }, { name: 'one fewer', changes: [{ truck: 'T30', cancel: true }] }], { seeds: [1, 2, 3] });
    for (const d of r.results[0]!.differences) expect([d.kpi, d.diff.mean, d.diff.half]).toEqual([d.kpi, 0, 0]);
    const fewer = get(r, 1, 'Trucks served').diff.mean + get(r, 1, 'No-shows').diff.mean;
    expect(fewer).toBeCloseTo(-1, 6);
    expect(get(r, 1, 'Wait for a door (s)').diff.mean).toBeLessThanOrEqual(0.001 + get(r, 1, 'Wait for a door (s)').base.mean);
    expect(get(r, 1, 'Trucks late')).toBeDefined();
  }, 60_000);

  it('finds what too few vehicles do, and refuses bad plans before running', () => {
    const [s, o] = forklifts();
    const r = tryChanges(s, o, [{ name: 'two down', changes: [{ out: 'forklifts/vehicle/0' }, { out: 'forklifts/vehicle/1' }] }], { seeds: [1, 2, 3], duration: 7200 });
    const wait = get(r, 0, 'Wait for a vehicle of forklifts (s)');
    expect(wait.significant).toBe(true);
    expect(wait.diff.mean).toBeGreaterThan(60);
    expect(get(r, 0, 'Pallets to reserve').diff.mean).toBeLessThan(0);
    expect(() => tryChanges(s, o, [])).toThrow(/at least one plan/);
    expect(() => tryChanges(s, o, [{ name: 'a', changes: [] }], { seeds: [1] })).toThrow(/two seeds/);
    expect(() => tryChanges(s, o, [{ name: 'a', changes: [] }, { name: 'a', changes: [] }])).toThrow(/two plans/);
    expect(() => tryChanges(s, o, [{ name: 'bad', changes: [{ add: 'x' }] }])).toThrow(/"bad".*no "x"/);
  }, 60_000);

  it('counts an added vehicle only while it is there', () => {
    const [s, o] = forklifts();
    const x = applyChanges(s, o, [{ add: 'forklifts', from: 1800, to: 3600 }]);
    const fleet = workByHour(x.scenario, x.operations, { seeds: [1], duration: 5400, every: 1800 }).teams.find((t) => t.kind === 'fleet')!;
    const [a, b, c] = fleet.hours.map((h) => h.possible);
    expect(fleet.size).toBe(4);
    expect(b! - a!).toBeGreaterThan(0.3);
    expect(b! - c!).toBeGreaterThan(0.3);
  }, 60_000);
});
