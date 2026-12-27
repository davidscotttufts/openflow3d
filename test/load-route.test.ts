// Loads with stops in sequence (`load.route`), workstations that let other loads pass (`passThrough`), and an order
// release that sends totes to workstations (docs/scenarios.md, "Loads with stops in sequence"; docs/equipment.md,
// "Workstations on a through lane").
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Load, type LoadInit, Path, Simulation, Timeline, Workstation, vec3 } from '../src/core/index.js';
import { buildScenario, validateScenario } from '../src/scenario/index.js';
import { describeScenarioSchema, nodeTypeSchema } from '../src/scenario/schema-help.js';
import { scenarioJsonSchema } from '../src/scenario/schema.js';
import { runScenarioYielding, runYielding } from './helpers/yielding.js';

type Spec = { nodes: Record<string, unknown>[]; [k: string]: unknown };
const json = (f: string): Spec => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
const twoStops = () => json('docs/cookbook/order-stops.json');
const passIdle = () => json('test/fixtures/route/pass-idle.json');
const passBusy = () => json('test/fixtures/route/pass-busy.json');
const node = (s: Spec, id: string) => s.nodes.find((n) => n.id === id)!;

/** Run a scenario with history, keeping every load made (consumed ones too) by id. */
async function runAll(spec: Spec, duration = 3600, seed = 1) {
  const sim = new Simulation({ seed, recordHistory: true });
  const made = new Map<number, Load>();
  const create = sim.createLoad.bind(sim);
  sim.createLoad = (init?: LoadInit, by?: string) => {
    const l = create(init, by);
    made.set(l.id, l);
    return l;
  };
  buildScenario(sim, spec);
  await runYielding(sim, duration);
  const events = (l: Load, event: string) => sim.historyLog.filter((e) => e.load === l.id && e.event === event);
  const shipped = [...made.values()].filter((l) => events(l, 'consumed').some((e) => e.at === 'ship'));
  return { sim, made, events, shipped, c: (n: string) => sim.metrics.count(n) };
}

describe('request 1: a load with stops in sequence', () => {
  it('accepts the two-stop plant: picked once each, stop counters match the stations and the sink, runs repeat', async () => {
    const a = await runAll(twoStops());
    expect(a.shipped.length).toBeGreaterThan(40);
    for (const l of a.shipped) expect(a.events(l, 'picked').length, `load ${l.id}`).toBe(1);
    expect(a.c('ws1.orders') + a.c('ws2.orders')).toBe(a.c('orders-in.stop1'));
    expect(a.c('orders-in.stop2')).toBe(a.c('ship.consumed'));
    expect(a.c('ship.consumed')).toBe(a.shipped.length);
    const b = await runAll(twoStops());
    expect(b.sim.metrics.snapshot()).toEqual(a.sim.metrics.snapshot());
    expect(b.sim.historyLog).toEqual(a.sim.historyLog);
  }, 60_000);

  it('counts stops, legs and times at a stop as worked out by hand on a tiny line', async () => {
    // src → t1 (2 m at 1 m/s) → st (5 s) → t2 (2 m) → ship; one load with route ["st", "ship"].
    const spec: Spec = {
      version: 1,
      nodes: [
        { type: 'source', id: 'src', output: 't1', interval: 1000, limit: 1, load: { route: ['st', 'ship'] } },
        { type: 'track', id: 't1', path: { start: [0, 0.8, 0], segments: [{ straight: 2 }] }, speed: 1, exits: ['st'] },
        { type: 'station', id: 'st', position: [2.4, 0.8, 0], processTime: 5, output: 't2' },
        { type: 'track', id: 't2', path: { start: [2.8, 0.8, 0], segments: [{ straight: 2 }] }, speed: 1, exits: ['ship'] },
        { type: 'sink', id: 'ship', position: [5, 0.8, 0] },
      ],
    };
    const { sim, made, events } = await runAll(spec, 60);
    const l = [...made.values()][0]!;
    const t = (at: string, event: string) => events(l, event).find((e) => e.at === at)!.t;
    const enter = t('st', 'enter');
    const done = t('st', 'processed');
    const gone = t('ship', 'consumed');
    expect(enter).toBeGreaterThan(1); // about 2 s of belt, less the load's own length
    expect(done - enter).toBeCloseTo(5, 9);
    expect(sim.metrics.count('src.stop1')).toBe(1);
    expect(sim.metrics.count('src.stop2')).toBe(1);
    const st = (n: string) => sim.metrics.stat(n);
    expect(st('src.leg1').count).toBe(1);
    expect(st('src.leg1').mean).toBeCloseTo(enter, 9);
    expect(st('src.at1').mean).toBeCloseTo(5, 9);
    expect(st('src.leg2').mean).toBeCloseTo(gone - done, 9);
    expect(st('src.at2').count).toBe(0); // none for a sink
    // History: "stop" at each stop, in order; dest moved on to the sink after the station.
    expect(events(l, 'stop').map((e) => [e.at, e.t])).toEqual([['st', done], ['ship', gone]]);
    expect(l.route).toEqual(['st', 'ship']);
    expect(l.stop).toBe(2);
    expect(l.dest).toBe('ship');
  }, 30_000);

  it('counts a stop only at the node it names, and the last stop leaves dest where it is', async () => {
    // st1 is passed on the way to st2 (it is worked on, as any station works on what enters), but is not a stop.
    const spec: Spec = {
      version: 1,
      nodes: [
        { type: 'source', id: 'src', output: 't1', interval: 1000, limit: 1, load: { route: ['st2'] } },
        { type: 'track', id: 't1', path: { start: [0, 0.8, 0], segments: [{ straight: 2 }] }, speed: 1, exits: ['st1'] },
        { type: 'station', id: 'st1', position: [2.4, 0.8, 0], processTime: 3, output: 't2' },
        { type: 'track', id: 't2', path: { start: [2.8, 0.8, 0], segments: [{ straight: 2 }] }, speed: 1, exits: ['st2'] },
        { type: 'station', id: 'st2', position: [5.2, 0.8, 0], processTime: 4, output: 't3' },
        { type: 'track', id: 't3', path: { start: [5.6, 0.8, 0], segments: [{ straight: 2 }] }, speed: 1, exits: ['ship'] },
        { type: 'sink', id: 'ship', position: [8, 0.8, 0] },
      ],
    };
    const { sim, made, events } = await runAll(spec, 60);
    const l = [...made.values()][0]!;
    expect(sim.metrics.count('st1.processed')).toBe(1);
    expect(sim.metrics.count('src.stop1')).toBe(1);
    expect(sim.metrics.stat('src.at1').mean).toBeCloseTo(4, 9);
    expect(events(l, 'stop').map((e) => e.at)).toEqual(['st2']);
    expect(l.stop).toBe(1);
    expect(l.dest).toBe('st2');
  }, 30_000);

  it('draws the stops from the stream dest uses: a one-stop route of the dest list gives the same run', async () => {
    const withDest = passBusy();
    const withRoute = passBusy();
    for (const s of [withDest, withRoute]) for (const id of ['ws1', 'ws2']) delete node(s, id).passThrough;
    const load = node(withRoute, 'orders-in').load as Record<string, unknown>;
    load.route = [load.dest];
    delete load.dest;
    const a = await runScenarioYielding(withDest, { duration: 1800 });
    const b = await runScenarioYielding(withRoute, { duration: 1800 });
    const strip = (s: Record<string, number>) => Object.fromEntries(Object.entries(s).filter(([k]) => !k.startsWith('orders-in.stop')));
    expect(strip(b.sim.metrics.snapshot())).toEqual(a.sim.metrics.snapshot());
    // Without passThrough ws1 also picks into totes bound for ws2: only the pick at the station drawn ends the stop.
    expect(b.sim.metrics.count('orders-in.stop1')).toBeGreaterThan(10);
    expect(b.sim.metrics.count('orders-in.stop1')).toBeLessThan(b.sim.metrics.count('ws1.orders') + b.sim.metrics.count('ws2.orders'));
  }, 60_000);
});

describe('request 2: a workstation that lets other loads pass', () => {
  it('accepts the idle plant: totes for ws2 pass ws1 and ship', async () => {
    const { c, shipped, events } = await runAll(passIdle());
    expect(c('ship.consumed')).toBeGreaterThan(20);
    expect(c('ws1.passed')).toBeGreaterThan(0);
    expect(c('ws1.passed')).toBe(c('ws1.passed.order'));
    expect(c('ws1.passed.source')).toBe(0);
    expect(c('ws1.orders')).toBe(0);
    expect(c('ws1.picks')).toBe(0);
    for (const l of shipped) expect(events(l, 'passed').map((e) => e.at)).toEqual(['ws1.order']);
  }, 60_000);

  it('accepts the busy plant: every shipped tote is picked into once, at the station it was bound for', async () => {
    const { c, shipped, events } = await runAll(passBusy());
    expect(shipped.length).toBeGreaterThan(30);
    for (const l of shipped) {
      const picks = events(l, 'picked');
      expect(picks.length, `load ${l.id}`).toBe(1);
      expect(`${picks[0]!.at}.order`).toBe(l.dest);
    }
    // A tote for ws1 that goes on by mid reaches ws2 with its dest still ws1.order, and passes there.
    const ones = shipped.filter((l) => l.dest === 'ws1.order');
    expect(ones.length).toBeGreaterThan(10);
    for (const l of ones) expect(events(l, 'passed').map((e) => e.at)).toEqual(['ws2.order']);
    expect(c('ws2.passed.order')).toBeGreaterThanOrEqual(ones.length);
    // Passing loads are not orders, picks or lines.
    expect(c('ws1.orders') + c('ws2.orders')).toBe(c('ws1.lines') + c('ws2.lines'));
  }, 60_000);

  it('combined with a route: a tote for ws1 goes on by mid, passes at ws2 and ships', async () => {
    const spec = passBusy();
    const load = node(spec, 'orders-in').load as Record<string, unknown>;
    load.route = [load.dest, 'ship'];
    delete load.dest;
    const { c, shipped, events } = await runAll(spec);
    const viaOne = shipped.filter((l) => events(l, 'picked')[0]?.at === 'ws1');
    expect(viaOne.length).toBeGreaterThan(10);
    for (const l of viaOne) {
      expect(events(l, 'passed').map((e) => e.at)).toEqual(['ws2.order']);
      expect(events(l, 'stop').map((e) => e.at)).toEqual(['ws1.order', 'ship']);
      expect(l.dest).toBe('ship');
    }
    for (const l of shipped) expect(events(l, 'picked').length).toBe(1);
    expect(c('orders-in.stop2')).toBe(c('ship.consumed'));
    expect(c('ws1.orders') + c('ws2.orders')).toBe(c('orders-in.stop1'));
  }, 60_000);

  it('passes with no pick, no busy time and no processed event, holding a place at the port', () => {
    const sim = new Simulation({ seed: 1 });
    const ws = new Workstation(sim, { id: 'ws', position: vec3(0, 0.8, 0), passThrough: true, pickTime: 4 });
    const processed: unknown[] = [];
    sim.on('processed', (e) => processed.push(e));
    // No order output: a passing load would be removed, with a warning.
    const warnings: string[] = [];
    sim.on('warning', ({ message }) => warnings.push(message));
    const l = sim.createLoad({ dest: 'elsewhere' });
    expect(ws.orderPort.canAccept(l)).toBe(true);
    ws.orderPort.accept(l);
    expect(sim.metrics.count('ws.passed.order')).toBe(1);
    expect(l.history.map((e) => e.event)).toEqual(['created', 'enter', 'passed']);
    expect(sim.getLoad(l.id)).toBeUndefined();
    expect(warnings).toEqual(['"ws.order": a passing load has no output and is removed']);
    expect(processed).toEqual([]);
    expect(ws.utilisation()).toBe(0);
    // A load bound here, or with no dest, is worked on.
    for (const dest of ['ws', 'ws.order', undefined]) {
      const s2 = new Simulation({ seed: 1 });
      const w2 = new Workstation(s2, { id: 'ws', position: vec3(0, 0.8, 0), passThrough: true });
      const o = s2.createLoad({ dest });
      w2.orderPort.accept(o);
      expect(w2.orderPort.loads).toEqual([o]);
      expect(s2.metrics.count('ws.passed')).toBe(0);
    }
  });

  it('waits at the port for room downstream, taking the place', () => {
    const sim = new Simulation({ seed: 1 });
    const out = sim.track({ id: 'out', path: Path.line(vec3(0, 0.8, 0), vec3(0.7, 0.8, 0)) });
    const ws = new Workstation(sim, { id: 'ws', position: vec3(0, 0.8, 0), passThrough: true, orderOutput: out });
    const a = sim.createLoad({ dest: 'x' });
    const b = sim.createLoad({ dest: 'x' });
    ws.orderPort.accept(a);
    expect(a.holder).toBe(out);
    // The 0.7 m track holds one 0.6 m load: b waits at the port, which is then full.
    ws.orderPort.accept(b);
    expect(b.holder).toBe(ws.orderPort);
    expect(ws.waitingToLeave).toEqual([b]);
    expect(ws.orderPort.canAccept(b)).toBe(false);
  });
});

describe('order release to workstations', () => {
  // An aisle sends totes along one lane through two workstations in a row and back; order totes pass along their own.
  const releaseSpec = (to: string[] = ['ws1', 'ws2']): Spec => ({
    version: 1,
    seed: 3,
    nodes: [
      { type: 'aisle', id: 'aisle', position: [0, 0, 0], levels: 6, bays: 12, lifts: 1, output: 'out', fill: { share: 0.8, skus: 30, load: { kind: 'tote' } } },
      { type: 'track', id: 'out', path: { start: [-2.6, 0.8, 0.4], heading: 180, segments: [{ straight: 4 }] }, speed: 1, exits: ['ws1.source'] },
      { type: 'workstation', id: 'ws1', position: [-7.2, 0.8, 1.2], pickTime: 3, sourceOutput: 'mid', orderOutput: 'omid', passThrough: true },
      { type: 'track', id: 'mid', path: { start: [-7.8, 0.8, 0.4], heading: 180, segments: [{ straight: 4 }] }, speed: 1, exits: ['ws2.source'] },
      { type: 'workstation', id: 'ws2', position: [-12.4, 0.8, 1.2], pickTime: 3, sourceOutput: 'back', orderOutput: 'ship', passThrough: true },
      { type: 'track', id: 'back', path: { start: [-12.4, 0.8, -0.4], heading: 0, segments: [{ straight: 9.8 }] }, speed: 1, exits: ['aisle'] },
      { type: 'source', id: 'orders-in', output: 'oin', rate: 120, load: { kind: 'order', dest: ['ws1.order', 'ws2.order'] } },
      { type: 'track', id: 'oin', path: { start: [-3, 0.8, 2.4], heading: 180, segments: [{ straight: 3.6 }] }, speed: 1, exits: ['ws1.order'] },
      { type: 'track', id: 'omid', path: { start: [-7.8, 0.8, 2.4], heading: 180, segments: [{ straight: 4 }] }, speed: 1, exits: ['ws2.order'] },
      { type: 'sink', id: 'ship', position: [-14, 0.8, 2] },
    ],
    demand: [{ type: 'orders', rate: 150, lines: 1, skus: { count: 30, zipf: 0.8 }, release: { from: ['aisle'], to, wip: 2, returnTo: 'origin' } }],
  });

  it('validates workstations in release.to, and sends their totes to the source port', () => {
    expect(validateScenario(releaseSpec())).toEqual([]);
    expect(validateScenario(releaseSpec(['ws1', 'out']))).toEqual([{ path: 'demand[0].release.to[1]', message: '"out" is a track; expected station or workstation' }]);
  });

  it('keeps dest at <id>.source until the workstation is finished, then sends the tote home; the other station lets it pass', async () => {
    const { c, made, events, sim } = await runAll(releaseSpec(), 1800, 3);
    expect(c('release.lines')).toBeGreaterThan(50);
    expect(c('orders.completed')).toBe(c('release.lines'));
    // Totes for ws2 pass ws1's source port; totes ws1 finished pass ws2's on their way back to the aisle.
    expect(c('ws1.passed.source')).toBeGreaterThan(10);
    expect(c('ws2.passed.source')).toBeGreaterThan(10);
    // Each tote is worked once, at the station it was sent to (its line is picked as it leaves), and passes the other.
    expect(c('ws1.sources') + c('ws2.sources')).toBe(c('release.lines'));
    const enters = (port: string) => sim.historyLog.filter((e) => e.at === port && e.event === 'enter').length;
    for (const ws of ['ws1', 'ws2']) expect(c(`${ws}.sources`) + c(`${ws}.passed.source`)).toBeLessThanOrEqual(enters(`${ws}.source`));
    const worked = [...made.values()].filter((l) => l.kind === 'tote' && events(l, 'enter').some((e) => e.at.endsWith('.source')));
    expect(worked.length).toBeGreaterThan(20);
    // No tote left the plant: they all went back to the aisle.
    expect([...made.values()].filter((l) => l.kind === 'tote' && sim.getLoad(l.id) !== l)).toEqual([]);
  }, 60_000);

  it('changes nothing for a release to stations (the figures from before the change)', async () => {
    const { sim } = await runScenarioYielding(json('docs/cookbook/storage-aisle.json'), { duration: 3600 });
    expect(sim.metrics.snapshot()).toEqual({ 'orders.created': 116, 'orders.lines': 116, 'aisle.retrieved': 116, 'pick.processed': 116, 'release.lines': 116, 'orders.completed': 116, 'aisle.stored': 116 });
  }, 60_000);
});

describe('refusals, with paths', () => {
  const plant = (load: Record<string, unknown>, extra: Record<string, unknown>[] = []): Spec => ({
    version: 1,
    nodes: [
      { type: 'source', id: 'src', output: 'in', interval: 10, load },
      { type: 'track', id: 'in', path: { start: [0, 0.8, 0], segments: [{ straight: 2 }] }, exits: ['ws.order'] },
      { type: 'workstation', id: 'ws', position: [3, 0.8, 0], orderOutput: 'ship' },
      { type: 'station', id: 'st', position: [3, 0.8, 3], processTime: 1, output: 'ship' },
      { type: 'sink', id: 'ship' },
      ...extra,
    ],
  });
  const issues = (s: Spec) => validateScenario(s).map((i) => `${i.path}: ${i.message}`);

  it('refuses a bad route', () => {
    expect(issues(plant({ route: ['ws.order', 'ship'] }))).toEqual([]);
    expect(issues(plant({ route: [['ws.order', 'st'], 'ws.source', 'ship'] }))).toEqual([]);
    expect(issues(plant({ route: ['ship'], dest: 'ship' }))).toEqual(['nodes[0].load.route: and dest together: give one']);
    expect(issues(plant({ route: [] }))).toEqual(['nodes[0].load.route: must list 1 to 16 stops']);
    expect(issues(plant({ route: Array(17).fill('st') }))).toEqual(['nodes[0].load.route: must list 1 to 16 stops']);
    expect(issues(plant({ route: 'ship' }))).toEqual(['nodes[0].load.route: must list 1 to 16 stops']);
    const early = 'must be a station or a workstation port: other nodes only as the last stop';
    expect(issues(plant({ route: ['ship', 'st'] }))).toEqual([`nodes[0].load.route[0]: ${early}`]);
    expect(issues(plant({ route: ['in', 'ship'] }))).toEqual([`nodes[0].load.route[0]: ${early}`]);
    expect(issues(plant({ route: ['ws', 'ship'] }))).toEqual([`nodes[0].load.route[0]: ${early}`]);
    expect(issues(plant({ route: [['st', 'in'], 'ship'] }))).toEqual([`nodes[0].load.route[0][1]: ${early}`]);
    expect(issues(plant({ route: [[], 'ship'] }))).toEqual(['nodes[0].load.route[0]: must list at least one node id']);
    expect(issues(plant({ route: ['st', 'shp'] }))).toEqual(['nodes[0].load.route[1]: unknown node "shp" (did you mean "ship"?)']);
    expect(issues(plant({ route: ['st', 7] }))).toEqual(['nodes[0].load.route[1]: must be a node id']);
    // Any node dest allows may be the last stop.
    expect(issues(plant({ route: ['st', 'in'] }))).toEqual([]);
  });

  it('refuses a bad passThrough, and sourceKinds (not built: the release keeps dest instead)', () => {
    const s = plant({});
    node(s, 'ws').passThrough = 'yes';
    node(s, 'ws').sourceKinds = ['stock'];
    expect(issues(s)).toEqual(["nodes[2].sourceKinds: unknown field for workstation (to send totes to a workstation, list it in an order release's `release.to`; see docs/equipment.md#workstation)", 'nodes[2].passThrough: must be true or false']);
  });

  it('the core refuses a bad route or passThrough too', () => {
    const sim = new Simulation();
    expect(() => sim.createLoad({ route: ['a'], dest: 'b' })).toThrow(/route must be 1 to 16 node ids, without dest/);
    expect(() => sim.createLoad({ route: [] })).toThrow(/route must be/);
    expect(() => new Load(1, 0, { route: ['a', ''] })).toThrow(/route must be/);
    expect(() => new Workstation(sim, { id: 'w', position: vec3(0, 0, 0), passThrough: 1 as never })).toThrow(/passThrough/);
    const l = sim.createLoad({ route: ['a', 'b'] });
    expect([l.dest, l.stop, l.route]).toEqual(['a', 0, ['a', 'b']]);
  });
});

describe('determinism, seek and schema', () => {
  it('runs the same twice, and a seek lands where a run does', async () => {
    const spec = passBusy();
    const load = node(spec, 'orders-in').load as Record<string, unknown>;
    load.route = [load.dest, 'ship'];
    delete load.dest;
    const a = await runScenarioYielding(spec, { duration: 1500 });
    const b = await runScenarioYielding(spec, { duration: 1500 });
    expect(b.sim.metrics.snapshot()).toEqual(a.sim.metrics.snapshot());
    const tl = new Timeline((sim) => void buildScenario(sim, spec), { seed: 1 });
    tl.seek(1500);
    const back = tl.seek(900).metrics.snapshot();
    const straight = new Simulation({ seed: 1 });
    buildScenario(straight, spec);
    straight.advanceTo(900);
    expect(back).toEqual(straight.metrics.snapshot());
    expect(back['ws2.passed']).toBeGreaterThan(0);
    expect(back['orders-in.stop2']).toBeGreaterThan(0);
  }, 60_000);

  it('passThrough false and no route give the run as before', async () => {
    const plain = passBusy();
    for (const id of ['ws1', 'ws2']) delete node(plain, id).passThrough;
    const off = structuredClone(plain);
    for (const id of ['ws1', 'ws2']) node(off, id).passThrough = false;
    const a = await runScenarioYielding(plain, { duration: 1800 });
    const b = await runScenarioYielding(off, { duration: 1800 });
    expect(b.sim.metrics.snapshot()).toEqual(a.sim.metrics.snapshot());
    // As the today plant: ws1 picks into every tote, those for ws2 too.
    expect(a.sim.metrics.count('ws1.passed')).toBe(0);
  }, 60_000);

  it('serves route and passThrough in the described schema, not the compact one', () => {
    const all = describeScenarioSchema(scenarioJsonSchema) as never;
    const ws = JSON.stringify(nodeTypeSchema(all, 'workstation'));
    expect(ws).toContain('"passThrough":{"type":"boolean","description":"Let loads bound elsewhere pass');
    const src = nodeTypeSchema(all, 'source') as { properties: { load: { properties: Record<string, { maxItems?: number }> } } };
    expect(src.properties.load.properties.route!.maxItems).toBe(16);
    expect(JSON.stringify(scenarioJsonSchema)).not.toContain('passThrough":{"type":"boolean"');
    // schema/scenario-v1.json is the described schema.
    const file = JSON.parse(readFileSync(new URL('../schema/scenario-v1.json', import.meta.url), 'utf8'));
    expect(nodeTypeSchema(file, 'source')).toEqual(src);
    expect(JSON.stringify(nodeTypeSchema(file, 'workstation'))).toEqual(ws);
  });
});
