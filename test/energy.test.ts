// openflow3d/energy: hand-worked energies (a station, a conveyor, a vehicle),
// conservation (equipment and curve add up to the total), carbon and price by
// hour of day, overrides, validation, batteries charged at the charger,
// determinism, unchanged results, comparisons and CSV.
import { describe, expect, it } from 'vitest';
import { Fleet, Path, Simulation, Sink, Station, Track, buildScenario, failures, vec3 } from '../src/core/index.js';
import { ManagedFleet } from '../src/operations/index.js';
import {
  DEFAULT_ENERGY_FIGURES,
  EnergyModelError,
  assertEnergyModel,
  compareEnergy,
  energyCSV,
  energyFigures,
  energyOfScenario,
  energyOptionsFromFile,
  recordEnergy,
  replicateEnergy,
  validateEnergyModel,
  validateEnergyOptions,
  type EnergyReport,
} from '../src/energy/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const example = (f: string) => JSON.parse(readFileSync(new URL(`../examples/scenarios/${f}.json`, import.meta.url), 'utf8'));

const dt = 0.25; // a binary fraction: step ends land exactly on whole seconds
const J = 3.6e6;
const zeroed = { busy: 0, travel: 0, idle: 0, standby: 0, perLoad: 0, perMetre: 0, perLift: 0 };

/** Every way the report adds up: equipment, kinds, states and the curve all give the total. */
function addsUp(r: EnergyReport) {
  const close = (a: number) => expect(a).toBeCloseTo(r.kWh, 9);
  close(r.equipment.reduce((s, e) => s + e.kWh, 0));
  close(Object.values(r.byKind).reduce((s, v) => s + (v ?? 0), 0));
  close(Object.values(r.byState).reduce((s, v) => s + v, 0));
  close(r.curve.reduce((s, p) => s + p.kWh, 0));
  // The curve integrates to the total: kW × hours of each point.
  close(r.curve.reduce((s, p) => s + (p.kW * (p.to - p.from)) / 3600, 0));
  for (const e of r.equipment) expect(Object.values(e.byState).reduce((s, v) => s + v, 0)).toBeCloseTo(e.kWh, 12);
}

describe('hand-worked energies', () => {
  it('a station: busy watts for exactly its busy time, idle watts for the rest, joules per load', () => {
    const sim = new Simulation({ seed: 1, dt });
    const st = new Station(sim, { id: 'st', position: vec3(0, 0, 0), processTime: 10 });
    sim.at(5, () => st.accept(sim.createLoad()));
    const meter = recordEnergy(sim, { model: { kinds: { station: { busy: 1000, idle: 100, standby: 10, perLoad: 7200 } } }, interval: 30 });
    sim.run(60);
    const r = meter.report();
    const e = r.equipment[0]!;
    expect(e).toMatchObject({ id: 'st', kind: 'station', loads: 1, seconds: { busy: 10, idle: 50, travel: 0, standby: 0 } });
    // 10 s × 1000 W + 50 s × 100 W + 7200 J = 22,200 J.
    expect(r.kWh * J).toBeCloseTo(22_200, 6);
    expect(e.byState.busy * J).toBeCloseTo(10_000, 6);
    expect(e.byState.idle * J).toBeCloseTo(5000, 6);
    expect(e.byState.work * J).toBeCloseTo(7200, 6);
    // Two points of 30 s: 0–30 s holds the busy time and the load; 30–60 s is idle.
    expect(r.curve.map((p) => Math.round(p.kWh * J))).toEqual([20 * 100 + 10 * 1000 + 7200, 30 * 100]);
    expect(r.peak).toMatchObject({ from: 0, to: 30 });
    expect(r.peak!.kW).toBeCloseTo((20 * 100 + 10 * 1000 + 7200) / 30 / 1000, 9);
    expect(r.standbyShare).toBeCloseTo(5000 / 22_200, 9);
    addsUp(r);
  });

  it('a station with several places: watts for each place', () => {
    const sim = new Simulation({ seed: 1, dt });
    const st = new Station(sim, { id: 'st', position: vec3(0, 0, 0), processTime: 10, capacity: 2 });
    sim.at(5, () => st.accept(sim.createLoad()));
    const meter = recordEnergy(sim, { model: { kinds: { station: { busy: 1000, idle: 100, standby: 10, perLoad: 0 } } } });
    sim.run(60);
    // One place busy for 10 s; 2 × 60 − 10 place-seconds idle.
    expect(meter.report().kWh * J).toBeCloseTo(10 * 1000 + 110 * 100, 6);
  });

  it('a station that is down uses standby watts', () => {
    const sim = new Simulation({ seed: 1, dt });
    new Station(sim, { id: 'st', position: vec3(0, 0, 0), processTime: 10 });
    const meter = recordEnergy(sim, { model: { kinds: { station: { busy: 1000, idle: 100, standby: 10 } } } });
    sim.run(20);
    failures(sim).set('st', true);
    sim.run(40);
    const e = meter.report().equipment[0]!;
    expect(e.seconds).toMatchObject({ idle: 20, standby: 40 });
    expect(e.kWh * J).toBeCloseTo(20 * 100 + 40 * 10, 6);
  });

  it('a conveyor: watts per metre while it carries a load, idle watts while empty, joules per load carried', () => {
    const sim = new Simulation({ seed: 1, dt: 0.1 });
    const out = new Sink(sim, { id: 'out' });
    // 10 m at 1 m/s.
    const belt = new Track(sim, { id: 'belt', path: Path.line(vec3(0, 0, 0), vec3(10, 0, 0)), speed: 1 }).connect(out);
    sim.at(0, () => belt.accept(sim.createLoad({ length: 0.4, dest: 'out' })));
    const meter = recordEnergy(sim, { model: { kinds: { conveyor: { busy: 20, idle: 2, standby: 0, perLoad: 500 } } } });
    sim.run(60);
    const r = meter.report();
    const e = r.equipment.find((x) => x.id === 'belt')!;
    expect(e.loads).toBe(1);
    expect(r.loads).toBe(1);
    expect(r.kWhPerLoad).toBeCloseTo(r.kWh, 12);
    // It carries the load for the 10 s the load takes to cross (to within a step), then runs empty.
    expect(e.seconds.busy).toBeGreaterThanOrEqual(10 - 0.1);
    expect(e.seconds.busy).toBeLessThanOrEqual(10 + 0.2);
    expect(e.seconds.busy + e.seconds.idle).toBeCloseTo(60, 9);
    // 10 m × (20 W × busy s + 2 W × idle s) + 500 J, ≈ 10 × (200 + 100) + 500 = 3500 J.
    expect(e.kWh * J).toBeCloseTo(10 * (20 * e.seconds.busy + 2 * e.seconds.idle) + 500, 6);
    expect(Math.abs(e.kWh * J - 3500)).toBeLessThanOrEqual(10 * 18 * 0.2);
    addsUp(r);
  });

  /** One vehicle at waypoint a; one load from a to b, 20 m. */
  function drive(battery = false) {
    const sim = new Simulation({ seed: 1, dt: 0.1 });
    const out = new Sink(sim, { id: 'out' });
    const opts = { id: 'amr', vehicles: 1, speed: 2, handlingTime: 4, waypoints: { a: vec3(0, 0, 0), b: vec3(20, 0, 0) }, lanes: [['a', 'b']] as [string, string][], homes: ['a'] };
    const f = battery ? new ManagedFleet(sim, { ...opts, waypoints: { ...opts.waypoints, c: vec3(0, 0, 5) }, lanes: [['a', 'b'], ['a', 'c']], battery: { runtime: 3600, chargeTime: 1800, chargers: ['c'], start: 0.5, low: 0.6, resume: 0.9 } }) : new Fleet(sim, opts);
    const pick = f.addPickup({ id: 'pick', at: 'a', capacity: 10 });
    f.addDropoff({ id: 'drop', at: 'b', output: out });
    if (!battery) sim.at(1, () => pick.accept(sim.createLoad({ kind: 'pallet', length: 1.2, width: 0.8, height: 1, dest: 'out' })));
    return { sim, f };
  }

  it('a vehicle: joules per metre driven and per lift, watts by state', () => {
    const { sim } = drive();
    const meter = recordEnergy(sim, { model: { kinds: { vehicle: { ...zeroed, perMetre: 100, perLift: 1000 } } } });
    sim.run(120);
    const r = meter.report();
    const v = r.equipment.find((e) => e.id === 'amr/vehicle/0')!;
    expect(sim.metrics.count('out.consumed')).toBe(1);
    // It drives 20 m to b and waits there. It picks up once and sets down once.
    expect(v.metres).toBeCloseTo(20, 6);
    expect(v.lifts).toBe(2);
    expect(v.kWh * J).toBeCloseTo(20 * 100 + 2 * 1000, 3);
    expect(v.fromBatteryKWh).toBeUndefined();
    // Watts by state: 2 × 4 s handling, 10 s driving (20 m at 2 m/s), the rest idle.
    const w = recordEnergy(drive().sim, { model: { kinds: { vehicle: { ...zeroed, busy: 1000, travel: 100, idle: 10 } } } });
    w.sim.run(120);
    const s = w.report().equipment[0]!.seconds;
    expect(s.busy).toBeCloseTo(8, 0);
    expect(s.travel).toBeCloseTo(10, 0);
    expect(s.busy + s.travel + s.idle + s.standby).toBeCloseTo(120, 9);
    expect(w.report().kWh * J).toBeCloseTo(s.busy * 1000 + s.travel * 100 + s.idle * 10, 6);
  });

  it('a vehicle on a battery: the grid pays at the charger, with its efficiency, and nothing twice', () => {
    const { sim, f } = drive(true);
    const meter = recordEnergy(sim, { model: { kinds: { vehicle: { ...zeroed, travel: 500, idle: 100, perMetre: 100, batteryKWh: 10, chargeEfficiency: 0.8 } } } });
    sim.run(3600);
    const v = meter.report().equipment.find((e) => e.id === 'amr/vehicle/0')!;
    const charge = (f as ManagedFleet).charge(0);
    expect(charge).toBe(1);
    // From half (less the 2.5 s it drove to the charger, of a 3600 s battery) to full, 10 kWh a battery, from the grid at 80%.
    const grid = ((0.5 + 2.5 / 3600) * 10) / 0.8;
    expect(v.kWh).toBeCloseTo(grid, 6);
    expect(v.byState.charging).toBeCloseTo(grid, 6);
    expect(v.byState.idle + v.byState.travel + v.byState.work).toBe(0);
    // What it used driving to the charger and standing comes out of its battery, not the grid.
    expect(v.metres).toBeCloseTo(5, 6);
    expect(v.fromBatteryKWh! * J).toBeCloseTo(5 * 100 + v.seconds.travel * 500 + v.seconds.idle * 100, 3);
  });

  it('a vehicle held at a full drop-off stands: idle watts, not travel', () => {
    const sim = new Simulation({ seed: 1, dt: 0.1 });
    const st = new Station(sim, { id: 'st', position: vec3(20, 0, 0), processTime: 10 });
    st.open = false;
    const f = new Fleet(sim, { id: 'amr', vehicles: 1, speed: 2, handlingTime: 4, waypoints: { a: vec3(0, 0, 0), b: vec3(20, 0, 0) }, lanes: [['a', 'b']], homes: ['a'] });
    const pick = f.addPickup({ id: 'pick', at: 'a', capacity: 10 });
    f.addDropoff({ id: 'drop', at: 'b', output: st });
    sim.at(1, () => pick.accept(sim.createLoad({ kind: 'pallet', length: 1.2, width: 0.8, height: 1, dest: 'st' })));
    const meter = recordEnergy(sim, { model: { kinds: { vehicle: { ...zeroed, busy: 1000, travel: 100, idle: 10 } } } });
    sim.run(120);
    const v = meter.report().equipment.find((e) => e.id === 'amr/vehicle/0')!;
    expect(f.vehicles[0]!.state).toBe('toDropoff');
    // 4 s picking up, 10 s driving 20 m at 2 m/s, then it stands at b, the station closed.
    expect(v.metres).toBeCloseTo(20, 6);
    expect(v.seconds.busy).toBeCloseTo(4, 0);
    expect(v.seconds.travel).toBeCloseTo(10, 0);
    expect(v.seconds.idle).toBeCloseTo(106, 0);
    expect(v.kWh * J).toBeCloseTo(v.seconds.busy * 1000 + v.seconds.travel * 100 + v.seconds.idle * 10, 6);
  });

  it('a whole fleet failed: its vehicles use standby watts', () => {
    const { sim, f } = drive();
    const meter = recordEnergy(sim, { model: { kinds: { vehicle: { ...zeroed, travel: 100, idle: 10, standby: 1 } } } });
    failures(sim).set(f.id, true);
    sim.run(200);
    expect(f.vehicles[0]!.down).toBe(false);
    const v = meter.report().equipment.find((e) => e.id === 'amr/vehicle/0')!;
    expect(v.seconds.standby).toBeCloseTo(200, 9);
    expect(v.kWh * J).toBeCloseTo(200, 6);
  });
});

describe('a battery fleet whose figures disagree', () => {
  /** A fleet of two on batteries of 1 kWh that last 600 s of work, with loads 20 m away all the time. */
  function busyFleet(watts: number, duration: number) {
    const sim = new Simulation({ seed: 1, dt: 0.1 });
    const out = new Sink(sim, { id: 'out' });
    const f = new ManagedFleet(sim, {
      id: 'amr', vehicles: 2, speed: 2, handlingTime: 4,
      waypoints: { a: vec3(0, 0, 0), b: vec3(20, 0, 0), h: vec3(10, 0, -5), c0: vec3(8, 0, 5), c1: vec3(12, 0, 5) },
      lanes: [['a', 'b'], ['a', 'h'], ['b', 'h'], ['a', 'c0'], ['b', 'c1']],
      homes: ['h'],
      battery: { runtime: 600, chargeTime: 300, chargers: ['c0', 'c1'] },
    });
    const pick = f.addPickup({ id: 'pick', at: 'a', capacity: 1000 });
    f.addDropoff({ id: 'drop', at: 'b', output: out });
    for (let i = 0; i < 500; i++) pick.accept(sim.createLoad({ kind: 'pallet', length: 1.2, width: 0.8, height: 1, dest: 'out' }));
    // Watts while driving or handling; nothing per metre or lift, nothing standing.
    const meter = recordEnergy(sim, { model: { kinds: { vehicle: { ...zeroed, busy: watts, travel: watts, batteryKWh: 1 } } } });
    sim.run(duration);
    return meter.report();
  }
  // 1 kWh over 600 s of work is 6000 W.
  it('stays quiet when the battery model and the vehicle figures agree', () => {
    const r = busyFleet(6000, 3600);
    const drained = r.equipment.reduce((s, e) => s + (e.batteryDrainKWh ?? 0), 0);
    const used = r.equipment.reduce((s, e) => s + (e.fromBatteryKWh ?? 0), 0);
    expect(drained).toBeGreaterThan(2); // several batteries' worth: long enough to judge
    expect(used / drained).toBeGreaterThan(0.8);
    expect(used / drained).toBeLessThan(1.25);
    expect(r.warnings).toEqual([]);
  });

  it('warns, naming the fleet and both figures, when they differ by more than 2×', () => {
    for (const watts of [2000, 18000]) {
      const r = busyFleet(watts, 3600);
      expect(r.warnings).toHaveLength(1);
      const drained = r.equipment.reduce((s, e) => s + (e.batteryDrainKWh ?? 0), 0);
      const used = r.equipment.reduce((s, e) => s + (e.fromBatteryKWh ?? 0), 0);
      expect(r.warnings[0]).toContain('fleet "amr"');
      expect(r.warnings[0]).toContain(`took ${drained.toFixed(2)} kWh out of the batteries`);
      expect(r.warnings[0]).toContain(`own figures use ${used.toFixed(2)} kWh, ${(Math.max(used, drained) / Math.min(used, drained)).toFixed(1)} times ${watts < 6000 ? 'less' : 'more'}`);
      expect(r.warnings[0]).toMatch(/set batteryKWh, or battery\.runtime, or the vehicle watts and joules, so that the two agree/);
    }
    // Just inside the factor: quiet.
    expect(busyFleet(3500, 3600).warnings).toEqual([]);
  });

  it('stays quiet on a run too short to judge (less than a full battery used)', () => {
    const r = busyFleet(2000, 200);
    expect(r.equipment.reduce((s, e) => s + (e.batteryDrainKWh ?? 0), 0)).toBeLessThan(1);
    expect(r.warnings).toEqual([]);
  });
});

describe('carbon and price', () => {
  /** An empty 1 m conveyor idling at 1000 W: exactly 1 kWh an hour. */
  function idling(opts: Parameters<typeof recordEnergy>[1]) {
    const sim = new Simulation({ seed: 1, dt: 1 });
    new Track(sim, { id: 'belt', path: Path.line(vec3(0, 0, 0), vec3(1, 0, 0)) });
    const meter = recordEnergy(sim, { model: { kinds: { conveyor: { ...zeroed, idle: 1000 } } }, ...opts });
    return { sim, meter };
  }

  it('a profile by hour of day, from the clock hour the run starts at', () => {
    const carbon = Array.from({ length: 24 }, (_, h) => (h === 23 ? 100 : h === 0 ? 500 : 9999));
    const { sim, meter } = idling({ carbon, startHour: 23, interval: 1800 });
    sim.run(7200);
    const r = meter.report();
    expect(r.kWh).toBeCloseTo(2, 9);
    // 23:00–00:00 at 100 g, 00:00–01:00 at 500 g.
    expect(r.co2!.kg).toBeCloseTo(0.6, 9);
    expect(r.co2!.gPerKWh).toBeCloseTo(300, 9);
    expect(r.curve.map((p) => p.kgCO2)).toEqual([0.05, 0.05, 0.25, 0.25].map((x) => expect.closeTo(x, 9)));
    expect(r.curve.map((p) => p.kW)).toEqual([1, 1, 1, 1].map((x) => expect.closeTo(x, 9)));
    // Another carbon intensity or a price for the same run, without running it again.
    const again = meter.report({ carbon: 200, price: [...Array(23).fill(0.1), 0.3], currency: 'EUR' });
    expect(again.co2!.kg).toBeCloseTo(0.4, 9);
    expect(again.cost).toEqual({ total: expect.closeTo(0.3 + 0.1, 9), perKWh: expect.closeTo(0.2, 9), currency: 'EUR' });
    expect(r.cost).toBeUndefined();
  });

  it('a start at half past splits an hour between two figures', () => {
    const carbon = Array.from({ length: 24 }, (_, h) => (h === 6 ? 100 : 300));
    const { sim, meter } = idling({ carbon, startHour: 6.5 });
    sim.run(3600);
    // 06:30–07:00 at 100 g, 07:00–07:30 at 300 g: 0.5 × 100 + 0.5 × 300.
    expect(meter.report().co2!.kg).toBeCloseTo(0.2, 9);
  });

  it('a curve whose last point is short gives its power over its own length', () => {
    const { sim, meter } = idling({ interval: 900 });
    sim.run(1000);
    const r = meter.report();
    expect(r.curve.map((p) => [p.from, p.to])).toEqual([[0, 900], [900, 1000]]);
    expect(r.curve.map((p) => p.kW)).toEqual([1, 1].map((x) => expect.closeTo(x, 9)));
    addsUp(r);
  });

  it('each point of the curve starts exactly where the one before ends', () => {
    const { sim, meter } = idling({ interval: 1.1 });
    sim.run(100);
    const c = meter.report().curve;
    expect(c).toHaveLength(91);
    for (let i = 1; i < c.length; i++) expect(c[i]!.from).toBe(c[i - 1]!.to);
    expect(c.at(-1)!.to).toBe(100);
  });

  it('stop() ends the measured period', () => {
    const { sim, meter } = idling({});
    sim.run(1800);
    meter.stop();
    sim.run(1800);
    expect(meter.stopped).toBe(true);
    expect(meter.report()).toMatchObject({ to: 1800, kWh: expect.closeTo(0.5, 9) });
  });
});

describe('the model', () => {
  it('figures by kind, by node and by part, each over the one before', () => {
    const run = (model: object) => {
      const sim = new Simulation({ seed: 1, dt });
      new Station(sim, { id: 'a', position: vec3(0, 0, 0), processTime: 10 });
      new Station(sim, { id: 'b', position: vec3(2, 0, 0), processTime: 10 });
      const m = recordEnergy(sim, { model });
      sim.run(3600);
      return m.report();
    };
    const d = run({});
    expect(d.equipment[0]!.kWh).toBeCloseTo(DEFAULT_ENERGY_FIGURES.station.idle / 1000, 9);
    expect(d.defaults).toEqual(['station']);
    const k = run({ kinds: { station: { idle: 2000 } } });
    expect(k.equipment.map((e) => e.kWh)).toEqual([2, 2].map((x) => expect.closeTo(x, 9)));
    expect(k.defaults).toEqual([]);
    const n = run({ kinds: { station: { idle: 2000 } }, equipment: { b: { idle: 500 } } });
    expect(n.equipment.map((e) => e.kWh)).toEqual([2, 0.5].map((x) => expect.closeTo(x, 9)));
  });

  it('a part override wins over its node', () => {
    const sim = new Simulation({ seed: 1, dt: 0.1 });
    buildScenario(sim, example('goods-to-person'));
    const m = recordEnergy(sim, { model: { kinds: { shuttle: { ...zeroed }, lift: { ...zeroed }, conveyor: { ...zeroed }, station: { ...zeroed } }, equipment: { aisle: { idle: 1000, busy: 1000 }, 'aisle/lift/1': { idle: 2000, busy: 2000 } } } });
    sim.run(3600);
    const by = Object.fromEntries(m.report().equipment.map((e) => [e.id, e.kWh]));
    expect(by['aisle/lift/1']).toBeCloseTo(2, 9);
    expect(by['aisle/lift/0']).toBeCloseTo(1, 9);
    expect(by['aisle/shuttle/3']).toBeCloseTo(1, 9);
    expect(by.pick1).toBe(0);
  });

  it('validates with errors that name the problem', () => {
    expect(validateEnergyModel({})).toEqual([]);
    expect(validateEnergyModel([])).toEqual([{ path: '$', message: expect.stringMatching(/must be an object/) }]);
    const issues = validateEnergyModel({
      kinds: { lfit: { busy: 1 }, shuttle: { busy: -1, idel: 3, perLoad: '5' }, conveyor: { batteryKWh: 3 }, vehicle: { chargeEfficiency: 1.5, batteryKWh: 0 } },
      equipment: { x: 5 },
      kind: {},
    });
    const at = Object.fromEntries(issues.map((i) => [i.path, i.message]));
    expect(at['$.kinds.lfit']).toMatch(/not a kind of equipment \(did you mean "lift"\?\)/);
    expect(at['$.kinds.shuttle.busy']).toMatch(/0 or more, got number/);
    expect(at['$.kinds.shuttle.idel']).toMatch(/not a figure \(did you mean "idle"\?\)/);
    expect(at['$.kinds.shuttle.perLoad']).toMatch(/got "5"/);
    expect(at['$.kinds.conveyor.batteryKWh']).toMatch(/for vehicles with a battery/);
    expect(at['$.kinds.vehicle.chargeEfficiency']).toMatch(/above 0 and at most 1/);
    expect(at['$.kinds.vehicle.batteryKWh']).toMatch(/must be above 0/);
    expect(at['$.equipment["x"]']).toMatch(/must be an object of figures/);
    expect(at['$.kind']).toMatch(/did you mean "kinds"/);
    expect(() => assertEnergyModel({ kinds: { lift: { busy: Number.NaN } } })).toThrow(/\$\.kinds\.lift\.busy: must be a finite number, 0 or more, got NaN/);

    const opts = Object.fromEntries(validateEnergyOptions({ interval: 0, startHour: 24, carbon: [1, 2], price: -1, currency: 5, counts: { loads: 'out' }, carbn: 1 }).map((i) => [i.path, i.message]));
    expect(Object.keys(opts).sort()).toEqual(['$.carbn', '$.carbon', '$.counts.loads', '$.currency', '$.interval', '$.price', '$.startHour']);
    expect(opts['$.carbon']).toMatch(/24 figures/);
    expect(opts['$.carbn']).toMatch(/did you mean "carbon"/);

    const sim = new Simulation({ seed: 1, dt });
    new Station(sim, { id: 'pick1', position: vec3(0, 0, 0), processTime: 10 });
    expect(() => recordEnergy(sim, { model: { equipment: { pikc1: { busy: 1 } } } })).toThrow(/\$\.model\.equipment\["pikc1"\]: names no equipment in this simulation \(did you mean "pick1"\?\)/);
    expect(() => recordEnergy(sim, { interval: 0.1 })).toThrow(/interval: must be at least the time step \(dt = 0\.25 s\)/);
    expect(() => recordEnergy(sim, { carbon: [3] })).toThrow(EnergyModelError);
    expect(() => recordEnergy(sim).report({ carbon: 'x' as never })).toThrow(/\$\.carbon: must be a number, or a list of 24/);

    // An energy file: the model and its options in one object, problems at their paths in the file.
    expect(energyOptionsFromFile({ kinds: { lift: { busy: 1 } }, carbon: 300 })).toEqual({ model: { kinds: { lift: { busy: 1 } } }, carbon: 300 });
    expect(() => energyOptionsFromFile({ kinds: { lift: { busy: -1 } }, carbn: 3 })).toThrow(/\$\.carbn: is not part of an energy file \(did you mean "carbon"\?\)[\s\S]*\$\.kinds\.lift\.busy/);
  });

  it('a kind given no figures of its own, or only its battery, is still on the defaults', () => {
    const sim = new Simulation({ seed: 1, dt });
    new Station(sim, { id: 'st', position: vec3(0, 0, 0), processTime: 10 });
    sim.run(1);
    expect(recordEnergy(sim, { model: { kinds: { station: {} } } }).report().defaults).toEqual(['station']);
    expect(recordEnergy(sim, { model: { equipment: { st: {} } } }).report().defaults).toEqual(['station']);
    expect(recordEnergy(sim, { model: { kinds: { station: { idle: 5 } } } }).report().defaults).toEqual([]);
    const s2 = new Simulation({ seed: 1, dt });
    new Fleet(s2, { id: 'amr', vehicles: 1, waypoints: { a: vec3(0, 0, 0), b: vec3(5, 0, 0) }, lanes: [['a', 'b']], homes: ['a'] });
    expect(recordEnergy(s2, { model: { kinds: { vehicle: { batteryKWh: 4 } } } }).report().defaults).toContain('vehicle');
    expect(recordEnergy(s2, { model: { kinds: { vehicle: { perMetre: 5 } } } }).report().defaults).not.toContain('vehicle');
  });

  it('warns about a counter that names nothing in the run, with the nearest one', () => {
    const sim = new Simulation({ seed: 1, dt });
    new Sink(sim, { id: 'out' });
    const st = new Station(sim, { id: 'st', position: vec3(0, 0, 0), processTime: 1 });
    sim.at(1, () => st.accept(sim.createLoad()));
    const typo = recordEnergy(sim, { counts: { loads: ['oput.consumed'], lines: ['nothing.lines'] } });
    const fine = recordEnergy(sim, { counts: { loads: ['out.consumed'] } });
    sim.run(10);
    const r = typo.report();
    expect(r.loads).toBe(0);
    expect(r.warnings).toEqual([
      expect.stringMatching(/^counts\.loads: "oput\.consumed" was never counted in this run, and "oput" is no equipment in it \(did you mean "out\.consumed"\?\)/),
      expect.stringMatching(/^counts\.lines: "nothing\.lines" was never counted in this run, and "nothing" is no equipment in it;/),
    ]);
    // A counter of a node that is there but counted nothing yet is no mistake.
    expect(fine.report().warnings).toEqual([]);
  });
});

describe('runs', () => {
  it('a meter changes no result, and the same run gives the same energy', () => {
    const spec = example('goods-to-person');
    const plain = () => {
      const sim = new Simulation({ seed: spec.seed, dt: spec.dt });
      const b = buildScenario(sim, spec);
      sim.run(900);
      return { kpis: b.kpis.map((k) => k.value(sim)), counters: sim.metrics.snapshot() };
    };
    const metered = () => {
      const sim = new Simulation({ seed: spec.seed, dt: spec.dt });
      const b = buildScenario(sim, spec);
      const m = recordEnergy(sim, { carbon: 300 });
      sim.run(900);
      return { kpis: b.kpis.map((k) => k.value(sim)), counters: sim.metrics.snapshot(), report: m.report() };
    };
    const a = metered();
    const { report, ...rest } = a;
    expect(rest).toEqual(plain());
    expect(metered().report).toEqual(report);
    expect(report.kWh).toBeGreaterThan(0);
    addsUp(report);
  });

  it('energyOfScenario: counts lines from the pick release, with KPIs and an operations file', () => {
    const r = energyOfScenario(example('goods-to-person'), { duration: 900, carbon: 300 });
    expect(r).toMatchObject({ scenario: 'Goods-to-person, 3 stations', seed: 7, duration: 900 });
    expect(r.report.lines).toBeGreaterThan(100);
    expect(r.report.kWhPerLine).toBeCloseTo(r.report.kWh / r.report.lines!, 12);
    expect(r.report.co2!.kg).toBeCloseTo(r.report.kWh * 0.3, 9);
    expect(r.kpis['Lines picked / h']).toBeGreaterThan(0);
    expect(r.report.warnings).toEqual([]);
    // Before the release has picked a line, its counter is no typo either.
    expect(energyOfScenario(example('goods-to-person'), { duration: 1 }).report).toMatchObject({ lines: 0, warnings: [] });
    addsUp(r.report);
    expect(() => energyOfScenario(example('goods-to-person'), { seeds: 3 } as never)).toThrow(/unknown option "seeds" \(did you mean "seed"\?\)/);
    expect(() => energyOfScenario({ version: 1, nodes: [{ type: 'nope' }] })).toThrow(/Invalid scenario/);
  });

  it('other example scenarios add up too', () => {
    for (const f of ['distribution-centre', 'goods-to-person-failures']) addsUp(energyOfScenario(example(f), { duration: 600, interval: 120 }).report);
  });

  it('compareEnergy pairs runs by seed: the same scenario differs by nothing, another by its energy', () => {
    const base = replicateEnergy(example('goods-to-person'), { seeds: [1, 2], duration: 600 });
    const same = compareEnergy(base, replicateEnergy(example('goods-to-person'), { seeds: [1, 2], duration: 600 }));
    expect(same.find((d) => d.kpi === 'Energy (kWh)')!.diff.mean).toBe(0);
    const more = compareEnergy(base, replicateEnergy(example('goods-to-person-5-stations'), { seeds: [1, 2], duration: 600 }));
    const kwh = more.find((d) => d.kpi === 'Energy (kWh)')!;
    expect(kwh.diff.n).toBe(2);
    expect(kwh.diff.mean).toBeCloseTo(kwh.variant.mean - kwh.base.mean, 9);
    expect(kwh.diff.mean).not.toBe(0);
    expect(more.map((d) => d.kpi)).toEqual(energyFigures(base[0]!.report).map((f) => f.name));
    expect(() => compareEnergy([], base)).toThrow(/baseline must be a non-empty list of runs/);
  });

  it('energyCSV: a row per piece of equipment or per point, and no formulas', () => {
    const r = energyOfScenario(example('goods-to-person'), { duration: 300, interval: 60, price: 0.2 }).report;
    const rows = energyCSV(r).trim().split('\n');
    expect(rows[0]).toMatch(/^id,node,kind,kWh,/);
    expect(rows).toHaveLength(r.equipment.length + 1);
    const curve = energyCSV(r, 'curve').trim().split('\n');
    expect(curve[0]).toBe('from_s,to_s,kWh,kW,kg_co2,cost');
    expect(curve).toHaveLength(6);
    expect(curve[1]).toMatch(/^0,60,[\d.e-]+,[\d.e-]+,,[\d.e-]+$/);
    const evil = { ...r, equipment: [{ ...r.equipment[0]!, id: '=cmd()' }] };
    expect(energyCSV(evil).split('\n')[1]).toMatch(/^"=cmd\(\)",/);
    expect(() => energyCSV(r, 'nope' as never)).toThrow(/what must be "equipment" or "curve"/);
  });
});
