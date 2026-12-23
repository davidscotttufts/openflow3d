// The mapping file of a warehouse event feed: a site's own field names, event
// codes and names of trucks, doors, places and people, turned into those of
// the event format and the operations file, so a site need not rename them
// (schema/wms-map-v1.json, docs/live-site.md).
import { moment } from './csv-table.js';
import { WMS_EVENT_KINDS, WMS_FIELDS, WMS_LIMITS, type WmsEventKind, type WmsField } from './wms-events.js';

/** Lists of codes: the site's code → the name used here. `place` is for `from` and `to`. */
export type WmsCodeList = 'source' | 'truck' | 'at' | 'door' | 'order' | 'task' | 'person' | 'vehicle' | 'crew' | 'what' | 'item' | 'place';
export const WMS_CODE_LISTS: readonly WmsCodeList[] = ['source', 'truck', 'at', 'door', 'order', 'task', 'person', 'vehicle', 'crew', 'what', 'item', 'place'];

/** A mapping file: `{ "version": 1, "fields": { ... }, "kinds": { ... }, "codes": { ... } }`. */
export interface WmsMap {
  version: 1;
  /** A name for the site or system, kept for people. */
  name?: string;
  /**
   * The moment of simulated time 0, the start of the day of the operations
   * file: a date and time ("2026-03-02T06:00:00Z", or with an offset) or Unix
   * seconds. Needed when events carry dates or Unix times.
   */
  start?: string | number;
  /** The site's name for each field, where it differs: `{ "truck": "TrailerNo", "kind": "EventCode", "t": "Timestamp" }`. */
  fields?: Partial<Record<WmsField, string>>;
  /** The site's event codes → kinds: `{ "ARR": "truck.arrived", "DCK": "truck.at-door" }`. */
  kinds?: Record<string, WmsEventKind>;
  /** The site's codes → names here, by list: `{ "door": { "D01": "door-1" }, "place": { "A-01": "aisle-1" } }`. */
  codes?: Partial<Record<WmsCodeList, Record<string, string>>>;
}

const MAP_KEYS = ['$schema', 'version', 'name', 'start', 'fields', 'kinds', 'codes'];

/** The moment of simulated time 0 (ms since 1970) and its offset in minutes, or what is wrong with it. */
export function startOf(start: unknown): { t0: number; zone: number } | string {
  if (typeof start === 'number') return Number.isFinite(start) && start >= 0 ? { t0: start * 1000, zone: 0 } : 'start must be Unix seconds, 0 or more';
  if (typeof start !== 'string') return 'start must be a date and time as text, or Unix seconds';
  const m = moment(start.trim());
  if (typeof m === 'string' || !('date' in m)) return `start must be a date and time such as 2026-03-02T06:00:00Z (got ${JSON.stringify(start).slice(0, 60)})`;
  return { t0: m.date, zone: m.zone ?? 0 };
}

/**
 * Check a mapping file. Returns the problems as sentences that name the field
 * or code; empty when it is fine. Names are looked up when a LiveSite takes it.
 */
export function validateWmsMap(map: unknown): string[] {
  const out: string[] = [];
  if (!map || typeof map !== 'object' || Array.isArray(map)) return ['the mapping must be an object { version: 1, fields, kinds, codes }'];
  const m = map as Record<string, unknown>;
  for (const k of Object.keys(m)) if (!MAP_KEYS.includes(k)) out.push(`unknown key "${k.slice(0, 50)}" (a mapping takes ${MAP_KEYS.slice(1).join(', ')})`);
  if (m.version !== 1) out.push(`version must be 1, got ${JSON.stringify(m.version)}`);
  if (m.name !== undefined && typeof m.name !== 'string') out.push('name must be text');
  if (m.start !== undefined) {
    const s = startOf(m.start);
    if (typeof s === 'string') out.push(s);
  }
  const L = WMS_LIMITS.idLength;
  const okText = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= L;
  let codes = 0;
  const object = (where: string, v: unknown): v is Record<string, unknown> => {
    if (v && typeof v === 'object' && !Array.isArray(v)) return true;
    out.push(`${where} must be an object`);
    return false;
  };
  if (m.fields !== undefined && object('fields', m.fields)) {
    const theirs = new Map<string, string>();
    for (const [f, name] of Object.entries(m.fields)) {
      if (!(WMS_FIELDS as readonly string[]).includes(f)) out.push(`fields: "${f.slice(0, 50)}" is not a field of an event (fields: ${WMS_FIELDS.join(', ')})`);
      else if (!okText(name)) out.push(`fields.${f} must be the site's name for it, 1 to ${L} characters`);
      else if (theirs.has(name as string)) out.push(`fields: "${name}" is given for both ${theirs.get(name as string)} and ${f}`);
      else theirs.set(name as string, f);
    }
  }
  if (m.kinds !== undefined && object('kinds', m.kinds))
    for (const [code, kind] of Object.entries(m.kinds)) {
      codes++;
      if (code.length === 0 || code.length > L) out.push(`kinds: a code must be 1 to ${L} characters`);
      else if (typeof kind !== 'string' || !(WMS_EVENT_KINDS as readonly string[]).includes(kind)) out.push(`kinds["${code}"] must be one of ${WMS_EVENT_KINDS.join(', ')}, got ${JSON.stringify(kind)?.slice(0, 60)}`);
    }
  if (m.codes !== undefined && object('codes', m.codes))
    for (const [list, v] of Object.entries(m.codes)) {
      if (!(WMS_CODE_LISTS as readonly string[]).includes(list)) {
        out.push(`codes: "${list.slice(0, 50)}" is not a list of codes (lists: ${WMS_CODE_LISTS.join(', ')})`);
        continue;
      }
      if (!object(`codes.${list}`, v)) continue;
      for (const [code, name] of Object.entries(v)) {
        codes++;
        if (code.length === 0 || code.length > L) out.push(`codes.${list}: a code must be 1 to ${L} characters`);
        else if (!okText(name)) out.push(`codes.${list}["${code}"] must be a name of 1 to ${L} characters`);
      }
    }
  if (codes > WMS_LIMITS.codes) out.push(`${codes} codes is more than the ${WMS_LIMITS.codes} a mapping may hold`);
  return out;
}

const NUMBERS = new Set(['seq', 'unloaded', 'loaded', 'qty']);
const LISTS: Partial<Record<WmsField, WmsCodeList>> = { source: 'source', truck: 'truck', at: 'at', door: 'door', order: 'order', task: 'task', person: 'person', vehicle: 'vehicle', crew: 'crew', what: 'what', item: 'item', from: 'place', to: 'place' };

/**
 * A site's own event as an event of this format, by the mapping: fields
 * renamed, codes looked up, numbers written as text read as numbers. Fields
 * the mapping doesn't name are left out. Empty values count as missing.
 */
export function fromSite(raw: Record<string, unknown>, map: WmsMap): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of WMS_FIELDS) {
    const key = map.fields?.[f] ?? f;
    if (!Object.hasOwn(raw, key)) continue;
    let v = raw[key];
    if (v === '' || v === null || v === undefined) continue;
    if (f === 'info') {
      out.info = v;
      continue;
    }
    if (typeof v === 'string') v = v.trim();
    if ((NUMBERS.has(f) || f === 't') && typeof v === 'string' && /^-?(\d+(?:\.\d*)?|\.\d+)$/.test(v)) v = Number(v);
    else if (!NUMBERS.has(f) && f !== 't' && typeof v === 'number') v = String(v);
    if (f === 'kind' && typeof v === 'string' && map.kinds && Object.hasOwn(map.kinds, v)) v = map.kinds[v];
    const list = LISTS[f];
    const codes = list && map.codes?.[list];
    if (codes && typeof v === 'string' && Object.hasOwn(codes, v)) v = codes[v];
    out[f] = v;
  }
  return out;
}
