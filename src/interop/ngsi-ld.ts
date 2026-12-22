// Equipment records and scenario nodes as NGSI-LD entities (ETSI GS CIM 009),
// in the normalized form: each figure a Property (with a UN/CEFACT unitCode
// where it has a unit), structured values a JsonProperty (or a Property, by
// option), and what a node leads into a Relationship. Records come back with
// `fromNgsiLd`; scenario nodes are written only (the scenario file stays the
// source of truth for a layout).
import type { EquipmentRecord } from '../scenario/equipment.js';
import type { NodeSpec, ScenarioSpec } from '../scenario/spec.js';
import { validateScenario } from '../scenario/validate.js';
import { INTEROP_NAMESPACE, type InteropIssue, assembleRecord, checkReadRecords, isNum, isObj, issueList, paramUnit, readRecords } from './common.js';

/** The NGSI-LD core @context that `toNgsiLd` names by default (version 1.8). */
export const NGSI_LD_CORE_CONTEXT = 'https://uri.etsi.org/ngsi-ld/v1/ngsi-ld-core-context-v1.8.jsonld';

/** An NGSI-LD entity: an id (a URI), a type, its attributes and its @context. */
export interface NgsiLdEntity {
  id: string;
  type: string | string[];
  '@context'?: unknown;
  [attribute: string]: unknown;
}

/** Options of `toNgsiLd`. */
export interface NgsiLdOptions {
  /** For a scenario: the equipment records (a list, `{ records }` or one) its `equipment` notes name; those found are written too. */
  records?: unknown;
  /** For a scenario: the part of its entity ids that names it, letters, digits, ".", "_" and "-". Default: from its name, else "scenario". */
  scenarioId?: string;
  /** The core @context to name. Default NGSI_LD_CORE_CONTEXT. */
  coreContext?: string;
  /** How a structured value (a distribution, a list, an object) is written: "JsonProperty" (default; NGSI-LD 1.8, kept as plain JSON) or "Property" (for older brokers). */
  complexAs?: 'JsonProperty' | 'Property';
}

/** Names the core context defines (and protects): openflow3d never redefines them. */
const CORE_TERMS = new Set(['id', 'type', 'value', 'object', 'json', 'datasetId', 'unitCode', 'observedAt', 'createdAt', 'modifiedAt', 'deletedAt', 'location', 'observationSpace', 'operationSpace', 'scope', 'instanceId', 'lang', 'languageMap', 'vocab', 'valueList', 'objectList', 'objectType', 'name', 'description']);
/** Attributes an entity may carry that are not a record's own: a broker's system attributes and the like. */
const SYSTEM = new Set(['id', 'type', '@context', 'createdAt', 'modifiedAt', 'deletedAt', 'scope', 'location', 'observationSpace', 'operationSpace']);
/** The record fields that are not behaviour, by attribute name. */
const META = ['recordId', 'recordVersion', 'openebf', 'equipmentName', 'manufacturer', 'model', 'equipmentClass', 'failures', 'basis', 'validity', 'extensions', 'notes', 'jsonSchema'];
/** Node fields that hold a connection: written as `connectsTo` relationships. */
const LINK_FIELDS = new Set(['exits', 'output', 'sourceOutput', 'orderOutput', 'palletOutput']);
/** Units of scenario node fields, as UN/CEFACT codes. */
const NODE_UNITS: Record<string, string> = {
  speed: 'MTS',
  spacing: 'MTR',
  width: 'MTR',
  pitch: 'MTR',
  slotPitch: 'MTR',
  bayPitch: 'MTR',
  levelHeight: 'MTR',
  firstLevel: 'MTR',
  transferHeight: 'MTR',
  slotDepth: 'MTR',
  frontLength: 'MTR',
  handlingTime: 'SEC',
  cycleTime: 'SEC',
  processTime: 'SEC',
  pickTime: 'SEC',
  interval: 'SEC',
  maxDwell: 'SEC',
  maneuverTime: 'SEC',
  firstAt: 'SEC',
  patience: 'SEC',
  maxHold: 'SEC',
  duration: 'SEC',
  dt: 'SEC',
  warmup: 'SEC',
};

type Attr = Record<string, unknown>;
const P = (value: unknown, unitCode?: string): Attr => ({ type: 'Property', value, ...(unitCode && { unitCode }) });

/** The entity id of a record: one per id and version. */
const recordUrn = (id: string, version: string) => `urn:ngsi-ld:EquipmentRecord:${id}:${version}`;
const pascal = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

class Writer {
  constructor(readonly complexAs: 'JsonProperty' | 'Property') {}
  json(v: unknown): Attr {
    return this.complexAs === 'JsonProperty' ? { type: 'JsonProperty', json: v } : { type: 'Property', value: v };
  }
  any(v: unknown, unitCode?: string): Attr {
    return isObj(v) || Array.isArray(v) ? this.json(v) : P(v, isNum(v) ? unitCode : undefined);
  }

  record(r: EquipmentRecord): NgsiLdEntity {
    const e: NgsiLdEntity = { id: recordUrn(r.id, r.version), type: 'EquipmentRecord' };
    e.recordId = P(r.id);
    e.recordVersion = P(r.version);
    e.openebf = P(r.openebf);
    e.equipmentName = P(r.name);
    if (r.manufacturer !== undefined) e.manufacturer = P(r.manufacturer);
    if (r.model !== undefined) e.model = P(r.model);
    e.equipmentClass = P(r.class);
    for (const [k, v] of Object.entries(r.behaviour)) {
      if (META.includes(k) || SYSTEM.has(k) || CORE_TERMS.has(k)) throw new Error(`toNgsiLd: record "${r.id}": behaviour.${k} cannot be an NGSI-LD attribute (the name is taken)`);
      e[k] = this.any(v, paramUnit(k).cefact);
    }
    if (r.failures !== undefined) e.failures = this.json(r.failures);
    e.basis = this.json(r.basis);
    if (r.validity !== undefined) e.validity = this.json(r.validity);
    if (r.extensions !== undefined) e.extensions = this.json(r.extensions);
    if (r.notes !== undefined) e.notes = P(r.notes);
    const schema = (r as EquipmentRecord & { $schema?: unknown }).$schema;
    if (schema !== undefined) e.jsonSchema = P(schema);
    return e;
  }

  scenario(spec: ScenarioSpec, key: string): NgsiLdEntity[] {
    const scen: NgsiLdEntity = { id: `urn:ngsi-ld:FlowScenario:${key}`, type: 'FlowScenario' };
    if (spec.name !== undefined) scen.scenarioName = P(spec.name);
    if (spec.description !== undefined) scen.scenarioDescription = P(spec.description);
    for (const k of ['seed', 'duration', 'dt', 'warmup', 'streams'] as const) if (spec[k] !== undefined) scen[k] = P(spec[k], NODE_UNITS[k]);
    scen.nodeCount = P(spec.nodes.length);
    const urnOf = (n: NodeSpec) => `urn:ngsi-ld:${pascal(n.type)}:${key}:${encodeURIComponent(n.id)}`;
    // Where a connection can end: a node, or a place inside one (a sorter's induct, a fleet's pick-up).
    const target = new Map<string, [NodeSpec, string | undefined]>();
    for (const n of spec.nodes) target.set(n.id, [n, undefined]);
    for (const n of spec.nodes) {
      const inner = n.type === 'sorter' ? n.inducts : n.type === 'fleet' ? n.pickups : [];
      for (const x of inner ?? []) if (!target.has(x.id)) target.set(x.id, [n, x.id]);
    }
    const notes = new Map<string, NonNullable<ScenarioSpec['equipment']>>();
    for (const u of spec.equipment ?? []) notes.set(u.node, [...(notes.get(u.node) ?? []), u]);

    const out: NgsiLdEntity[] = [scen];
    for (const n of spec.nodes) {
      const e: NgsiLdEntity = { id: urnOf(n), type: pascal(n.type) };
      e.nodeId = P(n.id);
      for (const [k, v] of Object.entries(n)) {
        if (k === 'id' || k === 'type' || LINK_FIELDS.has(k) || v === undefined) continue;
        if (SYSTEM.has(k) || CORE_TERMS.has(k) || ['nodeId', 'connectsTo', 'partOf', 'equipmentRecord'].includes(k)) throw new Error(`toNgsiLd: node "${n.id}": the field "${k}" cannot be an NGSI-LD attribute (the name is taken)`);
        e[k] = this.any(v, NODE_UNITS[k]);
      }
      const links: [string, string][] = [];
      if (n.type === 'track') for (const x of n.exits ?? []) links.push([x, 'exits']);
      for (const k of ['output', 'sourceOutput', 'orderOutput', 'palletOutput']) {
        const v = (n as unknown as Record<string, unknown>)[k];
        if (typeof v === 'string') links.push([v, k]);
      }
      if (n.type === 'sorter') for (const c of n.chutes) links.push([c.to, 'chutes']);
      if (n.type === 'fleet') for (const d of n.dropoffs) links.push([d.output, 'dropoffs']);
      const rels = links.map(([to, via], i) => {
        const hit = target.get(to);
        if (!hit) throw new Error(`toNgsiLd: node "${n.id}": ${via} leads to "${to}", which is no node or place in the scenario`);
        return { type: 'Relationship', object: urnOf(hit[0]), ...(links.length > 1 && { datasetId: `urn:ngsi-ld:Dataset:${i + 1}` }), via: P(via), ...(hit[1] !== undefined && { at: P(hit[1]) }) };
      });
      if (rels.length) e.connectsTo = rels.length === 1 ? rels[0] : rels;
      const eq = (notes.get(n.id) ?? []).map((u, i, all) => ({ type: 'Relationship', object: recordUrn(u.id, u.version), ...(all.length > 1 && { datasetId: `urn:ngsi-ld:Dataset:${i + 1}` }), digest: P(u.digest) }));
      if (eq.length) e.equipmentRecord = eq.length === 1 ? eq[0] : eq;
      e.partOf = { type: 'Relationship', object: scen.id };
      out.push(e);
    }
    return out;
  }
}

const SCENARIO_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const slug = (s: unknown) =>
  typeof s === 'string'
    ? s
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64)
        .replace(/-+$/, '')
    : '';

/**
 * Equipment records, or a scenario, as NGSI-LD entities (normalized form,
 * each with its @context).
 *
 * - Records (a list, `{ records }` or one record; each must pass
 *   `validateEquipment`): one `EquipmentRecord` entity each, id
 *   `urn:ngsi-ld:EquipmentRecord:<record id>:<version>`.
 * - A scenario (it must pass `validateScenario`): a `FlowScenario` entity,
 *   and one entity per node, typed by the node's type ("Track", "Station"…),
 *   id `urn:ngsi-ld:<Type>:<scenario id>:<node id>`; its fields as
 *   properties, what it leads into as `connectsTo` relationships (with `via`,
 *   the field, and `at`, a place inside the node it leads into), the record it
 *   was set from as `equipmentRecord`, and `partOf` the scenario. With
 *   `options.records`, the records its notes name follow.
 *
 * The same input gives the same JSON, byte for byte.
 */
export function toNgsiLd(input: unknown, options: NgsiLdOptions = {}): NgsiLdEntity[] {
  if (!isObj(options)) throw new Error('toNgsiLd: options must be an object');
  for (const k of Object.keys(options)) if (!['records', 'scenarioId', 'coreContext', 'complexAs'].includes(k)) throw new Error(`toNgsiLd: unknown option "${k}" (records, scenarioId, coreContext, complexAs)`);
  const complexAs = options.complexAs ?? 'JsonProperty';
  if (complexAs !== 'JsonProperty' && complexAs !== 'Property') throw new Error(`toNgsiLd: complexAs must be "JsonProperty" or "Property", not ${JSON.stringify(complexAs)}`);
  const core = options.coreContext ?? NGSI_LD_CORE_CONTEXT;
  if (typeof core !== 'string' || !/^https?:\/\/\S+$/.test(core)) throw new Error(`toNgsiLd: coreContext must be an http(s) URL, not ${JSON.stringify(core)}`);
  const w = new Writer(complexAs);
  let entities: NgsiLdEntity[];
  if (isObj(input) && Array.isArray(input.nodes)) {
    const issues = validateScenario(input);
    if (issues.length) throw new Error(`toNgsiLd: not a valid scenario: ${issueList(issues)}`);
    const spec = input as unknown as ScenarioSpec;
    const key = options.scenarioId ?? (slug(spec.name) || 'scenario');
    if (typeof key !== 'string' || !SCENARIO_ID.test(key)) throw new Error(`toNgsiLd: scenarioId must be letters, digits, ".", "_" and "-" (at most 128), not ${JSON.stringify(key)}`);
    entities = w.scenario(spec, key);
    if (options.records !== undefined) {
      const lib = readRecords(options.records, 'toNgsiLd: records');
      const done = new Set<string>();
      for (const u of spec.equipment ?? []) {
        const r = lib.find((x) => x.id === u.id && x.version === u.version);
        const k = `${u.id}@${u.version}`;
        if (r && !done.has(k)) entities.push(w.record(r)), done.add(k);
      }
    }
  } else {
    if (options.records !== undefined) throw new Error('toNgsiLd: options.records goes with a scenario; give the records themselves as the input');
    if (options.scenarioId !== undefined) throw new Error('toNgsiLd: options.scenarioId goes with a scenario');
    entities = readRecords(input, 'toNgsiLd').map((r) => w.record(r));
  }
  // One @context for all: openflow3d's terms (sorted), then the core context.
  const terms = new Set<string>();
  const addTerm = (t: string) => {
    if (!CORE_TERMS.has(t) && !t.startsWith('@')) terms.add(t);
  };
  const MEMBERS = new Set(['type', 'value', 'object', 'json', 'datasetId', 'unitCode', 'observedAt']);
  for (const e of entities) {
    for (const t of [e.type].flat()) addTerm(t);
    for (const [k, a] of Object.entries(e)) {
      if (k === 'id' || k === 'type') continue;
      addTerm(k);
      for (const inst of [a].flat()) if (isObj(inst)) for (const sub of Object.keys(inst)) if (!MEMBERS.has(sub)) addTerm(sub);
    }
  }
  const map: Record<string, string> = {};
  for (const t of [...terms].sort()) map[t] = `${INTEROP_NAMESPACE}ngsi-ld/${t}`;
  const context = [map, core];
  for (const e of entities) e['@context'] = context;
  return entities;
}

// ---- Reading -----------------------------------------------------------------

/**
 * Equipment records from NGSI-LD entities (a list, one entity, or their JSON
 * text), as `toNgsiLd` writes them: every `EquipmentRecord` entity gives one
 * record; entities of other types are left alone. The entities are checked
 * first (`validateNgsiLd`), and each record read must pass
 * `validateEquipment`. Throws an error that names the entity and attribute.
 */
export function fromNgsiLd(input: unknown): EquipmentRecord[] {
  if (typeof input === 'string') {
    try {
      input = JSON.parse(input);
    } catch (e) {
      throw new Error(`fromNgsiLd: not valid JSON (${(e as Error).message})`);
    }
  }
  const issues = validateNgsiLd(input);
  if (issues.length) throw new Error(`fromNgsiLd: not valid NGSI-LD: ${issueList(issues)}`);
  const list = (Array.isArray(input) ? input : [input]) as NgsiLdEntity[];
  const records: EquipmentRecord[] = [];
  const where: string[] = [];
  list.forEach((e, i) => {
    if (![e.type].flat().includes('EquipmentRecord')) return;
    const at = `$[${i}] (${e.id})`;
    const fail = (k: string, msg: string): never => {
      throw new Error(`fromNgsiLd: ${at}.${k}: ${msg}`);
    };
    const val = (k: string): unknown => {
      const a = e[k];
      if (Array.isArray(a)) return fail(k, 'has more than one instance; a record attribute has one');
      const x = a as Attr;
      const kind = x.type ?? ('json' in x ? 'JsonProperty' : 'value' in x ? 'Property' : undefined);
      if (kind === 'JsonProperty') return x.json;
      if (kind === 'Property') return x.value;
      return fail(k, `is a ${String(kind)}; a record attribute is a Property or a JsonProperty`);
    };
    const text = (k: string, required: boolean): string | undefined => {
      if (e[k] === undefined) return required ? fail(k, 'is required') : undefined;
      const v = val(k);
      return typeof v === 'string' ? v : fail(k, `must be text, not ${JSON.stringify(v)}`);
    };
    const obj = <T>(k: string, required: boolean, isList = false): T | undefined => {
      if (e[k] === undefined) return required ? fail(k, 'is required') : undefined;
      const v = val(k);
      return (isList ? Array.isArray(v) : isObj(v)) ? (v as T) : fail(k, `must be ${isList ? 'a list' : 'an object'}, not ${JSON.stringify(v)}`);
    };
    const behaviour: Record<string, unknown> = {};
    for (const k of Object.keys(e)) if (!SYSTEM.has(k) && !META.includes(k)) behaviour[k] = val(k);
    const schema = text('jsonSchema', false);
    const manufacturer = text('manufacturer', false);
    const model = text('model', false);
    const failures = obj<EquipmentRecord['failures']>('failures', false, true);
    const validity = obj<Record<string, [number, number]>>('validity', false);
    const extensions = obj<Record<string, unknown>>('extensions', false);
    const notes = text('notes', false);
    records.push(
      assembleRecord({
        ...(schema !== undefined && { schema }),
        openebf: text('openebf', true)!,
        id: text('recordId', true)!,
        version: text('recordVersion', true)!,
        name: text('equipmentName', true)!,
        ...(manufacturer !== undefined && { manufacturer }),
        ...(model !== undefined && { model }),
        class: text('equipmentClass', true)!,
        behaviour,
        ...(failures !== undefined && { failures }),
        basis: obj<EquipmentRecord['basis']>('basis', true)!,
        ...(validity !== undefined && { validity }),
        ...(extensions !== undefined && { extensions }),
        ...(notes !== undefined && { notes }),
      }),
    );
    where.push(at);
  });
  if (!records.length) throw new Error('fromNgsiLd: no equipment records: no entity of type "EquipmentRecord"');
  checkReadRecords(records, (i) => where[i]!, 'fromNgsiLd');
  return records;
}

// ---- Checking ----------------------------------------------------------------

const URI = /^[a-zA-Z][a-zA-Z0-9+.-]*:[^\s<>"{}|\\^`]+$/;
/** Characters an attribute or type name may not hold (NGSI-LD's restricted characters, and white space). */
const NAME = /^[^\s<>"'=;()\\@][^\s<>"'=;()\\]*$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const ATTR_TYPES = new Set(['Property', 'Relationship', 'GeoProperty', 'JsonProperty', 'LanguageProperty', 'VocabProperty', 'ListProperty', 'ListRelationship']);
const MEMBERS = new Set(['type', 'value', 'object', 'json', 'languageMap', 'vocab', 'valueList', 'objectList', 'objectType', 'datasetId', 'unitCode', 'observedAt', 'createdAt', 'modifiedAt', 'deletedAt', 'instanceId', 'lang']);

/**
 * Check NGSI-LD entities (a list or one entity) against the key rules of
 * NGSI-LD's normalized and concise forms: an id that is a URI and unique,
 * a type, attribute names without restricted characters, each attribute a
 * Property (with a value that is not null), Relationship (with an object URI),
 * GeoProperty, JsonProperty, LanguageProperty, VocabProperty, ListProperty or
 * ListRelationship, datasetIds that are URIs and unique within an attribute,
 * unitCode and observedAt forms, and the @context shape. Returns every problem
 * with its JSON path; [] when none.
 */
export function validateNgsiLd(input: unknown): InteropIssue[] {
  const issues: InteropIssue[] = [];
  const err = (path: string, message: string) => void issues.push({ path, message });
  const list = Array.isArray(input) ? input : isObj(input) ? [input] : null;
  if (!list) return [{ path: '$', message: 'must be an NGSI-LD entity or a list of them' }];
  const prefix = Array.isArray(input) ? (i: number) => `$[${i}]` : () => '$';
  const ids = new Map<string, string>();

  const instance = (a: unknown, p: string, depth: number) => {
    if (!isObj(a)) return err(p, 'an attribute must be an object { type, value | object | json … }');
    if (depth > 16) return err(p, 'sub-attributes are nested more than 16 levels deep');
    const kind = a.type ?? ('object' in a ? 'Relationship' : 'json' in a ? 'JsonProperty' : 'languageMap' in a ? 'LanguageProperty' : 'vocab' in a ? 'VocabProperty' : 'valueList' in a ? 'ListProperty' : 'objectList' in a ? 'ListRelationship' : 'value' in a ? 'Property' : undefined);
    if (kind === undefined) return err(p, 'has no type and no value, object or json');
    if (typeof kind !== 'string' || !ATTR_TYPES.has(kind)) return err(`${p}.type`, `must be ${[...ATTR_TYPES].join(', ')}, not ${JSON.stringify(kind)}`);
    const uri = (v: unknown, q: string) => typeof v === 'string' && URI.test(v) ? true : (err(q, `must be a URI, not ${JSON.stringify(v)}`), false);
    switch (kind) {
      case 'Property':
        if (a.value === undefined || a.value === null) err(`${p}.value`, 'a Property needs a value, and it may not be null');
        if (a.unitCode !== undefined && (typeof a.unitCode !== 'string' || !a.unitCode)) err(`${p}.unitCode`, 'must be a non-empty string (a UN/CEFACT common code such as "MTS")');
        break;
      case 'GeoProperty':
        if (!isObj(a.value) || typeof a.value.type !== 'string' || !Array.isArray(a.value.coordinates)) err(`${p}.value`, 'a GeoProperty value is GeoJSON geometry { type, coordinates }');
        break;
      case 'Relationship':
        if (Array.isArray(a.object)) {
          if (!a.object.length) err(`${p}.object`, 'must not be an empty list');
          a.object.forEach((o, i) => uri(o, `${p}.object[${i}]`));
        } else uri(a.object, `${p}.object`);
        break;
      case 'JsonProperty':
        if (a.json === undefined) err(`${p}.json`, 'a JsonProperty needs json');
        break;
      case 'LanguageProperty':
        if (!isObj(a.languageMap) || !Object.values(a.languageMap).every((t) => typeof t === 'string' || (Array.isArray(t) && t.every((x) => typeof x === 'string'))))
          err(`${p}.languageMap`, 'must be an object of language: text');
        break;
      case 'VocabProperty':
        if (!(typeof a.vocab === 'string' || (Array.isArray(a.vocab) && a.vocab.length && a.vocab.every((x) => typeof x === 'string')))) err(`${p}.vocab`, 'must be a term or a list of terms');
        break;
      case 'ListProperty':
        if (!Array.isArray(a.valueList)) err(`${p}.valueList`, 'must be a list');
        break;
      case 'ListRelationship':
        if (!Array.isArray(a.objectList)) err(`${p}.objectList`, 'must be a list');
        break;
    }
    if (a.datasetId !== undefined) uri(a.datasetId, `${p}.datasetId`);
    if (a.observedAt !== undefined && (typeof a.observedAt !== 'string' || !DATE_TIME.test(a.observedAt))) err(`${p}.observedAt`, 'must be a date and time in ISO 8601 with a zone, e.g. "2026-03-02T06:00:00Z"');
    for (const [k, v] of Object.entries(a)) {
      if (MEMBERS.has(k)) continue;
      if (!NAME.test(k)) err(`${p}.${k}`, 'is not a valid attribute name');
      attribute(v, `${p}.${k}`, depth + 1);
    }
  };
  const attribute = (a: unknown, p: string, depth: number) => {
    if (!Array.isArray(a)) return instance(a, p, depth);
    if (!a.length) return err(p, 'an attribute with several instances must list at least one');
    const seen = new Set<string>();
    let defaults = 0;
    a.forEach((x, i) => {
      instance(x, `${p}[${i}]`, depth);
      if (!isObj(x)) return;
      if (x.datasetId === undefined) {
        if (++defaults > 1) err(`${p}[${i}]`, 'only one instance may have no datasetId');
      } else if (typeof x.datasetId === 'string') {
        if (seen.has(x.datasetId)) err(`${p}[${i}].datasetId`, `"${x.datasetId}" is used twice in this attribute`);
        seen.add(x.datasetId);
      }
    });
  };

  list.forEach((e, i) => {
    const p = prefix(i);
    if (!isObj(e)) return err(p, 'an entity must be an object { id, type, … }');
    if (typeof e.id !== 'string' || !URI.test(e.id)) err(`${p}.id`, `must be a URI, such as "urn:ngsi-ld:Type:1", not ${JSON.stringify(e.id)}`);
    else if (ids.has(e.id)) err(`${p}.id`, `"${e.id}" is also the id of ${ids.get(e.id)}: ids must be unique`);
    else ids.set(e.id, p);
    const types = [e.type].flat();
    if (e.type === undefined || !types.length || !types.every((t) => typeof t === 'string' && NAME.test(t))) err(`${p}.type`, 'must be a type name (or a list of them) without spaces or restricted characters');
    const ctx = e['@context'];
    if (ctx !== undefined && !(typeof ctx === 'string' || isObj(ctx) || (Array.isArray(ctx) && ctx.every((c) => typeof c === 'string' || isObj(c))))) err(`${p}['@context']`, 'must be a URL, an object, or a list of them');
    for (const [k, v] of Object.entries(e)) {
      if (k === 'id' || k === 'type' || k === '@context') continue;
      if (!NAME.test(k)) err(`${p}.${k}`, 'is not a valid attribute name (no spaces or < > " \' = ; ( ) \\, and not starting with @)');
      if (k === 'createdAt' || k === 'modifiedAt' || k === 'deletedAt') {
        if (typeof v !== 'string' || !DATE_TIME.test(v)) err(`${p}.${k}`, 'must be a date and time in ISO 8601 with a zone');
        continue;
      }
      if (k === 'scope') continue;
      attribute(v, `${p}.${k}`, 0);
    }
  });
  return issues;
}
