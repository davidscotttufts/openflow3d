// Round 10, site operations finding 7 (settled): a truck of a shipping plan that was still loading after its
// leaveBy kept taking orders staged after it. The docs say it leaves "with what is staged for it by then".
import { expect, it } from 'vitest';
import { Simulation } from '../src/core/index.js';
import { buildOperations } from '../src/operations/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const { readFileSync } = await ((m: string) => import(m) as Promise<Loose>)('node:fs');
const read = (f: string): Loose => JSON.parse(readFileSync(new URL(`../examples/operations/${f}.json`, import.meta.url), 'utf8'));

it('a truck late at its door takes only the orders staged for it by its leaveBy, or by when it docked', () => {
  const s = read('ship-waves');
  const o = read('ship-waves-operations');
  // Trucks come after their leaveBy and load slowly, and one picker is slow: orders for them are still being
  // staged while they load (45 such orders went on board before the fix).
  for (const door of Object.values(o.docks) as Loose[]) {
    door.staging.loadTime = 25;
    for (const a of door.appointments) a.late = { const: 3300 };
  }
  for (const n of s.nodes) if (n.type === 'crew') n.size = 1;
  const sim = new Simulation({ seed: 3, dt: 0.5 });
  const site = buildOperations(sim, { ...s, dt: 0.5 }, o);
  sim.run(28_800);
  const plan = site.shipping[0]!;
  let late = 0;
  for (const d of site.doors)
    for (const v of d.visits) {
      if (v.left === undefined || v.docked === undefined || v.leaveBy === undefined) continue;
      const cut = Math.max(v.leaveBy, v.docked);
      if (v.left > cut) late++;
      const on = plan.records.filter((r) => r.truck === v.id && r.loaded !== undefined);
      for (const r of on) expect(r.staged, `${v.id}: an order staged at ${r.staged}, after ${cut}`).toBeLessThanOrEqual(cut + 1e-9);
    }
  // The case is there: trucks that were still loading after their cut-off.
  expect(late).toBeGreaterThan(0);
}, 60_000);
