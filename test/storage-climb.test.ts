// Shuttles that climb the rack, and several shuttles in a band (docs/equipment.md, "Shuttles that serve several
// levels"): climb time by hand, the level locks, two shuttles per band against one, and the climb's energy.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { type Load, Simulation, Sink, StorageAisle, type StorageAisleOptions, Timeline, vec3 } from '../src/core/index.js';
import { recordEnergy } from '../src/energy/index.js';
import { DEFAULT_ENERGY_FIGURES } from '../src/energy/model.js';
import { buildScenario, validateScenario } from '../src/scenario/index.js';
import { describeScenarioSchema, nodeTypeSchema } from '../src/scenario/schema-help.js';
import { scenarioJsonSchema } from '../src/scenario/schema.js';
import { advanceYielding, runScenarioYielding } from './helpers/yielding.js';

const DT = 0.02;
/** The hand formula: rest-to-rest trapezoid, t(d) = d/v + v/a when d ≥ v²/a, else 2√(d/a). */
const trap = (d: number, v: number, a: number): number => (d === 0 ? 0 : d >= (v * v) / a ? d / v + v / a : 2 * Math.sqrt(d / a));
const zeroed = { busy: 0, travel: 0, idle: 0, standby: 0, perLoad: 0, perMetre: 0, perLift: 0, perMetreUp: 0 };

function aisleOf(opts: Partial<StorageAisleOptions>, seed = 3) {
  const sim = new Simulation({ seed, dt: DT });
  const sink = new Sink(sim, { id: 'sink' });
  const aisle = new StorageAisle(sim, { id: 'a', position: vec3(), output: sink, ...opts });
  return { sim, aisle };
}

async function until(sim: Simulation, done: () => boolean, limit: number): Promise<void> {
  while (!done() && sim.time < limit) await advanceYielding(sim, sim.time + 0.5);
}

/** Half fill every level (every other slot), keep the infeed full and ask for a random stored load every `ask` s. */
function saturate(sim: Simulation, aisle: StorageAisle, ask: number): void {
  for (let i = 0; i < aisle.slotCount; i += 2) aisle.place(sim.createLoad(), i);
  const tick = (): void => {
    if (aisle.canAccept({ length: 0.6 })) aisle.accept(sim.createLoad());
    sim.schedule(0.5, tick);
  };
  tick();
  const pull = (): void => {
    const free = aisle.available();
    if (free.length) aisle.retrieve(free[Math.floor(sim.rng.next() * free.length)]!);
    sim.schedule(ask, pull);
  };
  sim.schedule(ask, pull);
}

// Bay 0 is 10 m from the handover (as in storage-bands.test.ts); levels 6 m apart; the shuttle (3 m/s, 2 m/s²) takes
// 6 s for 10 m. Climbing at 1 m/s and 1 m/s², 6 m take 6/1 + 1/1 = 7 s; latching on 4 s.
const climbOpts: Partial<StorageAisleOptions> = { levels: 2, levelHeight: 6, bays: 30, bayPitch: 0.5, frontLength: 2.2 - 0.25 + 10, shuttle: { levels: 2, change: 'climb', climbSpeed: 1, climbAccel: 1, changeTime: 4 } };

describe('a climb by hand', () => {
  it('store on level 0, then a retrieval on level 1: climb where it stands + latch + the retrieval from there', async () => {
    let other: Load | undefined;
    const { sim, aisle } = aisleOf({ ...climbOpts, policy: { store: ({ options }) => options.findIndex((o) => o.level === 0) }, onStored: () => other && aisle.retrieve(other) });
    other = sim.createLoad();
    aisle.place(other, aisle.slotIndex({ level: 1, side: -1, bay: 0, deep: 0 }));
    aisle.accept(sim.createLoad());
    await until(sim, () => aisle.locate(other!)?.at === 'outBuffer' || !aisle.locate(other!), 120);
    // the store: take (3 s), 10 m (6 s), set down (3 s); the climb at bay 0, no lift: trap(6, 1, 1) = 7 s, latch 4 s;
    // then the retrieval from where it is: take (3 s), 10 m back (6 s), set down (3 s)
    expect(trap(6, 1, 1)).toBe(7);
    const hand = 12 + (7 + 4) + 12;
    expect(Math.abs(aisle.shuttleBusyTime(0) - hand)).toBeLessThan(3 * DT);
    expect(aisle.shuttleBands![0]!.level).toBe(1);
    expect(aisle.shuttleBands![0]!.changes).toBe(1);
    const lim = aisle.limits();
    expect(lim.levelChanges!.count).toBe(1);
    // the lift moved no shuttle
    expect(lim.groups.lifts.members[0]!.movingShuttles).toBe(0);
    expect(aisle.climbedTo!(1)).toBeCloseTo(6, 9);
    expect(aisle.climbedTo!(0)).toBe(0);
  });

  it('a short climb never reaches top speed: 2√(d/a)', async () => {
    // levels 0.5 m apart at 1 m/s and 1 m/s²: 0.5 < v²/a, so 2√0.5 s
    const { sim, aisle } = aisleOf({ ...climbOpts, levelHeight: 0.5, shuttle: { levels: 2, change: 'climb', climbSpeed: 1, climbAccel: 1, changeTime: 0 } });
    const other = sim.createLoad();
    aisle.place(other, aisle.slotIndex({ level: 1, side: -1, bay: 0, deep: 0 }));
    // the shuttle is at the handover; one retrieval on level 1
    aisle.retrieve(other);
    await until(sim, () => aisle.locate(other)?.at === 'outBuffer', 60);
    // climb (2√0.5 s), then 10 m out and back (2 × 6 s), take and set down (2 × 3 s)
    const hand = 2 * Math.sqrt(0.5) + 18;
    expect(trap(0.5, 1, 1)).toBeCloseTo(2 * Math.sqrt(0.5), 12);
    expect(Math.abs(aisle.shuttleBusyTime(1) - hand)).toBeLessThan(3 * DT);
  });

  it('a climb downwards takes as long and adds no climbing energy', async () => {
    const { sim, aisle } = aisleOf({ ...climbOpts, shuttle: { bands: [[0, 1]], change: 'climb', climbSpeed: 1, climbAccel: 1, changeTime: 4 } });
    const meter = recordEnergy(sim, { model: { kinds: { shuttle: { ...zeroed, perMetreUp: 1200 } } } });
    // a load on level 1 first (the shuttle starts on level 0: it climbs up), then one on level 0 (it climbs down)
    const up = sim.createLoad(), down = sim.createLoad();
    aisle.place(up, aisle.slotIndex({ level: 1, side: 1, bay: 0, deep: 0 }));
    aisle.place(down, aisle.slotIndex({ level: 0, side: 1, bay: 0, deep: 0 }));
    aisle.retrieve(up);
    await until(sim, () => aisle.locate(up)?.at === 'outBuffer', 60);
    aisle.retrieve(down);
    await until(sim, () => aisle.locate(down)?.at === 'outBuffer', 120);
    expect(aisle.shuttleBands![0]!.changes).toBe(2);
    expect(aisle.climbedTo!(1)).toBeCloseTo(6, 9);
    expect(aisle.climbedTo!(0)).toBe(0);
    // climbing energy: 6 m up × 1,200 J/m, on the level it climbed to; nothing for the way down
    const r = meter.report();
    const J = (id: string) => r.equipment.find((e) => e.id === id)!.kWh * 3.6e6;
    expect(J('a/shuttle/1')).toBeCloseTo(6 * 1200, 6);
    expect(J('a/shuttle/0')).toBe(0);
  });
});

describe('climb energy', () => {
  it('defaults to 1,200 J per metre up for shuttles, 0 for everything else', () => {
    expect(DEFAULT_ENERGY_FIGURES.shuttle.perMetreUp).toBe(1200);
    for (const [k, f] of Object.entries(DEFAULT_ENERGY_FIGURES)) if (k !== 'shuttle') expect(f.perMetreUp).toBe(0);
  });

  it('the default figures: busy watts while climbing, plus 1,200 J per metre up', async () => {
    const { sim, aisle } = aisleOf({ ...climbOpts, shuttle: { levels: 2, change: 'climb', climbSpeed: 1, climbAccel: 1, changeTime: 0 } });
    const meter = recordEnergy(sim, { model: { kinds: { shuttle: { ...DEFAULT_ENERGY_FIGURES.shuttle, idle: 0, standby: 0, perLoad: 0 } } } });
    const other = sim.createLoad();
    aisle.place(other, aisle.slotIndex({ level: 1, side: -1, bay: 0, deep: 0 }));
    aisle.retrieve(other);
    await until(sim, () => aisle.locate(other)?.at === 'outBuffer', 60);
    const e = meter.report().equipment.find((x) => x.id === 'a/shuttle/1')!;
    // busy 7 s climbing + 18 s retrieving at 1,500 W, and 6 m × 1,200 J
    expect(Math.abs(e.kWh * 3.6e6 - (1500 * 25 + 6 * 1200))).toBeLessThan(1500 * 3 * DT);
  });

  it('a lift-changing shuttle climbs nothing: no climbedTo', () => {
    expect(aisleOf({ levels: 2, shuttle: { levels: 2 } }).aisle.climbedTo).toBeUndefined();
  });
});

describe('several shuttles per band', () => {
  it('one per level at first, from the bottom of each band', () => {
    const { aisle } = aisleOf({ levels: 6, shuttle: { levels: 3, perBand: 2 } });
    expect(aisle.shuttleBands!.map((u) => [u.band, u.level])).toEqual([[[0, 2], 0], [[0, 2], 1], [[3, 5], 3], [[3, 5], 4]]);
  });

  for (const change of ['climb', 'lift'] as const)
    it(`never two shuttles on one level, and climbing shuttles never pass each other (${change})`, async () => {
      const { sim, aisle } = aisleOf({ levels: 4, levelHeight: 1, bays: 12, shuttle: { levels: 4, perBand: 3, change, changeTime: 1 } }, 5);
      saturate(sim, aisle, 4);
      const units = aisle.shuttleBands!;
      const height = (u: (typeof units)[number]) => (u as unknown as { climb: { positionAt: (t: number) => number } }).climb.positionAt(sim.time);
      let bad = 0, steps = 0, moves = 0;
      const order = () => units.map((u) => height(u));
      let last = order();
      while (sim.time < 900) {
        await advanceYielding(sim, sim.time + 0.5);
        steps++;
        if (new Set(units.map((u) => u.level)).size !== units.length) bad++;
        if (change === 'climb') {
          const h = order();
          // the heights keep their order (no overtaking, no two at one height)
          for (let i = 0; i < units.length; i++) for (let j = 0; j < units.length; j++) if (i !== j && Math.sign(h[i]! - h[j]!) !== Math.sign(last[i]! - last[j]!)) bad++;
          last = h;
        }
      }
      moves = units.reduce((s, u) => s + u.changes, 0);
      expect(bad).toBe(0);
      expect(steps).toBeGreaterThan(1000);
      // they did change level, and the aisle kept working
      expect(moves).toBeGreaterThan(5);
      expect(sim.metrics.count('a.retrieved')).toBeGreaterThan(50);
    });

  it('two shuttles in a band move more than one; each one\'s own counts add up to the aisle\'s', async () => {
    const run = async (perBand: number) => {
      const { sim, aisle } = aisleOf({ levels: 4, levelHeight: 1, bays: 20, shuttle: { levels: 4, perBand, change: 'climb' } }, 7);
      saturate(sim, aisle, 3);
      await until(sim, () => false, 1200);
      return { aisle, lim: aisle.limits(), moved: sim.metrics.count('a.stored') + sim.metrics.count('a.retrieved') };
    };
    const one = await run(1), two = await run(2);
    expect(two.moved).toBeGreaterThan(1.3 * one.moved);
    expect(two.lim.perShuttle.shuttles).toBe(2);
    expect(two.lim.groups.shuttles.members.map((m) => m.id)).toEqual(['shuttle/0', 'shuttle/1']);
    const sum = (a: readonly number[]) => a.reduce((s, v) => s + v, 0);
    // the mean of each shuttle's own rate, times two, is the aisle's: each move is counted for the shuttle that made it
    const r = two.lim.perShuttle;
    expect(2 * r.retrievalsPerHour.mean).toBeCloseTo(two.lim.retrievalsPerHour, 6);
    expect(2 * r.storagesPerHour.mean).toBeCloseTo(two.lim.storagesPerHour, 6);
    // both worked
    expect(r.retrievalsPerHour.min).toBeGreaterThan(0);
    // the levels' busy time adds up to the shuttles' (energy counts it per level)
    const busy = sum([0, 1, 2, 3].map((l) => two.aisle.shuttleBusyTime(l)));
    const own = sum(two.lim.groups.shuttles.members.map((m) => m.busy));
    expect(Math.abs(busy - own)).toBeLessThan(1);
  });

  it('refuses more shuttles than the smallest band has levels, and climb fields without climb', () => {
    const make = (shuttle: object) => () => aisleOf({ levels: 5, shuttle: shuttle as never });
    // bands [0, 2] and [3, 4]
    expect(make({ levels: 3, perBand: 3 })).toThrow(/shuttle\.perBand must be the shuttles in each band, a whole number from 1 to 2/);
    expect(make({ levels: 2, perBand: 0 })).toThrow(/shuttle\.perBand/);
    expect(make({ levels: 2, climbSpeed: 2 })).toThrow(/shuttle\.climbSpeed only applies with change "climb"/);
    expect(make({ levels: 2, change: 'climb', climbAccel: 0 })).toThrow(/shuttle\.climbAccel must be above 0 and at most 50/);
    expect(make({ bands: [[0, 1], [2, 4]], change: 'climb', climbSpeed: 1.2, climbAccel: 0.8, perBand: 2 })).not.toThrow();
  });
});

// The cookbook example (docs/cookbook/storage-aisle-climb.json).
const example = () => JSON.parse(readFileSync(new URL('../docs/cookbook/storage-aisle-climb.json', import.meta.url), 'utf8'));

describe('climbing shuttles in a scenario', () => {
  it('validates the fields with paths', () => {
    const issues = (shuttle: object) => {
      const s = example();
      s.nodes[0].shuttle = shuttle;
      return validateScenario(s).map((i) => `${i.path}: ${i.message}`);
    };
    expect(validateScenario(example())).toEqual([]);
    expect(issues({ levels: 4, perBand: 5 })).toEqual(['nodes[0].shuttle.perBand: must be the shuttles in each band, a whole number from 1 to 4 (the levels of the smallest band: never two shuttles on one level)']);
    expect(issues({ levels: 3, climbSpeed: 1 })).toEqual(['nodes[0].shuttle.climbSpeed: only applies with change "climb"']);
    expect(issues({ levels: 3, change: 'climb', climbSpeed: 30 })).toEqual(['nodes[0].shuttle.climbSpeed: must be above 0 and at most 20 m/s']);
    expect(issues({ levels: 3, change: 'hop' })).toEqual(['nodes[0].shuttle.change: must be "lift" (riding the aisle\'s lift) or "climb" (climbing the rack)']);
    expect(issues({ levels: 3, change: 'climb', climbSpeed: 1.5, climbAccel: 1, perBand: 2 })).toEqual([]);
  });

  it('the schema describes the fields', () => {
    const sh = (nodeTypeSchema(describeScenarioSchema(scenarioJsonSchema) as never, 'aisle') as { properties: Record<string, { properties: Record<string, { description?: string; maximum?: number }> }> }).properties.shuttle!.properties;
    expect(sh.climbSpeed!.maximum).toBe(20);
    expect(sh.perBand!.description).toMatch(/never two on one level/);
    expect(sh.change!.description).toMatch(/"climb": it climbs the rack/);
  });

  it('runs the same twice, and a seek lands where a run does', async () => {
    const spec = example();
    const a = await runScenarioYielding(spec, { duration: 900 });
    const b = await runScenarioYielding(spec, { duration: 900 });
    expect(a.sim.metrics.count('aisle.retrieved')).toBeGreaterThan(20);
    expect(b.sim.metrics.snapshot()).toEqual(a.sim.metrics.snapshot());
    expect(b.built.aisles[0]!.limits()).toEqual(a.built.aisles[0]!.limits());
    // a seek back lands where a straight run does
    const tl = new Timeline((sim) => void buildScenario(sim, spec), { seed: spec.seed });
    tl.seek(400);
    const back = tl.seek(200).metrics.snapshot();
    const straight = new Simulation({ seed: spec.seed });
    buildScenario(straight, spec);
    straight.advanceTo(200);
    expect(back).toEqual(straight.metrics.snapshot());
  });
});
