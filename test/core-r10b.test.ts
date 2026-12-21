// Round 10, core: finding 4 (aisleChoice "rotate" uneven when only some aisles hold the item), finding 7
// (held stock counted as available went unnoticed by every test) and finding 8 (loads longer than a belt).
import { describe, expect, it } from 'vitest';
import { OrderStream, Path, PickRelease, Simulation, Sink, Source, Station, StorageAisle, vec3 } from '../src/core/index.js';
import type { Order } from '../src/core/index.js';

describe('aisleChoice "rotate"', () => {
  const run = (where: number[]) => {
    const sim = new Simulation({ seed: 1, dt: 0.1 });
    sim.on('warning', () => {});
    const k = new Sink(sim, { id: 'k' });
    const st = new Station(sim, { id: 's', position: vec3(-10, 0.8, 0), capacity: 20, processTime: 1, output: k });
    const got = [0, 0, 0, 0];
    const aisles = [0, 1, 2, 3].map((i) => new StorageAisle(sim, { id: `a${i}`, position: vec3(0, 0, i * 5), levels: 4, bays: 40, lifts: 1, output: st, onRetrieved: () => got[i]!++ }));
    aisles.forEach((a, i) => a.fill(250, () => ({ data: { sku: where.includes(i) ? 'SKU-0001' : 'other' } })));
    const rel = new PickRelease(sim, { id: 'r', storage: aisles, stations: [st], wip: 20 });
    new OrderStream(sim, { id: 'o', rate: 120, skus: { count: 1 }, onOrder: (o) => rel.add(o) });
    sim.run(7200);
    return got;
  };
  it('shares the lines evenly between the aisles that hold the item (it was 167 and 61)', () => {
    const [a, b, c, d] = run([0, 1]);
    expect(c! + d!).toBe(0);
    expect(Math.abs(a! - b!)).toBeLessThanOrEqual(2);
  });
  it('still shares them over every aisle when all hold it', () => {
    const got = run([0, 1, 2, 3]);
    expect(Math.max(...got) - Math.min(...got)).toBeLessThanOrEqual(2);
  });
});

describe('held stock', () => {
  it('is not counted as stock: its lines are passed over with a warning, and later lines still go', () => {
    const sim = new Simulation({ seed: 1, dt: 0.1 });
    const warnings: string[] = [];
    sim.on('warning', (e: { message: string }) => warnings.push(e.message));
    const k = new Sink(sim, { id: 'k' });
    const st = new Station(sim, { id: 's', position: vec3(-10, 0.8, 0), processTime: 1, output: k });
    const picked: string[] = [];
    const aisle = new StorageAisle(sim, { id: 'a', position: vec3(0, 0, 0), levels: 2, bays: 10, lifts: 1, output: st, onRetrieved: (l) => picked.push(l.data.sku as string) });
    aisle.fill(20, (i) => ({ data: { sku: i < 10 ? 'HELD' : 'FREE' } }));
    for (const l of aisle.available()) if (l.data.sku === 'HELD') aisle.hold(l, 'damaged');
    // One line at a time: a held line counted as stock would use up the lookahead and stop the next.
    const rel = new PickRelease(sim, { id: 'r', storage: [aisle], stations: [st], wip: 5, lookahead: 1 });
    const order = (id: number, sku: string): Order => {
      const o: Order = { id, createdAt: 0, lines: [] };
      o.lines.push({ order: o, sku });
      return o;
    };
    rel.add(order(1, 'HELD'));
    rel.add(order(2, 'FREE'));
    sim.run(300);
    expect(picked).toEqual(['FREE']);
    expect(warnings.some((w) => w.includes('has SKU "HELD"') && w.includes('passed over'))).toBe(true);
  });
});

describe('a load longer than a belt', () => {
  const run = (middle: number) => {
    const sim = new Simulation({ seed: 1, dt: 0.05 });
    const warnings: string[] = [];
    sim.on('warning', (e: { message: string }) => warnings.push(e.message));
    const k = new Sink(sim, { id: 'k' });
    const c = sim.track({ id: 'c', path: Path.line(vec3(4 + middle, 0.8, 0), vec3(10, 0.8, 0)) }).connect(k);
    const b = sim.track({ id: 'b', path: Path.line(vec3(4, 0.8, 0), vec3(4 + middle, 0.8, 0)) }).connect(c);
    const a = sim.track({ id: 'a', path: Path.line(vec3(0, 0.8, 0), vec3(4, 0.8, 0)) }).connect(b);
    new Source(sim, { id: 's', output: a, interval: 3, limit: 3, make: () => ({ length: 1.2, width: 0.8, height: 0.3 }) });
    sim.run(60);
    return warnings.filter((w) => w.includes('shorter than'));
  };
  it('is warned of once, naming the belt and the length it needs', () => {
    expect(run(1)).toEqual(['Track "b" is 1 m long, shorter than the 1.2 m load 1 on it: a load reaching over both its ends can touch loads on the belts before and after. To fix the layout, make "b" at least 1.2 m long']);
  });
  it('is not warned of on a belt as long as the load or longer', () => {
    expect(run(1.2)).toEqual([]);
  });
});
