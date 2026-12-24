// PickArea batchWait: a picker is called once a batch fills, or once the oldest waiting order has waited batchWait.
import { describe, expect, it } from 'vitest';
import { Crew, Simulation, vec3 } from '../src/core/index.js';
import { PickArea, validateOperations } from '../src/operations/index.js';
import type { Order } from '../src/core/index.js';
import type { PickAreaOptions } from '../src/operations/index.js';
import { breathe } from './helpers/yielding.js';

const order = (id: number, skus: string[]): Order => {
  const o: Order = { id, createdAt: 0, lines: [] };
  for (const sku of skus) o.lines.push({ order: o, sku });
  return o;
};
const named = (sku: string) => ({ aisle: sku.charCodeAt(0) - 97, bay: Number(sku.slice(1)), side: 0 as const, level: 0 });
const setup = (o: Partial<PickAreaOptions> = {}) => {
  const sim = new Simulation({ seed: 1 });
  const crew = new Crew(sim, { id: 'c', home: vec3(-2, 0, 0), speed: 1, size: 2 });
  const area = new PickArea(sim, { id: 'p', position: vec3(0, 0, 0), aisles: 4, bays: 10, bayPitch: 1, aislePitch: 4, crossAisle: 1, crew, pickTime: 10, setupTime: 20, dropTime: 30, locate: named, ...o });
  return { sim, area };
};
/** Orders added at the given times; returns the tours' line counts in the order they finished, and when each began. */
const feed = (o: Partial<PickAreaOptions>, at: number[], until = 2000) => {
  const { sim, area } = setup(o);
  at.forEach((t, i) => sim.schedule(t, () => area.add(order(i + 1, ['a2']))));
  const begun: number[] = [];
  sim.run(until);
  const s = sim.metrics.stat('p.tourLines');
  return { tours: sim.metrics.count('p.tours'), lines: s.count ? s.mean * s.count : 0, begun, open: area.openOrders };
};

describe('pick area batchWait', () => {
  it('waits for a full batch, up to batchWait from the oldest waiting order', async () => {
    await breathe();
    // batch 3, orders at 0, 10, 20 and two pickers: without waiting, each order goes on a tour of its own;
    // with batchWait 60 they go together.
    const at = [0, 10, 20];
    expect(feed({ batch: 3 }, at).tours).toBe(3);
    expect(feed({ batch: 3, batchWait: 60 }, at).tours).toBe(1);
  });

  it('calls a picker once the oldest order has waited batchWait, with what is there', async () => {
    await breathe();
    // batch 4, two orders at 0 and 5: the call goes at 60 with both.
    const { sim, area } = setup({ batch: 4, batchWait: 60 });
    sim.schedule(0, () => area.add(order(1, ['a2'])));
    sim.schedule(5, () => area.add(order(2, ['a3'])));
    sim.run(59);
    expect(sim.metrics.count('p.tours')).toBe(0);
    expect(area.openOrders).toBe(2);
    sim.run(400);
    expect(sim.metrics.count('p.tours')).toBe(1);
    expect(area.openOrders).toBe(0);
  });

  it('is the same as before with batchWait 0, and refuses a bad value', async () => {
    await breathe();
    const at = [0, 10, 20, 400, 410];
    expect(feed({ batch: 3, batchWait: 0 }, at)).toEqual(feed({ batch: 3 }, at));
    expect(() => setup({ batchWait: -1 })).toThrow(/batchWait must be a number of seconds/);
    expect(() => setup({ batchWait: Number.NaN })).toThrow(/batchWait/);
  });

  it('is checked in an operations file', async () => {
    const read = async (f: string) => JSON.parse((await import('node:fs')).readFileSync(new URL(`../examples/operations/${f}`, import.meta.url), 'utf8'));
    const s = await read('person-to-goods.json');
    const o = await read('person-to-goods-operations.json');
    const withWait = (w: unknown) => ({ ...o, pickAreas: [{ ...o.pickAreas[0], batchWait: w }, ...o.pickAreas.slice(1)] });
    expect(validateOperations(withWait(120), s)).toEqual([]);
    expect(validateOperations(withWait(-5), s)).toEqual([expect.objectContaining({ path: 'pickAreas[0].batchWait' })]);
  });
});
