// The mapping file: ties a site's gateway tag names to scenario ids and
// positions, so a site does not have to rename its tags
// (schema/controller-map-v1.json, docs/live-conveyor.md).
import { failures } from '../core/failures.js';
import type { FlowNode } from '../core/load.js';
import type { Simulation } from '../core/simulation.js';
import { Track } from '../core/track.js';
import { CONTROLLER_LIMITS, EQUIPMENT_STATES, STATION_STATES } from './messages.js';

/** What one gateway tag stands for. */
export interface TagMapping {
  /** A scenario id: a track, a station or other node, or a failure target ("aisle-1/lift/0"). */
  node?: string;
  /** Or a counter name, for counter messages ("ship.consumed"). */
  counter?: string;
  /** Or an analog value's name, for analog messages ("line1.speed"): a signed or scaled value, kept apart from counters. */
  analog?: string;
  /** For an analog tag: the value's unit ("m/s", "kW"), used when the message gives none. */
  unit?: string;
  /** For a photo-eye, zone or scanner on a track: metres from the track's start. */
  at?: number;
  /** Length of a zone, metres (0 for a photo-eye). Default 0. */
  zone?: number;
  /** For a diverter or sorter: the gateway's exit codes → scenario ids of the exits. */
  exits?: Record<string, string>;
  /** The gateway's state codes → states ("1": "running", "3": "faulted"). */
  states?: Record<string, string>;
  /** The gateway's fault codes → text ("E07": "Jam at photo-eye PE-21"). */
  reasons?: Record<string, string>;
}

/** A mapping file: `{ "version": 1, "tags": { ... }, "destinations": { ... } }`. */
export interface ControllerMap {
  version: 1;
  /** A name for the site or line, shown nowhere but kept for people. */
  name?: string;
  tags: Record<string, TagMapping>;
  /** Destination codes the gateway sends in scans → scenario ids ("CHUTE-7": "lane-b"). */
  destinations?: Record<string, string>;
}

const MAP_KEYS = ['$schema', 'version', 'name', 'tags', 'destinations'];
const TAG_KEYS = ['node', 'counter', 'analog', 'unit', 'at', 'zone', 'exits', 'states', 'reasons'];
const ALL_STATES: readonly string[] = [...new Set<string>([...EQUIPMENT_STATES, ...STATION_STATES])];

/** The nodes a node passes loads on to: a track's exits, or a node's outlets. */
export function exitsOf(node: FlowNode): readonly FlowNode[] {
  if (node instanceof Track) return node.exits;
  return node.outlets?.() ?? [];
}

/** True if `target` names something in the simulation that can be failed or read. */
function knownTarget(sim: Simulation, target: string): boolean {
  return failures(sim).check(target) === null;
}

/**
 * Check a mapping file, and with a simulation, that its ids are in it, its
 * positions are on their tracks and its exits are the node's exits. Returns
 * the problems as sentences that name the tag and field; empty when it is fine.
 */
export function validateControllerMap(map: unknown, sim?: Simulation): string[] {
  const out: string[] = [];
  if (!map || typeof map !== 'object' || Array.isArray(map)) return ['the mapping must be an object { version: 1, tags: { ... } }'];
  const m = map as Record<string, unknown>;
  for (const k of Object.keys(m)) if (!MAP_KEYS.includes(k)) out.push(`unknown key "${k}" (a mapping takes ${MAP_KEYS.slice(1).join(', ')})`);
  if (m.version !== 1) out.push(`version must be 1, got ${JSON.stringify(m.version)}`);
  if (m.name !== undefined && typeof m.name !== 'string') out.push('name must be text');
  const idOk = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= CONTROLLER_LIMITS.idLength;
  const codes = (where: string, v: unknown, each: (code: string, value: unknown) => void) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) {
      out.push(`${where} must be an object { code: value }`);
      return;
    }
    for (const [code, value] of Object.entries(v)) {
      if (code.length === 0 || code.length > CONTROLLER_LIMITS.idLength) out.push(`${where}: a code must be 1 to ${CONTROLLER_LIMITS.idLength} characters`);
      else each(code, value);
    }
  };
  if (m.destinations !== undefined)
    codes('destinations', m.destinations, (code, id) => {
      if (!idOk(id)) out.push(`destinations["${code}"] must be a scenario id`);
      else if (sim && !sim.hasId(id as string)) out.push(`destinations["${code}"]: no "${id}" in the scenario`);
    });
  if (!m.tags || typeof m.tags !== 'object' || Array.isArray(m.tags)) {
    out.push('tags must be an object { "gateway tag": { node, at, ... } }');
    return out;
  }
  const tags = Object.entries(m.tags as Record<string, unknown>);
  if (tags.length > CONTROLLER_LIMITS.tags) {
    out.push(`${tags.length} tags is more than the ${CONTROLLER_LIMITS.tags} a mapping may hold`);
    return out;
  }
  for (const [tag, v] of tags) {
    const w = `tags["${tag}"]`;
    if (tag.length === 0 || tag.length > CONTROLLER_LIMITS.idLength) {
      out.push(`tags: a tag name must be 1 to ${CONTROLLER_LIMITS.idLength} characters`);
      continue;
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) {
      out.push(`${w} must be an object { node, at, ... }`);
      continue;
    }
    const t = v as Record<string, unknown>;
    let bad = false;
    for (const k of Object.keys(t))
      if (!TAG_KEYS.includes(k)) {
        out.push(`${w}: unknown key "${k}" (a tag takes ${TAG_KEYS.join(', ')})`);
        bad = true;
      }
    if (bad) continue;
    const addressed = ['node', 'counter', 'analog'].filter((k) => t[k] !== undefined).length;
    if (addressed !== 1) {
      out.push(t.analog !== undefined ? `${w}: give one of node, counter or analog` : `${w}: give one of node or counter`);
      continue;
    }
    if (t.unit !== undefined && t.analog === undefined) out.push(`${w}.unit is only for an analog tag`);
    if (t.counter !== undefined) {
      if (!idOk(t.counter)) out.push(`${w}.counter must be a counter name`);
      for (const k of ['at', 'zone', 'exits', 'states', 'reasons']) if (t[k] !== undefined) out.push(`${w}: a counter tag takes no ${k}`);
      continue;
    }
    if (t.analog !== undefined) {
      if (!idOk(t.analog)) out.push(`${w}.analog must be an analog value's name`);
      if (t.unit !== undefined && !(typeof t.unit === 'string' && t.unit.length > 0 && t.unit.length <= CONTROLLER_LIMITS.unitLength)) out.push(`${w}.unit must be text of 1 to ${CONTROLLER_LIMITS.unitLength} characters`);
      for (const k of ['at', 'zone', 'exits', 'states', 'reasons']) if (t[k] !== undefined) out.push(`${w}: an analog tag takes no ${k}`);
      continue;
    }
    if (!idOk(t.node)) {
      out.push(`${w}.node must be a scenario id`);
      continue;
    }
    const id = t.node as string;
    let node: FlowNode | undefined;
    if (sim) {
      if (!knownTarget(sim, id)) {
        out.push(`${w}.node: no "${id}" in the scenario that can be watched (a node, a station, or a failure target such as "aisle-1/lift/0")`);
        continue;
      }
      try {
        node = sim.node(id);
      } catch {
        node = undefined;
      }
    }
    if (t.at !== undefined) {
      if (!(typeof t.at === 'number' && Number.isFinite(t.at) && t.at >= 0)) out.push(`${w}.at must be a number of metres, 0 or more`);
      else if (sim && !(node instanceof Track)) out.push(`${w}.at: "${id}" is not a track, so a position along it means nothing`);
      else if (node instanceof Track && t.at > node.length + 1e-9) out.push(`${w}.at: ${t.at} m is past the end of track "${id}" (${Math.round(node.length * 1000) / 1000} m)`);
    }
    if (t.zone !== undefined) {
      if (!(typeof t.zone === 'number' && Number.isFinite(t.zone) && t.zone >= 0)) out.push(`${w}.zone must be a length in metres, 0 or more`);
      else if (t.at === undefined) out.push(`${w}.zone needs at (where the zone's middle is)`);
    }
    if (t.exits !== undefined)
      codes(`${w}.exits`, t.exits, (code, exit) => {
        if (!idOk(exit)) out.push(`${w}.exits["${code}"] must be a scenario id`);
        else if (sim && node && !exitsOf(node).some((e) => e.id === exit))
          out.push(`${w}.exits["${code}"]: "${exit}" is not an exit of "${id}" (its exits: ${exitsOf(node).map((e) => e.id).join(', ') || 'none'})`);
        else if (sim && !node) out.push(`${w}.exits: "${id}" has no exits`);
      });
    if (t.states !== undefined)
      codes(`${w}.states`, t.states, (code, s) => {
        if (typeof s !== 'string' || !ALL_STATES.includes(s)) out.push(`${w}.states["${code}"] must be one of ${ALL_STATES.join(', ')}, got ${JSON.stringify(s)}`);
      });
    if (t.reasons !== undefined)
      codes(`${w}.reasons`, t.reasons, (code, r) => {
        if (typeof r !== 'string' || r.length > CONTROLLER_LIMITS.reasonLength) out.push(`${w}.reasons["${code}"] must be text of up to ${CONTROLLER_LIMITS.reasonLength} characters`);
      });
  }
  return out;
}
