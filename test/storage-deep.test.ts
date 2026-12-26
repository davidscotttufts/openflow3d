// Racks more than one load deep (docs/equipment.md, "Racks more than one load deep"): the loads in front of a deep
// one are moved aside one by one before it comes out, where `rehandleTo` says, each costing its travel, two transfers
// and deepTime per position deeper at both ends. Times here are worked out by hand from the trapezoid.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { type Load, Simulation, Sink, StorageAisle, type StorageAisleOptions, Timeline, vec3 } from '../src/core/index.js';
import { aisleExtensions } from '../src/core/equipment/storage.js';
import { frontLaneCheck } from '../src/scenario/validate.js';
import { buildScenario, validateScenario } from '../src/scenario/index.js';
import { describeScenarioSchema, nodeTypeSchema } from '../src/scenario/schema-help.js';
import { scenarioJsonSchema } from '../src/scenario/schema.js';
import { distFresh } from './helpers/dist.js';
import { advanceYielding, runScenarioYielding } from './helpers/yielding.js';

const DT = 0.02;
/** The hand formula: rest-to-rest trapezoid, t(d) = d/v + v/a when d ≥ v²/a, else 2√(d/a). */
const trap = (d: number, v: number, a: number): number => (d === 0 ? 0 : d >= (v * v) / a ? d / v + v / a : 2 * Math.sqrt(d / a));
const deep = (d: number) => d as 2;

function aisleOf(opts: Partial<StorageAisleOptions>, seed = 3) {
  const sim = new Simulation({ seed, dt: DT });
  const sink = new Sink(sim, { id: 'sink' });
  const aisle = new StorageAisle(sim, { id: 'a', position: vec3(), output: sink, ...opts });
  return { sim, aisle };
}

async function until(sim: Simulation, done: () => boolean, limit: number): Promise<void> {
  while (!done() && sim.time < limit) await advanceYielding(sim, sim.time + 0.5);
}

describe('a triple-deep retrieval with two loads in front, by hand', () => {
  // One level, three deep, 30 bays of 0.5 m; bay 0 is 10 m from the handover (as S1 in storage-cycle.test.ts), so bay 20
  // is 20 m from it. Defaults: 2 m/s, 2 m/s², 3 s; deepTime 2 s per position deeper.
  const opts: Partial<StorageAisleOptions> = { levels: 1, depth: deep(3), bays: 30, bayPitch: 0.5, frontLength: 2.2 - 0.25 + 10, shuttle: { deepTime: 2 } };
  const setUp = (rehandleTo: 'first' | 'nearest') => {
    const x = aisleOf({ ...opts, rehandleTo });
    const { sim, aisle } = x;
    const at = (bay: number, side: -1 | 1, d: number) => aisle.slotIndex({ level: 0, side, bay, deep: d });
    const [b0, b1, target] = [0, 1, 2].map((d) => {
      const l = sim.createLoad();
      aisle.place(l, at(20, -1, d));
      return l;
    }) as [Load, Load, Load];
    const acts: string[] = [];
    sim.on('activity', (a) => a.actor === 'a/shuttle/0' && acts.push(`${a.work} ${a.load}`));
    return { ...x, at, b0, b1, target, acts };
  };

  it('rehandleTo "nearest": both go across the aisle, into the same bay (no travel between)', async () => {
    const { sim, aisle, at, b0, b1, target, acts } = setUp('nearest');
    expect(aisle.bayX(20) - aisle.handoverX).toBeCloseTo(20, 9);
    aisle.retrieve(target);
    await until(sim, () => aisle.locate(target)?.at === 'outBuffer', 200);
    // to bay 20: 20 m, 11 s. The front load (position 0): take 3 s, across 0 m, set down at position 2: 3 + 2 × 2 s.
    // The second (position 1): take 3 + 2 s, set down at position 1: 3 + 2 s. The load itself (position 2): 3 + 2 × 2 s,
    // 20 m back (11 s), set down 3 s.
    expect(trap(20, 2, 2)).toBe(11);
    const moving = 3 + 7 + 5 + 5;
    const hand = 11 + moving + 7 + 11 + 3;
    expect(hand).toBe(52);
    expect(Math.abs(aisle.shuttleBusyTime(0) - hand)).toBeLessThan(3 * DT);
    expect(Math.abs(sim.time - hand)).toBeLessThan(0.5 + 3 * DT);
    // the deepest place across the aisle first, then the one in front of it
    expect(aisle.locate(b0)).toEqual({ at: 'slot', slot: at(20, 1, 2) });
    expect(aisle.locate(b1)).toEqual({ at: 'slot', slot: at(20, 1, 1) });
    expect(sim.metrics.count('a.relocations')).toBe(2);
    expect(sim.metrics.count('a.rehandleTime')).toBeCloseTo(moving, 6);
    const per = sim.metrics.stat('a.rehandlesPerRetrieval');
    expect([per.count, per.mean]).toEqual([1, 2]);
    // each move is a task of its own (Gantt, and a shuttle perLoad in energy)
    expect(acts).toEqual([`relocate ${b0.id}`, `relocate ${b1.id}`, `retrieve ${target.id}`]);
  });

  it('rehandleTo "first": both go to the first lane from the front, 10 m away, so four 10 m trips more', async () => {
    const { sim, aisle, at, b0, b1, target } = setUp('first');
    aisle.retrieve(target);
    await until(sim, () => aisle.locate(target)?.at === 'outBuffer', 200);
    const t10 = trap(10, 2, 2);
    expect(t10).toBe(6);
    const moving = 3 + t10 + 7 + t10 + (5 + t10 + 5 + t10);
    const hand = 11 + moving + 7 + 11 + 3;
    expect(hand).toBe(76);
    expect(Math.abs(aisle.shuttleBusyTime(0) - hand)).toBeLessThan(3 * DT);
    expect(aisle.locate(b0)).toEqual({ at: 'slot', slot: at(0, -1, 2) });
    expect(aisle.locate(b1)).toEqual({ at: 'slot', slot: at(0, -1, 1) });
    expect(sim.metrics.count('a.rehandleTime')).toBeCloseTo(moving, 6);
  });

  it('deepTime 0 is today\'s timing: two transfers per move, whatever the position', async () => {
    const { sim, aisle } = aisleOf({ ...opts, shuttle: { deepTime: 0 }, rehandleTo: 'nearest' });
    const ls = [0, 1, 2].map((d) => {
      const l = sim.createLoad();
      aisle.place(l, aisle.slotIndex({ level: 0, side: -1, bay: 20, deep: d }));
      return l;
    });
    aisle.retrieve(ls[2]!);
    await until(sim, () => aisle.locate(ls[2]!)?.at === 'outBuffer', 200);
    expect(Math.abs(aisle.shuttleBusyTime(0) - (11 + 4 * 3 + 3 + 11 + 3))).toBeLessThan(3 * DT);
  });

  it('a load in front that was asked for too comes out first, then the deep one with nothing left in front', async () => {
    const { sim, aisle, b0, b1, target } = setUp('nearest');
    // both asked for while the shuttle is down, the deep one first
    aisle.setShuttleDown(0, true);
    aisle.retrieve(target);
    aisle.retrieve(b1);
    aisle.setShuttleDown(0, false);
    await until(sim, () => !aisle.locate(target) && !aisle.locate(b1), 400);
    // b0 moved aside once; b1 retrieved (nothing left in front), then the target
    expect(sim.metrics.count('a.relocations')).toBe(1);
    expect(aisle.locate(b0)?.at).toBe('slot');
    expect(b1.history.findIndex((h) => h.event === 'retrieved')).toBeGreaterThan(-1);
  });
});

describe('where the loads moved aside go', () => {
  it('"nearest" takes the free place nearest along the aisle, ties to the lower slot', async () => {
    // depth 2, one level, 10 bays: the lane across the aisle is full; bays 4 and 6 (both 0.75 m away) have room
    const { sim, aisle } = aisleOf({ levels: 1, depth: 2, bays: 10, rehandleTo: 'nearest' });
    const at = (bay: number, side: -1 | 1, d: number) => aisle.slotIndex({ level: 0, side, bay, deep: d });
    const put = (s: number) => {
      const l = sim.createLoad();
      aisle.place(l, s);
      return l;
    };
    for (let bay = 0; bay < 10; bay++) for (const side of [-1, 1] as const) if (bay !== 4 && bay !== 6) for (const d of [0, 1]) if (!(bay === 5 && side === -1)) put(at(bay, side, d));
    const front = put(at(5, -1, 0)), back = put(at(5, -1, 1));
    aisle.retrieve(back);
    await until(sim, () => !aisle.locate(back) || aisle.locate(back)!.at !== 'slot', 200);
    // bays 4 and 6 are as near; bay 4's slots have the lower indices, and of its two lanes side −1 comes first
    expect(aisle.locate(front)).toEqual({ at: 'slot', slot: at(4, -1, 1) });
  });

  it('"first" (the default) scans from the front of the aisle, as double-deep racks always have', async () => {
    const { sim, aisle } = aisleOf({ levels: 1, depth: deep(4), bays: 10 });
    const at = (bay: number, d: number) => aisle.slotIndex({ level: 0, side: -1, bay, deep: d });
    // bay 0 side −1 has one load at the back (room for three in front); the dig is in bay 9
    const back0 = sim.createLoad();
    aisle.place(back0, at(0, 3));
    const ls = [0, 1, 2, 3].map((d) => {
      const l = sim.createLoad();
      aisle.place(l, at(9, d));
      return l;
    });
    aisle.retrieve(ls[3]!);
    await until(sim, () => aisle.locate(ls[3]!)?.at !== 'slot', 300);
    // the three in front go to bay 0 side −1, deepest reachable first
    expect(ls.slice(0, 3).map((l) => aisle.locate(l))).toEqual([2, 1, 0].map((d) => ({ at: 'slot', slot: at(0, d) })));
    expect(aisle.locate(back0)).toEqual({ at: 'slot', slot: at(0, 3) });
  });
});

describe('placement', () => {
  /** Store `loads` one by one through the infeed, then ask for every load matching `want`, one at a time. */
  async function storeThenRetrieve(placement: StorageAisleOptions['placement'], classes: string[], want: string) {
    const { sim, aisle } = aisleOf({ levels: 1, depth: 2, bays: 15, placement, lift: { speed: 20, accel: 20, handlingTime: 0.2 } });
    const queue = classes.map((c) => sim.createLoad({ data: { class: c } }));
    const all = queue.slice();
    while (queue.length || aisle.stored < all.length) {
      if (queue.length && aisle.canAccept(queue[0]!)) aisle.accept(queue.shift()!);
      await advanceYielding(sim, sim.time + 1);
      if (sim.time > 4000) throw new Error('not stored');
    }
    let asked = 0;
    for (;;) {
      if (!aisle.pendingRetrievals().length) {
        if (!aisle.retrieveWhere((l) => l.data.class === want)) break;
        asked++;
      }
      await advanceYielding(sim, sim.time + 1);
      if (sim.time > 20000) throw new Error('not retrieved');
    }
    return { asked, relocations: sim.metrics.count('a.relocations'), aisle, all };
  }

  it('"by-class" puts A loads in front positions near the lift and C loads at the back, and so moves fewer aside than "front-first"', async () => {
    const classes = Array.from({ length: 40 }, (_, i) => (i % 2 ? 'C' : 'A'));
    const ff = await storeThenRetrieve('front-first', classes, 'A');
    const bc = await storeThenRetrieve('by-class', classes, 'A');
    expect(ff.asked).toBe(20);
    expect(bc.asked).toBe(20);
    // front-first fills each lane back then front in arrival order: every A behind a C
    expect(ff.relocations).toBeGreaterThanOrEqual(10);
    expect(bc.relocations).toBeLessThan(ff.relocations / 2);
  });

  it('"by-class": C loads go to the far end, A loads to the near end', async () => {
    const { sim, aisle } = aisleOf({ levels: 1, depth: 2, bays: 10, placement: 'by-class', lift: { speed: 20, accel: 20, handlingTime: 0.2 } });
    const a = sim.createLoad({ data: { class: 'A' } }), c = sim.createLoad({ data: { class: 'C' } });
    aisle.accept(c);
    aisle.accept(a);
    await until(sim, () => aisle.stored === 2, 300);
    const s = (l: Load) => aisle.slotAddress((aisle.locate(l) as { slot: number }).slot);
    expect(s(c)).toMatchObject({ bay: 9, deep: 1 });
    expect(s(a)).toMatchObject({ bay: 0 });
  });

  it('"same-sku" keeps a SKU to its own lane', async () => {
    const { sim, aisle } = aisleOf({ levels: 1, depth: deep(3), bays: 6, placement: 'same-sku', lift: { speed: 20, accel: 20, handlingTime: 0.2 } });
    const skus = ['x', 'y', 'x', 'y', 'x', 'y'];
    const ls = skus.map((sku) => sim.createLoad({ data: { sku } }));
    // one at a time: a lane with a load still on its way in takes nothing in front of it
    for (const l of ls) {
      aisle.accept(l);
      await until(sim, () => aisle.locate(l)?.at === 'slot', 600);
    }
    const lane = (l: Load) => {
      const a = aisle.slotAddress((aisle.locate(l) as { slot: number }).slot);
      return `${a.bay}${a.side}`;
    };
    // three of a SKU fill one three-deep lane
    expect(new Set(ls.filter((l) => l.data.sku === 'x').map(lane)).size).toBe(1);
    expect(new Set(ls.filter((l) => l.data.sku === 'y').map(lane)).size).toBe(1);
    expect(lane(ls[0]!)).not.toBe(lane(ls[1]!));
  });
});

describe('no deadlock on a full aisle', () => {
  // Each level filled to what it may hold (all but depth − 1 places, at random positions, gaps included), then random
  // loads asked for, deep ones too, while new loads keep coming in: every request is served.
  for (const [seed, depth] of [[1, 3], [2, 4], [3, 8], [4, 3], [5, 5], [6, 8]] as const)
    it(`depth ${depth}, seed ${seed}`, async () => {
      const { sim, aisle } = aisleOf({ levels: 2, bays: 3, depth: deep(depth), rehandleTo: seed % 2 ? 'nearest' : 'first', shuttle: { deepTime: 0.5 } }, seed);
      const per = 2 * 3 * depth;
      for (let level = 0; level < 2; level++) {
        const free = Array.from({ length: per }, (_, i) => level * per + i);
        for (let i = free.length - 1; i > 0; i--) {
          const j = Math.floor(sim.rng.next() * (i + 1));
          [free[i], free[j]] = [free[j]!, free[i]!];
        }
        for (const s of free.slice(0, per - (depth - 1))) aisle.place(sim.createLoad(), s);
      }
      expect(aisle.freePlaces).toBe(2 * (depth - 1));
      const asked: Load[] = [];
      const tick = () => {
        if (sim.time < 1500) {
          if (aisle.pendingRetrievals().length < 3) {
            const av = aisle.available();
            const l = av[Math.floor(sim.rng.next() * av.length)];
            if (l && aisle.retrieve(l)) asked.push(l);
          }
          if (aisle.canAccept({ length: 0.6 })) aisle.accept(sim.createLoad());
        }
        sim.schedule(2, tick);
      };
      tick();
      await advanceYielding(sim, 1500);
      await until(sim, () => asked.every((l) => !aisle.locate(l) || aisle.locate(l)!.at !== 'slot') && !aisle.pendingRetrievals().length, 3000);
      expect(aisle.pendingRetrievals()).toEqual([]);
      expect(asked.length).toBeGreaterThan(20);
      expect(asked.filter((l) => aisle.locate(l)?.at === 'slot')).toEqual([]);
      // it stayed full: loads went in as places came free, never into a level's last depth − 1
      expect(sim.metrics.count('a.stored')).toBeGreaterThan(10);
      expect(aisle.freePlaces).toBeGreaterThanOrEqual(2 * (depth - 1));
    });
});

describe('deep racks and today\'s aisle', () => {
  it('depth 1 and 2 with no new field never reach the module', () => {
    const f = aisleExtensions.deep!;
    let calls = 0;
    aisleExtensions.deep = (a, o) => (calls++, f(a, o));
    try {
      aisleOf({ depth: 2 });
      aisleOf({ depth: 1, shuttle: { speed: 3 } });
      aisleOf({ depth: 2, shuttle: { levels: 2 } });
      expect(calls).toBe(0);
      aisleOf({ depth: 2, rehandleTo: 'first' });
      aisleOf({ depth: 1, shuttle: { deepTime: 0 } });
      expect(calls).toBe(2);
    } finally {
      aisleExtensions.deep = f;
    }
  });

  it('double-deep with the defaults spelled out runs as today, only adding the rehandle results', async () => {
    const spec = (extra: object) => {
      const s = JSON.parse(readFileSync(new URL('../docs/cookbook/storage-aisle.json', import.meta.url), 'utf8'));
      s.nodes[0] = { ...s.nodes[0], depth: 2, fill: { ...s.nodes[0].fill, share: 0.95 }, ...extra };
      s.demand[0].rate = 400;
      return s;
    };
    const a = await runScenarioYielding(spec({}), { duration: 1800 });
    const b = await runScenarioYielding(spec({ placement: 'front-first', rehandleTo: 'first', shuttle: { deepTime: 0 } }), { duration: 1800 });
    const snap = (r: typeof a) => {
      const m = r.sim.metrics.snapshot();
      delete m['aisle.rehandleTime'];
      return m;
    };
    expect(a.sim.metrics.count('aisle.relocations')).toBeGreaterThan(5);
    expect(snap(b)).toEqual(snap(a));
    expect(a.sim.metrics.count('aisle.rehandleTime')).toBe(0);
    expect(b.sim.metrics.count('aisle.rehandleTime')).toBeGreaterThan(0);
    // one sample per load the shuttles took out (some still on their way to the outfeed)
    expect(b.sim.metrics.stat('aisle.rehandlesPerRetrieval').count).toBeGreaterThanOrEqual(b.sim.metrics.count('aisle.retrieved'));
  });

  it('a script without the module refuses deep racks when it builds the aisle', () => {
    const f = aisleExtensions.deep;
    delete aisleExtensions.deep;
    try {
      for (const o of [{ depth: deep(3) }, { placement: 'by-class' as const }, { rehandleTo: 'nearest' as const }, { shuttle: { deepTime: 1 } }]) expect(() => aisleOf(o)).toThrow(/"a": racks more than two deep, placement, rehandleTo and shuttle\.deepTime are not in this script/);
      expect(aisleOf({ depth: 2 }).aisle.depth).toBe(2);
    } finally {
      aisleExtensions.deep = f;
    }
    expect(() => aisleOf({ depth: deep(9) })).toThrow(/depth/);
    expect(() => aisleOf({ placement: 'random' as never })).toThrow(/"a": placement must be "front-first", "by-class" or "same-sku"/);
    expect(() => aisleOf({ shuttle: { deepTime: -1 } })).toThrow(/"a": shuttle\.deepTime must be seconds per position deeper/);
  });
});

// The cookbook's deep aisle and pick station (docs/cookbook/storage-aisle-deep.json).
const cookbook = () => JSON.parse(readFileSync(new URL('../docs/cookbook/storage-aisle-deep.json', import.meta.url), 'utf8'));

describe('deep racks in a scenario', () => {
  it('validates the fields with paths', () => {
    const issues = (extra: object) => {
      const s = cookbook();
      s.nodes[0] = { ...s.nodes[0], ...extra };
      return validateScenario(s).map((i) => `${i.path}: ${i.message}`);
    };
    expect(issues({})).toEqual([]);
    expect(issues({ depth: 8, placement: 'by-class', rehandleTo: 'first' })).toEqual([]);
    expect(issues({ depth: 9 })).toEqual(['nodes[0].depth: must be the loads per bay per side, a whole number from 1 to 8']);
    expect(issues({ depth: 2.5 })).toEqual(['nodes[0].depth: must be the loads per bay per side, a whole number from 1 to 8']);
    expect(issues({ placement: 'nearest' })).toEqual(['nodes[0].placement: must be "front-first", "by-class" or "same-sku"']);
    expect(issues({ rehandleTo: 'last' })).toEqual(['nodes[0].rehandleTo: must be "first" or "nearest"']);
    expect(issues({ shuttle: { deepTime: -2 } })).toEqual(['nodes[0].shuttle.deepTime: must be seconds per position deeper, 0 to 3600']);
    // without the module (the standalone scripts), depth stays 1 or 2
    const f = frontLaneCheck.deep;
    delete frontLaneCheck.deep;
    try {
      expect(issues({})).toEqual(['nodes[0].depth: must be 1 or 2 in this script (up to 8 in Node)']);
    } finally {
      frontLaneCheck.deep = f;
    }
  });

  it('runs the same twice, and a seek lands where a run does', async () => {
    const spec = cookbook();
    const a = await runScenarioYielding(spec, { duration: 900 });
    const b = await runScenarioYielding(spec, { duration: 900 });
    expect(a.sim.metrics.count('aisle.retrieved')).toBeGreaterThan(20);
    expect(a.sim.metrics.count('aisle.relocations')).toBeGreaterThan(3);
    expect(b.sim.metrics.snapshot()).toEqual(a.sim.metrics.snapshot());
    const tl = new Timeline((sim) => void buildScenario(sim, spec), { seed: 1 });
    tl.seek(600);
    const back = tl.seek(300).metrics.snapshot();
    const straight = new Simulation({ seed: 1 });
    buildScenario(straight, spec);
    straight.advanceTo(300);
    expect(back).toEqual(straight.metrics.snapshot());
  });

  it('serves the deep-rack fields in the aisle type schema, and leaves the compact one as it was', () => {
    const all = describeScenarioSchema(scenarioJsonSchema) as never;
    const aisle = nodeTypeSchema(all, 'aisle') as { properties: Record<string, { maximum?: number; enum?: unknown[]; properties?: object }> };
    expect(aisle.properties.depth!.maximum).toBe(8);
    expect(aisle.properties.placement!.enum).toEqual(['front-first', 'by-class', 'same-sku']);
    expect(aisle.properties.rehandleTo!.enum).toEqual(['first', 'nearest']);
    expect(JSON.stringify(aisle.properties.shuttle)).toContain('"deepTime"');
    const compact = JSON.stringify(scenarioJsonSchema);
    expect(compact).not.toContain('rehandleTo');
    expect(compact.length).toBeLessThan(39_500);
  });
});

describe.skipIf(!distFresh())('deep racks and built pages', () => {
  it('a built page refuses an aisle with deep racks (the page scripts run none)', async () => {
    const mod = (await import('../bin/build-scene.mjs' as string)) as { buildScenePage(o: object): unknown };
    expect(() => mod.buildScenePage({ scenario: cookbook() })).toThrow(/aisle: an aisle with racks more than two deep, placement, rehandleTo or shuttle\.deepTime can't be shown in a built page/);
  });
});
