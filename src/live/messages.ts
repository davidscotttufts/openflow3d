// Controller state messages: what a site's PLC gateway or MQTT bridge sends
// (docs/live-conveyor.md, schema/controller-states-v1.json). This file checks
// one message and gives it back in a plain form; it never throws on bad input.

/** The state of a conveyor or machine. */
export type EquipmentState = 'running' | 'stopped' | 'faulted' | 'blocked';
/** The state of a station (a workstation, a pack bench, a palletizer cell). */
export type StationState = 'idle' | 'working' | 'starved' | 'blocked' | 'faulted' | 'off';

export const EQUIPMENT_STATES: readonly EquipmentState[] = ['running', 'stopped', 'faulted', 'blocked'];
export const STATION_STATES: readonly StationState[] = ['idle', 'working', 'starved', 'blocked', 'faulted', 'off'];

/** The kinds of controller message. */
export type ControllerMessageKind = 'state' | 'occupancy' | 'scan' | 'decision' | 'station' | 'counter';
export const MESSAGE_KINDS: readonly ControllerMessageKind[] = ['state', 'occupancy', 'scan', 'decision', 'station', 'counter'];

/**
 * One message from a controller gateway. Every message names its `source` (the
 * gateway or PLC), a `seq` that rises by at least 1 per message from that
 * source, and a timestamp `t`. It names what it is about with a gateway `tag`
 * (looked up in the mapping file), or a scenario `node` id directly, or for a
 * counter a `counter` name.
 */
export interface ControllerMessage {
  /** The gateway or PLC that sent it. Sequence numbers are per source. */
  source: string;
  /** Sequence number: a whole number from 0, rising per source. */
  seq: number;
  /** When it happened, in seconds: Unix time, or another clock that does not go back when the gateway restarts (a lower `seq` with a newer `t` is a restart). */
  t: number;
  kind: ControllerMessageKind;
  /** A gateway tag name, looked up in the mapping file. */
  tag?: string;
  /** A scenario id (a track, a station, a failure target such as "aisle-1/lift/0"). */
  node?: string;
  /** A counter name ("ship.consumed"), for `kind: "counter"` without a tag. */
  counter?: string;
  /** `state` and `station`: the state, or a code the mapping's `states` turns into one. */
  state?: string | number;
  /** Why it stopped or faulted: text, or a code the mapping's `reasons` turns into text. */
  reason?: string | number;
  /** `occupancy` and `scan`: metres along the track, when the tag's mapping gives none. */
  at?: number;
  /** `occupancy`: true when the photo-eye or zone sees a load. */
  occupied?: boolean;
  /** `scan`, `decision` (needed) and `occupancy`, `station` (optional): the load's id in the plant (barcode, licence plate). */
  load?: string | number;
  /** `scan`: where the load is going, a scenario id or a code in the mapping's `destinations`. */
  dest?: string;
  /** `decision`: the exit taken, a scenario id or a code in the tag's `exits`. */
  exit?: string | number;
  /** `counter`: the counter's running total. */
  value?: number;
  /** Anything else the gateway wants to pass on; kept, not read. */
  info?: Record<string, unknown>;
}

/**
 * Limits on what a LiveConveyor accepts. A message over them is dropped and
 * counted, never thrown on.
 */
export const CONTROLLER_LIMITS = {
  /** Characters of JSON text in one payload. */
  textLength: 65536,
  /** Messages in one batch (a payload that is a list). */
  batch: 1000,
  /** Characters in an id, tag, source, load id, exit or destination. */
  idLength: 200,
  /** Characters in a reason. */
  reasonLength: 500,
  /** Keys in `info`. */
  infoKeys: 32,
  /** Tags in a mapping file. */
  tags: 10000,
  /** Lines in a recording. */
  recordingLines: 1_000_000,
} as const;

const KEYS = ['source', 'seq', 't', 'kind', 'tag', 'node', 'counter', 'state', 'reason', 'at', 'occupied', 'load', 'dest', 'exit', 'value', 'info'];

/** Which fields each kind needs (besides the envelope and its address) and allows. */
const NEEDS: Record<ControllerMessageKind, { needs: string[]; allows: string[] }> = {
  state: { needs: ['state'], allows: ['reason'] },
  occupancy: { needs: ['occupied'], allows: ['at', 'load'] },
  scan: { needs: ['load'], allows: ['at', 'dest'] },
  decision: { needs: ['load', 'exit'], allows: [] },
  station: { needs: ['state'], allows: ['reason', 'load'] },
  counter: { needs: ['value'], allows: [] },
};

const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const isCode = (v: unknown, max: number) => isText(v, max) || (typeof v === 'number' && Number.isFinite(v));

/**
 * Check one controller message. Returns null if it is well formed, else what is
 * wrong with it, in a sentence. Ids are not looked up here (see LiveConveyor).
 */
export function checkControllerMessage(m: unknown): string | null {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return 'a message must be an object';
  // Own fields only: nothing is read from a prototype.
  const o = Object.fromEntries(Object.entries(m)) as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!KEYS.includes(k)) return `unknown field "${k.slice(0, 50)}${k.length > 50 ? '…' : ''}" (put extra fields in "info")`;
  const L = CONTROLLER_LIMITS;
  if (!isText(o.source, L.idLength)) return `source must be text of 1 to ${L.idLength} characters`;
  if (!(typeof o.seq === 'number' && Number.isInteger(o.seq) && o.seq >= 0 && o.seq <= Number.MAX_SAFE_INTEGER)) return 'seq must be a whole number, 0 or more';
  if (!(typeof o.t === 'number' && Number.isFinite(o.t))) return 't must be a finite number of seconds';
  if (typeof o.kind !== 'string' || !MESSAGE_KINDS.includes(o.kind as ControllerMessageKind)) return `kind must be one of ${MESSAGE_KINDS.join(', ')}`;
  const kind = o.kind as ControllerMessageKind;
  const address = ['tag', 'node', 'counter'].filter((k) => o[k] !== undefined);
  if (address.length !== 1) return 'give exactly one of tag, node or counter';
  for (const k of address) if (!isText(o[k], L.idLength)) return `${k} must be text of 1 to ${L.idLength} characters`;
  if (o.counter !== undefined && kind !== 'counter') return 'counter is only for kind "counter"';
  if (o.node !== undefined && kind === 'counter') return 'a counter message names a tag or a counter, not a node';
  const spec = NEEDS[kind];
  for (const k of spec.needs) if (o[k] === undefined) return `a "${kind}" message needs ${k}`;
  for (const k of ['state', 'reason', 'at', 'occupied', 'load', 'dest', 'exit', 'value'])
    if (o[k] !== undefined && !spec.needs.includes(k) && !spec.allows.includes(k)) return `a "${kind}" message takes no ${k}`;
  if (o.state !== undefined && !isCode(o.state, L.idLength)) return 'state must be text or a number';
  if (o.reason !== undefined && !isCode(o.reason, L.reasonLength)) return `reason must be text of 1 to ${L.reasonLength} characters, or a number`;
  if (o.at !== undefined && !(typeof o.at === 'number' && Number.isFinite(o.at) && o.at >= 0)) return 'at must be a number of metres, 0 or more';
  if (o.occupied !== undefined && typeof o.occupied !== 'boolean') return 'occupied must be true or false';
  if (o.load !== undefined && !isCode(o.load, L.idLength)) return `load must be text of 1 to ${L.idLength} characters, or a number`;
  if (o.dest !== undefined && !isText(o.dest, L.idLength)) return `dest must be text of 1 to ${L.idLength} characters`;
  if (o.exit !== undefined && !isCode(o.exit, L.idLength)) return `exit must be text of 1 to ${L.idLength} characters, or a number`;
  if (o.value !== undefined && !(typeof o.value === 'number' && Number.isFinite(o.value))) return 'value must be a finite number';
  if (o.info !== undefined) {
    if (!o.info || typeof o.info !== 'object' || Array.isArray(o.info)) return 'info must be an object';
    if (Object.keys(o.info).length > L.infoKeys) return `info may have at most ${L.infoKeys} keys`;
  }
  return null;
}
