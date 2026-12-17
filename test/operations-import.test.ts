import { describe, expect, it } from 'vitest';
import { type ImportOptions, importOperations, recordLinks, buildOperations, runOperations, validateOperations } from '../src/operations/index.js';
import { Simulation } from '../src/core/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const { readFileSync } = await ((m: string) => import(m) as Promise<Loose>)('node:fs');
const text = (f: string) => readFileSync(new URL(`../examples/operations/${f}`, import.meta.url), 'utf8') as string;
const scenario = () => JSON.parse(text('ship-waves.json')) as Loose;
const ops = () => JSON.parse(text('ship-waves-operations.json')) as Loose;
const doors = { D1: 'door-1', D2: 'door-2' };
const get = (o: ImportOptions, base: Loose = ops()) => importOperations(scenario(), base, o);
const TRUCKS = 'truck,door,arrival,leave by\nA,door-1,08:00,09:00\nB,DOOR-2,08:30,09:30\n';

describe('importOperations', () => {
  it('reads the example exports: each order leaves on the truck its rows name', () => {
    const base = ops();
    const r = get({ trucks: text('import/trucks.csv'), orders: text('import/orders.csv'), doors, start: '2026-03-02 06:00' }, base);
    expect(base).toEqual(ops());
    expect(r.problems).toEqual([]);
    expect(r.start).toBe('2026-03-02 06:00:00');
    expect([r.trucks, r.orders.orders]).toEqual([{ rows: 10, used: 8 }, 159]);
    expect(r.issues.map((i) => [i.file, i.line, i.used])).toEqual([['trucks', 10, false], ['trucks', 11, false], ['orders', 50, true], ['orders', 88, false], ['orders', 470, false]]);
    expect(r.ignored).toEqual({ trucks: ['Carrier'], orders: ['Customer Group'] });
    const { built, sim } = runOperations(scenario(), r.operations, { duration: 32000 });
    const named = new Map(r.operations.orders![0]!.list!.map((l) => [l.id, l.truck]));
    const records = built.shipping[0]!.records;
    expect(records).toHaveLength(159);
    for (const x of records) {
      if (named.get(x.order.ref) !== undefined) expect(x.truck, x.order.ref).toBe(named.get(x.order.ref));
      expect(x.left, x.order.ref).toBeDefined();
    }
    expect(sim.metrics.count('orders.created')).toBe(159);
  }, 60_000);

  it('keeps order numbers through to the links', () => {
    const r = get({ trucks: TRUCKS, orders: 'order,sku,time,truck\nSO-7,X,0,B\nSO-7,Y,0,B\n' });
    const sim = new Simulation({ seed: 1, dt: scenario().dt });
    const site = buildOperations(sim, scenario(), r.operations);
    const links = recordLinks(sim, { shipping: site.shipping });
    sim.run(35000);
    const got = links.related({ order: 'SO-7' });
    expect([got.trucks.map((t) => t.id), got.loads.length, got.skus]).toEqual([['B'], 1, ['X', 'Y']]);
  }, 60_000);

  it('reads times as they stand: dates, offsets, times of day and seconds', () => {
    const at = (rows: string, start?: string) => {
      const r = get({ trucks: `truck,door,arrival,leaveby\n${rows}\nZ,door-2,1,999999\n`, start });
      return [r.operations.docks!['door-1']!.appointments!.map((a) => [a.at, a.leaveBy]), r.issues.map((i) => i.message)];
    };
    expect(at('A,door-1,2026-03-02 08:00,2026-03-03T01:00')).toEqual([[[28800, 90000]], []]);
    expect(at('A,door-1,2026-03-02T08:00+02:00,2026-03-02T08:00Z')).toEqual([[[21600, 28800]], []]);
    expect(at('A,door-1,08:00,09:00:30')).toEqual([[[28800, 32430]], []]);
    expect(at('A,door-1,08:00,2026-03-02 09:00', '2026-03-02 06:00')).toEqual([[[7200, 10800]], []]);
    expect(at('A,door-1,60,120.5')).toEqual([[[60, 120.5]], []]);
    for (const bad of ['02/03/2026 08:00', '2026-02-30', '25:00', 'soon']) expect(at(`A,door-1,${bad},99999`)[1], bad).toHaveLength(1);
    expect(at('A,door-1,05:00,09:00', '2026-03-02 06:00')[1]).toEqual([expect.stringMatching(/before the start \(2026-03-02 06:00\)/)]);
  });

  it('leaves out and names trucks a door can\'t take, and trucks listed twice', () => {
    const r = get({ trucks: `${TRUCKS}C,door-1,10:00,11:00\nA,door-1,12:00,13:00\n,door-1,12:00,13:00\nE,,12:00,13:00\n`.replace('leave by\n', 'leave by,pallets,direction\n').replace('11:00\n', '11:00,500,\n') });
    expect(r.trucks).toEqual({ rows: 6, used: 2 });
    expect(r.issues.map((i) => `${i.line} ${i.message}`)).toEqual([
      expect.stringMatching(/^4 truck "C": loads must be at most .* 80/),
      '5 truck "A" is already on line 2',
      '6 has no truck',
      expect.stringMatching(/^7 has no door/),
    ]);
    const way = get({ trucks: 'truck,door,arrival,leave by,direction\nA,door-1,1,2,in\nB,door-1,1,2,out\nC,door-2,1,2,sideways\nD,door-2,1,2,Shipping\n' });
    expect(way.trucks.used).toBe(2);
    expect(way.issues.map((i) => i.line)).toEqual([2, 4]);
    expect(way.problems).toEqual([]);
  });

  it('says what is still wrong as a whole, and refuses files it can\'t read', () => {
    const one = get({ trucks: 'truck,door,arrival,leave by\nA,door-1,1,2\n' });
    expect(one.problems.map((p) => p.message).join()).toMatch(/"door-2" has no booked truck/);
    expect(() => get({})).toThrow(/trucks, orders or both/);
    expect(() => get({ trucks: '' })).toThrow(/empty/);
    expect(() => get({ trucks: 'a,b\n1,2\n' })).toThrow(/no truck column/);
    expect(() => get({ trucks: 'truck,door,arrival\n"A,door-1,1\n' })).toThrow(/line 2: a quoted field is never closed/);
    expect(() => get({ trucks: TRUCKS, columns: { trucks: { door: 'Ramp' } } })).toThrow(/no column "Ramp"/);
    expect(() => get({ trucks: TRUCKS, start: '08:00' })).toThrow(/start must be a date/);
    expect(() => get({ orders: 'order,sku\n1,X\n', area: 'nowhere' })).toThrow(/no pick area "nowhere"/);
    const other = get({ trucks: 'Ramp;truck;Wann\ndoor-1;A;5\n', columns: { trucks: { door: 'Ramp', at: 'Wann' } } });
    expect(other.operations.docks!['door-1']!.appointments).toEqual([{ id: 'A', at: 5 }]);
  });
});

describe('orders given as a list', () => {
  it('are checked: no rate beside a list, no number twice, only trucks that are booked to load', () => {
    const check = (o: Loose) => {
      const x = ops();
      x.orders = [{ area: 'picks', shipping: 'ship', ...o }];
      return validateOperations(x, scenario()).map((i) => i.path);
    };
    expect(check({ list: [{ at: 0, skus: ['A'], truck: 'north-1' }, { at: 5, skus: ['A', 'B'] }] })).toEqual([]);
    expect(check({ list: [], rate: 5 })).toEqual(['orders[0].rate']);
    expect(check({ list: [{ id: '2', at: 0, skus: ['A'] }, { at: 0, skus: ['A'] }] })).toEqual(['orders[0].list[1].id']);
    expect(check({ list: [{ at: 0, skus: [], truck: 'x' }] })).toEqual(['orders[0].list[0].skus', 'orders[0].list[0].truck']);
    expect(check({})).toEqual(['orders[0].rate', 'orders[0].skus']);
  });

  it('a truck waits for an order that names it and comes in late', () => {
    const x = ops();
    // Far inside every service's lead, so without the name it would go on a later truck.
    x.orders = [{ area: 'picks', shipping: 'ship', list: [{ id: 'early', at: 0, skus: ['A'], truck: 'north-1' }, { id: 'late', at: 5000, skus: ['B'], truck: 'north-1' }] }];
    x.shipping[0].waves = undefined;
    const { built } = runOperations(scenario(), x, { duration: 9000 });
    expect(built.shipping[0]!.records.map((r) => [r.order.ref, r.truck, r.left !== undefined])).toEqual([['early', 'north-1', true], ['late', 'north-1', true]]);
  }, 60_000);
});
