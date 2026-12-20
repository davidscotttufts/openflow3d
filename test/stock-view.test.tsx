// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StorageAisle } from '../src/core/index.js';
import { operationsTimeline, runOperations, stockState, validateOperations } from '../src/operations/index.js';
import { StockView } from '../src/operations/react/index.js';
import { STOCK_COLORS } from '../src/operations/stock-look.js';
import { stockColors } from '../src/operations/three.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const aisle = (id: string, z: number, depth: 1 | 2): Loose => ({ type: 'aisle', id, position: [0, 0, z], levels: 4, bays: 10, depth, output: 'sink', fill: { share: 0.5, skus: 8 } });
const site = (): Loose => ({ version: 1, duration: 1800, nodes: [aisle('a1', 0, 1), aisle('a2', 6, 2), { type: 'sink', id: 'sink' }] });
const ops = (hold: Loose[]): Loose => ({ operations: 1, stock: { a1: { hold } } });
const built = (o: Loose, s = site()) => operationsTimeline(s, o, { seed: 3 }).context;
const of = (b: Loose, id: string): StorageAisle => b.nodes.get(id);

afterEach(cleanup);

describe('stock held back', () => {
  it('marks a share or some items, the same ones each time, and changes nothing else', () => {
    const o = ops([{ reason: 'damaged', share: 0.1 }, { reason: 'check', skus: ['SKU-0002'] }]);
    const s = stockState(built(o));
    expect(s.aisles[0]).toMatchObject({ id: 'a1', places: 80, stored: 40, free: 40 });
    expect(s.aisles[0]!.held.damaged).toBe(4);
    const item = s.items.find((i) => i.sku === 'SKU-0002')!;
    expect(item.held).toBeGreaterThan(0);
    expect(item.held).toBeLessThan(item.stored); // a2 has some too
    expect(s.aisles[1]!.held).toEqual({});
    expect(stockState(built(o))).toEqual(s);
    const none = stockState(built({ operations: 1 }));
    expect(none.items.map((i) => [i.sku, i.stored])).toEqual(s.items.map((i) => [i.sku, i.stored]));
  });

  it('isn\'t picked, until it may be', () => {
    const b = built(ops([{ reason: 'check', skus: ['SKU-0002'], until: 600 }]));
    const a = of(b, 'a1');
    const want = (l: Loose) => l.data.sku === 'SKU-0002';
    expect(a.available().some(want)).toBe(false);
    expect(a.retrieveWhere(want)).toBeNull();
    const held = a.slots.find((l) => l && want(l))!;
    expect(a.heldFor(held)).toBe('check');
    a.sim.run(601);
    expect(a.heldFor(held)).toBeUndefined();
    expect(a.retrieveWhere(want)).not.toBeNull();
  });

  it('counts as out of stock for orders, which are passed over and picked later', () => {
    const s = site();
    s.nodes = [{ ...aisle('a1', 0, 1), output: 'out', fill: { count: 40, skus: 2 } }, { type: 'track', id: 'out', path: { start: [-1.2, 0.8, 0], heading: 180, segments: [{ straight: 7 }] }, exits: ['desk'] }, { type: 'station', id: 'desk', position: [-8.2, 0.8, 0], processTime: 5, output: 'sink' }, { type: 'sink', id: 'sink' }];
    s.demand = [{ type: 'orders', rate: 60, skus: { count: 2 }, release: { from: ['a1'], to: ['desk'] } }];
    const picked = (o: Loose, until: number) => {
      const r = runOperations(s, o, { duration: until });
      return r.sim.metrics.count('desk.processed');
    };
    const all = picked({ operations: 1 }, 900);
    const some = picked(ops([{ reason: 'check', skus: ['SKU-0001'] }]), 900);
    expect(all).toBeGreaterThan(5);
    expect(some).toBeGreaterThan(0);
    expect(some).toBeLessThan(all);
    expect(picked(ops([{ reason: 'check', skus: ['SKU-0001'], until: 300 }]), 900)).toBeGreaterThan(some);
  });

  it('is checked', () => {
    const says = (stock: Loose, s = site()) => validateOperations({ operations: 1, stock }, s).map((i) => `${i.path}: ${i.message}`).join('\n');
    expect(says({ a1: { hold: [{ reason: 'x', share: 0.1 }] } })).toBe('');
    expect(says({ sink: { hold: [] } })).toMatch(/stock\.sink: "sink" is a sink; expected an aisle/);
    expect(says({ a1: { hold: [{ reason: 'x' }] } })).toMatch(/needs either share or skus/);
    expect(says({ a1: { hold: [{ reason: 'x', share: 2 }] } })).toMatch(/hold\[0\]\.share: must be a number from 0 to 1/);
    expect(says({ a1: { hold: [{ share: 0.1 }] } })).toMatch(/reason: is required/);
    const empty = site();
    delete empty.nodes[0].fill;
    expect(says({ a1: { hold: [{ reason: 'x', share: 0.1 }] } }, empty)).toMatch(/holds nothing/);
  });
});

describe('stockState', () => {
  it('has every load in the cell of its place', () => {
    const b = built(ops([{ reason: 'damaged', share: 0.2 }]));
    const sku = 'SKU-0001';
    for (const s of stockState(b, { item: sku }).aisles) {
      const a = of(b, s.id);
      const all = s.sides.flat();
      expect(all).toHaveLength(80);
      const sum = (k: 'stored' | 'held' | 'item') => all.reduce((n, c) => n + c[k], 0);
      expect(sum('stored')).toBe(a.stored);
      expect(sum('held')).toBe(s.held.damaged ?? 0);
      expect(sum('item')).toBe(s.item);
      expect(s.item).toBe(a.slots.filter((l) => l?.data.sku === sku).length);
      const slot = a.slots.findIndex((l) => l);
      const p = a.slotAddress(slot);
      expect(s.sides[p.side < 0 ? 0 : 1][p.level * a.bays + p.bay]!.stored).toBeGreaterThan(0);
    }
  });
});

describe('<StockView> and stockColors', () => {
  it('finds an item, and tells once', () => {
    const b = built(ops([{ reason: 'damaged', share: 0.1 }]));
    const told = vi.fn();
    render(<StockView site={b} onItem={told} />);
    expect(screen.getByText(/50% full: 40 of 80 places, 40 free · 4 damaged/)).toBeTruthy();
    expect(screen.getAllByRole('img')).toHaveLength(4);
    const field = screen.getByLabelText('Find an item');
    fireEvent.change(field, { target: { value: 'SKU-00' } });
    expect(told).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: 'SKU-0002' } });
    expect(told.mock.calls).toEqual([['SKU-0002']]);
    expect(screen.getByRole('status').textContent).toMatch(/^SKU-0002: \d+ in stock.*, in 2 aisles$/);
    fireEvent.change(field, { target: { value: '' } });
    expect(told).toHaveBeenLastCalledWith(undefined);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('fills each place with what is in it: held back, looked for, and the rest', () => {
    // Held back for being damaged are loads of any item, so some of the one looked for and some of others.
    const b = built(ops([{ reason: 'damaged', share: 0.3 }]));
    const item = stockState(b).items.find((i) => i.held && i.stored > i.held)!.sku;
    const { container, rerender } = render(<StockView site={b} item={null} />);
    /** Loads drawn in each colour on both sides of the first aisle, where a place holds one. */
    const drawn = () => {
      const n: Record<string, number> = {};
      for (const r of [...container.querySelectorAll('svg')].slice(0, 2).flatMap((s) => [...s.querySelectorAll('g > rect:not([stroke])')])) {
        const k = r.getAttribute('fill')!.replace(/^url.*/, 'held');
        n[k] = (n[k] ?? 0) + Number(r.getAttribute('height')) / 8;
      }
      return n;
    };
    const hex = (k: keyof typeof STOCK_COLORS) => `#${STOCK_COLORS[k].toString(16)}`;
    const all = stockState(b).aisles[0]!;
    expect(drawn()).toEqual({ held: all.held.damaged, [hex('stock')]: all.stored - all.held.damaged! });
    rerender(<StockView site={b} item={item} />);
    const cells = stockState(b, { item }).aisles[0]!.sides.flat();
    const sum = (k: 'item' | 'itemHeld') => cells.reduce((x, c) => x + c[k], 0);
    expect(sum('itemHeld')).toBeGreaterThan(0);
    expect(sum('itemHeld')).toBeLessThan(all.held.damaged!);
    expect(drawn()).toEqual({ held: sum('itemHeld'), [hex('item')]: sum('item') - sum('itemHeld'), [hex('faded')]: all.stored - sum('item') });
  });

  it('draws a big rack with several places in a box', () => {
    const s = site();
    s.nodes = [{ ...aisle('a1', 0, 1), levels: 50, bays: 300 }, { type: 'sink', id: 'sink' }];
    const { container } = render(<StockView site={built({ operations: 1 }, s)} />);
    expect(container.querySelectorAll('svg')[0]!.querySelectorAll('g').length).toBeLessThanOrEqual(60 * 24);
    expect(screen.getByText(/15000 of 30000 places/)).toBeTruthy();
  });

  it('says so without storage aisles', () => {
    render(<StockView site={built({ operations: 1 }, { version: 1, nodes: [{ type: 'sink', id: 'sink' }] })} />);
    expect(screen.getByText('No storage aisles')).toBeTruthy();
  });

  it('colours what is in the racks, and nothing else', () => {
    const b = built(ops([{ reason: 'damaged', share: 0.1 }]));
    const a = of(b, 'a1');
    let item: string | undefined;
    const color = stockColors(() => item);
    const loads = a.slots.filter((l) => l) as Loose[];
    const held = loads.find((l) => a.heldFor(l));
    const fine = loads.find((l) => !a.heldFor(l));
    expect(color(held)).not.toBe(color(fine));
    item = fine.data.sku;
    const other = loads.find((l) => l.data.sku !== item);
    expect([color(fine), color(other)]).toEqual([STOCK_COLORS.item, STOCK_COLORS.faded]);
    item = held.data.sku;
    expect(color(held)).toBe(STOCK_COLORS.held);
    item = undefined;
    expect([color(fine), color(held)]).toEqual([STOCK_COLORS.stock, STOCK_COLORS.held]);
    expect(color(a.sim.createLoad({ kind: 'tote' }))).toBeUndefined();
  });
});
