// Equipment records: how a piece of equipment behaves (speeds, cycle times,
// capacities, routing, failures), written once as plain JSON with where the
// figures come from, and applied to scenario nodes. The records are OpenEBF
// records (the Open Equipment Behaviour Format, a simulator-neutral format);
// this module is openflow3d's reader: it maps each OpenEBF class and parameter
// to a scenario node type and field, and reports what it cannot represent.
import { type Dist, checkDist } from '../core/dist.js';
import { canonicalJson, sha256Hex } from './fingerprint.js';
import type { EquipmentUse, FailureSpec, NodeSpec, ScenarioSpec } from './spec.js';
import { type ScenarioIssue, assertScenario, validateScenario } from './validate.js';

/** The OpenEBF version this reader understands. */
export const OPENEBF_VERSION = '0.1';

/** How good a record's figures are: measured on site, taken from a data sheet, or an estimate. */
export type EquipmentConfidence = 'measured' | 'datasheet' | 'estimate';

/** A quantity in an OpenEBF record: a number, or a distribution. */
export type EquipmentQuantity =
  | number
  | { distribution: 'constant'; value: number }
  | { distribution: 'exponential'; mean: number }
  | { distribution: 'uniform'; min: number; max: number }
  | { distribution: 'normal'; mean: number; sd: number }
  | { distribution: 'lognormal'; mean: number; sd: number }
  | { distribution: 'triangular'; min: number; mode: number; max: number }
  | { distribution: 'empirical'; values: [number, number][] };

/** An OpenEBF record: how one piece of equipment behaves. */
export interface EquipmentRecord {
  openebf: string;
  /** A stable id, lower-case words joined by dots: "generic.conveyor.roller-accumulating". */
  id: string;
  /** The record's own version (semver): raised when a figure changes. */
  version: string;
  name: string;
  manufacturer?: string;
  model?: string;
  /** The OpenEBF equipment class, e.g. "conveyor" or "shuttle-aisle". */
  class: string;
  /** The class's behaviour parameters, in SI units. */
  behaviour: Record<string, unknown>;
  /** Random failures; `component` names the part ("lift/0"), absent for the whole unit. */
  failures?: { component?: string; mtbf: EquipmentQuantity; mttr: EquipmentQuantity }[];
  /** Where the figures come from. */
  basis: { source: string; confidence: EquipmentConfidence; date?: string; url?: string };
  /** The range each numeric parameter is valid in, by parameter path: { "speed": [0.1, 1.5] }. */
  validity?: Record<string, [number, number]>;
  extensions?: Record<string, unknown>;
  notes?: string;
}

interface ClassBinding {
  /** The scenario node type the class configures (`stacker`, `cubegrid` and `tugger` are the openflow3d/equipment-extra nodes). */
  node: NodeSpec['type'] | 'stacker' | 'cubegrid' | 'tugger';
  /** OpenEBF parameter path → node field path. */
  fields: Record<string, string>;
  /** Enum translations, by parameter path. */
  values?: Record<string, Record<string, string>>;
  /** Parameters with no node field: the one value the engine always has, and what it does. */
  fixed?: Record<string, { value: string; why: string }>;
}

/**
 * How OpenEBF classes and parameters map to scenario nodes: the openflow3d
 * binding (published as `bindings/openflow3d.json` in the OpenEBF repository).
 */
export const EQUIPMENT_BINDING: Readonly<Record<string, ClassBinding>> = {
  conveyor: {
    node: 'track',
    fields: { speed: 'speed', minGap: 'spacing', width: 'width', 'routing.whenBlocked': 'policy', 'routing.mergeRule': 'mergePolicy' },
    fixed: { accumulation: { value: 'accumulating', why: 'every track accumulates: loads queue behind a stopped load' } },
  },
  station: { node: 'station', fields: { cycleTime: 'processTime', places: 'capacity', operation: 'operator' }, values: { operation: { manual: 'human', automatic: 'none' } } },
  'goods-to-person-station': { node: 'workstation', fields: { pickTime: 'pickTime', orderPositions: 'orderPorts', sourcePositions: 'sourcePorts', operation: 'operator' }, values: { operation: { manual: 'human', robotic: 'robot' } } },
  'shuttle-aisle': {
    node: 'aisle',
    fields: {
      'shuttle.speed': 'shuttle.speed',
      'shuttle.acceleration': 'shuttle.accel',
      'shuttle.handlingTime': 'shuttle.handlingTime',
      'lift.speed': 'lift.speed',
      'lift.acceleration': 'lift.accel',
      'lift.handlingTime': 'lift.handlingTime',
      'lift.loadsPerTrip': 'liftLoads',
      lifts: 'lifts',
      storageDepth: 'depth',
      bufferPlacesPerLevel: 'bufferCapacity',
    },
  },
  vehicle: { node: 'fleet', fields: { vehicleType: 'kind', speed: 'speed', handlingTime: 'handlingTime', trafficControl: 'traffic' }, values: { trafficControl: { reservation: 'reserve', 'central-planner': 'pibt' } } },
  'loop-sorter': { node: 'sorter', fields: { sorterType: 'style', speed: 'speed', carrierPitch: 'pitch', 'routing.maxRecirculations': 'maxLaps' } },
  palletizer: { node: 'palletizer', fields: { cycleTime: 'cycleTime', casesPerLayer: 'perLayer', layers: 'layers' } },
  depalletizer: { node: 'depalletizer', fields: { cycleTime: 'cycleTime' } },
  'dock-door': { node: 'dock', fields: { handlingTime: 'handlingTime', manoeuvreTime: 'maneuverTime', maxDwell: 'maxDwell' } },
  crew: { node: 'crew', fields: { walkSpeed: 'speed', 'breaks.after': 'breaks.after', 'breaks.length': 'breaks.length', fatiguePerHour: 'fatigue' } },
  // The openflow3d/equipment-extra nodes: a scenario with them reads only once that entry is imported.
  'stacker-crane': {
    node: 'stacker',
    fields: { travelSpeed: 'travelSpeed', liftSpeed: 'liftSpeed', handlingTime: 'handlingTime', bays: 'bays', levels: 'levels', bayPitch: 'bayPitch', levelHeight: 'levelHeight', storageAssignment: 'assignment', dualCommand: 'dual' },
  },
  'cube-grid-storage': { node: 'cubegrid', fields: { robots: 'robots', 'robot.speed': 'speed', 'robot.handlingTime': 'handleTime', columns: 'columns', rows: 'rows', stackDepth: 'depth', cellSize: 'cellSize', binHeight: 'binHeight' } },
  'tugger-train': { node: 'tugger', fields: { speed: 'speed', trains: 'trains', trailers: 'trailers', trailerCapacity: 'trailerCapacity', stopDwell: 'dwell', departure: 'departure', departureInterval: 'interval' } },
};

const ID = /^[a-z][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+$/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** An OpenEBF quantity as a scenario distribution; throws on a shape it does not know. */
function toDist(q: unknown, where: string): Dist {
  if (isNum(q)) return q;
  if (!isObj(q) || typeof q.distribution !== 'string') throw new Error(`${where}: must be a number or a distribution object { distribution, … }`);
  const need = (...keys: string[]) => {
    for (const k of keys) if (!isNum(q[k])) throw new Error(`${where}.${k}: must be a number for a ${q.distribution as string} distribution`);
    return keys.map((k) => q[k] as number);
  };
  switch (q.distribution) {
    case 'constant':
      return { const: need('value')[0]! };
    case 'exponential':
      return { exp: need('mean')[0]! };
    case 'uniform':
      return { uniform: need('min', 'max') as [number, number] };
    case 'normal':
      return { normal: need('mean', 'sd') as [number, number] };
    case 'lognormal':
      return { lognormal: need('mean', 'sd') as [number, number] };
    case 'triangular':
      return { triangular: need('min', 'mode', 'max') as [number, number, number] };
    case 'empirical':
      if (!Array.isArray(q.values) || !q.values.length || !q.values.every((p) => Array.isArray(p) && p.length === 2 && p.every(isNum))) throw new Error(`${where}.values: must be a list of [value, weight]`);
      return { choice: q.values as [number, number][] };
    default:
      throw new Error(`${where}.distribution: unknown distribution "${q.distribution}" (constant, exponential, uniform, normal, lognormal, triangular, empirical)`);
  }
}

/** Every leaf of a behaviour object as [path, value]; a distribution object is a leaf. */
function leaves(o: Record<string, unknown>, prefix = ''): [string, unknown][] {
  const out: [string, unknown][] = [];
  for (const [k, v] of Object.entries(o)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (isObj(v) && typeof v.distribution !== 'string') out.push(...leaves(v, p));
    else out.push([p, v]);
  }
  return out;
}

const getPath = (o: Record<string, unknown>, path: string): unknown => path.split('.').reduce<unknown>((x, k) => (isObj(x) ? x[k] : undefined), o);
function setPath(o: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.split('.');
  let at = o;
  for (const k of keys.slice(0, -1)) {
    if (!isObj(at[k])) at[k] = {};
    at = at[k] as Record<string, unknown>;
  }
  at[keys[keys.length - 1]!] = value;
}

/** The node fields and values a record's behaviour gives, by node field path. */
function nodeValues(record: EquipmentRecord): Map<string, unknown> {
  const b = EQUIPMENT_BINDING[record.class]!;
  const out = new Map<string, unknown>();
  for (const [path, value] of leaves(record.behaviour)) {
    const fixed = b.fixed?.[path];
    if (fixed) {
      if (value !== fixed.value) throw new Error(`equipment record "${record.id}": behaviour.${path} is ${JSON.stringify(value)}, which openflow3d cannot represent (${fixed.why})`);
      continue;
    }
    const field = b.fields[path];
    if (!field) throw new Error(`equipment record "${record.id}": behaviour.${path} is not a parameter of the class ${record.class} that openflow3d knows (${Object.keys(b.fields).join(', ')})`);
    const map = b.values?.[path];
    if (map) {
      if (typeof value !== 'string' || !(value in map)) throw new Error(`equipment record "${record.id}": behaviour.${path} must be one of ${Object.keys(map).join(', ')}, not ${JSON.stringify(value)}`);
      out.set(field, map[value]);
    } else out.set(field, isObj(value) ? toDist(value, `equipment record "${record.id}": behaviour.${path}`) : value);
  }
  return out;
}

/**
 * Check that a record is an OpenEBF record this reader can apply: its shape,
 * a class and parameters openflow3d has a binding for, and quantities it can
 * read. Returns every problem found. (The OpenEBF reference validator checks
 * a record against the whole specification; this checks what the reader needs.)
 */
export function validateEquipment(input: unknown): ScenarioIssue[] {
  const issues: ScenarioIssue[] = [];
  const err = (path: string, message: string) => void issues.push({ path, message });
  if (!isObj(input)) return [{ path: '$', message: 'an equipment record must be an object' }];
  const r = input;
  const known = ['openebf', 'id', 'version', 'name', 'manufacturer', 'model', 'class', 'behaviour', 'failures', 'basis', 'validity', 'extensions', 'notes', '$schema'];
  for (const k of Object.keys(r)) if (!known.includes(k)) err(`$.${k}`, 'unknown field for an OpenEBF record');
  if (r.openebf !== OPENEBF_VERSION) err('$.openebf', `must be "${OPENEBF_VERSION}" (the OpenEBF version this reader understands)`);
  if (typeof r.id !== 'string' || !ID.test(r.id)) err('$.id', 'must be lower-case words joined by dots, e.g. "generic.conveyor.roller-accumulating"');
  if (typeof r.version !== 'string' || !SEMVER.test(r.version)) err('$.version', 'must be a version like "1.0.0"');
  if (typeof r.name !== 'string' || !r.name) err('$.name', 'must be a non-empty string');
  const binding = typeof r.class === 'string' && Object.hasOwn(EQUIPMENT_BINDING, r.class) ? EQUIPMENT_BINDING[r.class] : undefined;
  if (!binding) err('$.class', `must be an equipment class openflow3d has a binding for: ${Object.keys(EQUIPMENT_BINDING).join(', ')}`);
  if (!isObj(r.behaviour) || !Object.keys(r.behaviour).length) err('$.behaviour', 'must be an object with at least one parameter');
  else if (binding) {
    try {
      // Each value must pass the scenario validator's own check of the node field it sets (crew breaks need both keys there, so a record may give one).
      const node: Record<string, unknown> = { type: binding.node, id: 'x', ...(binding.node === 'crew' && { breaks: { after: 1, length: 0 } }) };
      const values = nodeValues(r as unknown as EquipmentRecord);
      for (const [f, v] of values) setPath(node, f, v);
      for (const i of validateScenario({ version: 1, duration: 1, nodes: [node] })) {
        const f = i.path.slice(9); // after "nodes[0]."
        const path = Object.keys(binding.fields).find((k) => values.has(binding.fields[k]!) && `${binding.fields[k]}.`.startsWith(`${f}.`));
        if (path) err(`$.behaviour.${path}`, i.message);
      }
    } catch (e) {
      err('$.behaviour', (e as Error).message.replace(/^equipment record "[^"]*": /, ''));
    }
  }
  if (r.failures !== undefined) {
    if (!Array.isArray(r.failures)) err('$.failures', 'must be a list of { component?, mtbf, mttr }');
    else
      r.failures.forEach((f, i) => {
        const p = `$.failures[${i}]`;
        if (!isObj(f)) return err(p, 'must be an object { component?, mtbf, mttr }');
        if (f.component !== undefined && (typeof f.component !== 'string' || !/^[a-z-]+(\/\d+)?$/.test(f.component))) err(`${p}.component`, 'must name a part, e.g. "lift/0"');
        for (const k of ['mtbf', 'mttr'])
          try {
            const e = checkDist(toDist(f[k], `${p}.${k}`), { nonNegative: true });
            if (e) err(`${p}.${k}`, e);
          } catch (e) {
            err(`${p}.${k}`, (e as Error).message.replace(`${p}.${k}: `, ''));
          }
      });
  }
  if (!isObj(r.basis)) err('$.basis', 'must be an object { source, confidence }: say where the figures come from');
  else {
    if (typeof r.basis.source !== 'string' || !r.basis.source) err('$.basis.source', 'must say where the figures come from');
    if (!['measured', 'datasheet', 'estimate'].includes(r.basis.confidence as string)) err('$.basis.confidence', 'must be "measured", "datasheet" or "estimate"');
  }
  if (r.validity !== undefined) {
    if (!isObj(r.validity)) err('$.validity', 'must be an object of parameter path: [low, high]');
    else
      for (const [k, v] of Object.entries(r.validity)) {
        if (binding && !binding.fields[k]) err(`$.validity.${k}`, `not a parameter of the class ${r.class as string} that openflow3d knows`);
        if (!(Array.isArray(v) && v.length === 2 && v.every(isNum) && (v[0] as number) <= (v[1] as number))) err(`$.validity.${k}`, 'must be [low, high] with low ≤ high');
        else {
          const own = isObj(r.behaviour) ? getPath(r.behaviour, k) : undefined;
          if (isNum(own) && !(own >= (v[0] as number) && own <= (v[1] as number))) err(`$.behaviour.${k}`, `is ${own}, outside the record's own validity range [${v[0]}, ${v[1]}]`);
        }
      }
  }
  return issues;
}

/** The OpenEBF digest of a record: SHA-256 of its canonical JSON without `$schema`. */
export function equipmentDigest(record: EquipmentRecord): string {
  const { $schema: _s, ...rest } = record as EquipmentRecord & { $schema?: string };
  return sha256Hex(canonicalJson(rest));
}

/** What `applyEquipment` gives back. */
export interface AppliedEquipment {
  scenario: ScenarioSpec;
  /** What was set, one line per field: "conv1.speed: 1 → 0.5 (generic.conveyor.roller-accumulating)". */
  changes: string[];
}

function library(records: readonly EquipmentRecord[]): Map<string, EquipmentRecord> {
  const byId = new Map<string, EquipmentRecord>();
  records.forEach((r, i) => {
    const issues = validateEquipment(r);
    if (issues.length) throw new Error(`equipment record ${typeof (r as { id?: unknown })?.id === 'string' ? `"${r.id}"` : `#${i + 1}`} cannot be used: ${issues.map((x) => `${x.path}: ${x.message}`).join('; ')}`);
    if (byId.has(r.id)) throw new Error(`equipment record "${r.id}" is given twice`);
    byId.set(r.id, r);
  });
  return byId;
}

/**
 * Set scenario nodes from OpenEBF equipment records. `uses` maps a node id to
 * a record id; a node id may end in `*` to take every node of the record's
 * type whose id starts with the part before it ("pack*"). For each node the
 * record's behaviour replaces the node's own values, its failures are added
 * (unless the scenario already has a failure for that target), and the
 * scenario's `equipment` list notes the record, its version and its digest.
 *
 * Returns a new scenario; the one given is not changed. Throws when a node or
 * record is unknown, a record is for another type of node, a record holds a
 * value openflow3d cannot represent, or the result is not a valid scenario.
 */
export function applyEquipment(scenario: unknown, records: readonly EquipmentRecord[], uses: Record<string, string>): AppliedEquipment {
  const spec = structuredClone(assertScenario(scenario));
  const byId = library(records);
  const changes: string[] = [];
  const noted = new Map<string, EquipmentUse>((spec.equipment ?? []).map((u) => [u.node, u]));
  const failures: FailureSpec[] = [...(spec.failures ?? [])];
  for (const [pattern, recordId] of Object.entries(uses)) {
    const record = byId.get(recordId);
    if (!record) throw new Error(`applyEquipment: unknown equipment record "${recordId}" for ${pattern} (the library has ${[...byId.keys()].join(', ') || 'no records'})`);
    const type = EQUIPMENT_BINDING[record.class]!.node;
    const nodes = pattern.endsWith('*') ? spec.nodes.filter((n) => n.id.startsWith(pattern.slice(0, -1)) && n.type === type) : spec.nodes.filter((n) => n.id === pattern);
    if (!nodes.length) throw new Error(`applyEquipment: ${pattern.endsWith('*') ? `no ${type} node has an id starting with "${pattern.slice(0, -1)}"` : `unknown node "${pattern}"`}`);
    const values = nodeValues(record);
    for (const node of nodes) {
      if (node.type !== type) throw new Error(`applyEquipment: "${recordId}" is a ${record.class} record (a ${type} node), but node "${node.id}" is a ${node.type}`);
      const target = node as unknown as Record<string, unknown>;
      for (const [field, v] of values) {
        const before = getPath(target, field);
        if (canonicalJson(before) !== canonicalJson(v)) changes.push(`${node.id}.${field}: ${before === undefined ? 'default' : JSON.stringify(before)} → ${JSON.stringify(v)} (${record.id})`);
        setPath(target, field, structuredClone(v));
      }
      for (const f of record.failures ?? []) {
        const t = f.component ? `${node.id}/${f.component}` : node.id;
        if (failures.some((x) => x.target === t)) continue;
        failures.push({ target: t, mtbf: toDist(f.mtbf, 'mtbf'), mttr: toDist(f.mttr, 'mttr') });
        changes.push(`failures: ${t} added (${record.id})`);
      }
      noted.set(node.id, { node: node.id, id: record.id, version: record.version, digest: equipmentDigest(record) });
    }
  }
  if (failures.length) spec.failures = failures;
  // In node order, so the same uses always give the same file.
  spec.equipment = spec.nodes.filter((n) => noted.has(n.id)).map((n) => noted.get(n.id)!);
  return { scenario: assertScenario(spec), changes };
}

/** One finding of `equipmentConformance`. */
export interface EquipmentFinding {
  /** The node id. */
  node: string;
  /** The record id. */
  id: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

/**
 * Check a scenario's `equipment` notes against records: the record exists and
 * is unchanged (its digest), every value the record gives is still the node's
 * (a different value is reported as an override), and numeric values are
 * within the record's validity ranges. An empty list when the scenario notes
 * no equipment.
 */
export function equipmentConformance(scenario: unknown, records: readonly EquipmentRecord[]): EquipmentFinding[] {
  const spec = assertScenario(scenario);
  const byId = library(records);
  const out: EquipmentFinding[] = [];
  for (const use of spec.equipment ?? []) {
    const record = byId.get(use.id);
    const node = spec.nodes.find((n) => n.id === use.node) as (NodeSpec & Record<string, unknown>) | undefined;
    if (!record) {
      out.push({ node: use.node, id: use.id, status: 'warn', detail: `${use.node} names the record "${use.id}", which is not in the library given, so its values cannot be checked.` });
      continue;
    }
    const binding = EQUIPMENT_BINDING[record.class]!;
    if (!node || node.type !== binding.node) {
      out.push({ node: use.node, id: use.id, status: 'fail', detail: `${use.node} is ${node ? `a ${node.type}` : 'missing'}, but "${use.id}" is a ${record.class} record (a ${binding.node} node).` });
      continue;
    }
    const notes: string[] = [];
    let status: EquipmentFinding['status'] = 'pass';
    if (equipmentDigest(record) !== use.digest) {
      status = 'warn';
      notes.push(`the record has changed since it was applied (it is now version ${record.version}; the scenario used ${use.version})`);
    }
    for (const [field, v] of nodeValues(record)) {
      const has = getPath(node, field);
      if (canonicalJson(has) !== canonicalJson(v)) {
        status = 'warn';
        notes.push(`${field} is ${JSON.stringify(has)}, not the record's ${JSON.stringify(v)}`);
      }
    }
    for (const [param, [low, high]] of Object.entries(record.validity ?? {})) {
      const field = binding.fields[param]!;
      const v = getPath(node, field);
      if (isNum(v) && (v < low || v > high)) {
        status = 'fail';
        notes.push(`${field} ${v} is outside the range the record is valid for (${low} to ${high})`);
      }
    }
    out.push({
      node: use.node,
      id: use.id,
      status,
      detail: notes.length ? `${use.node} (${record.name}): ${notes.join('; ')}.` : `${use.node} has the values of ${record.name} (${record.id} ${record.version}; ${record.basis.confidence}).`,
    });
  }
  return out;
}

/** Options of `equipmentRecords`. */
export interface EquipmentRecordsOptions {
  /** The first word of each record id. Default "scenario". Lower-case letters, digits and "-". */
  prefix?: string;
  /** Each record's `basis`. Default `{ source: "scenario <name>" (or "scenario"), confidence: "estimate" }`. */
  basis?: EquipmentRecord['basis'];
  /** Each record's `version`. Default "1.0.0". */
  version?: string;
}

/** What `equipmentRecords` gives back. */
export interface ScenarioEquipmentRecords {
  /** One record a node, in node order, holding only the figures the node sets. */
  records: EquipmentRecord[];
  /** Node id → record id: what `applyEquipment` takes to set the nodes from the records again. */
  uses: Record<string, string>;
  /** Nodes of a class with a binding that got no record, and why ("st2: sets none of the class's figures"). */
  skipped: string[];
}

/** A scenario distribution as an OpenEBF quantity, or undefined for a form OpenEBF has none for. */
function toQuantity(d: unknown): EquipmentQuantity | undefined {
  if (isNum(d)) return d;
  if (!isObj(d)) return undefined;
  const [k, v] = Object.entries(d)[0] ?? [];
  if (Object.keys(d).length !== 1) return undefined;
  const a = v as number[];
  if (k === 'const' && isNum(v)) return { distribution: 'constant', value: v };
  if (k === 'exp' && isNum(v)) return { distribution: 'exponential', mean: v };
  if (!Array.isArray(v)) return undefined;
  if (k === 'uniform') return { distribution: 'uniform', min: a[0]!, max: a[1]! };
  if (k === 'normal') return { distribution: 'normal', mean: a[0]!, sd: a[1]! };
  if (k === 'lognormal') return { distribution: 'lognormal', mean: a[0]!, sd: a[1]! };
  if (k === 'triangular') return { distribution: 'triangular', min: a[0]!, mode: a[1]!, max: a[2]! };
  if (k === 'choice') return { distribution: 'empirical', values: (v as [number, number][]).map((p) => [p[0], p[1]] as [number, number]) };
  return undefined;
}

/**
 * The way back from `applyEquipment`: an OpenEBF record for each node of a
 * class openflow3d has a binding for, holding only the figures the node sets
 * (a field the node leaves to its default is left out) and the node's own
 * failures, with the `uses` that set the nodes from them again. A node that
 * sets none of its class's figures, or a figure OpenEBF cannot hold, is
 * listed in `skipped`. Every record passes `validateEquipment`. The
 * scenario is not changed. Equipment-extra nodes (stacker cranes, cube grids,
 * tugger trains) need openflow3d/equipment-extra imported.
 */
export function equipmentRecords(scenario: unknown, opts: EquipmentRecordsOptions = {}): ScenarioEquipmentRecords {
  const spec = assertScenario(scenario);
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError('equipmentRecords: options must be an object { prefix?, basis?, version? }');
  for (const k of Object.keys(opts)) if (!['prefix', 'basis', 'version'].includes(k)) throw new Error(`equipmentRecords: unknown option "${k}" (prefix, basis, version)`);
  const prefix = opts.prefix ?? 'scenario';
  if (typeof prefix !== 'string' || !/^[a-z][a-z0-9-]*$/.test(prefix)) throw new Error(`equipmentRecords: prefix must be lower-case letters, digits and "-", starting with a letter, got ${JSON.stringify(prefix)}`);
  const version = opts.version ?? '1.0.0';
  if (typeof version !== 'string' || !SEMVER.test(version)) throw new Error(`equipmentRecords: version must be a version like "1.0.0", got ${JSON.stringify(version)}`);
  const basis: EquipmentRecord['basis'] = opts.basis ?? { source: `scenario${typeof spec.name === 'string' && spec.name ? ` ${spec.name}` : ''}`, confidence: 'estimate' as const };
  const records: EquipmentRecord[] = [];
  const uses: Record<string, string> = {};
  const skipped: string[] = [];
  const taken = new Set<string>();
  for (const node of spec.nodes) {
    const cls = Object.keys(EQUIPMENT_BINDING).find((c) => EQUIPMENT_BINDING[c]!.node === node.type);
    if (!cls) continue;
    const b = EQUIPMENT_BINDING[cls]!;
    const n = node as unknown as Record<string, unknown>;
    const behaviour: Record<string, unknown> = {};
    const bad: string[] = [];
    for (const [param, field] of Object.entries(b.fields)) {
      const v = getPath(n, field);
      if (v === undefined) continue;
      const map = b.values?.[param];
      const back = map ? Object.keys(map).find((k) => map[k] === v) : isObj(v) ? toQuantity(v) : v;
      if (back === undefined) bad.push(`${field} ${JSON.stringify(v)}`);
      else setPath(behaviour, param, back);
    }
    if (bad.length) {
      skipped.push(`${node.id}: OpenEBF ${cls} has no way to hold ${bad.join(', ')}`);
      continue;
    }
    if (!Object.keys(behaviour).length) {
      skipped.push(`${node.id}: sets none of the figures of the class ${cls} (${Object.values(b.fields).join(', ')})`);
      continue;
    }
    const failures: NonNullable<EquipmentRecord['failures']> = [];
    for (const f of spec.failures ?? []) {
      const t = f.target;
      if (t !== node.id && !(typeof t === 'string' && t.startsWith(`${node.id}/`))) continue;
      const mtbf = toQuantity(f.mtbf);
      const mttr = toQuantity(f.mttr);
      if (mtbf !== undefined && mttr !== undefined) failures.push({ ...(t !== node.id && { component: t.slice(node.id.length + 1) }), mtbf, mttr });
    }
    // Hyphens trimmed from both ends with a scan, not a regular expression (linear on any input).
    const slug = node.id.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
    let a = 0, z = slug.length;
    while (slug[a] === '-') a++;
    while (z > a && slug[z - 1] === '-') z--;
    const base = `${prefix}.${cls}.${slug.slice(a, z) || 'node'}`.replace(/\.-/g, '.n');
    let id = base;
    for (let k = 2; taken.has(id); k++) id = `${base}-${k}`;
    const record: EquipmentRecord = { openebf: OPENEBF_VERSION, id, version, name: `${node.id} (${cls})`, class: cls, behaviour, ...(failures.length ? { failures } : {}), basis: structuredClone(basis) };
    const issues = validateEquipment(record);
    if (issues.length) {
      skipped.push(`${node.id}: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`);
      continue;
    }
    taken.add(id);
    records.push(record);
    uses[node.id] = id;
  }
  return { records, uses, skipped };
}
