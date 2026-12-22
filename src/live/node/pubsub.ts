// OPC UA PubSub, JSON message mapping (OPC UA Part 14), over MQTT: reads
// NetworkMessages and DataSetMessages in the reversible and non-reversible
// forms (Variant-wrapped and plain values, status codes, timestamps and
// DataSetMetaData where present), matches fields to bridge points by
// publisher, writer group, dataset writer and field name or node id, and turns
// changes into controller messages for LiveConveyor (docs/live-bridges.md).
// It does not speak the OPC UA binary client/server protocol. No Node modules
// here: it uses the library's own MQTT client.
import { type LiveConnection, type MqttOptions, connectMqtt } from '../../core/connect.js';
import type { ControllerMessage } from '../messages.js';
import { BRIDGE_LIMITS, type BridgeMap, type PubSubField, type RawValue, assertBridgeMap } from './bridge-map.js';
import { BridgeEmitter, type BridgeEmitterStats, type BridgeProblem } from './emitter.js';

/** One field of a DataSetMessage, with its value unwrapped. */
export interface PubSubFieldValue {
  /** The value: a number, true or false, or text; null when it has none (or a type the bridge does not read, such as an array). */
  value: RawValue | null;
  /** The OPC UA status code; 0 is Good. */
  status: number;
  /** The source timestamp, Unix seconds, when it has one. */
  t?: number;
}

/** A DataSetMessage, with what identifies it from its NetworkMessage. */
export interface PubSubDataSet {
  publisher?: string;
  writerGroup?: string;
  dataSetWriterId?: number;
  dataSetWriterName?: string;
  /** "keyframe" (every field), "deltaframe" (changed fields), "keepalive", "event" or "metadata". */
  type: 'keyframe' | 'deltaframe' | 'keepalive' | 'event' | 'metadata';
  sequence?: number;
  /** Unix seconds. */
  t?: number;
  /** The DataSetMessage's status code; 0 is Good. */
  status: number;
  /** The MetaDataVersion it was written with (MajorVersion), when given. */
  metaDataVersion?: number;
  fields: Record<string, PubSubFieldValue>;
  /** For a metadata message: each field's name and the node id in its properties, if any. */
  metaData?: { version?: number; fields: { name: string; nodeId?: string; builtInType?: number }[] };
}

/** What a payload held: its dataset messages, and what could not be read. */
export interface PubSubParsed {
  dataSets: PubSubDataSet[];
  problems: string[];
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const own = (o: Record<string, unknown>, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);
const name = (v: unknown): string | undefined =>
  (typeof v === 'string' && v.length > 0 && v.length <= BRIDGE_LIMITS.nameLength) || (typeof v === 'number' && Number.isFinite(v)) ? String(v) : undefined;

/** Severity of an OPC UA status code: the top two bits. */
export function statusSeverity(code: number): 'good' | 'uncertain' | 'bad' {
  const s = (code >>> 30) & 3;
  return s === 0 ? 'good' : s === 1 ? 'uncertain' : 'bad';
}

/** A status code as JSON writes it: a number, or { Code, Symbol }. Missing is Good. */
function statusOf(v: unknown): number | null {
  if (v === undefined || v === null) return 0;
  if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffffffff) return v;
  if (isObj(v)) {
    const c = own(v, 'Code');
    if (c === undefined) {
      // { "Symbol": "Good" } with no code.
      const sym = own(v, 'Symbol');
      if (typeof sym === 'string') return /^Good/.test(sym) ? 0 : /^Uncertain/.test(sym) ? 0x40000000 : 0x80000000;
      return null;
    }
    return statusOf(c);
  }
  return null;
}

/** A DateTime (ISO 8601 text) as Unix seconds, or undefined. */
function timeOf(v: unknown): number | undefined {
  if (typeof v !== 'string' || v.length > 64) return undefined;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms / 1000 : undefined;
}

/** A Variant body or plain value as a raw value. Int64 values come as text; arrays and structures are not read. */
function scalar(v: unknown): RawValue | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return v.length <= 1000 ? v : null;
  return null;
}

/**
 * Unwrap one field value, in any of the JSON forms: a plain value; a Variant
 * (`{ "Type": 6, "Body": 3 }`, or `{ "UaType": 6, "Value": 3 }`); a DataValue
 * (`{ "Value": ..., "StatusCode" | "Status": ..., "SourceTimestamp": ... }`,
 * whose Value may itself be a Variant, or in the 1.05 form with the Variant's
 * `UaType` and `Value` inline).
 */
export function unwrapPubSubValue(v: unknown): PubSubFieldValue | string {
  return unwrapAt(v, 0);
}

/** A DataValue's status and timestamp, around a value already unwrapped. */
function withStatus(v: Record<string, unknown>, value: RawValue | null): PubSubFieldValue | string {
  const status = statusOf(own(v, 'StatusCode') ?? own(v, 'Status'));
  if (status === null) return 'a status code that is not a number or { Code }';
  const t = timeOf(own(v, 'SourceTimestamp')) ?? timeOf(own(v, 'ServerTimestamp'));
  return t === undefined ? { value, status } : { value, status, t };
}

// A DataValue holds a Variant and nothing deeper; anything nested past this is
// refused rather than followed, so a deep payload cannot exhaust the stack.
const MAX_VALUE_DEPTH = 2;

function unwrapAt(v: unknown, depth: number): PubSubFieldValue | string {
  if (!isObj(v)) {
    if (Array.isArray(v)) return 'an array (the bridge reads single values)';
    const s = scalar(v);
    return s === null && v !== null ? 'a value the bridge cannot read' : { value: s, status: 0 };
  }
  if (depth > MAX_VALUE_DEPTH) return 'a value nested too deeply (a DataValue holds a Variant, nothing deeper)';
  // Variant: 1.04 reversible { Type, Body }, 1.05 { UaType, Value }.
  if (own(v, 'Type') !== undefined && own(v, 'Body') !== undefined && !('Value' in v)) {
    const body = own(v, 'Body');
    if (Array.isArray(body)) return 'an array (the bridge reads single values)';
    if (own(v, 'Dimensions') !== undefined) return 'a matrix (the bridge reads single values)';
    return { value: scalar(body), status: 0 };
  }
  if (own(v, 'UaType') !== undefined) {
    const val = own(v, 'Value');
    if (Array.isArray(val)) return 'an array (the bridge reads single values)';
    // A 1.05 DataValue writes its Variant's fields inline, beside StatusCode and the timestamps.
    return withStatus(v, scalar(val));
  }
  // DataValue.
  if ('Value' in v || 'StatusCode' in v || 'Status' in v || 'SourceTimestamp' in v) {
    if (statusOf(own(v, 'StatusCode') ?? own(v, 'Status')) === null) return withStatus(v, null);
    const inner = own(v, 'Value');
    let value: RawValue | null = null;
    if (inner !== undefined) {
      const u = unwrapAt(inner, depth + 1);
      if (typeof u === 'string') return u;
      value = u.value;
    }
    return withStatus(v, value);
  }
  return 'an object that is not a Variant or a DataValue';
}

/** One NodeId-like property of a metadata field: the "NodeId" key in its Properties, if any. */
function metaNodeId(f: Record<string, unknown>): string | undefined {
  const props = own(f, 'Properties');
  if (!Array.isArray(props)) return undefined;
  for (const p of props.slice(0, 100)) {
    if (!isObj(p)) continue;
    const key = own(p, 'Key');
    const k = isObj(key) ? own(key, 'Name') : key;
    if (k !== 'NodeId') continue;
    const val = own(p, 'Value');
    const u = isObj(val) ? unwrapPubSubValue(val) : { value: scalar(val), status: 0 };
    if (typeof u !== 'string' && typeof u.value === 'string') return u.value;
  }
  return undefined;
}

function dataSetOf(d: Record<string, unknown>, nm: { publisher?: string; writerGroup?: string; t?: number }, problems: string[], where: string): PubSubDataSet | null {
  const type = own(d, 'MessageType');
  const kind: PubSubDataSet['type'] =
    type === undefined || type === 'ua-keyframe' ? 'keyframe' : type === 'ua-deltaframe' ? 'deltaframe' : type === 'ua-keepalive' ? 'keepalive' : type === 'ua-event' ? 'event' : ('?' as never);
  if ((kind as string) === '?') {
    problems.push(`${where}: MessageType ${JSON.stringify(type).slice(0, 50)} is not ua-keyframe, ua-deltaframe, ua-keepalive or ua-event`);
    return null;
  }
  const status = statusOf(own(d, 'Status'));
  if (status === null) {
    problems.push(`${where}: Status is not a status code`);
    return null;
  }
  const ds: PubSubDataSet = { type: kind, status, fields: {} };
  const publisher = name(own(d, 'PublisherId')) ?? nm.publisher;
  if (publisher !== undefined) ds.publisher = publisher;
  const wg = name(own(d, 'WriterGroupName')) ?? nm.writerGroup;
  if (wg !== undefined) ds.writerGroup = wg;
  const wid = own(d, 'DataSetWriterId');
  if (wid !== undefined) {
    if (!(typeof wid === 'number' && Number.isInteger(wid) && wid >= 0 && wid <= 65535)) {
      problems.push(`${where}: DataSetWriterId must be a whole number from 0 to 65535`);
      return null;
    }
    ds.dataSetWriterId = wid;
  }
  const wn = name(own(d, 'DataSetWriterName'));
  if (wn !== undefined) ds.dataSetWriterName = wn;
  const seq = own(d, 'SequenceNumber');
  if (typeof seq === 'number' && Number.isInteger(seq) && seq >= 0) ds.sequence = seq;
  const t = timeOf(own(d, 'Timestamp')) ?? nm.t;
  if (t !== undefined) ds.t = t;
  const mv = own(d, 'MetaDataVersion');
  if (isObj(mv) && typeof own(mv, 'MajorVersion') === 'number') ds.metaDataVersion = own(mv, 'MajorVersion') as number;
  const payload = own(d, 'Payload');
  if (payload === undefined) {
    if (kind === 'keyframe' || kind === 'deltaframe') {
      problems.push(`${where}: a ${kind} with no Payload`);
      return null;
    }
    return ds;
  }
  if (!isObj(payload)) {
    problems.push(`${where}: Payload must be an object { field: value }`);
    return null;
  }
  const entries = Object.entries(payload);
  if (entries.length > BRIDGE_LIMITS.fields) {
    problems.push(`${where}: ${entries.length} fields is over the ${BRIDGE_LIMITS.fields} accepted`);
    return null;
  }
  for (const [k, v] of entries) {
    if (k.length === 0 || k.length > BRIDGE_LIMITS.nameLength) {
      problems.push(`${where}: a field name of ${k.length} characters (1 to ${BRIDGE_LIMITS.nameLength})`);
      continue;
    }
    const u = unwrapPubSubValue(v);
    if (typeof u === 'string') problems.push(`${where}.${k.slice(0, 50)}: ${u}`);
    else ds.fields[k] = u;
  }
  return ds;
}

function metaDataOf(m: Record<string, unknown>, publisher: string | undefined, problems: string[]): PubSubDataSet | null {
  const md = own(m, 'MetaData');
  if (!isObj(md)) {
    problems.push('a ua-metadata message with no MetaData object');
    return null;
  }
  const fieldsIn = own(md, 'Fields');
  if (!Array.isArray(fieldsIn) || fieldsIn.length > BRIDGE_LIMITS.fields) {
    problems.push(`a ua-metadata message whose Fields is not a list of at most ${BRIDGE_LIMITS.fields}`);
    return null;
  }
  const fields: NonNullable<PubSubDataSet['metaData']>['fields'] = [];
  for (const f of fieldsIn) {
    if (!isObj(f)) continue;
    const n = name(own(f, 'Name'));
    if (n === undefined) continue;
    const entry: (typeof fields)[number] = { name: n };
    const node = metaNodeId(f);
    if (node !== undefined && node.length <= BRIDGE_LIMITS.nameLength) entry.nodeId = node;
    const bt = own(f, 'BuiltInType');
    if (typeof bt === 'number') entry.builtInType = bt;
    fields.push(entry);
  }
  const ds: PubSubDataSet = { type: 'metadata', status: 0, fields: {}, metaData: { fields } };
  const cv = own(md, 'ConfigurationVersion');
  if (isObj(cv) && typeof own(cv, 'MajorVersion') === 'number') ds.metaData!.version = own(cv, 'MajorVersion') as number;
  const pub = name(own(m, 'PublisherId')) ?? publisher;
  if (pub !== undefined) ds.publisher = pub;
  const wid = own(m, 'DataSetWriterId');
  if (typeof wid === 'number' && Number.isInteger(wid) && wid >= 0 && wid <= 65535) ds.dataSetWriterId = wid;
  const wn = name(own(m, 'DataSetWriterName'));
  if (wn !== undefined) ds.dataSetWriterName = wn;
  const wg = name(own(m, 'WriterGroupName'));
  if (wg !== undefined) ds.writerGroup = wg;
  return ds;
}

/**
 * Read an OPC UA PubSub JSON payload (an object, or JSON text or bytes): a
 * NetworkMessage with `Messages`, a lone DataSetMessage, a list of them, or a
 * `ua-metadata` message. Never throws on bad input: what cannot be read is
 * listed in `problems`.
 */
export function parseOpcUaPubSub(payload: unknown): PubSubParsed {
  try {
    return parsePubSub(payload);
  } catch (e) {
    // Nothing here should throw; if something does, it is reported, not thrown.
    return { dataSets: [], problems: [`a payload that could not be read (${String((e as Error)?.message ?? e).slice(0, 100)})`] };
  }
}

function parsePubSub(payload: unknown): PubSubParsed {
  const problems: string[] = [];
  let p = payload;
  if (p instanceof Uint8Array || p instanceof ArrayBuffer) {
    const bytes = p instanceof ArrayBuffer ? new Uint8Array(p) : p;
    if (bytes.length > BRIDGE_LIMITS.pubsubText) return { dataSets: [], problems: [`${bytes.length} bytes is over the ${BRIDGE_LIMITS.pubsubText} accepted`] };
    p = new TextDecoder().decode(bytes);
  }
  if (typeof p === 'string') {
    if (p.length > BRIDGE_LIMITS.pubsubText) return { dataSets: [], problems: [`${p.length} characters is over the ${BRIDGE_LIMITS.pubsubText} accepted`] };
    try {
      p = JSON.parse(p);
    } catch {
      return { dataSets: [], problems: ['text that is not JSON'] };
    }
  }
  const dataSets: PubSubDataSet[] = [];
  const list = (items: unknown[], nm: { publisher?: string; writerGroup?: string; t?: number }, where: string) => {
    if (items.length > BRIDGE_LIMITS.dataSetMessages) {
      problems.push(`${where}: ${items.length} DataSetMessages is over the ${BRIDGE_LIMITS.dataSetMessages} accepted`);
      return;
    }
    items.forEach((d, i) => {
      if (!isObj(d)) problems.push(`${where}[${i}]: a DataSetMessage must be an object`);
      else {
        const ds = dataSetOf(d, nm, problems, `${where}[${i}]`);
        if (ds) dataSets.push(ds);
      }
    });
  };
  if (Array.isArray(p)) list(p, {}, 'messages');
  else if (isObj(p)) {
    const type = own(p, 'MessageType');
    if (type === 'ua-metadata') {
      const ds = metaDataOf(p, undefined, problems);
      if (ds) dataSets.push(ds);
    } else if (own(p, 'Messages') !== undefined) {
      if (type !== undefined && type !== 'ua-data') problems.push(`a NetworkMessage with MessageType ${JSON.stringify(type).slice(0, 50)} (ua-data or ua-metadata)`);
      else {
        const msgs = own(p, 'Messages');
        const nm: { publisher?: string; writerGroup?: string } = {};
        const pub = name(own(p, 'PublisherId'));
        if (pub !== undefined) nm.publisher = pub;
        const wg = name(own(p, 'WriterGroupName'));
        if (wg !== undefined) nm.writerGroup = wg;
        if (Array.isArray(msgs)) list(msgs, nm, 'Messages');
        else problems.push('Messages must be a list of DataSetMessages');
      }
    } else if (own(p, 'Payload') !== undefined || own(p, 'DataSetWriterId') !== undefined) {
      const ds = dataSetOf(p, {}, problems, 'message');
      if (ds) dataSets.push(ds);
    } else problems.push('not an OPC UA PubSub message (no Messages, Payload or MetaData)');
  } else problems.push('not an OPC UA PubSub message (an object or a list)');
  return { dataSets, problems };
}

export interface OpcUaPubSubBridgeOptions {
  /** Called with each controller message. Give this, `live`, or both. */
  onMessage?: (message: ControllerMessage) => void;
  /** A LiveConveyor (or anything with `feed`) that each message is fed to. */
  live?: { feed(payload: unknown): unknown };
  /** The clock, Unix seconds; used when a value has no timestamp, and for the heartbeat. Default the system clock. */
  now?: () => number;
  /** The first sequence number. Default 0. */
  seqStart?: number;
  /** Seconds between heartbeat checks when connected with `connect`. Default 1. */
  tickEvery?: number;
}

/** What a PubSub bridge has done: the emitter's counts and the protocol's. */
export interface OpcUaPubSubStats extends BridgeEmitterStats {
  /** Payloads received. */
  payloads: number;
  /** DataSetMessages read (metadata messages included). */
  dataSets: number;
  /** DataSetMessages (data, not metadata or keep-alives) with no point to match. */
  unmatched: number;
  /** DataSetMessages with the same SequenceNumber as the last from that writer (dropped). */
  duplicate: number;
  /**
   * DataSetMessages with a lower SequenceNumber than the last (dropped), unless
   * the publisher restarted: it fell by more than 1000, or the message's
   * Timestamp is newer than the last one's, or (with no timestamps) it is 0 or 1.
   */
  outOfOrder: number;
  /** Values with a Bad status (not sent: the value is not known) and Uncertain (sent). */
  bad: number;
  uncertain: number;
  /** DataSetMessages written with another MetaDataVersion than the metadata heard for that writer. */
  metaDataMismatch: number;
  /** Payloads or parts of payloads that could not be read. */
  malformed: number;
}

const BRIDGE_KEYS = ['onMessage', 'live', 'now', 'seqStart', 'tickEvery'];

const fieldMatches = (f: PubSubField, ds: PubSubDataSet): boolean => {
  if (f.publisher !== undefined && ds.publisher !== f.publisher) return false;
  if (f.writerGroup !== undefined && ds.writerGroup !== f.writerGroup) return false;
  if (f.dataSetWriter !== undefined) {
    if (typeof f.dataSetWriter === 'number' ? ds.dataSetWriterId !== f.dataSetWriter : ds.dataSetWriterName !== f.dataSetWriter && String(ds.dataSetWriterId) !== f.dataSetWriter) return false;
  }
  return true;
};

/**
 * Turns OPC UA PubSub JSON messages (Part 14) into controller messages, for
 * the points of a bridge map that have `opcua`. Feed it payloads from any
 * MQTT client (`handler()` for `connectMqtt`, or `feed(payload)`), or let it
 * subscribe with `connect()`. Delta frames update only the fields they carry;
 * a value with a Bad status is not sent (it is not known); DataSetMessages
 * are ordered by SequenceNumber per publisher and writer. Bad input is
 * counted and kept in `problems`, never thrown.
 */
export class OpcUaPubSubBridge {
  readonly map: BridgeMap;
  private readonly emitter: BridgeEmitter;
  private readonly now: () => number;
  private readonly opcuaPoints: number[];
  private readonly counts = { payloads: 0, dataSets: 0, unmatched: 0, duplicate: 0, outOfOrder: 0, bad: 0, uncertain: 0, metaDataMismatch: 0, malformed: 0 };
  private readonly lastSeq = new Map<string, { seq: number; t?: number }>();
  private readonly meta = new Map<string, { version?: number; nodeIds: Map<string, string> }>();
  /** The latest value of each point's field and reason field (by point index). */
  private readonly current = new Map<number, { value?: RawValue; reason?: RawValue; t?: number }>();
  private readonly tickEvery: number;
  private conn: LiveConnection | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(map: BridgeMap, opts: OpcUaPubSubBridgeOptions) {
    this.map = assertBridgeMap(map, 'OpcUaPubSubBridge');
    if (!opts || typeof opts !== 'object') throw new Error('OpcUaPubSubBridge: options must be an object { onMessage, live, ... }');
    for (const k of Object.keys(opts)) if (!BRIDGE_KEYS.includes(k)) throw new Error(`OpcUaPubSubBridge: unknown option "${k}" (options: ${BRIDGE_KEYS.join(', ')})`);
    if (opts.onMessage === undefined && opts.live === undefined) throw new Error('OpcUaPubSubBridge: give onMessage, live (a LiveConveyor), or both');
    if (opts.onMessage !== undefined && typeof opts.onMessage !== 'function') throw new Error('OpcUaPubSubBridge: onMessage must be a function (message) => void');
    if (opts.live !== undefined && typeof opts.live?.feed !== 'function') throw new Error('OpcUaPubSubBridge: live must be a LiveConveyor (something with feed)');
    if (opts.tickEvery !== undefined && !(typeof opts.tickEvery === 'number' && opts.tickEvery >= 0.01 && opts.tickEvery <= 3600)) throw new Error('OpcUaPubSubBridge: tickEvery must be seconds from 0.01 to 3600');
    this.tickEvery = opts.tickEvery ?? 1;
    this.now = opts.now ?? (() => Date.now() / 1000);
    const { live, onMessage } = opts;
    this.emitter = new BridgeEmitter(this.map, {
      now: this.now,
      ...(opts.seqStart !== undefined ? { seqStart: opts.seqStart } : {}),
      onMessage: (msg) => {
        onMessage?.(msg);
        live?.feed(msg);
      },
    });
    this.opcuaPoints = map.points.flatMap((p, i) => (p.opcua || p.reason?.opcua ? [i] : []));
  }

  get stats(): OpcUaPubSubStats {
    return { ...this.emitter.stats, ...this.counts };
  }

  get problems(): readonly BridgeProblem[] {
    return this.emitter.problems;
  }

  get nextSeq(): number {
    return this.emitter.nextSeq;
  }

  /** A message handler for `connectMqtt` (`onMessage: bridge.handler()`). */
  handler(): (topic: string, payload: unknown) => void {
    return (_topic, payload) => {
      this.feed(payload);
    };
  }

  /** Re-send every value if the map's heartbeat is due. Returns how many were sent. */
  tick(): number {
    return this.emitter.tick();
  }

  /**
   * Take one payload (an object, or JSON text or bytes). Returns the
   * controller messages it caused.
   */
  feed(payload: unknown): number {
    const before = this.emitter.stats.messages;
    this.counts.payloads++;
    const { dataSets, problems } = parseOpcUaPubSub(payload);
    for (const p of problems.slice(0, 10)) this.emitter.problem(p);
    if (problems.length) this.counts.malformed++;
    const touched = new Set<number>();
    for (const ds of dataSets) {
      this.counts.dataSets++;
      this.dataSet(ds, touched);
    }
    for (const i of [...touched].sort((a, b) => a - b)) {
      const c = this.current.get(i);
      if (!c || c.value === undefined) continue;
      this.emitter.offer(i, c.value, c.reason, c.t);
    }
    this.emitter.tick();
    return this.emitter.stats.messages - before;
  }

  /** A dataset writer: its publisher and id (or name). Metadata messages carry no writer group, so it is not part of the key. */
  private writerKey(ds: PubSubDataSet): string {
    return `${ds.publisher ?? ''}|${ds.dataSetWriterId ?? ds.dataSetWriterName ?? ''}`;
  }

  /** Apply one DataSetMessage; true if any point took a value from it. */
  private dataSet(ds: PubSubDataSet, touched: Set<number>): boolean {
    const key = this.writerKey(ds);
    if (ds.type === 'metadata') {
      if (!this.meta.has(key) && this.meta.size >= BRIDGE_LIMITS.writers) return false;
      const nodeIds = new Map<string, string>();
      for (const f of ds.metaData?.fields ?? []) if (f.nodeId !== undefined) nodeIds.set(f.nodeId, f.name);
      const m: { version?: number; nodeIds: Map<string, string> } = { nodeIds };
      if (ds.metaData?.version !== undefined) m.version = ds.metaData.version;
      this.meta.set(key, m);
      return true;
    }
    // Order per writer: a repeat is a duplicate, a lower number late, unless
    // the publisher restarted: the number fell by over 1000, or the message
    // is newer by its Timestamp than the last one taken (a late one is older),
    // or, with no timestamps to compare, the number is back at 0 or 1.
    if (ds.sequence !== undefined) {
      const last = this.lastSeq.get(key);
      if (last !== undefined) {
        if (ds.sequence === last.seq) {
          this.counts.duplicate++;
          return true;
        }
        if (ds.sequence < last.seq && last.seq - ds.sequence <= 1000) {
          const restart = ds.t !== undefined && last.t !== undefined ? ds.t > last.t : ds.sequence <= 1;
          if (!restart) {
            this.counts.outOfOrder++;
            return true;
          }
        }
      }
      if (last !== undefined || this.lastSeq.size < BRIDGE_LIMITS.writers) this.lastSeq.set(key, ds.t === undefined ? { seq: ds.sequence } : { seq: ds.sequence, t: ds.t });
    }
    const meta = this.meta.get(key);
    if (meta?.version !== undefined && ds.metaDataVersion !== undefined && ds.metaDataVersion !== meta.version) {
      this.counts.metaDataMismatch++;
      this.emitter.problem(`writer ${ds.dataSetWriterId ?? ds.dataSetWriterName ?? '?'} of ${ds.publisher ?? '?'} sent MetaDataVersion ${ds.metaDataVersion}, the metadata heard is ${meta.version}: its fields may have changed`);
    }
    if (ds.type !== 'keyframe' && ds.type !== 'deltaframe') return false;
    if (statusSeverity(ds.status) === 'bad') {
      this.counts.bad++;
      this.emitter.problem(`writer ${ds.dataSetWriterId ?? ds.dataSetWriterName ?? '?'} of ${ds.publisher ?? '?'}: the DataSetMessage's status is Bad (0x${ds.status.toString(16)}); its values are not used`);
      return true;
    }
    let any = false;
    const lookup = (f: PubSubField): PubSubFieldValue | undefined => {
      if (!fieldMatches(f, ds)) return undefined;
      if (f.field !== undefined) return Object.hasOwn(ds.fields, f.field) ? ds.fields[f.field] : undefined;
      const nodeId = f.nodeId as string;
      if (Object.hasOwn(ds.fields, nodeId)) return ds.fields[nodeId];
      const viaMeta = meta?.nodeIds.get(nodeId);
      return viaMeta !== undefined && Object.hasOwn(ds.fields, viaMeta) ? ds.fields[viaMeta] : undefined;
    };
    const usable = (v: PubSubFieldValue, i: number): boolean => {
      const sev = statusSeverity(v.status);
      if (sev === 'bad' || v.value === null) {
        this.counts.bad += sev === 'bad' ? 1 : 0;
        this.emitter.problem(sev === 'bad' ? `status Bad (0x${v.status.toString(16)}): the value is not known` : 'no value', this.map.points[i]);
        return false;
      }
      if (sev === 'uncertain') this.counts.uncertain++;
      return true;
    };
    for (const i of this.opcuaPoints) {
      const p = this.map.points[i]!;
      const c = this.current.get(i) ?? {};
      let hit = false;
      if (p.opcua) {
        const v = lookup(p.opcua);
        if (v) {
          any = hit = true;
          if (usable(v, i)) {
            c.value = v.value as RawValue;
            c.t = v.t ?? ds.t ?? this.now();
          }
        }
      }
      if (p.reason?.opcua) {
        const r = lookup(p.reason.opcua);
        if (r) {
          any = hit = true;
          if (usable(r, i)) c.reason = r.value as RawValue;
        }
      }
      if (hit) {
        this.current.set(i, c);
        touched.add(i);
      }
    }
    if (!any) this.counts.unmatched++;
    return any;
  }

  /**
   * Subscribe to the map's broker and topics (`opcua.url`, `opcua.topics`)
   * with `connectMqtt`, and check the heartbeat every `tickEvery` seconds.
   * In Node before 22 pass a WebSocket implementation as `WebSocket`.
   */
  connect(opts: Partial<Omit<MqttOptions, 'onMessage'>> & { url?: string } = {}): LiveConnection {
    const url = opts.url ?? this.map.opcua?.url;
    if (!url) throw new Error('OpcUaPubSubBridge.connect: no broker URL: give opcua.url in the map, or url');
    const { url: _u, ...rest } = opts;
    const topics = rest.topics ?? this.map.opcua?.topics;
    if (!topics) throw new Error('OpcUaPubSubBridge.connect: no topics: give opcua.topics in the map, or topics');
    this.conn?.close();
    this.conn = connectMqtt(url, { ...rest, topics, onMessage: this.handler() });
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), this.tickEvery * 1000);
    const conn = this.conn;
    return {
      close: () => {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
        conn.close();
      },
      get open() {
        return conn.open;
      },
    };
  }
}
