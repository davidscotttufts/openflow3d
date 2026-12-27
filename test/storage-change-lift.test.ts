// A lift for shuttles only (`shuttle.changeLift`; docs/equipment.md, "A lift for shuttles only"): shuttles that serve
// several levels change level on a lift of their own, and the aisle's lifts carry loads only.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { type Load, Simulation, Sink, StorageAisle, type StorageAisleOptions, Timeline, vec3 } from '../src/core/index.js';
import { buildScenario, validateScenario } from '../src/scenario/index.js';
import { BAND_KEYS } from '../src/scenario/limits.js';
import { describeScenarioSchema, nodeTypeSchema } from '../src/scenario/schema-help.js';
import { scenarioJsonSchema } from '../src/scenario/schema.js';
import { frontLaneCheck } from '../src/scenario/validate.js';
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

/** Ask for a random stored load every `ask` s, and keep the infeed full when `every` > 0. */
function saturate(sim: Simulation, aisle: StorageAisle, every: number, ask: number): void {
  const tick = (): void => {
    if (aisle.canAccept({ length: 0.6 })) aisle.accept(sim.createLoad());
    sim.schedule(every, tick);
  };
  if (every > 0) tick();
  const pull = (): void => {
    const free = aisle.available();
    if (free.length) aisle.retrieve(free[Math.floor(sim.rng.next() * free.length)]!);
    sim.schedule(ask, pull);
  };
  sim.schedule(ask, pull);
}

describe('a level change on the shuttle lift, by hand', () => {
  // As in storage-bands.test.ts: bay 0 is 10 m from the handover, levels 6 m apart. The shuttle lift has its own
  // motion (1.5 m/s, 1 m/s²: 6/1.5 + 1.5/1 = 5.5 s between the levels; the load lift would take 3.5 s) and 2 s to get
  // on or off (changeTime, 4 s, is not used for it).
  const opts: Partial<StorageAisleOptions> = { levels: 2, levelHeight: 6, bays: 30, bayPitch: 0.5, frontLength: 2.2 - 0.25 + 10 };
  const changeLift = { speed: 1.5, accel: 1, transferTime: 2 };

  async function storeThenRetrieve(shuttle: StorageAisleOptions['shuttle']) {
    let other: Load | undefined;
    const { sim, aisle } = aisleOf({ ...opts, shuttle, policy: { store: ({ options }) => options.findIndex((o) => o.level === 0) }, onStored: () => other && aisle.retrieve(other) });
    other = sim.createLoad();
    aisle.place(other, aisle.slotIndex({ level: 1, side: -1, bay: 0, deep: 0 }));
    aisle.accept(sim.createLoad());
    await until(sim, () => aisle.locate(other!)?.at === 'outBuffer' || !aisle.locate(other!), 120);
    return aisle;
  }

  it('at the front: back to the front, on, the shuttle lift across, off, then the retrieval; no load-lift time', async () => {
    const aisle = await storeThenRetrieve({ levels: 2, changeTime: 4, changeLift });
    expect(trap(6, 1.5, 1)).toBe(5.5);
    // the store (3 + 6 + 3 s), back 10 m (6 s), on (2 s), across (5.5 s), off (2 s), the retrieval (2 × 6 + 2 × 3 s)
    const hand = 12 + (6 + 2 + 5.5 + 2) + 18;
    expect(Math.abs(aisle.shuttleBusyTime(0) - hand)).toBeLessThan(3 * DT);
    expect(aisle.shuttleBands![0]!.level).toBe(1);
    const lim = aisle.limits();
    expect(lim.levelChanges).toEqual({ count: 1, liftShare: 0 });
    // the load lift spent nothing on the shuttle
    expect(lim.groups.lifts.members[0]!.movingShuttles).toBe(0);
    // the shuttle lift: booked as the shuttle set off back, already at level 0, so it waited 6 s, then on, across, off
    expect(lim.shuttleLift!.members.map((m) => m.id)).toEqual(['shuttle-lift']);
    const sl = lim.shuttleLift!.members[0]!;
    expect(Math.abs(sl.waiting - 6)).toBeLessThan(3 * DT);
    expect(Math.abs(sl.busy - (2 + 5.5 + 2))).toBeLessThan(3 * DT);
    expect(sl.busy + sl.waiting + sl.starved).toBeCloseTo(lim.elapsed, 6);
    expect(sl.utilisation).toBeCloseTo(sl.busy / lim.elapsed, 9);
  });

  it('at the back: the shuttle drives to the rack\'s far end for it, and works from there', async () => {
    const aisle = await storeThenRetrieve({ levels: 2, changeTime: 4, changeLift: { ...changeLift, position: 'far-end' } });
    // from bay 0 to the far end, 30 × 0.5 − 0.25 = 14.75 m at 2 m/s, 2 m/s²
    const far = trap(14.75, 2, 2);
    expect(far).toBe(8.375);
    // the store, to the far end, on, across, off, then from the far end to bay 0, take, 10 m to the handover, set down
    const hand = 12 + (far + 2 + 5.5 + 2) + (far + 3 + 6 + 3);
    expect(Math.abs(aisle.shuttleBusyTime(0) - hand)).toBeLessThan(3 * DT);
    expect(aisle.limits().groups.lifts.members[0]!.movingShuttles).toBe(0);
  });
});

describe('the load lifts carry loads only', () => {
  // 8 levels, a shuttle per two, retrievals only (a random stored load every 5 s); each level change holds a lift for
  // 2 × 15 s and more. Sharing the aisle's lift, level changes take it up and it limits the aisle; with a shuttle lift
  // the load lift moves only loads.
  const base: Partial<StorageAisleOptions> = { levels: 8, bays: 40, liftLoads: 4, lift: { speed: 6, accel: 6, handlingTime: 1 } };

  it('retrievals through the load lift rise from 334 to 504 an hour', async () => {
    const shared = aisleOf({ ...base, shuttle: { levels: 2, changeTime: 15 } }), own = aisleOf({ ...base, shuttle: { levels: 2, changeTime: 15, changeLift: { speed: 6, accel: 6 } } });
    for (const x of [shared, own]) {
      x.aisle.fill(500);
      saturate(x.sim, x.aisle, 0, 5);
      await advanceYielding(x.sim, 1800);
    }
    const a = shared.aisle.limits(), b = own.aisle.limits();
    expect(a.limitedBy).toEqual(['lifts']);
    expect(a.levelChanges!.liftShare).toBeGreaterThan(0.4);
    expect(a.shuttleLift).toBeUndefined();
    expect(b.limitedBy).toEqual(['shuttles']);
    expect(b.levelChanges!.liftShare).toBe(0);
    expect(b.groups.lifts.members[0]!.movingShuttles).toBe(0);
    expect(b.shuttleLift!.score).toBeGreaterThan(0.3);
    expect(Math.round(a.retrievalsPerHour)).toBe(334);
    expect(Math.round(b.retrievalsPerHour)).toBe(504);
  });

  it('limitedBy names the shuttle lift when it is slow', async () => {
    // 12 levels, six shuttles sharing one shuttle lift that takes 15 s to get on or off
    const { sim, aisle } = aisleOf({ levels: 12, bays: 30, liftLoads: 4, lift: { speed: 6, accel: 6, handlingTime: 1 }, shuttle: { levels: 2, changeTime: 2, changeLift: { transferTime: 15 } } });
    aisle.fill(500);
    saturate(sim, aisle, 0, 5);
    await advanceYielding(sim, 1800);
    const lim = aisle.limits();
    expect(lim.limitedBy).toEqual(['shuttle-lift']);
    expect(lim.text).toMatch(/^shuttle-lift, 9\d% \(shuttles/);
    expect(lim.shuttleLift!.score).toBeGreaterThan(lim.groups.lifts.score);
    expect(lim.groups.shuttles.members.every((m) => m.waiting > 0)).toBe(true);
  });
});

describe('checks', () => {
  it('the core refuses a climbing shuttle with a shuttle lift, and bad fields, naming the field', () => {
    const make = (shuttle: object) => () => aisleOf({ levels: 6, shuttle: shuttle as never });
    expect(make({ levels: 2, change: 'climb', changeLift: {} })).toThrow(/"a": shuttle\.changeLift is a lift for shuttles that change level by lift; a climbing shuttle \(change "climb"\) uses none/);
    expect(make({ changeLift: {} })).toThrow(/shuttle\.changeLift only applies with levels or bands/);
    expect(make({ levels: 2, changeLift: { speed: 0 } })).toThrow(/shuttle\.changeLift\.speed must be above 0 and at most 20 m\/s/);
    expect(make({ levels: 2, changeLift: { side: 1 } })).toThrow(/shuttle\.changeLift\.side is not a changeLift field/);
    // one level per shuttle: nobody changes level, and the aisle is today's
    expect(aisleOf({ levels: 6, shuttle: { levels: 1, changeLift: {} } }).aisle.limits().shuttleLift).toBeUndefined();
  });

  it('a script without the module refuses the field as unknown', () => {
    const keys = BAND_KEYS as unknown as string[], i = keys.indexOf('changeLift'), check = frontLaneCheck.bands;
    expect(i).toBeGreaterThan(0);
    keys.splice(i, 1);
    delete frontLaneCheck.bands;
    try {
      expect(validateScenario(scen({ levels: 2, changeLift: {} })).map((x) => x.path)).toEqual(['nodes[0].shuttle.changeLift']);
    } finally {
      keys.splice(i, 0, 'changeLift');
      frontLaneCheck.bands = check;
    }
  });
});

// The cookbook's aisle and pick station (docs/cookbook/storage-aisle-bands.json) with 6 levels and the given shuttle.
const scen = (shuttle: object = { levels: 2, changeTime: 4, changeLift: { speed: 2, accel: 2 } }) => {
  const s = JSON.parse(readFileSync(new URL('../docs/cookbook/storage-aisle-bands.json', import.meta.url), 'utf8'));
  s.seed = 2;
  s.nodes[0] = { ...s.nodes[0], levels: 6, shuttle };
  return s;
};

describe('a shuttle lift in a scenario', () => {
  it('validates the fields with paths', () => {
    const issues = (shuttle: object) => validateScenario(scen(shuttle)).map((i) => `${i.path}: ${i.message}`);
    expect(validateScenario(scen())).toEqual([]);
    expect(issues({ levels: 2, change: 'climb', changeLift: {} })).toEqual(['nodes[0].shuttle.changeLift: is a lift for shuttles that change level by lift; a climbing shuttle (change "climb") uses none: leave one of them out']);
    expect(issues({ levels: 2, changeLift: { position: 'side' } })).toEqual(['nodes[0].shuttle.changeLift.position: must be "front-end" (by the aisle\'s lifts) or "far-end" (beyond the rack\'s far end)']);
    expect(issues({ levels: 2, changeLift: { transferTime: -1 } })).toEqual(['nodes[0].shuttle.changeLift.transferTime: must be seconds to get on or off the shuttle lift, 0 to 3600']);
    expect(issues({ levels: 2, changeLift: { accel: 'fast' } })).toEqual(['nodes[0].shuttle.changeLift.accel: must be above 0 and at most 50 m/s²']);
    expect(issues({ levels: 2, changeLift: 3 })).toEqual(['nodes[0].shuttle.changeLift: must be { speed?, accel?, transferTime?, position? }']);
    expect(issues({ changeLift: {} })).toEqual(['nodes[0].shuttle.changeLift: only applies with levels or bands (shuttles that change level)']);
    // the load lift has none
    const lift = scen();
    lift.nodes[0].lift = { changeLift: {} };
    expect(validateScenario(lift).map((i) => i.path)).toEqual(['nodes[0].lift.changeLift']);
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
    expect(lim(a).shuttleLift!.members[0]!.busy).toBeGreaterThan(0);
    const tl = new Timeline((sim) => void buildScenario(sim, spec), { seed: 2 });
    tl.seek(400);
    const back = tl.seek(200).metrics.snapshot();
    const straight = new Simulation({ seed: 2 });
    buildScenario(straight, spec);
    straight.advanceTo(200);
    expect(back).toEqual(straight.metrics.snapshot());
  });

  it('serves the field in the aisle type schema, not in the compact one', () => {
    const all = describeScenarioSchema(scenarioJsonSchema) as never;
    const shuttle = (nodeTypeSchema(all, 'aisle') as { properties: { shuttle: { properties: Record<string, { description?: string; properties?: Record<string, unknown> }> } } }).properties.shuttle;
    expect(shuttle.properties.changeLift!.description).toMatch(/shuttles changing level only/);
    expect(Object.keys(shuttle.properties.changeLift!.properties!)).toEqual(['speed', 'accel', 'transferTime', 'position']);
    expect(JSON.stringify(scenarioJsonSchema)).not.toContain('changeLift');
  });
});
