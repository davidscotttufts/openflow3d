// Warehouse event messages: what a site's warehouse, yard or labour system
// sends to keep a LiveSite current (docs/live-site.md, schema/wms-events-v1.json).
// This file checks one message and never throws on bad input.

/** The kinds of warehouse event. */
export type WmsEventKind =
  | 'truck.arrived'
  | 'truck.at-door'
  | 'truck.progress'
  | 'truck.departed'
  | 'truck.cancelled'
  | 'order.released'
  | 'order.picked'
  | 'order.packed'
  | 'order.loaded'
  | 'order.shipped'
  | 'task.started'
  | 'task.finished'
  | 'stock.moved'
  | 'shift.started'
  | 'shift.ended';

export const WMS_EVENT_KINDS: readonly WmsEventKind[] = [
  'truck.arrived',
  'truck.at-door',
  'truck.progress',
  'truck.departed',
  'truck.cancelled',
  'order.released',
  'order.picked',
  'order.packed',
  'order.loaded',
  'order.shipped',
  'task.started',
  'task.finished',
  'stock.moved',
  'shift.started',
  'shift.ended',
];

/**
 * One warehouse event. Every event names its `source` (the system that sent
 * it), a `seq` that rises by at least 1 per event from that source, and the
 * time `t` it happened. Names of trucks and doors are those of the operations
 * file; a mapping file turns a site's own names and codes into them.
 */
export interface WmsEvent {
  /** The system that sent it. Sequence numbers are per source. */
  source: string;
  /** Sequence number: a whole number from 0, rising per source. */
  seq: number;
  /**
   * When it happened: seconds of simulated time, or with a `start` (in the
   * mapping or the LiveSite's options) Unix seconds or a date and time such as
   * "2026-03-02T07:15:00Z".
   */
  t: number | string;
  kind: WmsEventKind;
  /** `truck.*`, and optionally `order.loaded`, `order.shipped`, `task.*`: the booked truck. */
  truck?: string;
  /** `truck.*`: the dock or yard it is booked at, where two have a truck of that name. */
  at?: string;
  /** `truck.at-door` (needed): the dock door. */
  door?: string;
  /** `truck.progress`: loads taken off it so far. */
  unloaded?: number;
  /** `truck.progress`: loads put on it so far. */
  loaded?: number;
  /** `order.*` (needed), and optionally `task.*`: the order's id. */
  order?: string;
  /** `task.*` (needed): the task's id. */
  task?: string;
  /** `task.*`, `shift.*`: the person. */
  person?: string;
  /** `task.*`: the vehicle (a forklift, a tugger). */
  vehicle?: string;
  /** `shift.*`: the crew, for a whole crew at once. */
  crew?: string;
  /** `task.started`: what it is ("unload", "pick", "put away"). */
  what?: string;
  /** `stock.moved` (needed): the item. */
  item?: string;
  /** `stock.moved`: how many loads of it. Default 1. */
  qty?: number;
  /** `stock.moved`: the place it was taken from; missing for stock that came in. */
  from?: string;
  /** `stock.moved`, `task.*`: the place it went to; missing for stock that went out. */
  to?: string;
  /** `stock.moved`: the load's id (a licence plate), if known. */
  load?: string;
  /** Anything else the system wants to pass on; kept, not read. */
  info?: Record<string, unknown>;
}

/** Limits on what a LiveSite accepts. A payload over them is refused and counted, never thrown on. */
export const WMS_LIMITS = {
  /** Characters of JSON text in one payload. */
  textLength: 65536,
  /** Events in one batch (a payload that is a list). */
  batch: 1000,
  /** Characters in an id, a name or a code. */
  idLength: 200,
  /** Keys in `info`. */
  infoKeys: 32,
  /** Most of one item moved at once, and most loads on a truck. */
  quantity: 100000,
  /** Sources heard from. */
  sources: 100,
  /** Orders followed. */
  orders: 100000,
  /** Tasks under way at once. */
  tasks: 10000,
  /** Places with stock, and items in each. */
  places: 10000,
  /** People and vehicles followed. */
  workers: 10000,
  /** Codes in a mapping file, all lists together. */
  codes: 100000,
  /** Lines in a recording. */
  recordingLines: 1_000_000,
  /** Characters of one CSV file. */
  csvLength: 8 * 1024 * 1024,
  /** Rows of one CSV file. */
  csvRows: 100000,
} as const;

/** The fields an event may have. */
export const WMS_FIELDS = ['source', 'seq', 't', 'kind', 'truck', 'at', 'door', 'unloaded', 'loaded', 'order', 'task', 'person', 'vehicle', 'crew', 'what', 'item', 'qty', 'from', 'to', 'load', 'info'] as const;
export type WmsField = (typeof WMS_FIELDS)[number];

const ORDER = { needs: ['order'], allows: ['truck'] };
/** Which fields each kind needs (besides the envelope) and allows. */
export const WMS_NEEDS: Record<WmsEventKind, { needs: string[]; allows: string[] }> = {
  'truck.arrived': { needs: ['truck'], allows: ['at'] },
  'truck.at-door': { needs: ['truck', 'door'], allows: ['at'] },
  'truck.progress': { needs: ['truck'], allows: ['at', 'unloaded', 'loaded'] },
  'truck.departed': { needs: ['truck'], allows: ['at'] },
  'truck.cancelled': { needs: ['truck'], allows: ['at'] },
  'order.released': ORDER,
  'order.picked': ORDER,
  'order.packed': ORDER,
  'order.loaded': ORDER,
  'order.shipped': ORDER,
  'task.started': { needs: ['task'], allows: ['person', 'vehicle', 'what', 'order', 'truck', 'to'] },
  'task.finished': { needs: ['task'], allows: ['person', 'vehicle', 'order', 'truck', 'to'] },
  'stock.moved': { needs: ['item'], allows: ['qty', 'from', 'to', 'load'] },
  'shift.started': { needs: [], allows: ['person', 'crew'] },
  'shift.ended': { needs: [], allows: ['person', 'crew'] },
};

const TEXT = ['source', 'truck', 'at', 'door', 'order', 'task', 'person', 'vehicle', 'crew', 'what', 'item', 'from', 'to', 'load'];
const COUNTS = ['unloaded', 'loaded', 'qty'];

const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

/**
 * Check one warehouse event. Returns null if it is well formed, else what is
 * wrong with it, in a sentence. Names are not looked up here (see LiveSite).
 */
export function checkWmsEvent(m: unknown): string | null {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return 'an event must be an object';
  // Own fields only: nothing is read from a prototype.
  const o = Object.fromEntries(Object.entries(m)) as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!(WMS_FIELDS as readonly string[]).includes(k)) return `unknown field "${k.slice(0, 50)}${k.length > 50 ? '…' : ''}" (put extra fields in "info")`;
  const L = WMS_LIMITS;
  if (!isText(o.source, L.idLength)) return `source must be text of 1 to ${L.idLength} characters`;
  if (!(typeof o.seq === 'number' && Number.isInteger(o.seq) && o.seq >= 0 && o.seq <= Number.MAX_SAFE_INTEGER)) return 'seq must be a whole number, 0 or more';
  if (!((typeof o.t === 'number' && Number.isFinite(o.t)) || isText(o.t, 40))) return 't must be a number of seconds, or a date and time as text';
  if (typeof o.kind !== 'string' || !(WMS_EVENT_KINDS as readonly string[]).includes(o.kind)) return `kind must be one of ${WMS_EVENT_KINDS.join(', ')}`;
  const kind = o.kind as WmsEventKind;
  const spec = WMS_NEEDS[kind];
  for (const k of spec.needs) if (o[k] === undefined) return `a "${kind}" event needs ${k}`;
  for (const k of [...TEXT.slice(1), ...COUNTS]) if (o[k] !== undefined && !spec.needs.includes(k) && !spec.allows.includes(k)) return `a "${kind}" event takes no ${k}`;
  for (const k of TEXT) if (o[k] !== undefined && !isText(o[k], L.idLength)) return `${k} must be text of 1 to ${L.idLength} characters`;
  for (const k of COUNTS) if (o[k] !== undefined && !(typeof o[k] === 'number' && Number.isInteger(o[k]) && (o[k] as number) >= 0 && (o[k] as number) <= L.quantity)) return `${k} must be a whole number from 0 to ${L.quantity}`;
  if (kind === 'truck.progress' && o.unloaded === undefined && o.loaded === undefined) return 'a "truck.progress" event needs unloaded or loaded';
  if (kind.startsWith('task.') && o.person === undefined && o.vehicle === undefined) return `a "${kind}" event needs person or vehicle (or both)`;
  if (kind.startsWith('shift.') && (o.person === undefined) === (o.crew === undefined)) return `a "${kind}" event needs one of person or crew`;
  if (kind === 'stock.moved') {
    if (o.from === undefined && o.to === undefined) return 'a "stock.moved" event needs from, to or both';
    if (o.qty === 0) return 'qty must be 1 or more';
    if (o.from !== undefined && o.from === o.to) return 'from and to are the same place';
  }
  if (o.info !== undefined) {
    if (!o.info || typeof o.info !== 'object' || Array.isArray(o.info)) return 'info must be an object';
    if (Object.keys(o.info).length > L.infoKeys) return `info may have at most ${L.infoKeys} keys`;
  }
  return null;
}
