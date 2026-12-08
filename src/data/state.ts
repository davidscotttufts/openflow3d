import type { Fleet } from '../core/equipment/fleet.js';
import type { StorageAisle } from '../core/equipment/storage.js';
import { failures } from '../core/failures.js';
import { Simulation } from '../core/simulation.js';
import type { Track } from '../core/track.js';
import { type BuiltScenario, buildScenario } from '../scenario/build.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { assertScenario } from '../scenario/validate.js';

/** A load as observed: what it is and where it is going. */
export interface ObservedLoad {
  kind?: string;
  dest?: string;
  length?: number;
  width?: number;
  height?: number;
  data?: Record<string, unknown>;
}

/**
 * What the real system looks like now, to start a simulation from: loads in
 * storage and on conveyors, where vehicles are, and what is broken. Ids are the
 * scenario's node ids.
 */
export interface ObservedState {
  /** Loads in each storage aisle; a `slot` index places one exactly, else the next free slot. */
  storage?: Record<string, (ObservedLoad & { slot?: number })[]>;
  /** Loads on each conveyor track, at `s` metres from its start (load centre). */
  tracks?: Record<string, (ObservedLoad & { s: number })[]>;
  /** Vehicle positions by fleet: vehicle index and the waypoint it is at. */
  vehicles?: Record<string, { index: number; at: string }[]>;
  /** Failure targets that are down now ("pick1", "aisle/lift/0", "amr/vehicle/2"). */
  down?: string[];
}

const init = (l: ObservedLoad) => {
  const o: Record<string, unknown> = { kind: l.kind, dest: l.dest, length: l.length, width: l.width, height: l.height, data: l.data };
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
};

/**
 * Build a scenario and set it to an observed state, ready to run forward ("what
 * happens in the next hour?"). Aisles given in `state.storage` start empty
 * (their scenario `fill` is ignored) and hold exactly the observed loads.
 */
export function startFromState(scenario: unknown, state: ObservedState, opts: { seed?: number } = {}): { sim: Simulation; built: BuiltScenario } {
  const spec = structuredClone(assertScenario(scenario)) as ScenarioSpec;
  const filled = new Set(Object.keys(state.storage ?? {}));
  for (const n of spec.nodes as unknown as Record<string, unknown>[]) if (filled.has(n.id as string)) delete n.fill;
  const sim = new Simulation({ seed: opts.seed ?? spec.seed, dt: spec.dt });
  const built = buildScenario(sim, spec);
  const node = <T>(id: string, what: string): T => {
    const n = built.nodes.get(id);
    if (!n) throw new Error(`startFromState: no ${what} "${id}" in the scenario`);
    return n as unknown as T;
  };
  for (const [id, loads] of Object.entries(state.storage ?? {})) {
    const aisle = node<StorageAisle>(id, 'storage aisle');
    if (typeof aisle.place !== 'function') throw new Error(`startFromState: "${id}" is not a storage aisle`);
    for (const l of loads) aisle.place(sim.createLoad(init(l), id), l.slot);
  }
  for (const [id, loads] of Object.entries(state.tracks ?? {})) {
    const track = node<Track>(id, 'track');
    if (typeof track.place !== 'function') throw new Error(`startFromState: "${id}" is not a track`);
    for (const l of [...loads].sort((a, b) => b.s - a.s)) track.place(sim.createLoad(init(l), id), l.s);
  }
  for (const [id, vs] of Object.entries(state.vehicles ?? {})) {
    const fleet = node<Fleet>(id, 'fleet');
    if (typeof fleet.placeVehicle !== 'function') throw new Error(`startFromState: "${id}" is not a fleet`);
    // Vehicles are placed in the order given: move one off a waypoint before placing another there.
    for (const v of vs) fleet.placeVehicle(v.index, v.at);
  }
  const f = failures(sim);
  for (const t of state.down ?? []) {
    const msg = f.check(t);
    if (msg) throw new Error(`startFromState: ${msg}`);
    f.set(t, true);
  }
  return { sim, built };
}
