import { describe, expect, it } from 'vitest';
import {
  type Load,
  OrderStream,
  Path,
  PickRelease,
  RateProfile,
  Rng,
  Simulation,
  Sink,
  SkuSampler,
  Station,
  StorageAisle,
  buildScenario,
  failures,
  historyCSV,
  KpiRecorder,
  monitor,
  runScenario,
  sample,
  toCSV,
  validateScenario,
  vec3,
} from '../src/core/index.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';
import { fulfilmentCentreSpec } from '../examples/scenarios/fulfilment-centre.js';
import { inChild } from './helpers/child.js';
import { runScenarioYielding } from './helpers/yielding.js';

describe('distributions', () => {
  it('samples within bounds and near the mean', () => {
    const rng = new Rng(3);
    const n = 20000;
    let su = 0;
    let se = 0;
    let st = 0;
    for (let i = 0; i < n; i++) {
      const u = sample({ uniform: [2, 4] }, rng);
      expect(u >= 2 && u < 4).toBe(true);
      su += u;
      se += sample({ exp: 5 }, rng);
      const t = sample({ triangular: [1, 2, 6] }, rng);
      expect(t >= 1 && t <= 6).toBe(true);
      st += t;
    }
    expect(su / n).toBeCloseTo(3, 1);
    expect(se / n).toBeCloseTo(5, 0);
    expect(st / n).toBeCloseTo(3, 1);
    expect(sample({ choice: [[7, 1]] }, rng)).toBe(7);
  }, 60_000); // about a second alone, past the 5 s default under load
});

describe('RateProfile', () => {
  it('interpolates and wraps over midnight', () => {
    const p = new RateProfile([
      [6, 100],
      [12, 400],
      [22, 100],
    ]);
    expect(p.rateAt(9 * 3600)).toBeCloseTo(250);
    expect(p.rateAt(12 * 3600)).toBeCloseTo(400);
    // 22:00 -> 06:00 is flat at 100 (both ends 100).
    expect(p.rateAt(2 * 3600)).toBeCloseTo(100);
    expect(p.rateAt(26 * 3600)).toBeCloseTo(100);
  });

  it('produces about the right number of arrivals', () => {
    const p = new RateProfile(600);
    const rng = new Rng(5);
    let t = 0;
    let n = 0;
    while ((t = p.next(t, rng)) < 10 * 3600) n++;
    expect(n / 10).toBeGreaterThan(560);
    expect(n / 10).toBeLessThan(640);
  });

  it('follows a peak', () => {
    const p = new RateProfile([
      [0, 0],
      [12, 1200],
      [23.99, 0],
    ]);
    const rng = new Rng(1);
    const byHour = new Array(24).fill(0);
    let t = 0;
    while ((t = p.next(t, rng)) < 24 * 3600) byHour[Math.floor(t / 3600)]++;
    expect(byHour[12]).toBeGreaterThan(byHour[3] * 3);
  });
});

describe('SkuSampler', () => {
  it('zipf makes the first SKUs the most popular', () => {
    const s = new SkuSampler({ count: 100, zipf: 1 });
    const rng = new Rng(2);
    const c = new Array(100).fill(0);
    for (let i = 0; i < 20000; i++) c[s.draw(rng)]++;
    expect(c[0]).toBeGreaterThan(c[9] * 5);
    expect(c[0] / 20000).toBeCloseTo(1 / 5.187, 1); // 1 / H(100)
  });
});

describe('failures and rerouting', () => {
  function fork() {
    const sim = new Simulation();
    const sink = new Sink(sim, { id: 'sink' });
    const join = sim.track({ id: 'join', path: Path.line(vec3(6, 0, 0), vec3(8, 0, 0)) }).connect(sink);
    const a = sim.track({ id: 'a', path: Path.line(vec3(2, 0, 0), vec3(6, 0, 0)) }).connect(join);
    const b = sim.track({ id: 'b', path: Path.from(vec3(2, 0, 0)).straight(1).arc(1, 90).arc(1, -90).straight(1).build() }).connect(join);
    const head = sim.track({ id: 'head', path: Path.line(vec3(0, 0, 0), vec3(2, 0, 0)) }).connect(a, b);
    return { sim, head, a, b };
  }

  it('routes around a failed conveyor and back when repaired', () => {
    const { sim, head, a, b } = fork();
    const f = failures(sim);
    f.schedule('a', 0, 30);
    const seen = { a: 0, b: 0 };
    for (let i = 0; i < 20; i++)
      sim.schedule(i * 3, () => {
        if (head.canAccept({ length: 0.6 })) head.accept(sim.createLoad({ dest: 'sink' }));
      });
    const watch = () => {
      for (const l of a.loads) l.data.via = 'a';
      for (const l of b.loads) l.data.via = 'b';
      sim.schedule(0.5, watch);
    };
    sim.on('availability', () => {});
    watch();
    const via: string[] = [];
    (sim.node('sink') as Sink as unknown as { opts: { onConsume?: (l: Load) => void } }).opts.onConsume = (l) => {
      via.push(String(l.data.via));
      seen[l.data.via as 'a' | 'b']++;
    };
    sim.run(120);
    expect(via.length).toBe(20);
    expect(seen.b).toBeGreaterThan(0); // used the detour while a was down
    expect(via.slice(-3)).toEqual(['a', 'a', 'a']); // back on the short route after repair
    expect(f.downtime('a')).toBeCloseTo(30);
    expect(f.log.map((e) => e.down)).toEqual([true, false]);
  });

  it('rejects unknown targets', () => {
    const { sim } = fork();
    expect(() => failures(sim).set('nope', true)).toThrow(/unknown node/);
  });
});

function gtpRig(opts: { stations?: number; levels?: number; depth?: 1 | 2; lifts?: 1 | 2 } = {}) {
  const sim = new Simulation({ seed: 4 });
  const sink = new Sink(sim, { id: 'sink' });
  const back = sim.track({ id: 'back', path: Path.line(vec3(20, 0.8, 3), vec3(-4, 0.8, -0.4)), speed: 2 });
  const aisle = new StorageAisle(sim, { id: 'aisle', position: vec3(), levels: opts.levels ?? 4, bays: 10, depth: opts.depth, lifts: opts.lifts ?? 2 });
  back.connect(aisle);
  const stations = Array.from({ length: opts.stations ?? 2 }, (_, i) => new Station(sim, { id: `st${i + 1}`, position: vec3(6 + i * 3, 0.8, 2), processTime: 5, output: back }));
  const spurs = stations.map((s, i) => sim.track({ id: `spur${i + 1}`, path: Path.line(vec3(6 + i * 3, 0.8, 0.4), vec3(6 + i * 3, 0.8, 2)) }).connect(s));
  let prev = sim.track({ id: 'out', path: Path.line(vec3(-1, 0.8, 0.4), vec3(6, 0.8, 0.4)), speed: 2 });
  aisle.output = prev;
  for (let i = 0; i < stations.length; i++) {
    const next = i + 1 < stations.length ? sim.track({ id: `main${i + 2}`, path: Path.line(vec3(6 + i * 3, 0.8, 0.4), vec3(9 + i * 3, 0.8, 0.4)), speed: 2 }) : null;
    prev.connect(spurs[i]!, ...(next ? [next] : [sink]));
    if (next) prev = next;
  }
  aisle.fill(Math.floor(aisle.slotCount * 0.6), (i) => ({ kind: 'tote', data: { sku: `S${i % 20}` } }));
  const release = new PickRelease(sim, { storage: [aisle], stations, wip: 2 });
  return { sim, aisle, stations, release };
}

describe('PickRelease and orders', () => {
  it('picks every line and completes orders', () => {
    const { sim, release } = gtpRig();
    new OrderStream(sim, { rate: 300, lines: 2, skus: { count: 20 }, skuName: (i) => `S${i}`, onOrder: (o) => release.add(o), limit: 40 });
    sim.run(3600);
    expect(sim.metrics.count('release.lines')).toBe(80);
    expect(sim.metrics.count('orders.completed')).toBe(40);
    expect(sim.metrics.stat('orders.cycleTime').mean).toBeGreaterThan(5);
  });

  it('redirects work away from a failed station', () => {
    const { sim, release, stations } = gtpRig();
    new OrderStream(sim, { rate: 600, lines: 1, skus: { count: 20 }, skuName: (i) => `S${i}`, onOrder: (o) => release.add(o) });
    failures(sim).schedule('st1', 600, 1200);
    sim.run(600);
    const before = sim.metrics.count('st1.processed');
    sim.run(1200);
    // Down: st1 only finishes totes already on its spur; st2 carries the rest.
    expect(sim.metrics.count('st1.processed') - before).toBeLessThanOrEqual(3);
    expect(stations[1]!.utilisation()).toBeGreaterThan(stations[0]!.utilisation());
    sim.run(600);
    expect(sim.metrics.count('st1.processed')).toBeGreaterThan(before + 10); // back after repair
  });

  it('a failed shuttle level stops only that level; queued retrievals are reissued', () => {
    const { sim, aisle, release } = gtpRig();
    new OrderStream(sim, { rate: 900, lines: 1, skus: { count: 20 }, skuName: (i) => `S${i}`, onOrder: (o) => release.add(o) });
    sim.run(300);
    failures(sim).set('aisle/shuttle/1', true);
    const busyBefore = aisle.shuttleBusyTime(1);
    sim.run(900);
    expect(aisle.shuttleBusyTime(1) - busyBefore).toBeLessThan(30); // at most its last task
    expect(aisle.pendingRetrievals().every((l) => aisle.levelOf(l) !== 1)).toBe(true);
    // Still picking. The rate over these 10 minutes swings with small timing changes (204 to 462 lines/h when the
    // shuttle handling and lift acceleration defaults moved); with no level down it is about 480.
    expect(sim.metrics.ratePerHour('release.lines', sim.time, 600)).toBeGreaterThan(150);
  });

  it('when a lift fails the other serves both directions', () => {
    const { sim, aisle, release } = gtpRig();
    new OrderStream(sim, { rate: 600, lines: 1, skus: { count: 20 }, skuName: (i) => `S${i}`, onOrder: (o) => release.add(o) });
    failures(sim).set('aisle/lift/0', true); // the inbound lift
    sim.run(1800);
    expect(aisle.liftStates()[1]!.role).toBe('both');
    expect(sim.metrics.count('aisle.stored')).toBeGreaterThan(20); // totes still get back in
    expect(sim.metrics.count('release.lines')).toBeGreaterThan(50);
    expect(aisle.liftStates()[0]!.y).toBeCloseTo(0); // parked
  });
});

describe('several aisles on one loop', () => {
  const spec = fulfilmentCentreSpec({ aisles: 3, levels: 4, bays: 10, stations: 3, caseHall: false, ordersPerHour: 300 });

  it("returnTo 'origin' sends every picked tote back to the aisle it came from", () => {
    expect(validateScenario(spec)).toEqual([]);
    const sim = new Simulation({ seed: 2, recordHistory: true });
    const built = buildScenario(sim, spec);
    sim.run(1800);
    expect(sim.metrics.count('orders.completed')).toBeGreaterThan(100);
    // Every tote that was retrieved and stored again went back into the same aisle.
    const firstAisle = new Map<number, string>();
    let returned = 0;
    for (const row of sim.historyLog) {
      if (!row.at.startsWith('aisle')) continue;
      if (row.event === 'retrieved' && !firstAisle.has(row.load)) firstAisle.set(row.load, row.at);
      if (row.event === 'stored' && firstAisle.has(row.load)) {
        expect(row.at).toBe(firstAisle.get(row.load));
        returned++;
      }
    }
    expect(returned).toBeGreaterThan(100);
    expect(built.aisles.map((a) => a.stored).reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
  }, 60_000); // about a second alone, past the 5 s default under load

  it("rejects an unknown returnTo", () => {
    const bad = structuredClone(spec);
    (bad.demand![0]!.release as { returnTo: string }).returnTo = 'nearest';
    expect(validateScenario(bad).map((i) => i.path)).toContain('demand[0].release.returnTo');
  });
});

describe('double-deep storage', () => {
  it('never stores behind an occupied front slot, and relocates to reach a deep load', () => {
    const sim = new Simulation({ seed: 9 });
    const sink = new Sink(sim, { id: 'sink' });
    const out = sim.track({ id: 'out', path: Path.line(vec3(-1, 0.8, 0.4), vec3(-4, 0.8, 0.4)) }).connect(sink);
    const aisle = new StorageAisle(sim, { id: 'a', position: vec3(), levels: 1, bays: 4, depth: 2, output: out });
    // Fill the front of bay 0 on the left, deep behind it.
    const deep = sim.createLoad();
    const front = sim.createLoad();
    aisle.place(deep, aisle.slotIndex({ level: 0, side: -1, bay: 0, deep: 1 }));
    aisle.place(front, aisle.slotIndex({ level: 0, side: -1, bay: 0, deep: 0 }));
    expect(aisle.retrieve(deep)).toBe(true);
    sim.run(120);
    expect(sim.metrics.count('sink.consumed')).toBe(1);
    expect(sim.metrics.count('a.relocations')).toBe(1);
    expect(front.history.some((h) => h.event === 'relocated')).toBe(true);
    const at = aisle.locate(front);
    expect(at?.at).toBe('slot');
  });

  it('compacts a level whose only free slots are deep ones behind loads', () => {
    const sim = new Simulation();
    const aisle = new StorageAisle(sim, { id: 'a', position: vec3(), levels: 1, bays: 3, depth: 2 });
    // Every front slot taken, every deep slot free: nothing can be stored without moving a load back.
    for (let bay = 0; bay < 3; bay++) for (const side of [-1, 1] as const) aisle.place(sim.createLoad(), aisle.slotIndex({ level: 0, side, bay, deep: 0 }));
    const t = sim.track({ id: 'in', path: Path.line(vec3(-4, 0.8, -0.4), vec3(-1, 0.8, -0.4)) }).connect(aisle);
    for (let i = 0; i < 6; i++) sim.schedule(i * 2, () => t.canAccept({ length: 0.6 }) && t.accept(sim.createLoad()));
    sim.run(1200);
    // All but one slot: the last free slot on a level is kept for moving a front load aside.
    expect(aisle.stored).toBe(11);
    expect(sim.metrics.count('a.compactions')).toBeGreaterThan(0);
  });

  it('stores into the deep position first, only past an empty front', () => {
    const sim = new Simulation();
    const aisle = new StorageAisle(sim, { id: 'a', position: vec3(), levels: 1, bays: 2, depth: 2 });
    const t = sim.track({ id: 'in', path: Path.line(vec3(-4, 0.8, -0.4), vec3(-1, 0.8, -0.4)) }).connect(aisle);
    for (let i = 0; i < 8; i++) sim.schedule(i * 2, () => t.canAccept({ length: 0.6 }) && t.accept(sim.createLoad()));
    sim.run(600);
    // All but one slot: the last free slot on a level is kept for moving a front load aside.
    expect(aisle.stored).toBe(7);
    // In every bay side, deep filled whenever front is.
    for (let bay = 0; bay < 2; bay++)
      for (const side of [-1, 1] as const) {
        const f = aisle.slots[aisle.slotIndex({ level: 0, side, bay, deep: 0 })];
        const d = aisle.slots[aisle.slotIndex({ level: 0, side, bay, deep: 1 })];
        if (f) expect(d).toBeTruthy();
      }
  });
});

describe('scenario JSON', () => {
  it('a load spec keeps the equipment defaults it does not set', () => {
    // A palletizer given only a destination still makes 1.2 × 0.8 m loads of kind "pallet".
    const sim = new Simulation({ seed: 1 });
    const { nodes } = buildScenario(sim, {
      version: 1,
      nodes: [
        { type: 'palletizer', id: 'pal', position: [0, 0, 0], perLayer: 1, layers: 1, cycleTime: 1, output: 'out', pallet: { dest: 'out' } },
        { type: 'track', id: 'out', path: { start: [2, 0.5, 0], segments: [{ straight: 30 }] }, speed: 0.1 },
      ],
    });
    const pal = nodes.get('pal') as unknown as { accept(l: Load): void; canAccept(l: Load): boolean };
    const c = sim.createLoad({ kind: 'case', length: 0.4, width: 0.3, height: 0.25 });
    expect(pal.canAccept(c)).toBe(true);
    pal.accept(c);
    sim.run(10);
    const made = [...sim.loads].find((l) => l.kind !== 'case');
    expect(made?.kind).toBe('pallet');
    expect([made?.length, made?.width]).toEqual([1.2, 0.8]);
    expect(made?.dest).toBe('out');
  });
  it('the goods-to-person example validates and runs', () => {
    const spec = goodsToPersonSpec({ stations: 2 });
    expect(validateScenario(spec)).toEqual([]);
    const { sim, built } = runScenario(spec, { duration: 1800 });
    expect(built.stations.length).toBe(2);
    expect(sim.metrics.count('release.lines')).toBeGreaterThan(150);
    const k = Object.fromEntries(built.kpis.map((d) => [d.name, d.value(sim)]));
    expect(k['pick1 busy']).toBeGreaterThan(0.3);
    expect(k['Lines picked / h']).toBeGreaterThan(300);
  }, 60_000); // about a second alone, past the 5 s default under load

  it('survives a JSON round trip', () => {
    const spec = JSON.parse(JSON.stringify(goodsToPersonSpec()));
    expect(validateScenario(spec)).toEqual([]);
  });

  it('points at problems precisely', () => {
    const spec = goodsToPersonSpec({ stations: 2 }) as unknown as { nodes: Record<string, unknown>[]; failures?: unknown[] };
    const track = spec.nodes.find((n) => n.id === 'out')!;
    track.exits = ['spur1', 'mian2'];
    track.sped = 3;
    const station = spec.nodes.find((n) => n.id === 'pick1')!;
    station.processTime = { uniform: [10, 2] };
    spec.failures = [{ target: 'aisle/shuttle/99', at: 10 }, { target: 'pick2' }];
    const issues = validateScenario(spec);
    const byPath = Object.fromEntries(issues.map((i) => [i.path, i.message]));
    const ti = spec.nodes.indexOf(track);
    const si = spec.nodes.indexOf(station);
    expect(byPath[`nodes[${ti}].exits[1]`]).toMatch(/unknown node "mian2" \(did you mean "main2"\?\)/);
    expect(byPath[`nodes[${ti}].sped`]).toMatch(/did you mean "speed"/);
    expect(byPath[`nodes[${si}].processTime`]).toMatch(/min ≤ max/);
    expect(byPath['failures[0].target']).toMatch(/levels 0–7/);
    expect(byPath['failures[1]']).toMatch(/either at/);
  });

  it('accepts a warm-up and rejects a negative one', () => {
    const ok = { ...goodsToPersonSpec({ stations: 2 }), warmup: 600 };
    expect(validateScenario(ok)).toEqual([]);
    const bad = validateScenario({ ...goodsToPersonSpec({ stations: 2 }), warmup: -5 });
    expect(bad.map((i) => i.path)).toContain('$.warmup');
  });

  it('rejects duplicate ids and bad types', () => {
    const issues = validateScenario({
      version: 1,
      nodes: [
        { type: 'sink', id: 'x' },
        { type: 'sink', id: 'x' },
        { type: 'conveyer', id: 'y' },
      ],
    });
    expect(issues.map((i) => i.message).join('\n')).toMatch(/duplicate id "x"/);
    expect(issues.map((i) => i.message).join('\n')).toMatch(/did you mean "track"|must be one of/);
  });
});

describe('compare, monitor and export', () => {
  it('compares variants on the same seed', async () => {
    // In a child process (test/helpers/jobs/compare.ts): the two runs held the test worker for seconds under load.
    const cmp = await inChild<{ kpis: string[]; runs: { values: number[] }[]; table: string }>(new URL('./helpers/jobs/compare.ts', import.meta.url), 'twoVsFourStations');
    expect(cmp.kpis).toContain('Lines picked / h');
    const i = cmp.kpis.indexOf('Orders completed');
    expect(cmp.runs[1]!.values[i]!).toBeGreaterThanOrEqual(cmp.runs[0]!.values[i]!);
    const table = cmp.table;
    expect(table).toMatch(/2 stations \(baseline\)/);
    expect(table).toMatch(/%\)/);
  }, 120_000);

  it('same scenario, same numbers', async () => {
    // runScenario, letting the test worker answer as it runs.
    const a = (await runScenarioYielding(goodsToPersonSpec(), { duration: 900 })).sim.metrics.snapshot();
    const b = (await runScenarioYielding(goodsToPersonSpec(), { duration: 900 })).sim.metrics.snapshot();
    expect(a).toEqual(b);
  }, 60_000); // about a second alone, past the 5 s default under load

  it('monitor gives heat values in [0, 1]', () => {
    const sim = new Simulation({ seed: 7 });
    const built = buildScenario(sim, goodsToPersonSpec());
    const m = monitor(sim, { every: 5, window: 120 });
    sim.run(1200);
    const cong = m.heat('congestion');
    const util = m.heat('utilisation');
    expect(cong.size).toBe(built.tracks.length);
    for (const v of [...cong.values(), ...util.values()]) expect(v >= 0 && v <= 1).toBe(true);
    expect(util.get('pick1')).toBeGreaterThan(0.2);
    expect(util.has('aisle/lift/1')).toBe(true);
    expect(util.has('aisle/shuttle/7')).toBe(true);
  }, 60_000); // about a second alone, past the 5 s default under load

  it('records KPIs and exports CSV, with load histories', () => {
    const sim = new Simulation({ seed: 7, recordHistory: true });
    const built = buildScenario(sim, goodsToPersonSpec());
    const rec = new KpiRecorder(sim, built.kpis, 300);
    sim.run(1800);
    expect(rec.rows.length).toBe(6);
    const csv = rec.toCSV();
    expect(csv.split('\n')[0]).toBe(['t', ...built.kpis.map((k) => k.name)].join(','));
    expect(csv.split('\n').length).toBe(8); // header + 6 rows + trailing newline
    const hist = historyCSV(sim);
    expect(hist.startsWith('t,load,kind,at,event\n')).toBe(true);
    expect(hist).toMatch(/,retrieved\n/);
    expect(toCSV([{ a: 'x,"y"', b: 1 }])).toBe('a,b\n"x,""y""",1\n');
  }, 60_000); // about a second alone, past the 5 s default under load
});
