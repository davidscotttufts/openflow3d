import { describe, expect, it } from 'vitest';
import { Depalletizer, OrderStream, Palletizer, Simulation, Sink, vec3 } from '../src/core/index.js';
import { DockDoor, buildOperations, orderKey, recordActivities, recordLinks } from '../src/operations/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { readFileSync } = await ((m: string) => import(m) as Promise<any>)('node:fs');
const built = (n: string) => {
  const [scenario, ops] = ['', '-operations'].map((s) => JSON.parse(readFileSync(new URL(`../examples/operations/${n}${s}.json`, import.meta.url), 'utf8')));
  const sim = new Simulation({ seed: scenario.seed, dt: scenario.dt, streams: scenario.streams });
  return { sim, site: buildOperations(sim, scenario, ops) };
};

describe('recordLinks', () => {
  it('ties trucks, loads, orders and items of the shipping example together', () => {
    const plain = built('ship-waves');
    plain.sim.run(14400);
    const { sim, site } = built('ship-waves');
    const links = recordLinks(sim, { shipping: site.shipping });
    sim.run(14400);
    expect(site.kpis.map((k) => k.value(sim))).toEqual(plain.site.kpis.map((k) => k.value(plain.sim)));
    const plan = site.shipping[0]!;
    const gone = site.doors.flatMap((d) => d.visits).filter((v) => v.left !== undefined && v.loaded);
    expect(gone.length).toBeGreaterThan(1);
    for (const v of gone) {
      const r = links.related({ truck: v.id });
      expect(r.trucks.map((t) => t.visit)).toEqual([v]);
      expect(r.loads).toHaveLength(v.loaded);
      const shipped = plan.records.filter((x) => x.truck === v.id).map((x) => orderKey(x.order)).sort();
      expect(r.orders.map((o) => o.key).sort()).toEqual(shipped);
      expect(r.skus).toEqual([...new Set(r.orders.flatMap((o) => o.order.lines.map((l) => l.sku)))].sort());
      // And back up: its first order, load and item each find this truck.
      const o = r.orders[0]!;
      expect(o.shipping!.truck).toBe(v.id);
      for (const from of [{ order: o.key }, { load: r.loads[0]!.id }, { sku: o.order.lines[0]!.sku }]) expect(links.related(from).trucks.map((t) => t.id), JSON.stringify(from)).toContain(v.id);
      expect(links.related({ order: o.key }).orders).toHaveLength(1);
    }
  }, 60_000);

  it('follows pallets: the truck, the pallet, the cases taken off it and the pallet they are stacked on', () => {
    const sim = new Simulation({ seed: 1, dt: 0.1 });
    const out = new DockDoor(sim, { id: 'out', position: vec3(20, 0, 0), mode: 'outbound', maneuverTime: 10, appointments: [{ id: 'O', at: 0, loads: 1 }] });
    const pal = new Palletizer(sim, { id: 'pal', position: vec3(10, 0, 0), perLayer: 2, layers: 2, output: out });
    const de = new Depalletizer(sim, { id: 'de', position: vec3(5, 0, 0), cases: 4, output: pal, palletOutput: new Sink(sim, { id: 'empties', position: vec3(5, 0, 5) }) });
    new DockDoor(sim, { id: 'in', position: vec3(0, 0, 0), mode: 'inbound', output: de, maneuverTime: 10, appointments: [{ id: 'I', at: 5, loads: 1, load: { kind: 'pallet', length: 1.2, width: 0.8, height: 1, data: { sku: 'A' } } }] });
    const links = recordLinks(sim);
    sim.run(600);
    const down = links.related({ truck: 'I' });
    expect(down.loads.map((l) => l.kind)).toEqual(['pallet', 'case', 'case', 'case', 'case']);
    expect(down.skus).toEqual(['A']);
    const up = links.related({ truck: 'O' });
    expect(up.loads.map((l) => l.kind)).toEqual(['case', 'case', 'case', 'case', 'pallet']);
    // One case knows both trucks and both pallets, but not its neighbours.
    const one = links.related({ load: down.loads[1]!.id });
    expect(one.trucks.map((t) => t.id).sort()).toEqual(['I', 'O']);
    expect(one.loads).toHaveLength(3);
    expect(links.related({ sku: 'A' }).trucks.map((t) => t.id)).toEqual(['I']);
  });

  it('tells orders of two streams apart, in the links and in the record of tasks', () => {
    const sim = new Simulation({ seed: 1, dt: 0.1 });
    const links = recordLinks(sim);
    for (const id of ['web', 'shop']) new OrderStream(sim, { id, rate: 60, skus: { count: 5 }, onOrder: () => {}, limit: 3 });
    sim.run(3600);
    expect(links.order('web/1')!.order).not.toBe(links.order('shop/1')!.order);
    expect(links.order('shop/1')!.order.stream).toBe('shop');
    expect(links.related({ order: 'shop/2' }).orders.map((o) => o.key)).toEqual(['shop/2']);
    const p = built('person-to-goods');
    const log = recordActivities(p.sim);
    p.sim.run(3600);
    const rows = log.rows({ order: 1 });
    expect(rows.length).toBeGreaterThan(0);
    const key = rows[0]!.orders.find((k) => k.endsWith('/1'))!;
    expect(key).toMatch(/^\w+\/1$/);
    expect(log.rows({ order: key }).length).toBeGreaterThan(0);
    expect(log.rows({ order: key.slice(0, -1) })).toEqual([]);
  }, 60_000);

  it('forgets the oldest past maxRecords, finds nothing for unknown ids, and refuses bad input', () => {
    const sim = new Simulation({ seed: 1, dt: 0.1 });
    const links = recordLinks(sim, { maxRecords: 3 });
    for (let i = 0; i < 5; i++) sim.createLoad();
    sim.run(1);
    expect([links.dropped, links.load(2), links.load(3)?.id]).toEqual([2, undefined, 3]);
    for (const from of [{ truck: 'x' }, { load: 1 }, { order: 9 }, { sku: 'x' }]) expect(links.related(from)).toEqual({ trucks: [], loads: [], orders: [], skus: [] });
    expect(() => links.related({} as never)).toThrow(/give one of/);
    expect(() => links.related({ truck: 'a', load: 1 } as never)).toThrow(/give one of/);
    expect(() => recordLinks(sim, { maxRecords: 0.5 })).toThrow(/maxRecords/);
    expect(() => recordLinks(sim, { max: 1 } as never)).toThrow(/max/);
  });
});
