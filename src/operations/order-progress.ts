import type { BuiltOperations } from './build.js';
import type { ShipRecord } from './ship-plan.js';

/** Where an order is. Each comes after the one before. */
export type OrderStage = 'planned' | 'released' | 'picked' | 'staged' | 'loaded' | 'shipped';
export const ORDER_STAGES: readonly OrderStage[] = ['planned', 'released', 'picked', 'staged', 'loaded', 'shipped'];

/** The furthest an order has come. */
export function stageOf(r: ShipRecord): OrderStage {
  return r.left !== undefined ? 'shipped' : r.loaded !== undefined ? 'loaded' : r.staged !== undefined ? 'staged' : r.picked !== undefined ? 'picked' : r.released !== undefined ? 'released' : 'planned';
}

/** The orders of one service level, wave or truck. */
export interface OrderProgress {
  /** Id of the shipping plan. */
  plan: string;
  /** The service level's or the truck's name, or when the wave was released (seconds of simulated time). */
  group: string | number;
  total: number;
  /** Orders at each stage now; they add up to `total`. */
  now: Record<OrderStage, number>;
  /** Orders that left after their promised time, or are still here after it. */
  late: number;
}

/**
 * How far the orders of every shipping plan are now: by service level, by wave
 * (orders released at the same time; those not released yet are left out), or by the truck they were first planned on.
 */
export function orderProgress(site: BuiltOperations, by: 'service' | 'wave' | 'truck' = 'service'): OrderProgress[] {
  if (by !== 'service' && by !== 'wave' && by !== 'truck') throw new Error(`orderProgress: by must be "service", "wave" or "truck", not ${JSON.stringify(by)}`);
  return site.shipping.flatMap((plan) => {
    const t = plan.sim.time;
    const groups = new Map<string | number, OrderProgress>();
    const group = (g: string | number) => {
      let p = groups.get(g);
      if (!p) groups.set(g, (p = { plan: plan.id, group: g, total: 0, now: { planned: 0, released: 0, picked: 0, staged: 0, loaded: 0, shipped: 0 }, late: 0 }));
      return p;
    };
    // In the order of the file, also while a level has no orders yet.
    if (by === 'service') for (const s of site.operations.shipping?.find((x) => x.id === plan.id)?.services ?? []) group(s.name);
    for (const r of plan.records) {
      const g = by === 'service' ? r.service : by === 'truck' ? r.promised : r.released;
      if (g === undefined) continue;
      const p = group(g);
      p.total++;
      p.now[stageOf(r)]++;
      if ((r.left ?? t) > r.shipBy + 1e-9) p.late++;
    }
    const list = [...groups.values()];
    return by === 'wave' ? list.sort((a, b) => (a.group as number) - (b.group as number)) : list;
  });
}
