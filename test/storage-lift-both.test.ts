// Storage aisles whose lifts work both ways (`liftRoles: "both"`; docs/equipment.md, "Lifts that work both ways"):
// a hand-timed two-lift case, the job rule, determinism and seek, the same figures in Node, openflow3d.js and
// worker.js, more throughput than "split" for a balanced load, and front lanes, bands and lift groups with it.
import { describe, expect, it } from 'vitest';
import { type Activity, type Load, Simulation, Sink, StorageAisle, type StorageAisleOptions, Timeline, vec3 } from '../src/core/index.js';
import { buildScenario, validateScenario } from '../src/scenario/index.js';
import { describeScenarioSchema, nodeTypeSchema } from '../src/scenario/schema-help.js';
import { scenarioJsonSchema } from '../src/scenario/schema.js';
import { conservation } from '../src/ai/conservation.js';
import { ScenarioPool, handleRun, nodeWorker } from '../src/worker/index.js';
import { runScenarioYielding } from './helpers/yielding.js';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const vm = await mod('node:vm');
const root = new URL('..', import.meta.url).pathname;
const cookbook = (f: string) => JSON.parse(readFileSync(new URL(`../docs/cookbook/${f}.json`, import.meta.url), 'utf8'));

const DT = 0.02;
/** Rest-to-rest trapezoid: t(d) = d/v + v/a when d ≥ v²/a, else the triangle 2√(d/a). */
const trap = (d: number, v: number, a: number) => (d >= (v * v) / a ? d / v + v / a : 2 * Math.sqrt(d / a));

/** The lifts' work: actor index, store or retrieve, the load, when it began and ended. */
function liftWork(sim: Simulation) {
  const acts: Activity[] = [];
  sim.on('activity', (a) => acts.push(a));
  return () =>
    acts
      .filter((a) => /\/lift\/\d$/.test(a.actor))
      .map((a) => ({ lift: Number(a.actor.slice(-1)), work: a.work, load: a.load, began: a.began, ended: a.ended }));
}

/** The figures a run gives: its KPIs and counters. */
function nodeRun(spec: any, duration: number) {
  const sim = new Simulation({ seed: spec.seed });
  const built = buildScenario(sim, spec);
  sim.run(duration);
  return { kpis: built.kpis.map((k) => ({ name: k.name, value: k.value(sim) })), counters: sim.metrics.snapshot() };
}

describe('two lifts that work both ways, by hand', () => {
  // Lifts 1 m/s, 1 m/s², 1 s to hand over: a trip of d ≥ 1 m takes d + 1 s. They wait at transferHeight 0.8 m; levels
  // 0 to 3 are at 1.8, 2.8, 3.8 and 4.8 m. Shuttles: the defaults (2 m/s, 2 m/s², 3 s).
  const opts: StorageAisleOptions = {
    id: 'a', position: vec3(), levels: 4, bays: 8, lifts: 2, liftRoles: 'both', firstLevel: 1.8, levelHeight: 1, transferHeight: 0.8,
    lift: { speed: 1, accel: 1, handlingTime: 1 },
  };
  const setUp = (o: Partial<StorageAisleOptions> = {}) => {
    const sim = new Simulation({ seed: 1, dt: DT });
    const sink = new Sink(sim, { id: 'sink' });
    const aisle = new StorageAisle(sim, { ...opts, output: sink, ...o });
    const work = liftWork(sim);
    const tote = () => sim.createLoad({ kind: 'tote', length: 0.6, width: 0.4, height: 0.3 });
    // R2 on level 2, bay 0 and R on level 3, bay 2: out of the rack at 2 × trap(d) + 2 × 3 s, d from the handover
    const R2 = tote(), R = tote();
    aisle.place(R2, aisle.slotIndex({ level: 2, side: -1, bay: 0, deep: 0 }));
    aisle.place(R, aisle.slotIndex({ level: 3, side: -1, bay: 2, deep: 0 }));
    // A at 0 s and B at 0.5 s to store; R2 and R asked for at 0 s
    const A = tote(), B = tote();
    aisle.accept(A);
    aisle.retrieve(R2);
    aisle.retrieve(R);
    sim.schedule(0.5, () => aisle.accept(B));
    return { sim, aisle, work, A, B, R, R2 };
  };

  it('each lift stores and retrieves; the nearer idle lift takes a job, lift 0 on a tie', () => {
    const { sim, aisle, work, A, B, R, R2 } = setUp();
    sim.run(40);
    const d0 = aisle.bayX(0) - aisle.handoverX, d2 = aisle.bayX(2) - aisle.handoverX;
    const t2 = 2 * trap(d0, 2, 2) + 6, t3 = 2 * trap(d2, 2, 2) + 6;
    expect(t2).toBeCloseTo(9.066, 3);
    expect(t3).toBeCloseTo(10.675, 3);
    const w = work();
    const of = (l: Load) => w.find((x) => x.load === l.id)!;
    // A at 0 s: both lifts at 0.8 m, a tie: lift 0. 1 s on, 0.8 → 1.8 m (level 0, the least busy) 2 s, 1 s off: 4 s.
    expect(of(A)).toMatchObject({ lift: 0, work: 'store', began: 0 });
    expect(of(A).ended).toBeCloseTo(4, 1);
    // B at 0.5 s: lift 1, the idle one, once A is off the in-feed (1 s; a lift takes only the first load). It reaches
    // across lift 0's line, so it waits till lift 0's carriage is a tote's height (+ 2 cm) above 0.8 m: 0.32 m from
    // rest, 0.8 s. Then 1 s on, to level 1 (2.8 m; levels 0, 2 and 3 are busy) 3 s, 1 s off: 5.8 s.
    expect(of(B)).toMatchObject({ lift: 1, work: 'store', began: 1 });
    expect(Math.abs(of(B).ended! - 6.8)).toBeLessThan(2 * DT);
    // R2 reaches level 2's out-buffer (3.8 m) at t2: lift 0 waits at 1.8 m, lift 1 at 2.8 m, nearer: lift 1 goes.
    // 2.8 → 3.8 m 2 s, 1 s on, 3.8 → 0.8 m 4 s, 1 s off: 8 s.
    expect(of(R2).lift).toBe(1);
    expect(of(R2).work).toBe('retrieve');
    expect(Math.abs(of(R2).began - t2)).toBeLessThan(2 * DT);
    expect(Math.abs(of(R2).ended! - (t2 + 8))).toBeLessThan(3 * DT);
    // R reaches level 3 (4.8 m) at t3, while lift 1 is busy: lift 0 from 1.8 m: 4 s up, 1 s, 5 s down. At 0.8 m it
    // hands R across lift 1's line, where lift 1 stands idle: lift 1 moves 0.33 m down out of the way (1.15 s, to the
    // next 0.05 s), then 1 s: 12.05 s.
    expect(of(R)).toMatchObject({ lift: 0, work: 'retrieve' });
    expect(Math.abs(of(R).began - t3)).toBeLessThan(2 * DT);
    expect(Math.abs(of(R).ended! - (t3 + 12.05))).toBeLessThan(3 * DT);
    // Busy time: lift 0 4 + 12.05 s, lift 1 5.8 + 8 s.
    expect(Math.abs(aisle.liftBusyTime(0) - 16.05)).toBeLessThan(3 * DT);
    expect(Math.abs(aisle.liftBusyTime(1) - 13.8)).toBeLessThan(3 * DT);
    expect(aisle.liftStates().map((l) => l.role)).toEqual(['both', 'both']);
    expect(aisle.limits().groups.lifts.members.map((m) => m.id)).toEqual(['lift/0', 'lift/1']);
  });

  it('"split" (the default) keeps lift 0 storing and lift 1 retrieving', () => {
    for (const liftRoles of ['split', undefined] as const) {
      const { sim, work } = setUp({ liftRoles });
      sim.run(40);
      const w = work();
      expect(w.filter((x) => x.work === 'store').map((x) => x.lift)).toEqual([0, 0]);
      expect(w.filter((x) => x.work === 'retrieve').map((x) => x.lift)).toEqual([1, 1]);
    }
  });

  it('the oldest job first: a retrieval waiting longer than the store goes first, and a tie goes to the retrieval', () => {
    const tote = (sim: Simulation) => sim.createLoad({ kind: 'tote', length: 0.6, width: 0.4, height: 0.3 });
    // One lift: it is busy with a store while a retrieval and then a store come to wait; it takes the retrieval.
    const sim = new Simulation({ seed: 1, dt: DT });
    const aisle = new StorageAisle(sim, { ...opts, lifts: 1, output: new Sink(sim, { id: 'sink' }) });
    const work = liftWork(sim);
    const R = tote(sim);
    aisle.place(R, aisle.slotIndex({ level: 0, side: -1, bay: 0, deep: 0 }));
    aisle.retrieve(R); // out at about 9.07 s
    sim.schedule(8, () => aisle.accept(tote(sim))); // first store: the lift is busy until 12 s
    sim.schedule(10, () => aisle.accept(tote(sim))); // waits from 10 s, after R (9.07 s)
    sim.run(60);
    expect(work().map((x) => x.work)).toEqual(['store', 'retrieve', 'store']);
    // "split" with one lift goes in and out in turn: after a store, a retrieval; the same order here
    // (a retrieval that came later than the store would still go second with "both")
    const sim2 = new Simulation({ seed: 1, dt: DT });
    const aisle2 = new StorageAisle(sim2, { ...opts, lifts: 1, output: new Sink(sim2, { id: 'sink' }) });
    const work2 = liftWork(sim2);
    const R2 = tote(sim2);
    aisle2.place(R2, aisle2.slotIndex({ level: 0, side: -1, bay: 0, deep: 0 }));
    sim2.schedule(4, () => aisle2.retrieve(R2)); // out at about 13.07 s
    sim2.schedule(0, () => aisle2.accept(tote(sim2))); // lift busy 0 to 4 s
    sim2.schedule(5, () => aisle2.accept(tote(sim2))); // lift busy 5 to 9 s
    sim2.schedule(12, () => aisle2.accept(tote(sim2))); // waits from 12 s, before R2: it goes first
    sim2.run(60);
    expect(work2().map((x) => x.work)).toEqual(['store', 'store', 'store', 'retrieve']);
  });
});

describe('liftRoles in a scenario', () => {
  const spec = () => cookbook('storage-aisle-lifts-both');
  const split = () => {
    const s = spec();
    s.nodes[0].liftRoles = 'split';
    return s;
  };

  it('validates "split" and "both", refuses anything else with its path; the aisle throws the same', () => {
    expect(validateScenario(spec())).toEqual([]);
    expect(validateScenario(split())).toEqual([]);
    for (const bad of ['mixed', 2, true, null]) {
      const s = spec();
      s.nodes[0].liftRoles = bad;
      expect(validateScenario(s).map((x) => x.path)).toEqual(['nodes[0].liftRoles']);
    }
    const sim = new Simulation({ seed: 1 });
    expect(() => new StorageAisle(sim, { id: 'x', position: vec3(), lifts: 2, liftRoles: 'mixed' as never })).toThrow(/liftRoles must be "split" or "both"/);
  });

  it('is in the described schema and per-type schema, not in the compact one', () => {
    const all = describeScenarioSchema(scenarioJsonSchema) as never;
    const aisle = nodeTypeSchema(all, 'aisle') as any;
    expect(JSON.stringify(aisle)).toContain('"liftRoles"');
    expect(JSON.stringify(scenarioJsonSchema)).not.toContain('liftRoles');
    const file = JSON.parse(readFileSync(new URL('../schema/scenario-v1.json', import.meta.url), 'utf8'));
    const node = file.properties.nodes.items.oneOf.find((n: any) => n.properties.type.const === 'aisle');
    expect(node.properties.liftRoles.enum).toEqual(['split', 'both']);
  });

  it('"split" given is the same run as left out', () => {
    const plain = spec();
    delete plain.nodes[0].liftRoles;
    expect(nodeRun(split(), 600)).toEqual(nodeRun(plain, 600));
  });

  it('runs the same twice, and a seek lands where a run does', async () => {
    const a = await runScenarioYielding(spec(), { duration: 600 });
    const b = await runScenarioYielding(spec(), { duration: 600 });
    expect(a.sim.metrics.count('aisle.retrieved')).toBeGreaterThan(50);
    expect(b.sim.metrics.snapshot()).toEqual(a.sim.metrics.snapshot());
    const tl = new Timeline((sim) => void buildScenario(sim, spec()), { seed: 1 });
    tl.seek(500);
    const back = tl.seek(240).metrics.snapshot();
    const straight = new Simulation({ seed: 1 });
    buildScenario(straight, spec());
    straight.advanceTo(240);
    expect(back).toEqual(straight.metrics.snapshot());
    expect(back['aisle.retrieved']).toBeGreaterThan(10);
  });

  // 492 before the lifts waited for each other's line to be clear (totes passed through each other at the lifts)
  it('a balanced load (each picked tote stored again): about as many lines an hour as "split"', () => {
    const both = nodeRun(spec(), 3600), was = nodeRun(split(), 3600);
    const lines = (r: typeof both) => r.kpis.find((k) => k.name === 'Lines picked / h')!.value;
    expect(lines(both)).toBe(454);
    expect(lines(was)).toBe(453);
    // as many in as out, to within the totes on their way
    expect(Math.abs((both.counters['aisle.stored'] as number) - (both.counters['aisle.retrieved'] as number))).toBeLessThan(20);
  });
});

describe('with front lanes, bands, a lift for shuttles only and lift groups', () => {
  it('front lanes: a lane naming a lift is served by it both ways; other lanes by either lift', () => {
    const sim = new Simulation({ seed: 1, dt: DT });
    const sink = new Sink(sim, { id: 'ship' });
    // F1 at 0.8 m both ways, lift 1's; F2 at 2.8 m in, either lift's. Retrieved loads can only leave at F1.
    const front = [{ height: 0.8, role: 'both' as const, lift: 1, output: sink }, { height: 2.8, role: 'in' as const }];
    const aisle = new StorageAisle(sim, { id: 'a', position: vec3(), levels: 6, bays: 8, lifts: 2, liftRoles: 'both', front });
    const work = liftWork(sim);
    const lane = (k: number) => aisle.front![k]!.port!;
    const tote = () => sim.createLoad({ kind: 'tote', length: 0.6, width: 0.4, height: 0.3 });
    const asked: Load[] = [];
    for (let i = 0; i < 12; i++) {
      const l = tote();
      aisle.place(l, aisle.slotIndex({ level: i % 6, side: 1, bay: 4 + Math.floor(i / 6), deep: 0 }));
      asked.push(l);
    }
    const into = new Map<number, number>();
    for (let i = 0; i < 24; i++)
      sim.schedule(i * 3, () => {
        const k = i % 2, l = tote();
        if (lane(k).canAccept(l)) (lane(k).accept(l), into.set(l.id, k));
        if (i < 12) aisle.retrieve(asked[i]!);
      });
    sim.run(600);
    const w = work();
    expect(w.filter((x) => x.work === 'retrieve').length).toBe(12);
    // every retrieval leaves at F1, so lift 1 does them all; lift 1 also takes F1's loads in
    expect(new Set(w.filter((x) => x.work === 'retrieve').map((x) => x.lift))).toEqual(new Set([1]));
    expect(w.filter((x) => x.work === 'store' && into.get(x.load!) === 0).every((x) => x.lift === 1)).toBe(true);
    // F2 names no lift: lift 0, which F1 leaves free, takes its loads up
    expect(w.filter((x) => x.work === 'store' && into.get(x.load!) === 1).some((x) => x.lift === 0)).toBe(true);
    expect(w.filter((x) => x.lift === 0).every((x) => x.work === 'store' && into.get(x.load!) === 1)).toBe(true);
    expect(sim.metrics.count('a.stored')).toBe(into.size);
  });

  it('front lanes: the validator lets a lane name either lift with "both", not with "split"', () => {
    const s = cookbook('storage-aisle-lanes');
    s.nodes.find((n: any) => n.type === 'aisle').front[0].lift = 1; // F1 is an in lane
    expect(validateScenario(s).map((x) => x.path)).toEqual(['nodes[0].front[0].lift']);
    s.nodes.find((n: any) => n.type === 'aisle').liftRoles = 'both';
    expect(validateScenario(s)).toEqual([]);
    const r = nodeRun(s, 600);
    expect(r.counters['aisle.passThrough']).toBeGreaterThan(0);
    expect(r.counters['aisle.stored']).toBeGreaterThan(0);
  });

  it('front lanes (the cookbook aisle): both lifts store and retrieve, the same twice', () => {
    const s = cookbook('storage-aisle-lanes');
    s.nodes.find((n: any) => n.type === 'aisle').liftRoles = 'both';
    const run = () => {
      const sim = new Simulation({ seed: s.seed });
      const work = liftWork(sim);
      buildScenario(sim, s);
      sim.run(900);
      return { w: work(), counters: sim.metrics.snapshot() };
    };
    const a = run(), b = run();
    for (const lift of [0, 1]) for (const what of ['store', 'retrieve']) expect(a.w.some((x) => x.lift === lift && x.work === what), `${lift} ${what}`).toBe(true);
    expect(b.counters).toEqual(a.counters);
  });

  it('bands: shuttles that change level ride either lift, and the lifts carry loads both ways', () => {
    for (const shuttle of [{ levels: 2, changeTime: 4 }, { levels: 2, changeTime: 4, changeLift: { speed: 2, accel: 2 } }]) {
      const s = cookbook('storage-aisle-bands');
      Object.assign(s.nodes[0], { lifts: 2, liftRoles: 'both', shuttle });
      expect(validateScenario(s)).toEqual([]);
      const sim = new Simulation({ seed: s.seed });
      const work = liftWork(sim);
      const built = buildScenario(sim, s);
      sim.run(900);
      const w = work();
      for (const lift of [0, 1]) for (const what of ['store', 'retrieve']) expect(w.some((x) => x.lift === lift && x.work === what), `${lift} ${what}`).toBe(true);
      const l = (built.aisles[0] as StorageAisle).limits();
      expect(l.groups.lifts.members.length).toBe(2);
      expect(nodeRun(s, 900).counters).toEqual(sim.metrics.snapshot());
      if (shuttle.changeLift) expect(l.groups.lifts.members.every((m) => !m.movingShuttles)).toBe(true);
      else expect(l.groups.lifts.members.some((m) => (m.movingShuttles ?? 0) > 0)).toBe(true);
    }
  });

  it('lift groups: an aisle lane with lifts that work both ways shares loads with a lift', () => {
    const tote = { kind: 'tote', length: 0.6, width: 0.4, height: 0.32 };
    const track = (id: string, from: number[], to: number[], exits: string[]) => ({ type: 'track', id, path: { start: from, segments: [{ to }] }, speed: 0.5, exits });
    const s = {
      version: 1, seed: 1, duration: 900,
      nodes: [
        { type: 'source', id: 'upper', output: 'main', rate: 300, load: { ...tote, dest: 'ship' } },
        { type: 'source', id: 'stock', output: 'main', rate: 30, load: { ...tote, dest: 'aisle' } },
        track('main', [-20, 4.8, -0.4], [-12, 4.8, -0.4], ['to-aisle', 'to-a']),
        track('to-aisle', [-12, 4.8, -0.4], [-2.6, 4.8, -0.4], ['aisle.F2.in']),
        track('to-a', [-12, 4.8, -0.4], [-12, 4.8, -4], ['lift-a.L2.in']),
        { type: 'lift', id: 'lift-a', position: [-11.2, 0, -4.8], levels: [{ height: 0.8, output: 'lift-a-low' }, { height: 4.8 }], speed: 1, accel: 1, transferTime: 3 },
        track('lift-a-low', [-10, 0.8, -4.8], [-8, 0.8, -4.8], ['ship']),
        { type: 'aisle', id: 'aisle', position: [0, 0, 0], levels: 10, bays: 10, lifts: 2, liftRoles: 'both', front: [{ height: 0.8, role: 'out', output: 'aisle-low' }, { height: 4.8, role: 'in' }] },
        { type: 'track', id: 'aisle-low', path: { start: [-2.6, 0.8, 0.4], heading: 180, segments: [{ straight: 4 }] }, speed: 0.5, exits: ['ship'] },
        { type: 'sink', id: 'ship', position: [-8, 0.8, 0] },
      ],
      liftGroups: [{ id: 'down', members: ['aisle.F2.in', 'lift-a.L2.in'] }],
    };
    expect(validateScenario(s)).toEqual([]);
    const sim = new Simulation({ seed: 1 });
    const work = liftWork(sim);
    buildScenario(sim, s as never);
    sim.run(900);
    const m = sim.metrics;
    expect(m.count('down.assigned.aisle.F2.in')).toBeGreaterThan(0);
    expect(m.count('down.assigned.lift-a.L2.in')).toBeGreaterThan(0);
    expect(m.count('aisle.passThrough')).toBeGreaterThan(0);
    // both of the aisle's lifts carry loads across
    expect(new Set(work().filter((x) => x.work === 'ride').map((x) => x.lift))).toEqual(new Set([0, 1]));
    expect(conservation(sim).ok).toBe(true);
    expect(nodeRun(s, 900).counters).toEqual(m.snapshot());
  });

  it('a lift that is down leaves its work to the other, which still works both ways', () => {
    const s = cookbook('storage-aisle-lifts-both');
    s.failures = [{ target: 'aisle/lift/1', at: 0, duration: 600 }];
    expect(validateScenario(s)).toEqual([]);
    const sim = new Simulation({ seed: 1 });
    const work = liftWork(sim);
    buildScenario(sim, s);
    sim.run(599);
    const w = work();
    expect(w.filter((x) => x.lift !== 0)).toEqual([]);
    expect(new Set(w.map((x) => x.work))).toEqual(new Set(['store', 'retrieve']));
  });
});

/** A jsdom window with the given dist/standalone scripts run in it. */
async function page(...scripts: string[]) {
  const { JSDOM } = await mod('jsdom');
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' });
  for (const s of scripts) new vm.Script(readFileSync(`${root}dist/standalone/${s}`, 'utf8'), { filename: s }).runInContext(dom.getInternalVMContext());
  return dom.window as any;
}

describe.skipIf(!distFresh())('the same figures in Node, openflow3d.js and worker.js', () => {
  const DURATION = 900;
  const lanes = () => {
    const s = cookbook('storage-aisle-lanes');
    s.nodes.find((n: any) => n.type === 'aisle').liftRoles = 'both';
    return s;
  };
  const KINDS: [string, () => any][] = [
    ['the cookbook aisle', () => cookbook('storage-aisle-lifts-both')],
    ['front lanes', lanes],
  ];

  it.each(KINDS)('%s: openflow3d.js validates and runs it with the figures of a Node run', async (_n, make) => {
    const w = await page('openflow3d.js');
    const O = w.OpenFlow3D;
    const spec = make();
    expect(O.validateScenario(spec)).toEqual([]);
    const bad = make();
    bad.nodes[0].liftRoles = 'mixed';
    expect(O.validateScenario(bad).map((x: { path: string }) => x.path)).toEqual(['nodes[0].liftRoles']);
    const sim = new O.Simulation({ seed: spec.seed });
    const built = O.buildScenario(sim, spec);
    sim.run(DURATION);
    const want = nodeRun(spec, DURATION);
    expect(built.kpis.map((k: any) => ({ name: k.name, value: k.value(sim) }))).toEqual(want.kpis);
    expect(sim.metrics.snapshot()).toEqual(want.counters);
  }, 120_000);

  it('worker.js: ScenarioPool runs each with the figures of a Node run', async () => {
    const pool = new ScenarioPool(nodeWorker(new URL('../dist/standalone/worker.js', import.meta.url)), 1);
    try {
      for (const [name, make] of KINDS) {
        const spec = make();
        const r = await pool.run(spec, { duration: DURATION, counters: true });
        const d = handleRun({ of3dRun: 1, id: 0, scenario: spec, duration: DURATION, counters: true });
        expect(d.ok, name).toBe(true);
        if (!d.ok) continue;
        expect(r.kpis, name).toEqual(d.result.kpis);
        expect(r.counters, name).toEqual(nodeRun(spec, DURATION).counters);
      }
    } finally {
      pool.close();
    }
  }, 240_000);
});
