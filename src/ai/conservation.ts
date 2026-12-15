// Load conservation: every load a run created is accounted for, either gone
// (a sink, an outbound truck, a pallet it was stacked onto, ...) or still in
// the system, counted by the node that holds it. Read at the end of a run from
// the engine's own bookkeeping (the load ids it gave out, the loads it removed,
// each live load's holder and the nodes' own lists of loads), so it adds
// nothing to a step.
import type { FlowNode, Load } from '../core/load.js';
import { Track } from '../core/track.js';
import type { Simulation } from '../core/simulation.js';

/** What `conservation` found. */
export interface Conservation {
  /** Loads created since the start (by sources, docks, palletizers, fills, ...). */
  created: number;
  /** Loads that left the system: through sinks and outbound docks, stacked onto pallets, and the like. */
  left: number;
  /** Loads still in the system and held by a node of this simulation: the sum of `byNode`. */
  inSystem: number;
  /** Arrivals sources turned away because their output was full (`<source>.blocked`). They were never created, so they are not in `created`. */
  rejected: number;
  /** Loads in the system that no node of this simulation holds, or that a track holds but does not list: lost. 0 in a sound run. */
  unplaced: number;
  /** Loads a node's own list holds that are not its loads in the system (gone, or held by another node): counted twice. 0 in a sound run. */
  duplicated: number;
  /** True when `created = left + inSystem`, with nothing unplaced or duplicated. */
  ok: boolean;
  /** Loads in the system per node id, for the nodes that hold any, in the order the loads were created. */
  byNode: Record<string, number>;
}

/** Lists of held loads that nodes keep under these names: track loads, dock trailers, induct and pickup queues, port and lift-inlet queues, a palletizer's stack. */
const LISTS = ['loads', 'waiting', 'stack'] as const;

/**
 * Account for every load a run created: `created = left + inSystem`, where
 * `inSystem` counts the live loads by the node that holds them (`byNode`).
 * A load in the system that no node of the simulation holds is `unplaced`
 * (lost); a load that a node's own list holds but that is gone or held by
 * another node is `duplicated`. Either makes `ok` false: that is a modelling
 * or engine bug, not a result. Arrivals a source turned away are `rejected`
 * and kept apart, as they never became loads.
 *
 * Call it after a run (or at any time between steps). It reads the
 * simulation and changes nothing.
 */
export function conservation(sim: Simulation): Conservation {
  const nodes = new Set<FlowNode>(sim.nodes);
  // The nodes' own lists must hold only their own live loads, each once.
  let duplicated = 0;
  const listed = new Set<Load>();
  for (const n of nodes)
    for (const k of LISTS) {
      const list = (n as unknown as Record<string, unknown>)[k];
      if (!Array.isArray(list)) continue;
      for (const l of list as Load[]) {
        if (sim.getLoad(l.id) !== l || l.holder !== n || listed.has(l)) duplicated++;
        listed.add(l);
      }
    }
  // Each live load by its holder: a node of this simulation, and on the track's list when it is a track (a load a
  // track holds but does not list never moves and is never drawn). Other nodes may hold loads they no longer list
  // (a workstation's finished loads waiting for room), so only tracks are held to this.
  const byNode: Record<string, number> = {};
  let inSystem = 0;
  let unplaced = 0;
  for (const load of sim.loads) {
    const h = load.holder;
    if (!h || !nodes.has(h) || (h instanceof Track && !listed.has(load))) {
      unplaced++;
      continue;
    }
    byNode[h.id] = (byNode[h.id] ?? 0) + 1;
    inSystem++;
  }
  let rejected = 0;
  for (const [k, v] of Object.entries(sim.metrics.snapshot())) if (k.endsWith('.blocked')) rejected += v;
  const created = sim.loadsCreated;
  const left = sim.loadsRemoved;
  return { created, left, inSystem, rejected, unplaced, duplicated, ok: created === left + inSystem && !unplaced && !duplicated, byNode };
}

/** One line for a terminal: `loads conserved: 1200 created = 1100 left + 100 in the system (3 arrivals turned away)`, or what is missing. */
export function conservationLine(c: Conservation): string {
  const turned = c.rejected ? ` (${c.rejected} arrival${c.rejected > 1 ? 's' : ''} turned away)` : '';
  if (c.ok) return `loads conserved: ${c.created} created = ${c.left} left + ${c.inSystem} in the system${turned}`;
  const gap = c.created - c.left - c.inSystem;
  const parts = [`${c.created} created, ${c.left} left, ${c.inSystem} in the system`];
  if (gap) parts.push(`${Math.abs(gap)} ${gap > 0 ? 'unaccounted for' : 'counted twice'}`);
  if (c.unplaced) parts.push(`${c.unplaced} held by no node`);
  if (c.duplicated) parts.push(`${c.duplicated} in a node's list that is not its own`);
  return `loads NOT conserved: ${parts.join('; ')}${turned}`;
}
