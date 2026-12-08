import { Station } from './equipment/station.js';
import { StorageAisle } from './equipment/storage.js';
import type { Simulation } from './simulation.js';

/** Cumulative busy seconds of every busy-reporting part, keyed like failure targets ("pick1", "aisle/lift/0", "amr/vehicle/2"). */
export function busyTotals(sim: Simulation): Map<string, number> {
  const out = new Map<string, number>();
  for (const node of sim.nodes) {
    if (node instanceof Station) out.set(node.id, node.busy.busyTime(sim.time));
    else if (node instanceof StorageAisle) {
      for (let l = 0; l < node.levels; l++) out.set(`${node.id}/shuttle/${l}`, node.shuttleBusyTime(l));
      for (let i = 0; i < node.liftCount; i++) out.set(`${node.id}/lift/${i}`, node.liftBusyTime(i));
    }
  }
  for (const src of sim.busySources) for (const [k, t] of src.busyTimes(sim.time)) out.set(k, t);
  return out;
}

/** A point to measure utilisation from (e.g. the end of a warm-up). */
export interface BusyMark {
  time: number;
  totals: Map<string, number>;
}

/** Remember busy totals now, to measure utilisation from here (`utilisationReport(sim, mark)`). */
export function markBusy(sim: Simulation): BusyMark {
  return { time: sim.time, totals: busyTotals(sim) };
}

export interface BusyShare {
  /** Part id, as a failure target. */
  id: string;
  /** Busy share over the period, 0–1. */
  busy: number;
}

/**
 * Busy share of every part since `from` (default: time 0), busiest first. The
 * top of the list is where a bottleneck usually is; parts above ~85% leave
 * little room for peaks.
 */
export function utilisationReport(sim: Simulation, from?: BusyMark): BusyShare[] {
  const t0 = from?.time ?? 0;
  const span = sim.time - t0;
  if (span <= 0) return [];
  const out: BusyShare[] = [];
  for (const [id, total] of busyTotals(sim)) {
    const before = from?.totals.get(id) ?? 0;
    out.push({ id, busy: Math.min(1, Math.max(0, (total - before) / span)) });
  }
  return out.sort((a, b) => b.busy - a.busy || (a.id < b.id ? -1 : 1));
}
