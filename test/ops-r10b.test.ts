// Round 10 fixes for site operations, second set (grading/round10/ops-report.md on the branch round10-notes).
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/core/index.js';
import { buildOperations, orderKey, recordLinks, stockState } from '../src/operations/index.js';
import scenario from '../examples/operations/ship-waves.json' with { type: 'json' };
import waves from '../examples/operations/ship-waves-operations.json' with { type: 'json' };

describe('links of orders shipped on pallets', () => {
  // Finding 1: a pallet built at a door was described when it was made, empty, so it knew only the
  // cases on it then, and most orders on pallets were not linked to theirs.
  it('every order loaded on a pallet is linked to it, and the pallet to all its cases', () => {
    const ops = structuredClone(waves) as any;
    for (const d of Object.values(ops.docks) as any[]) {
      d.staging.pallets = { orders: 6 };
      delete d.staging.pitch;
      for (const a of d.appointments) a.loads = 20;
    }
    const sim = new Simulation({ seed: 7 });
    const site = buildOperations(sim, scenario, ops);
    const links = recordLinks(sim, { shipping: site.shipping });
    sim.run(4 * 3600);
    const plan = site.shipping[0]!;
    const loaded = plan.records.filter((r) => r.loaded);
    expect(loaded.length).toBeGreaterThan(50);
    const missing = loaded.filter((r) => !links.related({ order: orderKey(r.order) }).loads.some((l) => l.kind === 'pallet'));
    expect(missing).toEqual([]);
    const pallets = site.doors.flatMap((d) => d.visits).flatMap((v) => links.related({ truck: v.id }).loads.filter((l) => l.kind === 'pallet'));
    expect(Math.max(...pallets.map((p) => p.carries.length))).toBeGreaterThan(1);
  });
});

describe('two stock holds on the same loads', () => {
  // Finding 3: a hold that ended released loads that another hold keeps for good.
  const aisle = { version: 1, seed: 1, duration: 400, nodes: [{ type: 'aisle', id: 'a', position: [0, 0, 0], bays: 10, levels: 2, fill: { share: 0.9, skus: 4 } }] };
  const timed = { reason: 'recount', share: 1, until: 100 };
  const forGood = { reason: 'damaged', skus: ['SKU-0001'] };
  it.each([
    ['timed first', [timed, forGood]],
    ['for good first', [forGood, timed]],
  ])('the item held for good stays held when the timed hold ends (%s)', (_, hold) => {
    const sim = new Simulation({ seed: 1 });
    const site = buildOperations(sim, aisle, { operations: 1, stock: { a: { hold } } });
    const item = () => stockState(site).items.find((i) => i.sku === 'SKU-0001')!;
    sim.run(50);
    const before = item();
    expect(before.held).toBeGreaterThan(0);
    sim.run(100);
    expect(item().held).toBe(before.held);
    expect(stockState(site).items.filter((i) => i.sku !== 'SKU-0001').every((i) => i.held === 0)).toBe(true);
  });
});
