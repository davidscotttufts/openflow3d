import { Fleet } from '../core/equipment/fleet.js';
import { StorageAisle } from '../core/equipment/storage.js';
import { failures } from '../core/failures.js';
import { Simulation } from '../core/simulation.js';
import { Track } from '../core/track.js';
import { type BuiltScenario, buildScenario } from '../scenario/build.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { assertScenario } from '../scenario/validate.js';
import { assertKnownKeys } from '../core/keys.js';

/** A load as observed: what it is and where it is going. */
export interface ObservedLoad {
  /** The load's id in the real system (a barcode, a licence plate). Kept as `load.data.id`; must be unique across the state. */
  id?: string;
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

const LOAD_KEYS = ['id', 'kind', 'dest', 'length', 'width', 'height', 'data'];

const init = (l: ObservedLoad) => {
  const data = l.id !== undefined && l.data?.id === undefined ? { ...l.data, id: l.id } : l.data;
  const o: Record<string, unknown> = { kind: l.kind, dest: l.dest, length: l.length, width: l.width, height: l.height, data };
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
};

/**
 * Build a scenario and set it to an observed state, ready to run forward ("what
 * happens in the next hour?"). Aisles given in `state.storage` start empty
 * (their scenario `fill` is ignored) and hold exactly the observed loads.
 */
export function startFromState(scenario: unknown, state: ObservedState, opts: { seed?: number } = {}): { sim: Simulation; built: BuiltScenario } {
  if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error('startFromState: state must be an object { storage, tracks, vehicles, down }');
  // A misspelt option (sed) would otherwise be ignored and the scenario's seed used.
  if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) throw new Error('startFromState: options must be an object { seed }');
  assertKnownKeys(opts, ['seed'], 'startFromState');
  // An unknown key (a typo such as "storge") would otherwise be ignored and the run start empty.
  const KEYS = ['storage', 'tracks', 'vehicles', 'down'];
  for (const k of Object.keys(state)) if (!KEYS.includes(k)) throw new Error(`startFromState: unknown key "${k}" in state (expected ${KEYS.join(', ')})`);
  for (const k of ['storage', 'tracks', 'vehicles'] as const) {
    const v = state[k];
    if (v !== undefined && (!v || typeof v !== 'object' || Array.isArray(v))) throw new Error(`startFromState: state.${k} must be an object keyed by ${k === 'vehicles' ? 'fleet' : k === 'storage' ? 'aisle' : 'track'} id`);
  }
  if (state.down !== undefined && !Array.isArray(state.down)) throw new Error('startFromState: state.down must be a list of failure targets');
  // One load can't be in two places: observed ids must be unique.
  const seen = new Map<string, string>();
  const ids = (where: string, loads: unknown) => {
    if (!Array.isArray(loads)) throw new Error(`startFromState: ${where} must be a list of loads`);
    const extra = where.startsWith('storage') ? 'slot' : 's';
    loads.forEach((l: ObservedLoad, i) => {
      if (!l || typeof l !== 'object' || Array.isArray(l)) throw new Error(`startFromState: ${where}[${i}] must be a load object`);
      // A misspelt field (dset, lenght) would otherwise be dropped and the load start with defaults.
      for (const k of Object.keys(l))
        if (!LOAD_KEYS.includes(k) && k !== extra) throw new Error(`startFromState: ${where}[${i}]: unknown key "${k}" (a load takes ${[...LOAD_KEYS, extra].join(', ')})`);
      if (l.id === undefined) return;
      if (typeof l.id !== 'string') throw new Error(`startFromState: ${where}[${i}].id must be a string`);
      const at = `${where}[${i}]`;
      if (seen.has(l.id)) throw new Error(`startFromState: load id "${l.id}" is at both ${seen.get(l.id)} and ${at}`);
      seen.set(l.id, at);
    });
  };
  for (const [id, loads] of Object.entries(state.storage ?? {})) ids(`storage.${id}`, loads);
  for (const [id, loads] of Object.entries(state.tracks ?? {})) ids(`tracks.${id}`, loads);
  const spec = structuredClone(assertScenario(scenario)) as ScenarioSpec;
  const filled = new Set(Object.keys(state.storage ?? {}));
  for (const n of spec.nodes as unknown as Record<string, unknown>[]) if (filled.has(n.id as string)) delete n.fill;
  const sim = new Simulation({ seed: opts.seed ?? spec.seed, dt: spec.dt, streams: spec.streams });
  const built = buildScenario(sim, spec);
  const node = <T>(id: string, what: string, cls: abstract new (...a: never[]) => T): T => {
    const n: unknown = built.nodes.get(id);
    if (!n) throw new Error(`startFromState: no ${what} "${id}" in the scenario`);
    if (!(n instanceof cls)) throw new Error(`startFromState: "${id}" is not a ${what}`);
    return n;
  };
  for (const [id, loads] of Object.entries(state.storage ?? {})) {
    const aisle = node(id, 'storage aisle', StorageAisle);
    loads.forEach((l, i) => {
      if (l.slot !== undefined && !(Number.isInteger(l.slot) && l.slot >= 0 && l.slot < aisle.slotCount))
        throw new Error(`startFromState: storage.${id}[${i}].slot must be a whole slot index from 0 to ${aisle.slotCount - 1}, got ${String(l.slot)}`);
    });
    for (const l of loads) aisle.place(sim.createLoad(init(l), id), l.slot);
  }
  for (const [id, loads] of Object.entries(state.tracks ?? {})) {
    const track = node(id, 'track', Track);
    for (const [i, l] of loads.entries())
      if (!Number.isFinite(l.s) || l.s < 0 || l.s > track.length)
        throw new Error(`startFromState: tracks.${id}[${i}].s = ${l.s} is outside the track (0 to ${Math.round(track.length * 1000) / 1000} m)`);
    for (const l of [...loads].sort((a, b) => b.s - a.s)) track.place(sim.createLoad(init(l), id), l.s);
  }
  for (const [id, vs] of Object.entries(state.vehicles ?? {})) {
    const fleet = node(id, 'fleet', Fleet);
    if (!Array.isArray(vs)) throw new Error(`startFromState: vehicles.${id} must be a list of { index, at }`);
    vs.forEach((v, i) => {
      if (!v || typeof v !== 'object') throw new Error(`startFromState: vehicles.${id}[${i}] must be an object { index, at }`);
      for (const k of Object.keys(v)) if (k !== 'index' && k !== 'at') throw new Error(`startFromState: vehicles.${id}[${i}]: unknown key "${k}" (a vehicle takes index, at)`);
    });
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
