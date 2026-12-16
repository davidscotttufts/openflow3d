import { describe, expect, it } from 'vitest';
import { Simulation, Crew, Fleet, Sink, Station, vec3 } from '../src/core/index.js';
import { activitiesCSV, buildOperations, recordActivities } from '../src/operations/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { readFileSync } = await ((m: string) => import(m) as Promise<any>)('node:fs');
const example = (n: string) => ['', '-operations'].map((s) => JSON.parse(readFileSync(new URL(`../examples/operations/${n}${s}.json`, import.meta.url), 'utf8')));
const built = (n: string) => {
  const [scenario, ops] = example(n);
  const sim = new Simulation({ seed: scenario.seed, dt: scenario.dt, streams: scenario.streams });
  return { sim, site: buildOperations(sim, scenario, ops) };
};

describe('recordActivities', () => {
  it('records a person\'s task with its wait, walk and work', () => {
    const sim = new Simulation({ seed: 1, dt: 0.1 });
    const crew = new Crew(sim, { id: 'crew', home: vec3(0, 0, 0), speed: 1 });
    const log = recordActivities(sim);
    crew.request({ at: vec3(10, 0, 0), work: 5, from: 'a', about: { order: 3, sku: 'X' } });
    crew.request({ at: vec3(10, 0, 4), work: 2, from: 'b' });
    sim.run(12);
    expect(log.at(4).map((r) => [r.place, r.doing])).toEqual([['a', 'travel']]);
    expect(log.at(11).map((r) => [r.place, r.doing])).toEqual([['a', 'handling']]);
    expect(log.rows()[0]).not.toHaveProperty('end');
    sim.run(40);
    const [a, b] = log.rows();
    expect(a).toMatchObject({ id: 1, kind: 'task', actor: 'crew/person/0', place: 'a', orders: ['3'], sku: 'X', asked: 0, start: 0, end: 15, travel: 10, handling: 5 });
    expect(b!.asked).toBe(0);
    expect(b!.start).toBeCloseTo(15, 6);
    expect(b!.travel).toBeCloseTo(4, 6);
    expect(b!.handling).toBeCloseTo(2, 6);
    expect(log.rows({ order: 3 })).toHaveLength(1);
    expect(log.rows({ from: 15, to: 16 }).map((r) => r.place)).toEqual(['b']);
    expect(log.rows({ actor: 'crew' })).toHaveLength(2);
    expect(log.rows({ actor: 'cre' })).toHaveLength(0);
  });

  it('records a vehicle\'s move, and one given up when it fails', () => {
    const sim = new Simulation({ seed: 1, dt: 0.1 });
    const out = new Sink(sim, { id: 'out', position: vec3(20, 0, 0) });
    const f = new Fleet(sim, { id: 'amr', waypoints: { a: vec3(0, 0, 0), b: vec3(10, 0, 0), c: vec3(20, 0, 0) }, lanes: [['a', 'b'], ['b', 'c']], vehicles: 1, homes: ['a'], speed: 1, handlingTime: 3 });
    const from = f.addPickup({ id: 'in', at: 'b' });
    f.addDropoff({ id: 'drop', at: 'c', output: out });
    const log = recordActivities(sim);
    from.accept(sim.createLoad({ kind: 'tote', data: { order: 9 } }));
    sim.run(5);
    f.setPartDown('vehicle', 0, true);
    sim.run(5);
    f.setPartDown('vehicle', 0, false);
    sim.run(60);
    const rows = log.rows({ kind: 'move' });
    expect(rows.map((r) => r.dropped ?? false)).toEqual([true, false]);
    expect(rows[1]).toMatchObject({ actor: 'amr/vehicle/0', place: 'in', to: 'drop', loadKind: 'tote', orders: ['9'] });
    expect(rows[1]!.handling).toBeCloseTo(6, 0);
    expect(rows[1]!.travel + rows[1]!.handling).toBeCloseTo(rows[1]!.end! - rows[1]!.start, 6);
    expect(log.rows({ order: 9 })).toHaveLength(1);
  });

  it('records a station\'s work, with and without an operator', () => {
    const sim = new Simulation({ seed: 1, dt: 0.1 });
    const crew = new Crew(sim, { id: 'crew', home: vec3(0, 0, 0) });
    const plain = new Station(sim, { id: 'plain', position: vec3(0, 0, 0), processTime: 4 });
    const manned = new Station(sim, { id: 'manned', position: vec3(5, 0, 0), processTime: 4, crew });
    const log = recordActivities(sim);
    plain.accept(sim.createLoad());
    const l = sim.createLoad();
    manned.accept(l);
    sim.run(60);
    expect(log.rows({ actor: 'plain' })).toMatchObject([{ kind: 'process', start: 0, end: 4, travel: 0, handling: 4 }]);
    expect(log.rows({ load: l.id }).map((r) => r.kind).sort()).toEqual(['process', 'task']);
  });

  it('keeps the newest tasks within maxRows and refuses bad options', () => {
    const sim = new Simulation({ seed: 1, dt: 0.1 });
    const s = new Station(sim, { id: 's', position: vec3(0, 0, 0), processTime: 1 });
    const log = recordActivities(sim, { maxRows: 3 });
    for (let i = 0; i < 8; i++) sim.at(i * 2, () => s.accept(sim.createLoad()));
    sim.run(30);
    expect([log.dropped, log.rows().map((r) => r.id)]).toEqual([5, [6, 7, 8]]);
    log.stop();
    s.accept(sim.createLoad());
    sim.run(5);
    expect(log.rows()).toHaveLength(3);
    expect(() => recordActivities(sim, { maxRows: 0 })).toThrow(/maxRows/);
    expect(() => recordActivities(sim, { rows: 1 } as never)).toThrow(/rows/);
    expect(() => log.rows({ who: 'x' } as never)).toThrow(/who/);
  });

  for (const name of ['person-to-goods', 'ship-waves', 'forklift-crew'])
    it(`agrees with the figures of ${name} and doesn't change them`, () => {
      const plain = built(name);
      plain.sim.run(7200);
      const { sim, site } = built(name);
      const log = recordActivities(sim);
      sim.run(7200);
      expect(site.kpis.map((k) => k.value(sim))).toEqual(plain.site.kpis.map((k) => k.value(plain.sim)));
      const rows = log.rows();
      expect(rows.length).toBeGreaterThan(50);
      // Nobody does two things at once, and the two parts add up.
      const last = new Map<string, number>();
      for (const r of rows) {
        expect(r.travel + r.handling).toBeCloseTo((r.end ?? sim.time) - r.start, 6);
        if (r.kind === 'process') continue;
        expect(r.start, r.actor).toBeGreaterThanOrEqual((last.get(r.actor) ?? 0) - 1e-9);
        last.set(r.actor, r.end ?? Infinity);
      }
      // Walking in the log is the walking the crews count, less walks still under way.
      for (const crew of [...site.nodes.values()].filter((n) => n instanceof Crew)) {
        const w = sim.metrics.stat(`${crew.id}.walkTime`);
        const walked = log.rows({ actor: crew.id }).filter((r) => r.end !== undefined || r.handling > 0).reduce((s, r) => s + r.travel, 0);
        expect(walked).toBeCloseTo(w.mean * w.count, 3);
      }
      for (const a of site.pickAreas) expect(log.rows({ kind: 'task', place: a.id }).filter((r) => r.sku !== undefined && r.end !== undefined)).toHaveLength(sim.metrics.count(`${a.id}.lines`));
      const csv = activitiesCSV(rows).trimEnd().split('\n');
      expect(csv).toHaveLength(rows.length + 1);
      expect(new Set(csv.map((l) => l.split(',').length))).toEqual(new Set([15]));
    }, 60_000);
});
