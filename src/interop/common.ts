// What the AAS and NGSI-LD writers and readers share: openflow3d's own
// namespace, the units of OpenEBF parameters, reading a list of records, and
// putting a record back together in its usual field order.
import { type EquipmentRecord, validateEquipment } from '../scenario/equipment.js';

/** One problem found in an AAS environment or a list of NGSI-LD entities: where (a JSON path) and what. */
export interface InteropIssue {
  path: string;
  message: string;
}

/**
 * openflow3d's own namespace for the semantic ids (AAS) and terms (NGSI-LD)
 * it defines. It is an example namespace (the `.example` domain is reserved
 * and resolves nowhere): the ids are stable names, not links, and are not
 * official IDTA or ETSI identifiers. docs/interop.md lists them.
 */
export const INTEROP_NAMESPACE = 'https://openflow3d.example/ns/1/';

export const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A parameter's unit and kind of value: from its full path first ("breaks.after"), else its last part ("speed"). */
export interface ParamUnit {
  /** The unit symbol, SI: "m/s", "s"; absent for counts and words. */
  unit?: string;
  /** The UN/CEFACT common code NGSI-LD uses as `unitCode`, where there is one. */
  cefact?: string;
  /** A whole number (a count of places, lifts, layers). */
  count?: boolean;
}

const UNIT: Record<string, ParamUnit> = {
  'm/s': { unit: 'm/s', cefact: 'MTS' },
  'm/s²': { unit: 'm/s²', cefact: 'MSK' },
  m: { unit: 'm', cefact: 'MTR' },
  s: { unit: 's', cefact: 'SEC' },
  '1/h': { unit: '1/h' },
};
const BY_PATH: Record<string, string> = { 'breaks.after': 's', 'breaks.length': 's' };
const BY_LEAF: Record<string, string> = {
  speed: 'm/s',
  walkSpeed: 'm/s',
  acceleration: 'm/s²',
  minGap: 'm',
  width: 'm',
  carrierPitch: 'm',
  cycleTime: 's',
  pickTime: 's',
  handlingTime: 's',
  manoeuvreTime: 's',
  maxDwell: 's',
  fatiguePerHour: '1/h',
  mtbf: 's',
  mttr: 's',
};
const COUNTS = new Set(['places', 'orderPositions', 'sourcePositions', 'lifts', 'storageDepth', 'bufferPlacesPerLevel', 'loadsPerTrip', 'casesPerLayer', 'layers', 'maxRecirculations']);

/** The unit of an OpenEBF parameter (behaviour path, or "mtbf"/"mttr" of a failure). */
export function paramUnit(path: string): ParamUnit {
  const leaf = path.slice(path.lastIndexOf('.') + 1);
  const u = BY_PATH[path] ?? BY_LEAF[leaf];
  if (u) return UNIT[u]!;
  return COUNTS.has(leaf) ? { count: true } : {};
}

/**
 * The records of an input: a list, `{ records: [...] }` (a library file) or
 * one record. Each must pass `validateEquipment`, and an id and version may
 * appear once. Throws an error that names the record and the field.
 */
export function readRecords(input: unknown, who: string): EquipmentRecord[] {
  const list = Array.isArray(input) ? input : isObj(input) && Array.isArray(input.records) ? input.records : isObj(input) && typeof input.openebf === 'string' ? [input] : null;
  if (!list) throw new Error(`${who}: give equipment records: a list, { records: [...] } or one record`);
  if (!list.length) throw new Error(`${who}: the list of equipment records is empty`);
  const seen = new Set<string>();
  list.forEach((r, i) => {
    const name = isObj(r) && typeof r.id === 'string' ? `"${r.id}"` : `#${i + 1}`;
    const issues = validateEquipment(r);
    if (issues.length) throw new Error(`${who}: equipment record ${name}: ${issues.map((x) => `${x.path}: ${x.message}`).join('; ')}`);
    const rec = r as EquipmentRecord;
    const key = `${rec.id}@${rec.version}`;
    if (seen.has(key)) throw new Error(`${who}: equipment record "${rec.id}" version ${rec.version} is given twice`);
    seen.add(key);
  });
  return list as EquipmentRecord[];
}

/** The parts of a record as read back, put in the usual field order (absent optional fields left out). */
export function assembleRecord(p: {
  schema?: string;
  openebf: string;
  id: string;
  version: string;
  name: string;
  manufacturer?: string;
  model?: string;
  class: string;
  behaviour: Record<string, unknown>;
  failures?: EquipmentRecord['failures'];
  basis: EquipmentRecord['basis'];
  validity?: Record<string, [number, number]>;
  extensions?: Record<string, unknown>;
  notes?: string;
}): EquipmentRecord {
  const r: Record<string, unknown> = {};
  if (p.schema !== undefined) r.$schema = p.schema;
  Object.assign(r, { openebf: p.openebf, id: p.id, version: p.version, name: p.name });
  if (p.manufacturer !== undefined) r.manufacturer = p.manufacturer;
  if (p.model !== undefined) r.model = p.model;
  r.class = p.class;
  r.behaviour = p.behaviour;
  if (p.failures !== undefined) r.failures = p.failures;
  r.basis = p.basis;
  if (p.validity !== undefined) r.validity = p.validity;
  if (p.extensions !== undefined) r.extensions = p.extensions;
  if (p.notes !== undefined) r.notes = p.notes;
  return r as unknown as EquipmentRecord;
}

/** Throws when records read back are not valid OpenEBF records, naming each problem. */
export function checkReadRecords(records: EquipmentRecord[], where: (i: number) => string, who: string): void {
  const seen = new Set<string>();
  records.forEach((r, i) => {
    const issues = validateEquipment(r);
    if (issues.length) throw new Error(`${who}: ${where(i)}: the record read back is not a valid equipment record: ${issues.map((x) => `${x.path}: ${x.message}`).join('; ')}`);
    const key = `${r.id}@${r.version}`;
    if (seen.has(key)) throw new Error(`${who}: ${where(i)}: equipment record "${r.id}" version ${r.version} is given twice`);
    seen.add(key);
  });
}

/** A short list of issues for an error message: the first few, and how many more. */
export function issueList(issues: InteropIssue[], max = 8): string {
  const shown = issues.slice(0, max).map((i) => `${i.path}: ${i.message}`);
  return `${shown.join('; ')}${issues.length > max ? `; and ${issues.length - max} more` : ''}`;
}
