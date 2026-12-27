// Shuttles that serve several levels, changing level by the aisle's lift (docs/equipment.md, "Shuttles that serve
// several levels"). Rates here say whether they are per level or per shuttle: with two levels per shuttle, a level gets
// about half its shuttle's cycles.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { type Load, Simulation, Sink, StorageAisle, type StorageAisleOptions, Timeline, vec3 } from '../src/core/index.js';
import { aisleExtensions } from '../src/core/equipment/storage.js';
import { buildScenario, validateScenario } from '../src/scenario/index.js';
import { describeScenarioSchema, nodeTypeSchema } from '../src/scenario/schema-help.js';
import { scenarioJsonSchema } from '../src/scenario/schema.js';
import { advanceYielding, runScenarioYielding } from './helpers/yielding.js';

const DT = 0.02;
/** The hand formula: rest-to-rest trapezoid, t(d) = d/v + v/a when d ≥ v²/a, else 2√(d/a). */
const trap = (d: number, v: number, a: number): number => (d === 0 ? 0 : d >= (v * v) / a ? d / v + v / a : 2 * Math.sqrt(d / a));

function aisleOf(opts: Partial<StorageAisleOptions>, seed = 3) {
  const sim = new Simulation({ seed, dt: DT });
  const sink = new Sink(sim, { id: 'sink' });
  const aisle = new StorageAisle(sim, { id: 'a', position: vec3(), output: sink, ...opts });
  return { sim, aisle };
}

async function until(sim: Simulation, done: () => boolean, limit: number): Promise<void> {
  while (!done() && sim.time < limit) await advanceYielding(sim, sim.time + 0.5);
}

/** Keep the infeed full (a load offered every `every` s; 0: none) and ask for a random stored load every `ask` s (0: never). */
function saturate(sim: Simulation, aisle: StorageAisle, every = 0.5, ask = 0): void {
  const tick = (): void => {
    if (aisle.canAccept({ length: 0.6 })) aisle.accept(sim.createLoad());
    sim.schedule(every, tick);
  };
  if (every > 0) tick();
  if (ask > 0) {
    const pull = (): void => {
      const free = aisle.available();
      if (free.length) aisle.retrieve(free[Math.floor(sim.rng.next() * free.length)]!);
      sim.schedule(ask, pull);
    };
    sim.schedule(ask, pull);
  }
}

describe('a level change by hand', () => {
  // Bay 0 is 10 m from the handover (as S1 in storage-cycle.test.ts); levels 6 m apart, so the lift (3 m/s, 2 m/s²)
  // takes 6/3 + 3/2 = 3.5 s between them. changeTime 4 s.
  const opts: Partial<StorageAisleOptions> = { levels: 2, levelHeight: 6, bays: 30, bayPitch: 0.5, frontLength: 2.2 - 0.25 + 10, shuttle: { levels: 2, changeTime: 4 } };

  it('store on level 0, then a retrieval on level 1: travel back + on + lift + off + the retrieval', async () => {
    let other: Load | undefined;
    const { sim, aisle } = aisleOf({ ...opts, policy: { store: ({ options }) => options.findIndex((o) => o.level === 0) }, onStored: () => other && aisle.retrieve(other) });
    other = sim.createLoad();
    aisle.place(other, aisle.slotIndex({ level: 1, side: -1, bay: 0, deep: 0 }));
    expect(aisle.bayX(0) - aisle.handoverX).toBeCloseTo(10, 9);
    expect(aisle.shuttleBands!.map((u) => u.band)).toEqual([[0, 1]]);
    const load = sim.createLoad();
    aisle.accept(load);
    await until(sim, () => aisle.locate(other!)?.at === 'outBuffer' || !aisle.locate(other!), 120);
    // the store: take (3 s), 10 m (6 s), set down (3 s); then back 10 m (6 s), on (4 s), lift 6 m (3.5 s), off (4 s);
    // then the retrieval, as S1: 2 × 6 s + 2 × 3 s
    expect(trap(6, 3, 2)).toBe(3.5);
    const hand = 12 + (6 + 4 + 3.5 + 4) + 18;
    expect(Math.abs(aisle.shuttleBusyTime(0) - hand)).toBeLessThan(3 * DT);
    // one shuttle: both levels report it
    expect(aisle.shuttleBusyTime(1)).toBe(aisle.shuttleBusyTime(0));
    expect(aisle.shuttleBands![0]!.level).toBe(1);
    expect(aisle.shuttleBands![0]!.changes).toBe(1);
    const lim = aisle.limits();
    expect(lim.levelChanges!.count).toBe(1);
    expect(lim.groups.shuttles.members.map((m) => m.id)).toEqual(['shuttle/0']);
    // the lift was booked when the shuttle set off back (it was already at level 0, from the inbound trip): it waited
    // 6 s for the shuttle, counted as waiting (as the lift for shuttles only counts it), then on, across, off
    const lift = lim.groups.lifts.members[0]!;
    expect(Math.abs(lift.movingShuttles! - (4 + 3.5 + 4))).toBeLessThan(3 * DT);
    expect(Math.abs(lift.waiting - 6)).toBeLessThan(3 * DT);
    expect(lim.perShuttle.shuttles).toBe(1);
  });

  it('loads and shuttles share the lift: the shuttle waits while it carries a load', async () => {
    // A retrieval on level 1 asked at once while a slow lift (0.5 m/s) takes a load in: the shuttle waits for it.
    const { sim, aisle } = aisleOf({ ...opts, transferHeight: 0.6, lift: { speed: 0.5, accel: 0.5 } });
    const other = sim.createLoad();
    aisle.place(other, aisle.slotIndex({ level: 1, side: -1, bay: 0, deep: 0 }));
    aisle.accept(sim.createLoad());
    aisle.retrieve(other);
    await until(sim, () => !aisle.locate(other), 300);
    const lim = aisle.limits(), lift = lim.groups.lifts.members[0]!;
    expect(lim.groups.shuttles.members[0]!.waiting).toBeGreaterThan(1);
    expect(lift.movingShuttles!).toBeGreaterThan(8 + 12);
    expect(lift.busy - lift.movingShuttles!).toBeGreaterThan(10);
  });
});

describe('rates per level and per shuttle', () => {
  // 4 levels, 20 bays; a fast lift (not what limits); the infeed kept full and a random stored load asked for every second.
  const base: Partial<StorageAisleOptions> = { levels: 4, bays: 20, lift: { speed: 50, accel: 50, handlingTime: 0.2 }, liftLoads: 2 };
  const cycles = (r: { storagesPerHour: { mean: number }; retrievalsPerHour: { mean: number } }) => r.storagesPerHour.mean + r.retrievalsPerHour.mean;

  it('two levels per shuttle: a level gets half its shuttle\'s cycles, and a shuttle keeps about its one-level rate', async () => {
    const one = aisleOf(base), two = aisleOf({ ...base, shuttle: { levels: 2, changeTime: 0 } });
    for (const x of [one, two]) {
      x.aisle.fill(80);
      saturate(x.sim, x.aisle, 0.5, 1);
      await advanceYielding(x.sim, 1800);
    }
    const a = one.aisle.limits(), b = two.aisle.limits();
    expect(a.limitedBy).toEqual(['shuttles']);
    expect(b.limitedBy).toEqual(['shuttles']);
    // a shuttle per level: per level = per shuttle
    expect(a.perShuttle.shuttles).toBe(4);
    expect(cycles(a.perShuttle)).toBe(cycles(a.perLevel));
    // two levels per shuttle: 2 shuttles, and each level's rate (per level) is half its shuttle's (per shuttle)
    expect(b.perShuttle.shuttles).toBe(2);
    expect(cycles(b.perShuttle)).toBeCloseTo(2 * cycles(b.perLevel), 9);
    // per shuttle, a banded shuttle cycles about as fast as a one-level shuttle (store and retrieve, the lift not limiting) ...
    expect(cycles(b.perShuttle) / cycles(a.perShuttle)).toBeGreaterThan(0.9);
    // ... so per level the banded aisle gives about half: a per-level figure set against a per-shuttle one is off by 2×
    expect(cycles(b.perLevel) / cycles(a.perLevel)).toBeGreaterThan(0.43);
    expect(cycles(b.perLevel) / cycles(a.perLevel)).toBeLessThan(0.52);
    expect(b.levelChanges!.count).toBeGreaterThan(5);
  });

  it('limitedBy moves to the lifts when shuttles changing level take up the lift', async () => {
    // retrievals only, one every 5 s from random levels: with changeTime 0 the shuttles limit; with 15 s each change
    // holds the lift for 30 s and more, and the lifts do
    const opts: Partial<StorageAisleOptions> = { levels: 8, bays: 40, liftLoads: 4, lift: { speed: 6, accel: 6, handlingTime: 1 } };
    const quick = aisleOf({ ...opts, shuttle: { levels: 2, changeTime: 0 } }), slow = aisleOf({ ...opts, shuttle: { levels: 2, changeTime: 15 } });
    for (const x of [quick, slow]) {
      x.aisle.fill(500);
      saturate(x.sim, x.aisle, 0, 5);
      await advanceYielding(x.sim, 1800);
    }
    const a = quick.aisle.limits(), b = slow.aisle.limits();
    expect(a.limitedBy).toEqual(['shuttles']);
    expect(b.limitedBy).toEqual(['lifts']);
    expect(a.levelChanges!.liftShare).toBeLessThan(0.1);
    expect(b.levelChanges!.liftShare).toBeGreaterThan(0.5);
    // the lift's busy time: moving shuttles (counted apart) and loads
    const lift = b.groups.lifts.members[0]!;
    expect(lift.movingShuttles! / lift.busy).toBeGreaterThan(0.5);
    expect(lift.movingShuttles!).toBeLessThan(lift.busy);
    // shuttles wait for the lift
    expect(b.groups.shuttles.members.every((m) => m.waiting > 0)).toBe(true);
    expect(b.retrievalsPerHour).toBeLessThan(a.retrievalsPerHour);
  });
});

describe('banded shuttles in the core', () => {
  it('refuses overlapping bands, unserved levels and an unknown change, naming the field', () => {
    const make = (shuttle: object) => () => aisleOf({ levels: 6, shuttle: shuttle as never });
    expect(make({ bands: [[0, 2], [2, 5]] })).toThrow(/shuttle\.bands\[1\] overlaps band 0 at level 2/);
    expect(make({ bands: [[0, 2], [4, 5]] })).toThrow(/shuttle\.bands leave level 3 unserved/);
    expect(make({ levels: 2, change: 'hop' })).toThrow(/shuttle\.change must be "lift" .* or "climb"/);
    expect(make({ levels: 2, bands: [[0, 5]] })).toThrow(/levels or bands, not both/);
    expect(make({ levels: 0 })).toThrow(/shuttle\.levels must be/);
  });

  it('builds bands from levels (the top one shorter) and from explicit ranges', () => {
    expect(aisleOf({ levels: 7, shuttle: { levels: 3 } }).aisle.shuttleBands!.map((u) => u.band)).toEqual([[0, 2], [3, 5], [6, 6]]);
    expect(aisleOf({ levels: 6, shuttle: { bands: [[2, 5], [0, 1]] } }).aisle.shuttleBands!.map((u) => u.band)).toEqual([[0, 1], [2, 5]]);
    // one level per shuttle is today's aisle
    expect(aisleOf({ levels: 6, shuttle: { levels: 1, changeTime: 3 } }).aisle.shuttleBands).toBeUndefined();
  });

  it('a script without the module refuses an aisle with bands when it builds it', () => {
    const f = aisleExtensions.bands;
    delete aisleExtensions.bands;
    try {
      expect(() => aisleOf({ levels: 4, shuttle: { levels: 2 } })).toThrow(/"a": shuttles that serve several levels are not in this script/);
      expect(aisleOf({ levels: 4, shuttle: { speed: 3 } }).aisle.shuttleBands).toBeUndefined();
    } finally {
      aisleExtensions.bands = f;
    }
  });

  it('a level whose shuttle is down stops its band; setShuttleDown names the shuttle serving that level', () => {
    const { aisle } = aisleOf({ levels: 4, shuttle: { levels: 2 } });
    aisle.setShuttleDown(1, true);
    expect([0, 1, 2, 3].map((l) => aisle.isShuttleDown(l))).toEqual([true, true, false, false]);
  });
});

// The cookbook's aisle and pick station (docs/cookbook/storage-aisle-bands.json) with 6 levels and the given shuttle.
const cookbook = () => JSON.parse(readFileSync(new URL('../docs/cookbook/storage-aisle-bands.json', import.meta.url), 'utf8'));
const scen = (shuttle: object = { levels: 2, changeTime: 4 }) => {
  const s = cookbook();
  s.seed = 2;
  s.nodes[0] = { ...s.nodes[0], levels: 6, shuttle };
  return s;
};

describe('banded shuttles in a scenario', () => {
  it('validates the fields with paths', () => {
    const issues = (shuttle: object) => validateScenario(scen(shuttle)).map((i) => `${i.path}: ${i.message}`);
    expect(validateScenario(scen())).toEqual([]);
    expect(issues({ bands: [[0, 2], [2, 5]] })).toEqual(['nodes[0].shuttle.bands[1]: overlaps band 0 at level 2: each level has one shuttle']);
    expect(issues({ bands: [[0, 1], [3, 5]] })).toEqual(['nodes[0].shuttle.bands: leave level 2 unserved: the bands must cover every level, 0 to 5']);
    expect(issues({ bands: [[0, 9]] })).toEqual(['nodes[0].shuttle.bands[0]: must be [from, to]: whole level numbers, 0 ≤ from ≤ to ≤ 5']);
    expect(issues({ levels: 7 })).toEqual(["nodes[0].shuttle.levels: must be the levels each shuttle serves, a whole number from 1 to 6 (the aisle's levels)"]);
    expect(issues({ levels: 2, change: 'climb' })).toEqual([]);
    expect(issues({ levels: 2, changeTime: -1 })).toEqual(['nodes[0].shuttle.changeTime: must be seconds to get on or off the lift, or to latch onto a level, 0 to 3600']);
    expect(issues({ levels: 2, speed: 3, changeTime: 2, change: 'lift' })).toEqual([]);
    // the lift has no bands
    const lift = scen();
    lift.nodes[0].lift = { levels: 2 };
    expect(validateScenario(lift).map((i) => i.path)).toEqual(['nodes[0].lift.levels']);
  });

  it('runs the same twice, and a seek lands where a run does', async () => {
    const spec = scen();
    const a = await runScenarioYielding(spec, { duration: 600 });
    const b = await runScenarioYielding(spec, { duration: 600 });
    expect(a.sim.metrics.count('aisle.retrieved')).toBeGreaterThan(20);
    expect(b.sim.metrics.snapshot()).toEqual(a.sim.metrics.snapshot());
    const lim = (r: typeof a) => r.built.aisles[0]!.limits();
    expect(lim(b)).toEqual(lim(a));
    expect(lim(a).levelChanges!.count).toBeGreaterThan(5);
    const tl = new Timeline((sim) => void buildScenario(sim, spec), { seed: 2 });
    tl.seek(400);
    const back = tl.seek(200).metrics.snapshot();
    const straight = new Simulation({ seed: 2 });
    buildScenario(straight, spec);
    straight.advanceTo(200);
    expect(back).toEqual(straight.metrics.snapshot());
  });

  it('runs the cookbook example', async () => {
    const spec = cookbook();
    expect(validateScenario(spec)).toEqual([]);
    const { sim, built } = await runScenarioYielding(spec, { duration: 900 });
    expect(sim.metrics.count('aisle.retrieved')).toBeGreaterThan(20);
    const lim = built.aisles[0]!.limits();
    expect(lim.perShuttle.shuttles).toBe(4);
    expect(lim.levelChanges!.count).toBeGreaterThan(5);
  });

  it('serves the shuttle fields in the aisle type schema', () => {
    const all = describeScenarioSchema(scenarioJsonSchema) as never;
    const shuttle = JSON.stringify((nodeTypeSchema(all, 'aisle') as { properties: { shuttle: unknown } }).properties.shuttle);
    for (const k of ['levels', 'bands', 'change', 'changeTime', 'handlingTime']) expect(shuttle).toContain(`"${k}"`);
    expect(JSON.stringify(scenarioJsonSchema).length).toBeLessThan(39_500);
  });
});
