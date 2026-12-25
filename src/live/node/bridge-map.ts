// The bridge map: which controller address (a Modbus register or coil, an
// OPC UA PubSub field, or an OPC UA server's node) is which tag, and how to turn its raw value into a
// controller message (schema/bridge-map-v1.json, docs/live-bridges.md). It is
// a file of its own beside the controller mapping; the scenario format and the
// controller mapping are unchanged. No Node modules here.
import type { EmulateSection } from '../../emulate/map.js';
import { CONTROLLER_LIMITS, EQUIPMENT_STATES, STATION_STATES } from '../messages.js';

/** A Modbus table: coils (FC1), discrete inputs (FC2), holding registers (FC3), input registers (FC4). */
export type ModbusTable = 'coil' | 'discrete' | 'holding' | 'input';

/** Where a Modbus value is: a unit (slave id), a table and an address. */
export interface ModbusAddress {
  /** Unit id (slave id) on the TCP connection, 0 to 255. Default 1. */
  unit?: number;
  /** "coil" (FC1), "discrete" (discrete input, FC2), "holding" (holding register, FC3) or "input" (input register, FC4). */
  table: ModbusTable;
  /** Address from 0 (the offset in the request, not a "40001" style number), 0 to 65535. */
  address: number;
  /**
   * How to read it. Coils and discrete inputs are "bit" (the default for them); registers are
   * "uint16" (the default), "int16", or two registers as "uint32", "int32" or "float32".
   */
  type?: ModbusType;
  /**
   * For two-register types: the order of the four bytes, A the most significant. "ABCD" (default:
   * high word first, big-endian bytes), "CDAB" (low word first), "BADC" or "DCBA" (bytes swapped).
   */
  order?: WordOrder;
}

export type ModbusType = 'bit' | 'uint16' | 'int16' | 'uint32' | 'int32' | 'float32';
export type WordOrder = 'ABCD' | 'CDAB' | 'BADC' | 'DCBA';
export const MODBUS_TYPES: readonly ModbusType[] = ['bit', 'uint16', 'int16', 'uint32', 'int32', 'float32'];
export const WORD_ORDERS: readonly WordOrder[] = ['ABCD', 'CDAB', 'BADC', 'DCBA'];
export const MODBUS_TABLES: readonly ModbusTable[] = ['coil', 'discrete', 'holding', 'input'];

/** Which OPC UA PubSub field is the value: matched on what is given, by the field's name or its node id. */
export interface PubSubField {
  /** The NetworkMessage's PublisherId (compared as text). Any publisher when left out. */
  publisher?: string;
  /** The WriterGroupName. Any when left out. */
  writerGroup?: string;
  /** The DataSetWriterId (a number) or DataSetWriterName (text). Any when left out. */
  dataSetWriter?: number | string;
  /** The field's name in the DataSetMessage's Payload. */
  field?: string;
  /** Or the node id the field is published from: a field of that name, or one whose metadata carries it. */
  nodeId?: string;
}

/** A node on an OPC UA server, read by the OPC UA client (`OpcUaClientBridge`) through a subscription. */
export interface OpcUaNodeAddress {
  /**
   * The node id as text: "ns=2;s=Line1.CV01.State", "ns=3;i=1001", or with the namespace's URI
   * instead of its index, "nsu=urn:example:plc;s=Line1.CV01.State" (looked up on the server at
   * each connection, so it survives a server that renumbers its namespaces).
   */
  nodeId: string;
  /** Seconds between samples on the server for this node. Default the connection's `samplingInterval`. */
  samplingInterval?: number;
}

/** A second value that gives the reason for a state (a fault code), read the same way. */
export interface ReasonSource {
  modbus?: ModbusAddress;
  opcua?: PubSubField;
  /** Or a node read by the OPC UA client. */
  opcuaNode?: OpcUaNodeAddress;
  /** The value meaning "no reason" (no fault). Default 0. */
  none?: number | string;
  /** Codes → text. Without one, the code is sent as it is (the controller mapping's `reasons` can turn it into text). */
  reasons?: Record<string, string>;
}

/** One value read from the controller, and the controller message it becomes. */
export interface BridgePoint {
  /** The message's kind: "state" (a conveyor or machine), "station" (a station, a palletizer cell), "occupancy" (a photo-eye or zone) or "counter". A map may also hold analog points (`AnalogBridgePoint`, kind "analog"). */
  kind: 'state' | 'station' | 'occupancy' | 'counter';
  /** What the message is about: a tag in the controller mapping, ... */
  tag?: string;
  /** ... or a scenario id, ... */
  node?: string;
  /** ... or for a counter, a counter name ... */
  counter?: string;
  /** ... or for an analog value, its name. Give exactly one. */
  analog?: string;
  /** Analog: the value's unit ("m/s", "kW"), sent with each message. */
  unit?: string;
  /** Read it over Modbus TCP ... */
  modbus?: ModbusAddress;
  /** ... or from OPC UA PubSub messages ... */
  opcua?: PubSubField;
  /** ... or from a node of an OPC UA server, with the OPC UA client. Give exactly one. */
  opcuaNode?: OpcUaNodeAddress;
  /** Pick one bit (0 = least significant) out of a whole-number value, as 0 or 1. */
  bit?: number;
  /** The value is `raw × scale + offset`. Default 1 and 0. */
  scale?: number;
  offset?: number;
  /** Occupancy: a value of 0 means occupied (a photo-eye whose beam is made when clear). Default false. */
  invert?: boolean;
  /** State and station: value codes → states ("3": "faulted"). Without one, the code is sent as it is, for the controller mapping's `states`. */
  states?: Record<string, string>;
  /** State and station: where the reason (fault code) comes from. */
  reason?: ReasonSource;
}

/**
 * A point that reads an analog value (a speed, a power, a temperature) and
 * makes `analog` messages: signed or scaled with `scale` and `offset`, with an
 * optional `unit`, kept apart from counters. It goes in a bridge map's
 * `points` like any other (in TypeScript, `point as unknown as BridgePoint`:
 * `BridgePoint` keeps the kinds of 1.0).
 */
export interface AnalogBridgePoint extends Omit<BridgePoint, 'kind' | 'invert' | 'states' | 'reason'> {
  kind: 'analog';
}

export interface ModbusConnection {
  /** Host name or address of the PLC or gateway. */
  host: string;
  /** TCP port. Default 502. */
  port?: number;
  /** Seconds between polls. Default 1. */
  every?: number;
  /** Seconds to wait for each reply. Default 1. */
  timeout?: number;
  /** Timeouts in a row after which the connection is closed and opened again. Default 3. */
  timeoutsBeforeReconnect?: number;
  /** Registers per request (FC3, FC4), at most 125. Default 125. */
  maxRegisters?: number;
  /** Coils or inputs per request (FC1, FC2), at most 2000. Default 2000. */
  maxBits?: number;
  /** Unused addresses a request may read across to join two points into one request. Default 0 (some PLCs refuse an address they do not have). */
  gap?: number;
  /** Seconds to wait before connecting again: doubles from `min` to `max` while it keeps failing. Default 0.5 and 30. */
  retry?: { min?: number; max?: number };
}

export interface PubSubConnection {
  /** The broker's WebSocket URL (`ws://host:9001`, `wss://host/mqtt`). */
  url: string;
  /** Topics to subscribe to (wildcards + and # allowed). */
  topics: string[];
}

/** OPC UA security policies the client offers. "None" is for tests and closed networks only. */
export type OpcUaSecurityPolicy = 'None' | 'Basic256Sha256' | 'Aes128_Sha256_RsaOaep' | 'Aes256_Sha256_RsaPss';
/** OPC UA message security modes: none, signed, or signed and encrypted. */
export type OpcUaSecurityMode = 'None' | 'Sign' | 'SignAndEncrypt';
export const OPCUA_SECURITY_POLICIES: readonly OpcUaSecurityPolicy[] = ['None', 'Basic256Sha256', 'Aes128_Sha256_RsaOaep', 'Aes256_Sha256_RsaPss'];
export const OPCUA_SECURITY_MODES: readonly OpcUaSecurityMode[] = ['None', 'Sign', 'SignAndEncrypt'];

/**
 * Where the OPC UA client connects, and how it subscribes. No user names,
 * passwords or keys here: the host passes those to the client, so a bridge
 * map can be kept with the project's files.
 */
export interface OpcUaClientConnection {
  /** The server's endpoint, `opc.tcp://host:4840` (with a path if the server has one). No user name or password in it. */
  endpoint: string;
  /** "None" (the default), "Basic256Sha256", "Aes128_Sha256_RsaOaep" or "Aes256_Sha256_RsaPss". */
  securityPolicy?: OpcUaSecurityPolicy;
  /** "None" (the default, and only with policy None), "Sign" or "SignAndEncrypt". */
  securityMode?: OpcUaSecurityMode;
  /** Seconds between the server's notifications to the client. Default 0.5. */
  publishingInterval?: number;
  /** Seconds between samples of each node on the server (0: as fast as the server can). Default 0.25. */
  samplingInterval?: number;
  /** Changes the server keeps per node between notifications, so a short fault is not lost. Default 10. */
  queueSize?: number;
  /** Publishing intervals with nothing to say before the server sends a keep-alive. Default 10. */
  keepAliveCount?: number;
  /** Seconds to wait to connect and to open a session. Default 10. */
  timeout?: number;
  /** Seconds to wait before connecting again: doubles from `min` to `max` while it keeps failing. Default 0.5 and 30. */
  retry?: { min?: number; max?: number };
}

/** Limits of the OPC UA client's part of a bridge map. */
export const OPCUA_CLIENT_LIMITS = {
  /** Characters in a node id. */
  nodeIdLength: 1000,
  /** Characters in an endpoint URL. */
  endpointLength: 2048,
  /** Changes kept per node between notifications (`queueSize`). */
  queueSize: 1000,
} as const;

/** True for node id text the OPC UA client can read: ns=… or nsu=…, then i=, s=, g= or b=. */
export function isOpcUaNodeId(text: unknown): text is string {
  if (typeof text !== 'string' || text.length === 0 || text.length > OPCUA_CLIENT_LIMITS.nodeIdLength) return false;
  const m = /^(?:ns=(\d{1,5});|nsu=[^;]{1,500};)?(?:i=(\d{1,10})|s=[\s\S]+|g=[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}|b=[A-Za-z0-9+/]+={0,2})$/.exec(text);
  if (!m) return false;
  if (m[1] !== undefined && Number(m[1]) > 65535) return false;
  if (m[2] !== undefined && Number(m[2]) > 0xffffffff) return false;
  return true;
}

/** A bridge map: `{ "version": 1, "source": "plc-a", "modbus": { ... }, "points": [ ... ] }`. */
export interface BridgeMap {
  version: 1;
  /** A name for people; not read. */
  name?: string;
  /** The `source` of every message the bridge makes. Sequence numbers are per source, so give each bridge its own. */
  source: string;
  /** Seconds between re-sending every value, changed or not, so a receiver knows the bridge is alive. Default 0 (off). */
  heartbeat?: number;
  /** Where to poll, for points read over Modbus TCP. */
  modbus?: ModbusConnection;
  /** Where to subscribe, for points read from OPC UA PubSub (JSON over MQTT). */
  opcua?: PubSubConnection;
  /** Which OPC UA server to read, for points read with the OPC UA client (`opcuaNode`). */
  opcuaClient?: OpcUaClientConnection;
  points: BridgePoint[];
  /**
   * For plant emulation (`openflow3d/emulate`, docs/emulate.md): the commands a controller writes
   * and the clock of lockstep runs. The live bridge does not read it; `validateEmulationMap` checks it.
   */
  emulate?: EmulateSection;
}

/** Limits on what a bridge accepts. A payload over them is dropped and counted, never thrown on. */
export const BRIDGE_LIMITS = {
  /** Points in a bridge map. */
  points: 10000,
  /** Registers in one Modbus read (FC3, FC4): the protocol's own limit. */
  registersPerRequest: 125,
  /** Coils or inputs in one Modbus read (FC1, FC2): the protocol's own limit. */
  bitsPerRequest: 2000,
  /** Bytes in one Modbus TCP frame (MBAP header and PDU): the protocol's own limit. */
  frameBytes: 260,
  /** Characters (or bytes) of JSON in one OPC UA PubSub payload. */
  pubsubText: 1048576,
  /** DataSetMessages in one NetworkMessage. */
  dataSetMessages: 1000,
  /** Fields in one DataSetMessage. */
  fields: 10000,
  /** Characters in a field name, publisher id, writer group or writer name. */
  nameLength: 200,
  /** Publisher and dataset writer pairs followed at once (sequence numbers and metadata). */
  writers: 1000,
} as const;

const MAP_KEYS = ['$schema', 'version', 'name', 'source', 'heartbeat', 'modbus', 'opcua', 'opcuaClient', 'points', 'emulate'];
const POINT_KEYS = ['kind', 'tag', 'node', 'counter', 'analog', 'unit', 'modbus', 'opcua', 'opcuaNode', 'bit', 'scale', 'offset', 'invert', 'states', 'reason'];
const MODBUS_KEYS = ['unit', 'table', 'address', 'type', 'order'];
const OPCUA_KEYS = ['publisher', 'writerGroup', 'dataSetWriter', 'field', 'nodeId'];
const REASON_KEYS = ['modbus', 'opcua', 'opcuaNode', 'none', 'reasons'];
const NODE_KEYS = ['nodeId', 'samplingInterval'];
const CLIENT_KEYS = ['endpoint', 'securityPolicy', 'securityMode', 'publishingInterval', 'samplingInterval', 'queueSize', 'keepAliveCount', 'timeout', 'retry'];
const CONN_KEYS = ['host', 'port', 'every', 'timeout', 'timeoutsBeforeReconnect', 'maxRegisters', 'maxBits', 'gap', 'retry'];
const POINT_KINDS: readonly string[] = ['state', 'station', 'occupancy', 'counter', 'analog'];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isText = (v: unknown, max: number = CONTROLLER_LIMITS.idLength): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const isInt = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Registers (or bits) a Modbus value takes. */
export function modbusWidth(a: ModbusAddress): number {
  const type = a.type ?? defaultType(a.table);
  return type === 'uint32' || type === 'int32' || type === 'float32' ? 2 : 1;
}

export const defaultType = (table: ModbusTable): ModbusType => (table === 'coil' || table === 'discrete' ? 'bit' : 'uint16');

function checkModbus(w: string, v: unknown, out: string[], conn: { maxRegisters: number }): void {
  if (!isObj(v)) {
    out.push(`${w} must be an object { unit, table, address, type }`);
    return;
  }
  for (const k of Object.keys(v)) if (!MODBUS_KEYS.includes(k)) out.push(`${w}: unknown key "${k.slice(0, 50)}" (it takes ${MODBUS_KEYS.join(', ')})`);
  if (v.unit !== undefined && !isInt(v.unit, 0, 255)) out.push(`${w}.unit must be a whole number from 0 to 255, got ${JSON.stringify(v.unit)}`);
  if (!MODBUS_TABLES.includes(v.table as ModbusTable)) {
    out.push(`${w}.table must be one of ${MODBUS_TABLES.join(', ')}, got ${JSON.stringify(v.table)}`);
    return;
  }
  const table = v.table as ModbusTable;
  if (!isInt(v.address, 0, 65535)) out.push(`${w}.address must be a whole number from 0 to 65535 (the offset, not a 40001-style number), got ${JSON.stringify(v.address)}`);
  if (v.type !== undefined && !MODBUS_TYPES.includes(v.type as ModbusType)) out.push(`${w}.type must be one of ${MODBUS_TYPES.join(', ')}, got ${JSON.stringify(v.type)}`);
  const type = (v.type ?? defaultType(table)) as ModbusType;
  const bits = table === 'coil' || table === 'discrete';
  if (bits && type !== 'bit') out.push(`${w}.type: a ${table} is one bit; it cannot be read as ${type}`);
  if (!bits && type === 'bit') out.push(`${w}.type: a ${table} register is 16 bits; read it as uint16 and pick a bit with "bit"`);
  const wide = type === 'uint32' || type === 'int32' || type === 'float32';
  if (v.order !== undefined) {
    if (!WORD_ORDERS.includes(v.order as WordOrder)) out.push(`${w}.order must be one of ${WORD_ORDERS.join(', ')}, got ${JSON.stringify(v.order)}`);
    else if (!wide) out.push(`${w}.order is only for two-register types (uint32, int32, float32)`);
  }
  if (wide && isInt(v.address, 0, 65535) && v.address > 65534) out.push(`${w}.address: a two-register value at 65535 runs past the last register`);
  if (wide && conn.maxRegisters < 2) out.push(`${w}: a two-register value needs modbus.maxRegisters of 2 or more`);
}

function checkOpcua(w: string, v: unknown, out: string[]): void {
  if (!isObj(v)) {
    out.push(`${w} must be an object { publisher, dataSetWriter, field }`);
    return;
  }
  for (const k of Object.keys(v)) if (!OPCUA_KEYS.includes(k)) out.push(`${w}: unknown key "${k.slice(0, 50)}" (it takes ${OPCUA_KEYS.join(', ')})`);
  const N = BRIDGE_LIMITS.nameLength;
  for (const k of ['publisher', 'writerGroup', 'field', 'nodeId']) if (v[k] !== undefined && !isText(v[k], N)) out.push(`${w}.${k} must be text of 1 to ${N} characters`);
  if (v.dataSetWriter !== undefined && !isInt(v.dataSetWriter, 0, 65535) && !isText(v.dataSetWriter, N)) out.push(`${w}.dataSetWriter must be a DataSetWriterId (0 to 65535) or a DataSetWriterName`);
  if ((v.field === undefined) === (v.nodeId === undefined)) out.push(`${w}: give one of field or nodeId`);
}

function checkOpcuaNode(w: string, v: unknown, out: string[]): void {
  if (!isObj(v)) {
    out.push(`${w} must be an object { nodeId: "ns=2;s=Line1.CV01.State" }`);
    return;
  }
  for (const k of Object.keys(v)) if (!NODE_KEYS.includes(k)) out.push(`${w}: unknown key "${k.slice(0, 50)}" (it takes ${NODE_KEYS.join(', ')})`);
  if (!isOpcUaNodeId(v.nodeId))
    out.push(`${w}.nodeId must be an OPC UA node id such as "ns=2;s=Line1.CV01.State", "ns=3;i=1001" or "nsu=urn:example:plc;s=CV01" (up to ${OPCUA_CLIENT_LIMITS.nodeIdLength} characters), got ${JSON.stringify(v.nodeId)?.slice(0, 80)}`);
  if (v.samplingInterval !== undefined && !(isNum(v.samplingInterval) && v.samplingInterval >= 0 && v.samplingInterval <= 3600)) out.push(`${w}.samplingInterval must be seconds from 0 to 3600, got ${JSON.stringify(v.samplingInterval)}`);
}

/** Problems with an OPC UA endpoint URL; empty when it is fine. */
export function opcuaEndpointProblem(v: unknown): string | null {
  if (!isText(v, OPCUA_CLIENT_LIMITS.endpointLength)) return `must be an opc.tcp:// URL of up to ${OPCUA_CLIENT_LIMITS.endpointLength} characters`;
  // Never a password in a URL (and never echo one): it would end up in logs and status lines.
  if (/^[A-Za-z][A-Za-z0-9.+-]*:\/\/[^/?#]*@/.test(v)) return 'must not hold a user name or password (opc.tcp://user:password@host); the host passes credentials to the client as identity';
  const m = /^opc\.tcp:\/\/([^/?#]*)(.*)$/.exec(v);
  if (!m) return `must be an opc.tcp:// URL (the OPC UA binary protocol), such as opc.tcp://10.0.0.20:4840, not ${JSON.stringify(v.slice(0, 80))}`;
  if (m[1]!.includes('@')) return 'must not hold a user name or password (opc.tcp://user:password@host); the host passes credentials to the client as identity';
  const hp = /^(\[[0-9A-Fa-f:.]+\]|[^:[\]]+)(?::(\d{1,5}))?$/.exec(m[1]!);
  if (!hp) return `has no host: ${JSON.stringify(v.slice(0, 80))}`;
  if (hp[2] !== undefined && !(Number(hp[2]) >= 1 && Number(hp[2]) <= 65535)) return `port must be 1 to 65535, got ${hp[2]}`;
  return null;
}

function checkClient(v: unknown, out: string[]): void {
  if (!isObj(v)) {
    out.push('opcuaClient must be an object { endpoint, securityPolicy, securityMode, ... }');
    return;
  }
  for (const k of Object.keys(v)) if (!CLIENT_KEYS.includes(k)) out.push(`opcuaClient: unknown key "${k.slice(0, 50)}" (it takes ${CLIENT_KEYS.join(', ')}; credentials are not kept in the map)`);
  const ep = opcuaEndpointProblem(v.endpoint);
  if (ep) out.push(`opcuaClient.endpoint ${ep}`);
  const sec = opcuaSecurityProblem(v.securityPolicy, v.securityMode);
  if (sec) out.push(`opcuaClient: ${sec}`);
  const sec2 = (k: string, min: number, max: number) => {
    if (v[k] !== undefined && !(isNum(v[k]) && v[k] >= min && v[k] <= max)) out.push(`opcuaClient.${k} must be seconds from ${min} to ${max}, got ${JSON.stringify(v[k])}`);
  };
  sec2('publishingInterval', 0.01, 3600);
  sec2('samplingInterval', 0, 3600);
  sec2('timeout', 0.1, 300);
  if (v.queueSize !== undefined && !isInt(v.queueSize, 1, OPCUA_CLIENT_LIMITS.queueSize)) out.push(`opcuaClient.queueSize must be a whole number from 1 to ${OPCUA_CLIENT_LIMITS.queueSize}, got ${JSON.stringify(v.queueSize)}`);
  if (v.keepAliveCount !== undefined && !isInt(v.keepAliveCount, 1, 1000)) out.push(`opcuaClient.keepAliveCount must be a whole number from 1 to 1000, got ${JSON.stringify(v.keepAliveCount)}`);
  if (v.retry !== undefined) {
    if (!isObj(v.retry)) out.push('opcuaClient.retry must be an object { min, max } in seconds');
    else {
      for (const k of Object.keys(v.retry)) if (k !== 'min' && k !== 'max') out.push(`opcuaClient.retry: unknown key "${k.slice(0, 50)}" (it takes min, max)`);
      const { min, max } = v.retry;
      if (min !== undefined && !(isNum(min) && min >= 0.01 && min <= 3600)) out.push('opcuaClient.retry.min must be seconds from 0.01 to 3600');
      if (max !== undefined && !(isNum(max) && max >= 0.01 && max <= 3600)) out.push('opcuaClient.retry.max must be seconds from 0.01 to 3600');
      if (isNum(min) && isNum(max) && max < min) out.push('opcuaClient.retry.max must be at least opcuaClient.retry.min');
    }
  }
}

/** Problems with a security policy and mode pair (either may be left out: None); null when they go together. */
export function opcuaSecurityProblem(policy: unknown, mode: unknown): string | null {
  if (policy !== undefined && !OPCUA_SECURITY_POLICIES.includes(policy as OpcUaSecurityPolicy)) return `securityPolicy must be one of ${OPCUA_SECURITY_POLICIES.join(', ')}, got ${JSON.stringify(policy)?.slice(0, 60)}`;
  if (mode !== undefined && !OPCUA_SECURITY_MODES.includes(mode as OpcUaSecurityMode)) return `securityMode must be one of ${OPCUA_SECURITY_MODES.join(', ')}, got ${JSON.stringify(mode)?.slice(0, 60)}`;
  const p = (policy ?? 'None') as OpcUaSecurityPolicy;
  const m = (mode ?? (p === 'None' ? 'None' : 'SignAndEncrypt')) as OpcUaSecurityMode;
  if (p === 'None' && m !== 'None') return `securityMode ${m} needs a securityPolicy other than None (Basic256Sha256, say)`;
  if (p !== 'None' && m === 'None') return `securityPolicy ${p} needs securityMode Sign or SignAndEncrypt (None sends everything in the clear)`;
  return null;
}

function checkCodes(w: string, v: unknown, out: string[], each: (code: string, value: unknown) => string | null): void {
  if (!isObj(v)) {
    out.push(`${w} must be an object { code: value }`);
    return;
  }
  for (const [code, value] of Object.entries(v)) {
    if (!isText(code)) out.push(`${w}: a code must be 1 to ${CONTROLLER_LIMITS.idLength} characters`);
    else {
      const bad = each(code, value);
      if (bad) out.push(`${w}["${code}"] ${bad}`);
    }
  }
}

function checkConnection(v: unknown, out: string[]): { maxRegisters: number } {
  const res: { maxRegisters: number } = { maxRegisters: BRIDGE_LIMITS.registersPerRequest };
  if (!isObj(v)) {
    out.push('modbus must be an object { host, port, every, ... }');
    return res;
  }
  for (const k of Object.keys(v)) if (!CONN_KEYS.includes(k)) out.push(`modbus: unknown key "${k.slice(0, 50)}" (it takes ${CONN_KEYS.join(', ')})`);
  if (!isText(v.host, 253)) out.push('modbus.host must be a host name or address');
  if (v.port !== undefined && !isInt(v.port, 1, 65535)) out.push(`modbus.port must be a whole number from 1 to 65535, got ${JSON.stringify(v.port)}`);
  if (v.every !== undefined && !(isNum(v.every) && v.every >= 0.01 && v.every <= 3600)) out.push(`modbus.every must be seconds from 0.01 to 3600, got ${JSON.stringify(v.every)}`);
  if (v.timeout !== undefined && !(isNum(v.timeout) && v.timeout >= 0.01 && v.timeout <= 60)) out.push(`modbus.timeout must be seconds from 0.01 to 60, got ${JSON.stringify(v.timeout)}`);
  if (v.timeoutsBeforeReconnect !== undefined && !isInt(v.timeoutsBeforeReconnect, 1, 1000)) out.push('modbus.timeoutsBeforeReconnect must be a whole number from 1 to 1000');
  if (v.maxRegisters !== undefined) {
    if (!isInt(v.maxRegisters, 1, BRIDGE_LIMITS.registersPerRequest)) out.push(`modbus.maxRegisters must be a whole number from 1 to ${BRIDGE_LIMITS.registersPerRequest} (the protocol's limit), got ${JSON.stringify(v.maxRegisters)}`);
    else res.maxRegisters = v.maxRegisters;
  }
  if (v.maxBits !== undefined && !isInt(v.maxBits, 1, BRIDGE_LIMITS.bitsPerRequest)) out.push(`modbus.maxBits must be a whole number from 1 to ${BRIDGE_LIMITS.bitsPerRequest} (the protocol's limit), got ${JSON.stringify(v.maxBits)}`);
  if (v.gap !== undefined && !isInt(v.gap, 0, BRIDGE_LIMITS.registersPerRequest)) out.push(`modbus.gap must be a whole number from 0 to ${BRIDGE_LIMITS.registersPerRequest}`);
  if (v.retry !== undefined) {
    if (!isObj(v.retry)) out.push('modbus.retry must be an object { min, max } in seconds');
    else {
      for (const k of Object.keys(v.retry)) if (k !== 'min' && k !== 'max') out.push(`modbus.retry: unknown key "${k.slice(0, 50)}" (it takes min, max)`);
      const { min, max } = v.retry;
      if (min !== undefined && !(isNum(min) && min >= 0.01 && min <= 3600)) out.push('modbus.retry.min must be seconds from 0.01 to 3600');
      if (max !== undefined && !(isNum(max) && max >= 0.01 && max <= 3600)) out.push('modbus.retry.max must be seconds from 0.01 to 3600');
      if (isNum(min) && isNum(max) && max < min) out.push('modbus.retry.max must be at least modbus.retry.min');
    }
  }
  return res;
}

/**
 * Check a bridge map. Returns the problems as sentences that name the point
 * and field; empty when it is fine. Tags, nodes and counters are not looked up
 * here: the controller mapping and LiveConveyor do that when messages arrive.
 */
export function validateBridgeMap(map: unknown): string[] {
  const out: string[] = [];
  if (!isObj(map)) return ['the bridge map must be an object { version: 1, source, points: [ ... ] }'];
  for (const k of Object.keys(map)) if (!MAP_KEYS.includes(k)) out.push(`unknown key "${k.slice(0, 50)}" (a bridge map takes ${MAP_KEYS.slice(1).join(', ')})`);
  if (map.version !== 1) out.push(`version must be 1, got ${JSON.stringify(map.version)}`);
  if (map.name !== undefined && typeof map.name !== 'string') out.push('name must be text');
  if (!isText(map.source)) out.push(`source must be text of 1 to ${CONTROLLER_LIMITS.idLength} characters (the source of every message)`);
  // The emulation section is read by openflow3d/emulate (validateEmulationMap checks what is in it).
  if (map.emulate !== undefined && !isObj(map.emulate)) out.push('emulate must be an object { commands, sensors, clock, mqtt } (see docs/emulate.md)');
  if (map.heartbeat !== undefined && !(isNum(map.heartbeat) && map.heartbeat >= 0 && map.heartbeat <= 86400)) out.push(`heartbeat must be seconds from 0 (off) to 86400, got ${JSON.stringify(map.heartbeat)}`);
  const conn: { maxRegisters: number } = map.modbus !== undefined ? checkConnection(map.modbus, out) : { maxRegisters: BRIDGE_LIMITS.registersPerRequest };
  if (map.opcua !== undefined) {
    const o = map.opcua;
    if (!isObj(o)) out.push('opcua must be an object { url, topics }');
    else {
      for (const k of Object.keys(o)) if (k !== 'url' && k !== 'topics') out.push(`opcua: unknown key "${k.slice(0, 50)}" (it takes url, topics)`);
      if (!isText(o.url, 2048) || !/^wss?:\/\//.test(o.url)) out.push('opcua.url must be a ws:// or wss:// URL of the broker');
      if (!Array.isArray(o.topics) || !o.topics.length || !o.topics.every((t) => isText(t, 65535))) out.push('opcua.topics must be a non-empty list of MQTT topics');
    }
  }
  if (map.opcuaClient !== undefined) checkClient(map.opcuaClient, out);
  if (!Array.isArray(map.points)) {
    out.push('points must be a list [ { kind, tag, modbus | opcua | opcuaNode, ... } ]');
    return out;
  }
  if (map.points.length === 0) out.push('points is empty: there is nothing to read');
  if (map.points.length > BRIDGE_LIMITS.points) {
    out.push(`${map.points.length} points is more than the ${BRIDGE_LIMITS.points} a bridge map may hold`);
    return out;
  }
  let needModbus = false;
  let needOpcua = false;
  const seen = new Map<string, number>();
  map.points.forEach((p, i) => {
    if (!isObj(p)) {
      out.push(`points[${i}] must be an object { kind, tag, modbus | opcua }`);
      return;
    }
    const name = isText(p.tag) ? p.tag : isText(p.node) ? p.node : isText(p.counter) ? p.counter : isText(p.analog) ? p.analog : '';
    const w = `points[${i}]${name ? ` (${name})` : ''}`;
    let bad = false;
    for (const k of Object.keys(p))
      if (!POINT_KEYS.includes(k)) {
        out.push(`${w}: unknown key "${k.slice(0, 50)}" (a point takes ${POINT_KEYS.join(', ')})`);
        bad = true;
      }
    if (bad) return;
    if (typeof p.kind !== 'string' || !POINT_KINDS.includes(p.kind)) {
      out.push(`${w}.kind must be one of ${POINT_KINDS.join(', ')}, got ${JSON.stringify(p.kind)}`);
      return;
    }
    const kind = p.kind as BridgePoint['kind'] | 'analog';
    const address = ['tag', 'node', 'counter', 'analog'].filter((k) => p[k] !== undefined);
    if (address.length !== 1) out.push(p.analog !== undefined || kind === 'analog' ? `${w}: give exactly one of tag, node, counter or analog` : `${w}: give exactly one of tag, node or counter`);
    for (const k of address) if (!isText(p[k])) out.push(`${w}.${k} must be text of 1 to ${CONTROLLER_LIMITS.idLength} characters`);
    if (p.counter !== undefined && kind !== 'counter') out.push(`${w}: counter is only for kind "counter"`);
    if (p.analog !== undefined && kind !== 'analog') out.push(`${w}: analog is only for kind "analog"`);
    if (p.node !== undefined && kind === 'counter') out.push(`${w}: a counter point names a tag or a counter, not a node`);
    if (p.node !== undefined && kind === 'analog') out.push(`${w}: an analog point names a tag or an analog name, not a node`);
    if (p.unit !== undefined) {
      if (kind !== 'analog') out.push(`${w}.unit is only for kind "analog"`);
      else if (!isText(p.unit, CONTROLLER_LIMITS.unitLength)) out.push(`${w}.unit must be text of 1 to ${CONTROLLER_LIMITS.unitLength} characters`);
    }
    // Two points making the same message about the same thing would fight: each change of one undoes the other.
    if (address.length === 1 && isText(p[address[0]!])) {
      const key = `${kind}|${address[0]}|${p[address[0]!]}`;
      if (seen.has(key)) out.push(`${w}: points[${seen.get(key)}] already makes ${kind} messages for this ${address[0]}`);
      else seen.set(key, i);
    }
    const sources = ['modbus', 'opcua', 'opcuaNode'].filter((k) => p[k] !== undefined).length;
    if (sources !== 1) out.push(`${w}: give one of modbus or opcua (where the value is read), or opcuaNode (a node read with the OPC UA client)`);
    if (p.modbus !== undefined) {
      needModbus = true;
      checkModbus(`${w}.modbus`, p.modbus, out, conn);
    }
    if (p.opcua !== undefined) {
      needOpcua = true;
      checkOpcua(`${w}.opcua`, p.opcua, out);
    }
    if (p.opcuaNode !== undefined) checkOpcuaNode(`${w}.opcuaNode`, p.opcuaNode, out);
    const type = isObj(p.modbus) ? ((p.modbus.type ?? defaultType(p.modbus.table as ModbusTable)) as ModbusType) : undefined;
    if (p.bit !== undefined) {
      const max = type === 'uint16' || type === 'int16' ? 15 : 31;
      if (!isInt(p.bit, 0, max)) out.push(`${w}.bit must be a whole number from 0 to ${max}, got ${JSON.stringify(p.bit)}`);
      if (type === 'bit' || type === 'float32') out.push(`${w}.bit: a ${type} value has no bits to pick`);
    }
    for (const k of ['scale', 'offset']) if (p[k] !== undefined && !isNum(p[k])) out.push(`${w}.${k} must be a finite number`);
    if (p.scale === 0) out.push(`${w}.scale must not be 0 (every value would be the same)`);
    if (p.invert !== undefined) {
      if (typeof p.invert !== 'boolean') out.push(`${w}.invert must be true or false`);
      else if (kind !== 'occupancy') out.push(`${w}.invert is only for kind "occupancy"`);
    }
    const allowed: readonly string[] = kind === 'station' ? STATION_STATES : EQUIPMENT_STATES;
    if (p.states !== undefined) {
      if (kind !== 'state' && kind !== 'station') out.push(`${w}.states is only for kind "state" or "station"`);
      else checkCodes(`${w}.states`, p.states, out, (_c, s) => (typeof s === 'string' && allowed.includes(s) ? null : `must be one of ${allowed.join(', ')}, got ${JSON.stringify(s)}`));
    }
    if (p.reason !== undefined) {
      if (kind !== 'state' && kind !== 'station') out.push(`${w}.reason is only for kind "state" or "station"`);
      else if (!isObj(p.reason)) out.push(`${w}.reason must be an object { modbus | opcua, none, reasons }`);
      else {
        const r = p.reason;
        for (const k of Object.keys(r)) if (!REASON_KEYS.includes(k)) out.push(`${w}.reason: unknown key "${k.slice(0, 50)}" (it takes ${REASON_KEYS.join(', ')})`);
        if (['modbus', 'opcua', 'opcuaNode'].filter((k) => r[k] !== undefined).length !== 1) out.push(`${w}.reason: give one of modbus or opcua, or opcuaNode`);
        if (r.modbus !== undefined) {
          needModbus = true;
          checkModbus(`${w}.reason.modbus`, r.modbus, out, conn);
          if (isObj(r.modbus) && (r.modbus.type === 'float32' || r.modbus.table === 'coil' || r.modbus.table === 'discrete')) out.push(`${w}.reason.modbus: a reason is a whole-number code in a register`);
        }
        if (r.opcua !== undefined) {
          needOpcua = true;
          checkOpcua(`${w}.reason.opcua`, r.opcua, out);
        }
        if (r.opcuaNode !== undefined) checkOpcuaNode(`${w}.reason.opcuaNode`, r.opcuaNode, out);
        // The OPC UA client reads only opcuaNode values, and the other bridges never read them.
        if ((r.opcuaNode !== undefined) !== (p.opcuaNode !== undefined) && (r.modbus !== undefined || r.opcua !== undefined || r.opcuaNode !== undefined))
          out.push(`${w}.reason: a point read with opcuaNode takes its reason from opcuaNode too, and only such a point can`);
        if (r.none !== undefined && !isNum(r.none) && !(typeof r.none === 'string' && r.none.length <= CONTROLLER_LIMITS.idLength)) out.push(`${w}.reason.none must be a number or text ("" for an empty text)`);
        if (r.reasons !== undefined)
          checkCodes(`${w}.reason.reasons`, r.reasons, out, (_c, t) => (typeof t === 'string' && t.length <= CONTROLLER_LIMITS.reasonLength ? null : `must be text of up to ${CONTROLLER_LIMITS.reasonLength} characters`));
      }
    }
  });
  if (needModbus && map.modbus === undefined) out.push('points read over Modbus need a "modbus" section { host, port } saying where to poll');
  return out;
}

/** Throw with every problem of a bridge map, or return it typed. */
export function assertBridgeMap(map: unknown, where = 'bridge map'): BridgeMap {
  const problems = validateBridgeMap(map);
  if (problems.length) throw new Error(`${where}: ${problems.length === 1 ? problems[0] : `\n  ${problems.join('\n  ')}`}`);
  return map as BridgeMap;
}

// ------------------------------------------------------------ decoding

/**
 * Turn the 16-bit registers of a Modbus value into a number: `uint16` and
 * `int16` from one register, `uint32`, `int32` and `float32` from two, with
 * their bytes in `order` ("ABCD", A the most significant, is high word first).
 */
export function decodeRegisters(registers: readonly number[], type: ModbusType, order: WordOrder = 'ABCD'): number {
  for (const r of registers) if (!isInt(r, 0, 65535)) throw new Error(`decodeRegisters: a register is a whole number from 0 to 65535, got ${String(r)}`);
  if (!MODBUS_TYPES.includes(type) || type === 'bit') throw new Error(`decodeRegisters: type must be one of ${MODBUS_TYPES.filter((t) => t !== 'bit').join(', ')}, got ${String(type)}`);
  if (!WORD_ORDERS.includes(order)) throw new Error(`decodeRegisters: order must be one of ${WORD_ORDERS.join(', ')}, got ${String(order)}`);
  const width = type === 'uint16' || type === 'int16' ? 1 : 2;
  if (registers.length !== width) throw new Error(`decodeRegisters: ${type} takes ${width} register${width > 1 ? 's' : ''}, got ${registers.length}`);
  const r0 = registers[0] as number;
  if (type === 'uint16') return r0;
  if (type === 'int16') return r0 >= 0x8000 ? r0 - 0x10000 : r0;
  const r1 = registers[1] as number;
  // The bytes as they came: r0 high, r0 low, r1 high, r1 low; then put into A B C D.
  const got = [r0 >> 8, r0 & 255, r1 >> 8, r1 & 255] as [number, number, number, number];
  // Where A, B, C and D are among the bytes received.
  const where = { ABCD: [0, 1, 2, 3], CDAB: [2, 3, 0, 1], BADC: [1, 0, 3, 2], DCBA: [3, 2, 1, 0] }[order];
  const bytes = new Uint8Array(where.map((i) => got[i]!));
  const view = new DataView(bytes.buffer);
  if (type === 'uint32') return view.getUint32(0);
  if (type === 'int32') return view.getInt32(0);
  return view.getFloat32(0);
}

/** The registers a value is written as: the inverse of decodeRegisters (for the simulated PLC and tests). */
export function encodeRegisters(value: number, type: ModbusType, order: WordOrder = 'ABCD'): number[] {
  if (!MODBUS_TYPES.includes(type) || type === 'bit') throw new Error(`encodeRegisters: type must be one of ${MODBUS_TYPES.filter((t) => t !== 'bit').join(', ')}, got ${String(type)}`);
  if (!WORD_ORDERS.includes(order)) throw new Error(`encodeRegisters: order must be one of ${WORD_ORDERS.join(', ')}, got ${String(order)}`);
  if (!Number.isFinite(value)) throw new Error(`encodeRegisters: value must be a finite number, got ${String(value)}`);
  const range: Record<string, [number, number]> = { uint16: [0, 0xffff], int16: [-0x8000, 0x7fff], uint32: [0, 0xffffffff], int32: [-0x80000000, 0x7fffffff] };
  const lim = range[type];
  if (lim && !(Number.isInteger(value) && value >= lim[0] && value <= lim[1])) throw new Error(`encodeRegisters: ${value} does not fit ${type} (${lim[0]} to ${lim[1]})`);
  if (type === 'uint16' || type === 'int16') return [value & 0xffff];
  const bytes = new Uint8Array(4);
  const view = new DataView(bytes.buffer);
  if (type === 'uint32') view.setUint32(0, value);
  else if (type === 'int32') view.setInt32(0, value);
  else view.setFloat32(0, value);
  const where = { ABCD: [0, 1, 2, 3], CDAB: [2, 3, 0, 1], BADC: [1, 0, 3, 2], DCBA: [3, 2, 1, 0] }[order];
  // Received byte i holds A..D at where[i]: invert that.
  const sent = [0, 0, 0, 0];
  where.forEach((abcd, i) => (sent[i] = bytes[abcd]!));
  return [(sent[0]! << 8) | sent[1]!, (sent[2]! << 8) | sent[3]!];
}

/** A raw value read from a controller: a number, true or false, or text (an OPC UA string). */
export type RawValue = number | boolean | string;

/**
 * Apply a point's `bit`, `scale` and `offset` to a raw value. Returns the
 * value, or a sentence saying why it cannot be used.
 */
export function pointValue(p: Pick<BridgePoint, 'bit' | 'scale' | 'offset' | 'kind'>, raw: RawValue): number | string | { problem: string } {
  let v: number;
  if (typeof raw === 'boolean') v = raw ? 1 : 0;
  else if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return { problem: `the value ${String(raw)} is not a finite number` };
    v = raw;
  } else if (typeof raw === 'string') {
    // Text is only a state code (an OPC UA string state); a number in text (an Int64) is read as a number.
    if (/^-?\d{1,15}(\.\d+)?$/.test(raw)) v = Number(raw);
    else if (p.kind === 'state' || p.kind === 'station') {
      if (p.bit !== undefined || p.scale !== undefined || p.offset !== undefined) return { problem: `the text value "${raw.slice(0, 50)}" has no bits and cannot be scaled` };
      if (!isText(raw)) return { problem: `a text state must be 1 to ${CONTROLLER_LIMITS.idLength} characters` };
      return raw;
    } else return { problem: `the text value "${raw.slice(0, 50)}" is not a number` };
  } else return { problem: 'the value is not a number, true or false, or text' };
  if (p.bit !== undefined) {
    if (!Number.isInteger(v)) return { problem: `bit ${p.bit} of ${v}: the value is not a whole number` };
    v = Math.floor((v < 0 ? v + 2 ** 32 : v) / 2 ** p.bit) % 2;
  }
  return v * (p.scale ?? 1) + (p.offset ?? 0);
}
