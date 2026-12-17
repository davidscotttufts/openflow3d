import { describe, expect, it } from 'vitest';
import { Crew, type CrewOptions, Fleet, Simulation, Sink, vec3 } from '../src/core/index.js';
import { ManagedFleet, type ManagedFleetOptions, operationsJsonSchema, runOperations, validateOperations, validateOperationsKpis } from '../src/operations/index.js';
import { driveShare } from '../src/operations/managed-fleet.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { readFileSync } = await ((m: string) => import(m) as Promise<any>)('node:fs');
type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const example = () => ['forklift-crew', 'forklift-crew-operations'].map((f) => JSON.parse(readFileSync(new URL(`../examples/operations/${f}.json`, import.meta.url), 'utf8')) as Loose) as [Loose, Loose];

/** A two-lane loop from a pickup to a drop-off 30 m away, with parking places p0 to p3 and chargers c0, c1 on spurs. */
const base = (vehicles: number) => ({
  id: 'f', kind: 'forklift' as const, vehicles, speed: 2, handlingTime: 10,
  waypoints: { a: vec3(0, 0, 0), n: vec3(15, 0, 0), b: vec3(30, 0, 0), s: vec3(15, 0, 6), p0: vec3(12, 0, -5), p1: vec3(14, 0, -5), p2: vec3(16, 0, -5), p3: vec3(18, 0, -5), c0: vec3(12, 0, 12), c1: vec3(18, 0, 12) },
  lanes: [['a', 'n', 'one-way'], ['n', 'b', 'one-way'], ['b', 's', 'one-way'], ['s', 'a', 'one-way'], ['n', 'p0'], ['n', 'p1'], ['n', 'p2'], ['n', 'p3'], ['s', 'c0'], ['s', 'c1'], ['n', 's']] as [string, string, 'one-way'?][],
  homes: ['p0', 'p1', 'p2', 'p3'],
});
function site(vehicles: number, people: number | null, more: Partial<ManagedFleetOptions> = {}, crew: Partial<CrewOptions> = {}, drivers: Loose = {}) {
  const sim = new Simulation({ seed: 1, dt: 0.1 });
  const c = new Crew(sim, { id: 'crew', home: vec3(10, 0, -8), size: people ?? 1, ...crew });
  const f = new ManagedFleet(sim, { ...base(vehicles), ...more, ...(people !== null && { drivers: { crew: c, ...drivers } }) });
  const out = new Sink(sim, { id: 'out' });
  const pickup = f.addPickup({ id: 'pick', at: 'a', capacity: 1000 });
  f.addDropoff({ id: 'drop', at: 'b', output: out });
  const give = (n: number) => {
    for (let i = 0; i < n; i++) pickup.accept(sim.createLoad({ kind: 'pallet', length: 1.2, width: 0.8, height: 1, dest: 'out' }, 'test'));
  };
  return { sim, crew: c, f, give, moved: () => sim.metrics.count('out.consumed') };
}
const moves = (vehicles: number, people: number) => {
  const s = site(vehicles, people);
  s.give(500);
  s.sim.run(3600);
  return s.moved();
};

describe('a fleet that needs drivers', () => {
  it('does the work of its people or its vehicles, whichever are fewer', () => {
    const one = moves(1, 1);
    expect(one).toBeGreaterThan(40);
    expect(moves(1, 3)).toBe(one);
    expect(Math.abs(moves(3, 1) - one)).toBeLessThanOrEqual(1);
    expect(moves(2, 2)).toBeGreaterThan(1.7 * one);
  });

  it('a driver walks to the vehicle, rides it, stays while there is work and then gets off', () => {
    const { sim, crew, f, give, moved } = site(2, 1);
    give(2);
    sim.run(1);
    expect(crew.members[0]!.state).toBe('walking');
    expect(f.vehicles.every((v) => v.state === 'idle')).toBe(true);
    let aboard = 0;
    while (moved() < 2 && sim.time < 600) {
      sim.run(0.1);
      const v = [0, 1].find((i) => f.driver(i) !== null);
      if (v === undefined) continue;
      aboard++;
      expect(crew.members[0]!.pos).toMatchObject({ x: f.vehicles[v]!.pos.x, z: f.vehicles[v]!.pos.z });
    }
    expect(moved()).toBe(2);
    expect(aboard).toBeGreaterThan(500);
    expect(sim.metrics.count('crew.tasks')).toBe(0); // one go for both loads
    sim.run(60);
    expect([f.driver(0), f.driver(1), crew.members[0]!.state]).toEqual([null, null, 'idle']);
    for (const v of f.vehicles) expect(Math.hypot(crew.members[0]!.pos.x - v.pos.x, crew.members[0]!.pos.z - v.pos.z)).toBeGreaterThan(1);
    expect(sim.metrics.count('crew.tasks')).toBe(1);
  });

  it('gets off for a break, the end of the shift, or more urgent work, after the job at hand', () => {
    const a = site(1, 1, {}, { breaks: { after: 600, length: 300 } });
    a.give(100);
    a.sim.run(3600);
    expect(a.sim.metrics.count('crew.breaks')).toBe(4); // about 660 s of driving and 300 s of break, over and over
    const b = site(1, 1, {}, { shifts: [[0, 900]] });
    b.give(100);
    b.sim.run(1100);
    const n = b.moved();
    expect(b.crew.members[0]!.state).toBe('off');
    b.sim.run(900);
    expect(b.moved()).toBe(n);
    expect(b.f.vehicles[0]!.load).toBeNull();
    const c = site(1, 1);
    c.give(100);
    let done = 0;
    c.sim.at(300, () => c.crew.request({ at: vec3(0, 0, -8), work: 5, priority: 1, onDone: () => (done = c.sim.time) }));
    c.sim.run(900);
    expect(done).toBeGreaterThan(300);
    expect(done).toBeLessThan(420);
    expect(c.f.driver(0)).toBe(0); // back aboard
  });

  it('leaves a vehicle that breaks down empty, and takes another', () => {
    const { sim, f, give, moved } = site(2, 1);
    give(1);
    while (!f.vehicles.some((v) => v.state === 'toPickup')) sim.run(0.1);
    const v = f.vehicles.findIndex((x) => x.state === 'toPickup');
    f.setPartDown('vehicle', v, true);
    sim.run(60);
    expect([f.driver(v), f.driver(1 - v)]).toEqual([null, 0]);
    f.setPartDown('vehicle', v, false); // it stood on the only way
    sim.run(300);
    expect(moved()).toBe(1);
  });

  it('only people with the skill drive', () => {
    const { sim, f, give } = site(2, 2, {}, { skills: [['pack'], ['drive']] }, { needs: 'drive' });
    give(50);
    sim.run(300);
    expect([f.driver(0), f.driver(1)].filter((d) => d !== null)).toEqual([1]);
    expect(() => site(1, 1, {}, {}, { needs: 'drive' })).toThrow(/nobody in the crew "crew" has/);
  });
});

describe('a fleet that needs charging', () => {
  const battery = { runtime: 600, chargeTime: 300, chargers: ['c0', 'c1'] };

  it('goes to charge when low, comes back at `resume`, and never runs flat with chargers to spare', () => {
    const { sim, f, give, moved } = site(2, null, { battery });
    give(500);
    let least = 1;
    for (let i = 0; i < 7200; i++) {
      sim.run(0.5);
      least = Math.min(least, f.charge(0), f.charge(1));
      for (const k of [0, 1]) if (f.charging(k)) expect(battery.chargers).toContain(f.waypointIds[f.vehicles[k]!.node]);
    }
    expect(least).toBeGreaterThan(0);
    expect(least).toBeLessThan(0.2);
    expect(sim.metrics.count('f.charges')).toBeGreaterThan(5);
    expect(sim.metrics.count('f.flat')).toBe(0);
    const s = sim.metrics.stat('f.chargeTime').mean; // 0.8 less what is left, of 300 s
    expect(s).toBeGreaterThan(180);
    expect(s).toBeLessThan(260);
    const free = site(2, null);
    free.give(500);
    free.sim.run(3600);
    expect(moved() / free.moved()).toBeGreaterThan(0.6);
    expect(moved() / free.moved()).toBeLessThan(0.85);
  });

  it('shares one charger: one vehicle at a time', () => {
    const { sim, f, give } = site(3, null, { battery: { ...battery, chargers: ['c0'] } });
    give(500);
    for (let i = 0; i < 3600; i++) {
      sim.run(1);
      expect([0, 1, 2].filter((k) => f.charging(k)).length).toBeLessThanOrEqual(1);
    }
    expect(sim.metrics.count('f.charges')).toBeGreaterThan(4);
    expect(sim.metrics.count('f.deadlocks')).toBe(0);
  });

  it('a driver takes a low vehicle to the charger and another one on', () => {
    const { sim, f, give, moved } = site(2, 1, { battery: { ...battery, start: [0.25, 1] } });
    give(500);
    sim.run(3600);
    expect(sim.metrics.count('f.charges')).toBeGreaterThan(2);
    expect(sim.metrics.count('f.flat')).toBe(0);
    expect(moved()).toBeGreaterThan(45); // 69 with batteries that last
    expect(f.vehicles.length).toBe(2);
  });

  it('keeps going over many layouts: no lockups, and no vehicle stuck low', () => {
    for (let k = 0; k < 24; k++) {
      const vehicles = 1 + (k % 4);
      const { sim, f, give, moved } = site(vehicles, k % 3 ? 1 + (k % 5) : null, { traffic: k % 2 ? 'pibt' : 'reserve', battery: { ...battery, chargers: k % 4 < 2 ? ['c0', 'c1'] : k % 8 < 4 ? ['c1'] : ['p0', 'p1'], start: [1, 0.5, 0.1], ...(k % 6 > 3 && { swap: { time: 60, spares: 1 } }) } });
      give(2000);
      let last = 0;
      for (let h = 0; h < 8; h++) {
        sim.run(1800);
        expect(moved(), `layout ${k}, half-hour ${h}`).toBeGreaterThan(last + 5);
        last = moved();
      }
      expect(sim.metrics.count('f.deadlocks'), `layout ${k}`).toBe(0);
      expect(f.vehicles.length).toBe(vehicles);
    }
  }, 120_000);

  it('changes batteries instead of charging: full in `time` seconds, waiting only for a charged spare', () => {
    const work = (more: Loose) => {
      const x = site(2, null, { battery: { ...battery, ...more } });
      x.give(500);
      x.sim.run(3600);
      return x;
    };
    const charge = work({});
    const enough = work({ swap: { time: 20, spares: 4 } });
    const short = work({ swap: { time: 20, spares: 1 } });
    const m = enough.sim.metrics;
    expect(m.count('f.swaps')).toBeGreaterThan(5);
    expect(m.count('f.charges')).toBe(0);
    expect(m.count('f.flat')).toBe(0);
    expect(m.stat('f.swapWait').max).toBe(0);
    expect(m.stat('f.chargeTime').mean).toBeCloseTo(20, 1);
    expect(short.sim.metrics.stat('f.swapWait').mean).toBeGreaterThan(5);
    expect(enough.moved()).toBeGreaterThan(short.moved());
    expect(short.moved()).toBeGreaterThan(charge.moved());
    // None is lost or made: what is not in a vehicle is on the shelf.
    enough.sim.run(600);
    expect(enough.f.charged).toBeLessThanOrEqual(4);
    const still = site(2, null, { battery: { ...battery, start: 0.1, swap: { time: 20, spares: 2 } } });
    expect(still.f.charged).toBe(2);
    still.sim.run(120);
    expect([still.f.charged, still.f.charge(0), still.f.charge(1)]).toEqual([0, 1, 1]);
    still.sim.run(400); // the two taken out are charged again
    expect(still.f.charged).toBe(2);
  });

  it('a vehicle that breaks down halfway leaves the charged battery on its shelf', () => {
    const { sim, f } = site(1, null, { battery: { ...battery, start: 0.1, swap: { time: 100 } } });
    while (!f.charging(0)) sim.run(0.5);
    sim.run(10);
    expect(f.charged).toBe(0);
    f.setPartDown('vehicle', 0, true);
    sim.run(1);
    expect([f.charged, f.charging(0), f.needsCharge(0)]).toEqual([1, false, true]);
    f.setPartDown('vehicle', 0, false);
    sim.run(120);
    expect([sim.metrics.count('f.swaps'), f.charge(0)]).toEqual([1, 1]);
  });

  it('says how much of the time the batteries let a fleet drive', () => {
    const b = { runtime: 1000, chargeTime: 1000, chargers: ['c0'] };
    expect(driveShare(b, 4)).toBe(0.5);
    expect(driveShare({ ...b, swap: { time: 200, spares: 2 } }, 4)).toBeCloseTo(0.75, 9); // six batteries for four
    expect(driveShare({ ...b, swap: { time: 200, spares: 8 } }, 4)).toBeCloseTo(0.8, 9); // 800 s of driving, 200 s to change
  });

  it('counts a battery that runs flat, and says when no charger can be reached', () => {
    const { sim, give } = site(1, null, { battery: { ...battery, runtime: 40 } });
    give(5);
    sim.run(400);
    expect(sim.metrics.count('f.flat')).toBeGreaterThan(0);
    expect(sim.warnings.join()).toMatch(/ran its battery flat/);
    const cut = site(1, null, { battery: { ...battery, start: 0.1, chargers: ['x'] }, waypoints: { ...base(1).waypoints, x: vec3(50, 0, 50) } });
    cut.sim.run(1);
    expect(cut.sim.warnings.join()).toMatch(/no lane leads .* to a charger/);
  });

  it('refuses options that can\'t work', () => {
    const bad = (b: Loose) => () => site(1, null, { battery: { ...battery, ...b } });
    expect(bad({ runtime: 0 })).toThrow(/battery\.runtime/);
    expect(bad({ chargeTime: undefined })).toThrow(/battery\.chargeTime is required/);
    expect(bad({ chargers: [] })).toThrow(/at least one waypoint/);
    expect(bad({ chargers: ['zz'] })).toThrow(/unknown waypoint "zz"/);
    expect(bad({ low: 0.9 })).toThrow(/must be below/);
    expect(bad({ start: [2] })).toThrow(/battery\.start/);
  });
});

describe('without drivers or a battery', () => {
  it('it runs exactly as a plain fleet', () => {
    const run = (Make: typeof Fleet | typeof ManagedFleet) => {
      const sim = new Simulation({ seed: 3, dt: 0.1 });
      const f = new Make(sim, base(3));
      const p = f.addPickup({ id: 'pick', at: 'a', capacity: 1000 });
      f.addDropoff({ id: 'drop', at: 'b', output: new Sink(sim, { id: 'out' }) });
      for (let i = 0; i < 100; i++) p.accept(sim.createLoad({ length: 1, width: 1, height: 1 }, 't'));
      sim.run(1800);
      return [sim.metrics.count('out.consumed'), f.vehicles.map((v) => ({ ...v.pos, s: v.state }))];
    };
    expect(run(ManagedFleet)).toEqual(run(Fleet));
  });
});

describe('crew tasks that end when told to', () => {
  it('until ends the task once, and due says when someone should be let go', () => {
    const sim = new Simulation({ dt: 0.1 });
    const c = new Crew(sim, { id: 'c', home: vec3(0, 0, 0), breaks: { after: 100, length: 50 } });
    let end: () => void = () => {};
    let ended = 0;
    c.request({ at: vec3(0, 0, 0), work: 5, until: (done) => (end = done), onDone: () => ended++ });
    sim.run(50);
    expect([c.members[0]!.state, ended, c.due(0)]).toEqual(['working', 0, false]);
    c.request({ at: vec3(0, 0, 0), work: 5, priority: 2 });
    expect([c.due(0), c.due(0, 2)]).toEqual([true, false]);
    sim.run(60);
    expect(c.due(0, 2)).toBe(true);
    end();
    end();
    expect([ended, c.members[0]!.state]).toEqual([1, 'break']);
    const later = { at: vec3(0, 0, 0), work: 5 };
    c.request(later);
    expect([c.waiting, c.cancel(later), c.cancel(later), c.waiting]).toEqual([2, true, false, 1]);
    expect(() => c.due(4)).toThrow(/no person 4/);
    // @ts-expect-error not a function
    expect(() => c.request({ at: vec3(0, 0, 0), work: 1, until: 5 })).toThrow(/until must be a function/);
  });
});

describe('fleets in an operations file', () => {
  it('the example runs, charges and repeats', () => {
    const [s, o] = example();
    const run = () => runOperations({ ...s, dt: 0.1 }, o, { duration: 10800 });
    const { sim, built } = run();
    expect(sim.metrics.count('reserve.consumed') + sim.metrics.count('overflow.consumed')).toBeGreaterThan(130);
    expect(sim.metrics.count('forklifts.charges')).toBeGreaterThan(1);
    expect(sim.metrics.count('forklifts.deadlocks')).toBe(0);
    expect(validateOperationsKpis(sim, built)).toEqual([]);
    expect(sim.warnings).toEqual([]);
    expect(run().built.fleets[0]!.vehicles.map((v) => v.pos)).toEqual(built.fleets[0]!.vehicles.map((v) => v.pos));
  }, 60_000);

  it('names what is wrong', () => {
    const [s, o] = example();
    const bad = (f: (x: Loose) => void) => {
      const x = structuredClone(o);
      f(x.fleets.forklifts);
      return validateOperations(x, s).map((i) => i.path.replace('fleets.forklifts.', ''));
    };
    expect(bad(() => {})).toEqual([]);
    expect(bad((f) => (f.drivers = { crew: 'in', boardTime: -1 }))).toEqual(['drivers.boardTime', 'drivers.crew']);
    expect(bad((f) => (f.drivers.crewSkill = 'x'))).toEqual(['drivers.crewSkill']);
    expect(bad((f) => (f.battery = { runtime: 0, chargers: ['w-in', 'q'], low: 0.9, start: [] }))).toEqual(['battery.runtime', 'battery.start', 'battery.chargeTime', 'battery.low', 'battery.chargers[0]', 'battery.chargers[1]']);
    expect(bad((f) => (f.battery.swap = { spares: 0 }))).toEqual(['battery.swap.spares', 'battery.swap.time']);
    expect(validateOperations({ operations: 1, fleets: { floor: {}, z: {} } }, s).map((i) => i.path)).toEqual(['fleets.floor', 'fleets.z']);
    const props = (operationsJsonSchema as Loose).properties.fleets.additionalProperties.properties;
    expect(Object.keys(o.fleets.forklifts.battery).every((k) => k in props.battery.properties)).toBe(true);
  });
});
