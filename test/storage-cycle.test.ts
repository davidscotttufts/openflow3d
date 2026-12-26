// Storage aisle cycle times against hand-computed figures (docs/design/aisle-multilevel.md §6), and what limits an
// aisle (`aisle.limits()`). Every rate here says whether it is per level or per shuttle; with one shuttle per level
// (the only kind of aisle so far) the two are the same.
import { describe, expect, it } from 'vitest';
import { type Load, Simulation, Sink, StorageAisle, type StorageAisleOptions, vec3 } from '../src/core/index.js';
import { advanceYielding, runYielding } from './helpers/yielding.js';

/** The hand formula: rest-to-rest trapezoid, t(d) = d/v + v/a when d ≥ v²/a, else the triangle 2√(d/a). */
const trap = (d: number, v: number, a: number): number => {
  d = Math.abs(d);
  return d === 0 ? 0 : d >= (v * v) / a ? d / v + v / a : 2 * Math.sqrt(d / a);
};

const DT = 0.02; // the default time step: engine and hand figures agree to within one

function aisleOf(opts: Partial<StorageAisleOptions> = {}, dt = DT) {
  const sim = new Simulation({ seed: 3, dt });
  const sink = new Sink(sim, { id: 'sink' });
  const aisle = new StorageAisle(sim, { id: 'a', position: vec3(), output: sink, ...opts });
  return { sim, aisle };
}

/** Advance until `done()` or `limit` seconds, whichever first. */
async function until(sim: Simulation, done: () => boolean, limit: number): Promise<void> {
  while (!done() && sim.time < limit) await advanceYielding(sim, sim.time + 1);
}

/** Bring a load into the infeed at once. */
function feed(sim: Simulation, aisle: StorageAisle): Load {
  const load = sim.createLoad();
  expect(aisle.canAccept(load)).toBe(true);
  aisle.accept(load);
  return load;
}

/** Keep the infeed full: offer a load every `every` seconds. */
function saturate(sim: Simulation, aisle: StorageAisle, every = 0.5): void {
  const tick = (): void => {
    const load = { length: 0.6 };
    if (aisle.canAccept(load)) aisle.accept(sim.createLoad());
    sim.schedule(every, tick);
  };
  tick();
}

describe('shuttle cycles by hand (defaults: 2 m/s, 2 m/s², 3 s)', () => {
  // The default handover is 2.2 m into the aisle; with bayPitch 0.5 bay b is (frontLength + 0.25 + 0.5 b − 2.2) m from it.
  const at = (bay0: number) => ({ levels: 1, bays: 30, bayPitch: 0.5, frontLength: 2.2 - 0.25 + bay0 });

  it('S1: a single retrieval 10 m from the handover is 2 × 6 s travel + 2 × 3 s = 18 s', async () => {
    const { sim, aisle } = aisleOf(at(10));
    expect(aisle.bayX(0) - aisle.handoverX).toBeCloseTo(10, 9);
    const load = sim.createLoad();
    aisle.place(load, aisle.slotIndex({ level: 0, side: -1, bay: 0, deep: 0 }));
    aisle.retrieve(load);
    await until(sim, () => aisle.locate(load)?.at === 'outBuffer' || !aisle.locate(load), 60);
    expect(trap(10, 2, 2)).toBe(6);
    expect(Math.abs(aisle.shuttleBusyTime(0) - 18)).toBeLessThan(DT);
  });

  it('S3: a 1 m move never reaches full speed: 2√(1/2) = 1.414 s each way', async () => {
    const { sim, aisle } = aisleOf(at(1));
    const load = sim.createLoad();
    aisle.place(load, aisle.slotIndex({ level: 0, side: 1, bay: 0, deep: 0 }));
    aisle.retrieve(load);
    await until(sim, () => aisle.shuttleBusyTime(0) > 0 && aisle.locate(load)?.at !== 'slot' && aisle.locate(load)?.at !== 'shuttle', 60);
    expect(trap(1, 2, 2)).toBeCloseTo(Math.SQRT2, 12);
    expect(Math.abs(aisle.shuttleBusyTime(0) - (2 * Math.SQRT2 + 6))).toBeLessThan(DT);
  });

  /** Engine time of one double cycle: store into the slot at bay `sx`, then retrieve the load at bay `rx`. */
  async function doubleCycle(opts: Partial<StorageAisleOptions>, sx: number, rx: number): Promise<number> {
    let retrieveMe: Load | undefined;
    const { sim, aisle } = aisleOf({ ...opts, levels: 1, onStored: () => retrieveMe && aisle.retrieve(retrieveMe) });
    // Fill every slot the built-in rule would choose before bay sx, side −1 (it scans bay by bay, side −1 first).
    for (let b = 0; b < sx; b++) for (const side of [-1, 1] as const) aisle.place(sim.createLoad(), aisle.slotIndex({ level: 0, side, bay: b, deep: 0 }));
    const target = aisle.slotIndex({ level: 0, side: 1, bay: rx, deep: 0 });
    retrieveMe = (aisle.slots[target] as Load | null) ?? sim.createLoad();
    if (!aisle.slots[target]) aisle.place(retrieveMe, target);
    feed(sim, aisle);
    await until(sim, () => aisle.locate(retrieveMe!)?.at === 'outBuffer' || aisle.locate(retrieveMe!)?.at === 'lift' || !aisle.locate(retrieveMe!), 300);
    return aisle.shuttleBusyTime(0);
  }

  it('S2: a dual cycle, store at 6 m then retrieve at 10 m: 4 × 3 s + t(6) + t(4) + t(10) = 12 + 4 + 3 + 6 = 25 s', async () => {
    // bay 0 at 6 m, bay 8 at 10 m
    const t = await doubleCycle(at(6), 0, 8);
    expect(trap(6, 2, 2) + trap(4, 2, 2) + trap(10, 2, 2) + 12).toBe(25);
    expect(Math.abs(t - 25)).toBeLessThan(DT);
  });

  it('S4: the mean single cycle over every slot of the default aisle (20 bays, 15 m) is 16.29 s: 221 retrievals an hour per shuttle', async () => {
    const { sim, aisle } = aisleOf({ levels: 1 });
    const loads = aisle.fill(aisle.slotCount);
    // every slot is filled, so the loads cover each slot once
    const hand = Array.from({ length: aisle.slotCount }, (_, i) => 2 * trap(aisle.slotLocal(i)[0] - aisle.handoverX, 2, 2) + 6);
    const mean = hand.reduce((s, x) => s + x, 0) / hand.length;
    expect(mean).toBeCloseTo(16.29, 2);
    for (const l of loads) aisle.retrieve(l);
    await until(sim, () => aisle.stored === 0 && aisle.shuttleUtilisation(0) < 1 && aisle.locate(loads.at(-1)!)?.at !== 'shuttle', 2000);
    await until(sim, () => sim.metrics.count('sink.consumed') === loads.length, 2000);
    // Every retrieval starts and ends at the handover, so busy time is the sum of single cycles.
    expect(Math.abs(aisle.shuttleBusyTime(0) / loads.length - mean)).toBeLessThan(DT);
    // per shuttle (one level, one shuttle): 3600 / 16.29 = 221 an hour while it is busy
    expect(3600 / (aisle.shuttleBusyTime(0) / loads.length)).toBeCloseTo(221, -0.5);
  }, 60_000);

  it('S6, the worked example: 4 m/s, 2 m/s², 3 s, 30 m: double cycle 27.7 to 28 s, about 128 to 130 retrievals and as many storages an hour per shuttle', async () => {
    const shuttle = { speed: 4, accel: 2, handlingTime: 3 };
    const opts = { bays: 40, bayPitch: 0.75, frontLength: 2.7, shuttle }; // the shortest front: the rack starts 0.5 m past the handover
    // Closed form [EK16]: 4L/(3v) + 3v/a + 4 transfers.
    expect((4 * 30) / (3 * 4) + (3 * 4) / 2 + 4 * 3).toBe(28);
    // The engine against the hand formula, pair by pair (cruising and triangular moves).
    const { aisle } = aisleOf({ ...opts, levels: 1 });
    const x = (bay: number) => aisle.bayX(bay) - aisle.handoverX;
    for (const [sx, rx] of [[0, 39], [5, 6], [20, 3], [39, 0]] as const) {
      const hand = 12 + trap(x(sx), 4, 2) + trap(x(sx) - x(rx), 4, 2) + trap(x(rx), 4, 2);
      expect(Math.abs((await doubleCycle(opts, sx, rx)) - hand)).toBeLessThan(DT);
    }
    // Exact mean over every pair of slots, from the engine's own geometry (the rack runs from 0.5 m to 30.5 m).
    let sum = 0;
    const n = aisle.slotCount;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const a = aisle.slotLocal(i)[0] - aisle.handoverX, b = aisle.slotLocal(j)[0] - aisle.handoverX;
      sum += 12 + trap(a, 4, 2) + trap(a - b, 4, 2) + trap(b, 4, 2);
    }
    const mean = sum / (n * n);
    expect(mean).toBeGreaterThanOrEqual(27.7);
    expect(mean).toBeLessThanOrEqual(28);
    // per shuttle: one storage and one retrieval per double cycle
    expect(3600 / mean).toBeGreaterThanOrEqual(128);
    expect(3600 / mean).toBeLessThanOrEqual(130);
  }, 60_000);
});

describe('lift cycles by hand (defaults: 3 m/s, 2 m/s², 1.5 s)', () => {
  const toLevel = (k: number) => ({ store: ({ options }: { options: { level: number }[] }) => options.findIndex((o) => o.level === k) });

  it('L1: storing to level 4 (2.6 m, 1.8 m above the transfer height): 2 × 1.5 s + 2 × 1.897 s = 6.79 s a cycle', async () => {
    const { sim, aisle } = aisleOf({ levels: 6, policy: toLevel(4) });
    expect(aisle.levelY(4) - aisle.transferHeight).toBeCloseTo(1.8, 12);
    const up = trap(1.8, 3, 2);
    expect(up).toBeCloseTo(1.897, 3);
    feed(sim, aisle);
    feed(sim, aisle);
    await until(sim, () => aisle.stored === 2, 120);
    // The first trip starts at the transfer height (no way down); the second comes back down first: a full cycle.
    expect(Math.abs(aisle.liftBusyTime(0) - (3 + up + (3 + 2 * up)))).toBeLessThan(DT);
    expect(3 + 2 * up).toBeCloseTo(6.79, 2);
  });

  it('L2: a 12 m trip is 12/3 + 3/2 = 5.5 s', async () => {
    const { sim, aisle } = aisleOf({ levels: 25, transferHeight: 0.6, policy: toLevel(24) });
    expect(aisle.levelY(24) - aisle.transferHeight).toBeCloseTo(12, 9);
    feed(sim, aisle);
    await until(sim, () => aisle.stored === 1, 120);
    expect(trap(12, 3, 2)).toBe(5.5);
    expect(Math.abs(aisle.liftBusyTime(0) - (1.5 + 5.5 + 1.5))).toBeLessThan(DT);
  });

  it('L3: the mean single cycle over 8 levels is 6.32 s, 570 an hour per lift', async () => {
    const { sim, aisle } = aisleOf({ levels: 8, bays: 4 });
    const loads = Array.from({ length: 8 }, (_, k) => {
      const l = sim.createLoad();
      aisle.place(l, aisle.slotIndex({ level: k, side: -1, bay: 0, deep: 0 }));
      return l;
    });
    const hand = loads.map((_, k) => 2 * trap(aisle.levelY(k) - aisle.transferHeight, 3, 2) + 3);
    const mean = hand.reduce((s, x) => s + x, 0) / 8;
    expect(mean).toBeCloseTo(6.32, 2);
    expect(3600 / mean).toBeCloseTo(570, -0.5);
    for (const l of loads) aisle.retrieve(l);
    await until(sim, () => sim.metrics.count('sink.consumed') === 8, 300);
    // Each outbound trip starts and ends at the transfer height: busy time is the sum of single cycles.
    expect(Math.abs(aisle.liftBusyTime(0) / 8 - mean)).toBeLessThan(DT);
  });
});

describe('aisle.limits()', () => {
  const sumOf = (m: { busy: number; blocked: number; starved: number; waiting: number; down: number }) => m.busy + m.blocked + m.starved + m.waiting + m.down;

  it('reports lifts when the lift is slow', async () => {
    const { sim, aisle } = aisleOf({ levels: 4, bays: 20, lift: { speed: 0.3, accel: 0.3, handlingTime: 6 } });
    saturate(sim, aisle);
    await runYielding(sim, 1200);
    const l = aisle.limits();
    expect(l.limitedBy).toEqual(['lifts']);
    expect(l.groups.lifts.score).toBeGreaterThan(0.95);
    expect(l.groups.shuttles.score).toBeLessThan(0.5);
    expect(l.text).toMatch(/^lifts, \d+%/);
    // the split adds up to the run time, for every member
    for (const g of Object.values(l.groups)) for (const m of g.members) expect(sumOf(m)).toBeCloseTo(l.elapsed, 6);
    expect(l.elapsed).toBeCloseTo(1200, 6);
  }, 60_000);

  it('reports shuttles when the shuttles are slow, and the lift then waits for in-buffer room', async () => {
    const { sim, aisle } = aisleOf({ levels: 2, bays: 40, shuttle: { speed: 0.5, accel: 0.5, handlingTime: 10 } });
    saturate(sim, aisle);
    await runYielding(sim, 1200);
    const l = aisle.limits();
    expect(l.limitedBy).toEqual(['shuttles']);
    expect(l.groups.shuttles.score).toBeGreaterThan(0.95);
    expect(l.groups.lifts.members[0]!.waiting).toBeGreaterThan(l.groups.lifts.members[0]!.busy);
    expect(l.groups.front.members[0]!.waiting / l.elapsed).toBeGreaterThan(0.9); // infeed full, waiting for the lift
    for (const g of Object.values(l.groups)) for (const m of g.members) expect(sumOf(m)).toBeCloseTo(l.elapsed, 6);
  }, 60_000);

  it('reports both when lift and shuttle are within the margin, and one with margin 0', async () => {
    // one level at the transfer height: each cycle is its two transfers, 2 × 5 s for the lift and 2 × 5 s for the shuttle
    const { sim, aisle } = aisleOf({ levels: 1, bays: 60, firstLevel: 0.8, shuttle: { speed: 100, accel: 1000, handlingTime: 5 }, lift: { handlingTime: 5 } });
    saturate(sim, aisle);
    await runYielding(sim, 1200);
    const l = aisle.limits();
    expect(Math.abs(l.groups.lifts.score - l.groups.shuttles.score)).toBeLessThan(0.05);
    expect([...l.limitedBy].sort()).toEqual(['lifts', 'shuttles']);
    expect(l.text).toMatch(/^(lifts and shuttles|shuttles and lifts), \d+% vs \d+%$/);
    const strict = aisle.limits({ margin: 0 });
    expect(strict.limitedBy).toHaveLength(1);
    expect(strict.limitedBy[0]).toBe(l.limitedBy[0]);
    expect(() => aisle.limits({ margin: -1 })).toThrow(/margin/);
  }, 60_000);

  it('reports work when the aisle is mostly starved, and counts a failed shuttle as down', async () => {
    const { sim, aisle } = aisleOf({ levels: 2 });
    aisle.setShuttleDown(1, true);
    const tick = (): void => {
      if (aisle.canAccept({ length: 0.6 })) aisle.accept(sim.createLoad());
      sim.schedule(120, tick);
    };
    tick();
    await runYielding(sim, 1200);
    const l = aisle.limits();
    expect(l.limitedBy).toEqual(['work']);
    expect(l.text).toMatch(/^work: /);
    expect(l.groups.shuttles.members[1]!.down).toBeCloseTo(1200, 6);
    expect(l.groups.shuttles.members[0]!.starved / l.elapsed).toBeGreaterThan(0.8);
  }, 60_000);

  it('states rates per level and per shuttle; with one shuttle per level they are the same', async () => {
    const { sim, aisle } = aisleOf({ levels: 3, bays: 20 });
    const loads = aisle.fill(30);
    saturate(sim, aisle, 5);
    for (const l of loads.slice(0, 15)) aisle.retrieve(l);
    await runYielding(sim, 900);
    const l = aisle.limits();
    expect(l.perShuttle.shuttles).toBe(3);
    expect(l.perShuttle.storagesPerHour).toEqual(l.perLevel.storagesPerHour);
    expect(l.perShuttle.retrievalsPerHour).toEqual(l.perLevel.retrievalsPerHour);
    // the whole aisle's rate is the per-level mean times the levels
    expect(l.storagesPerHour).toBeCloseTo(3 * l.perLevel.storagesPerHour.mean, 9);
    expect(l.retrievalsPerHour).toBeCloseTo(3 * l.perLevel.retrievalsPerHour.mean, 9);
    expect(l.retrievalsPerHour).toBeCloseTo((15 * 3600) / 900, 9);
    expect(l.storagesPerHour).toBeCloseTo((sim.metrics.count('a.stored') * 3600) / 900, 9);
    expect(l.perLevel.storagesPerHour.min).toBeLessThanOrEqual(l.perLevel.storagesPerHour.mean);
    expect(l.perLevel.storagesPerHour.max).toBeGreaterThanOrEqual(l.perLevel.storagesPerHour.mean);
  }, 60_000);

  it('is read-only: asking every 10 s changes nothing in the run, and the same run gives the same limits', async () => {
    const go = async (ask: boolean) => {
      const { sim, aisle } = aisleOf({ levels: 4, bays: 10, depth: 2, lifts: 2 });
      const loads = aisle.fill(40);
      saturate(sim, aisle, 3);
      let k = 0;
      const pull = (): void => {
        aisle.retrieveWhere(() => true);
        if (ask) aisle.limits();
        if (++k < 200) sim.schedule(10, pull);
      };
      pull();
      await runYielding(sim, 1500);
      return { counters: JSON.stringify(sim.metrics.snapshot()), rng: sim.rng.next(), limits: JSON.stringify(aisle.limits()), loads: loads.length };
    };
    const a = await go(false), b = await go(true), c = await go(true);
    expect(b.counters).toBe(a.counters);
    expect(b.rng).toBe(a.rng);
    expect(b.limits).toBe(a.limits);
    expect(c).toEqual(b);
  }, 60_000);
});
