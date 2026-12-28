// The properties panel's fields, read from the scenario JSON Schema: one field
// per property of a node type, with its kind, choices, limits and description.
import { point, scenarioJsonSchema } from '../scenario/schema.js';
import type { NodeSpec, ScenarioSpec } from '../scenario/spec.js';
import { liftEnds } from './palette.js';

/**
 * How a field is edited: a number, a whole number, text, one of a list
 * (`choice`), yes/no/unset (`boolean`), the id of another node (`ref`), a list
 * of node ids (`refs`, a track's exits), a point [x, y, z] (`point`), or JSON
 * text for anything else (distributions, lists, objects).
 */
export type FieldKind = 'number' | 'integer' | 'text' | 'choice' | 'boolean' | 'ref' | 'refs' | 'point' | 'json';

/** One field of the properties panel. */
export interface FieldSpec {
  /** The node's key, e.g. "speed". */
  key: string;
  kind: FieldKind;
  /** The scenario format requires it. */
  required: boolean;
  /** From the schema's description (English), if it has one. */
  description?: string;
  /**
   * With `description`: a stable key to look a translation of it up by,
   * `<node type>.<key>` ("track.speed"). The numbers a translation may need
   * are `min`, `max` and `options`.
   */
  code?: string;
  /** For `choice`: the allowed values. For `ref` and `refs`: the ids it may name. */
  options?: readonly string[];
  /** Limits from the schema, for number inputs. */
  min?: number;
  max?: number;
  /** The lower limit itself is not allowed (`exclusiveMinimum`). */
  minExclusive?: boolean;
}

type Schema = { type?: string; enum?: readonly unknown[]; const?: unknown; description?: string; minimum?: number; maximum?: number; exclusiveMinimum?: number; properties?: Record<string, Schema>; required?: readonly string[]; oneOf?: readonly Schema[]; items?: Schema };

/** Keys that name another node, and the node types (with sorter inducts, fleet pickups and workstation ports) they may name. */
const REF_KEYS: Record<string, 'flow' | 'track' | 'crew'> = { output: 'flow', sourceOutput: 'flow', orderOutput: 'flow', palletOutput: 'flow', crew: 'crew' };
const FLOW_TYPES = new Set(['track', 'station', 'aisle', 'sink', 'palletizer', 'depalletizer', 'dock']);

const nodeSchemas = (): Schema[] => ((scenarioJsonSchema as unknown as Schema).properties!.nodes!.items!.oneOf ?? []) as Schema[];

/** The JSON Schema of one node type, or undefined for an unknown type. */
export function nodeSchema(type: string): Schema | undefined {
  return nodeSchemas().find((s) => s.properties?.type?.const === type);
}

/** Ids a reference field may name: flow targets (tracks, stations, sinks, … and sorter inducts, fleet pickups, workstation ports), or crews. */
export function refOptions(spec: ScenarioSpec, what: 'flow' | 'track' | 'crew', exclude?: string): string[] {
  const out: string[] = [];
  for (const n of spec.nodes) {
    if (typeof n?.id !== 'string' || n.id === exclude) continue;
    if (what === 'crew') {
      if (n.type === 'crew') out.push(n.id);
      continue;
    }
    if (what === 'track') {
      if (n.type === 'track') out.push(n.id);
      continue;
    }
    if (FLOW_TYPES.has(n.type)) out.push(n.id);
    if (n.type === 'sorter') for (const x of n.inducts ?? []) out.push(x.id);
    if (n.type === 'fleet') for (const x of n.pickups ?? []) out.push(x.id);
    if (n.type === 'workstation') out.push(`${n.id}.source`, `${n.id}.order`);
    out.push(...liftEnds(n));
  }
  return out;
}

/**
 * The fields of a node for the properties panel, in the schema's order, made
 * from the scenario JSON Schema (`scenarioJsonSchema`): types, enums, limits
 * and descriptions come from there. `type` is left out (it can't change).
 */
export function fieldsFor(node: NodeSpec, spec: ScenarioSpec): FieldSpec[] {
  const schema = nodeSchema(node.type);
  if (!schema?.properties) return valueFields(node, spec);
  const required = new Set(schema.required ?? []);
  const fields: FieldSpec[] = [];
  for (const [key, p] of Object.entries(schema.properties)) {
    if (key === 'type') continue;
    const f: FieldSpec = { key, kind: 'json', required: required.has(key) };
    if (p.description) (f.description = p.description), (f.code = `${node.type}.${key}`);
    if (key === 'exits' && node.type === 'track') {
      f.kind = 'refs';
      f.options = refOptions(spec, 'flow', node.id);
    } else if (REF_KEYS[key] && p.type === 'string') {
      f.kind = 'ref';
      f.options = refOptions(spec, REF_KEYS[key]!, node.id);
    } else if (p === (point as unknown)) f.kind = 'point';
    else if (p.enum) {
      f.kind = 'choice';
      f.options = p.enum.map(String);
    } else if (p.type === 'number' || p.type === 'integer') {
      f.kind = p.type;
      if (p.minimum !== undefined) f.min = p.minimum;
      if (p.exclusiveMinimum !== undefined) (f.min = p.exclusiveMinimum), (f.minExclusive = true);
      if (p.maximum !== undefined) f.max = p.maximum;
    } else if (p.type === 'boolean') f.kind = 'boolean';
    else if (p.type === 'string') f.kind = 'text';
    fields.push(f);
  }
  // Left out of the compact schema (schema.ts), like the detail of an aisle's shuttle; a yes or no needs its own field here.
  if (node.type === 'workstation') fields.push({ key: 'passThrough', kind: 'boolean', required: false, code: 'workstation.passThrough', description: 'Let loads whose `dest` is elsewhere pass through each port to its output, with no pick. Default false.' });
  return fields;
}

/** A field's value as text for an input: numbers and text as they are, JSON for the rest, "" when unset. */
export function fieldText(f: FieldSpec, value: unknown): string {
  if (value === undefined) return '';
  if (f.kind === 'number' || f.kind === 'integer' || f.kind === 'text' || f.kind === 'choice' || f.kind === 'ref') return String(value);
  if (f.kind === 'boolean') return value === true ? 'true' : value === false ? 'false' : JSON.stringify(value);
  return JSON.stringify(value);
}

/**
 * Text typed into a field, as the value to store: undefined for empty (the
 * key is removed), a number for number fields, parsed JSON for JSON fields.
 * Text that isn't a number or JSON is stored as typed, so the validator's
 * message points at the field instead of the edit being lost.
 */
export function parseField(f: FieldSpec, text: string): unknown {
  const t = text.trim();
  if (t === '') return undefined;
  if (f.kind === 'number' || f.kind === 'integer') {
    const v = Number(t);
    return Number.isFinite(v) ? v : t;
  }
  if (f.kind === 'boolean') return t === 'true' ? true : t === 'false' ? false : t;
  if (f.kind === 'text' || f.kind === 'choice' || f.kind === 'ref') return text;
  try {
    return JSON.parse(t);
  } catch {
    return t;
  }
}

/**
 * Fields for a node type the editor's schema doesn't have (one registered from
 * outside the core, such as openflow3d/equipment-extra's): one per key it has,
 * by its value: a number, true or false, text (an id of another node is a
 * reference), a position [x, y, z], or JSON for anything else.
 */
function valueFields(node: NodeSpec, spec: ScenarioSpec): FieldSpec[] {
  const ids = new Set(refOptions(spec, 'flow', node.id));
  return Object.entries(node)
    .filter(([k]) => k !== 'type')
    .map(([key, v]): FieldSpec => {
      const f: FieldSpec = { key, kind: 'json', required: key === 'id' };
      if (typeof v === 'number') f.kind = 'number';
      else if (typeof v === 'boolean') f.kind = 'boolean';
      else if (typeof v === 'string') {
        f.kind = key !== 'id' && ids.has(v) ? 'ref' : 'text';
        if (f.kind === 'ref') f.options = [...ids];
      } else if (key === 'position' && Array.isArray(v) && v.length === 3) f.kind = 'point';
      return f;
    });
}
