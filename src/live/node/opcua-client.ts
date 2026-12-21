// An OPC UA client (binary protocol, opc.tcp) for LiveConveyor
// (docs/live-bridges.md): connects to a PLC's or gateway's OPC UA server,
// subscribes to the nodes a bridge map names (`opcuaNode`), and turns their
// changes into the same controller messages as the Modbus and PubSub bridges.
// It is read-only: it browses, reads and subscribes, and has no way to write
// a value or call a method. Built on the optional package node-opcua, loaded
// only when a client starts (opcua-lib.ts). Node only.
import type { ControllerMessage } from '../messages.js';
import {
  type BridgeMap,
  type BridgePoint,
  type OpcUaClientConnection,
  type OpcUaSecurityMode,
  type OpcUaSecurityPolicy,
  type RawValue,
  assertBridgeMap,
  isOpcUaNodeId,
  opcuaEndpointProblem,
  opcuaSecurityProblem,
} from './bridge-map.js';
import { BridgeEmitter, type BridgeEmitterStats, type BridgeProblem } from './emitter.js';
import { type NodeOpcUa, loadNodeOpcUa, nodeBuffer, secondsOf, withTimeout } from './opcua-lib.js';

/**
 * Who the client is to the server. Passed by the host (from its own secret
 * store, an environment variable, a file), never kept in a bridge map, and
 * never written to a status line, a problem or an error.
 */
export type OpcUaIdentity =
  | { type: 'anonymous' }
  | { type: 'username'; username: string; password: string }
  /** An X.509 user certificate (PEM text or DER bytes) and its private key (PEM text). */
  | { type: 'certificate'; certificate: string | Uint8Array; privateKey: string };

/** How the client secures its connection; overrides the map's `securityPolicy` and `securityMode`. */
export interface OpcUaSecurity {
  policy?: OpcUaSecurityPolicy;
  mode?: OpcUaSecurityMode;
}

/** Connection options shared by the client bridge and `opcuaBrowse`. */
export interface OpcUaConnectOptions {
  /** Who the client is. Default anonymous. */
  identity?: OpcUaIdentity;
  /** Security policy and mode (default: the map's, else None). */
  security?: OpcUaSecurity;
  /**
   * A folder for the client's own application certificate and its trust lists
   * (`trusted/`, `rejected/`, ...). Default node-opcua's folder in the user's
   * configuration directory. Needed for Sign and SignAndEncrypt: the server
   * must trust this client's certificate, and the client the server's.
   */
  pki?: string;
  /**
   * Accept a server certificate that is not in the trust list. Default false:
   * an unknown server certificate is put in `rejected/` and the connection
   * refused, until it is moved to `trusted/certs/`. For tests on this machine only.
   */
  trustUnknownServer?: boolean;
  /** Seconds to wait to connect and open a session. Default the map's `timeout`, else 10. */
  timeout?: number;
  /** The application name the server sees. Default "openflow3d live bridge". */
  applicationName?: string;
}

export interface OpcUaClientOptions extends OpcUaConnectOptions {
  /** Called with each controller message. Give this, `live`, or both. */
  onMessage?: (message: ControllerMessage) => void;
  /** A LiveConveyor (or anything with `feed`) that each message is fed to. */
  live?: { feed(payload: unknown): unknown };
  /** Connection news: connecting, open, closed, error (with the endpoint or what went wrong; never credentials). */
  onStatus?: (status: 'connecting' | 'open' | 'closed' | 'error', detail?: string) => void;
  /** The clock, Unix seconds; used when a value has no timestamp, and for the heartbeat. Default the system clock. */
  now?: () => number;
  /** The first sequence number. Default 0. */
  seqStart?: number;
  /** Override the map's endpoint (`opc.tcp://host:4840`). Needed when the map has no `opcuaClient` section. */
  endpoint?: string;
  /** Seconds between heartbeat checks. Default 1. */
  tickEvery?: number;
}

/** What an OPC UA client bridge has done: the emitter's counts and the protocol's. */
export interface OpcUaClientStats extends BridgeEmitterStats {
  /** Sessions opened, and attempts to connect again after one failed or dropped. */
  connects: number;
  reconnects: number;
  /** Connection attempts that failed (no server, refused, timed out, access denied). */
  failures: number;
  /** Data changes received from the server. */
  dataChanges: number;
  /** Values with a Bad status (not sent: the value is not known) and Uncertain (sent). */
  bad: number;
  uncertain: number;
  /** Nodes subscribed to at the last connection, and those the server refused (an unknown node id, say). */
  monitored: number;
  refused: number;
}

/** One node found by `opcuaBrowse`. */
export interface OpcUaBrowseEntry {
  /** The node id with the namespace index, "ns=2;s=Line1.CV01.State". */
  nodeId: string;
  /** The same with the namespace's URI, which does not change if the server renumbers its namespaces. */
  nodeIdWithUri?: string;
  browseName: string;
  displayName: string;
  /** "Object", "Variable", "Method", "ObjectType", ... */
  nodeClass: string;
  /** How far below the starting node (1 for its children). */
  depth: number;
  /** The node id of the node it was found under. */
  parent: string;
  /** Variables: the data type's name ("Int32", "Boolean", ...) or node id, and the value when browsed (numbers, true or false, text). */
  dataType?: string;
  value?: RawValue | null;
}

export interface OpcUaBrowseOptions extends OpcUaConnectOptions {
  /** Where to start: a node id. Default the Objects folder ("i=85"). */
  root?: string;
  /** How many levels down. Default 3, at most 20. */
  depth?: number;
  /** Stop after this many nodes. Default 1000, at most 100,000. */
  max?: number;
  /** Also go into the standard namespace's nodes (ns=0: the Server object and its diagnostics). Default false. */
  standard?: boolean;
  /** Read each variable's value and data type. Default true. */
  values?: boolean;
}

const CLIENT_KEYS = ['onMessage', 'live', 'onStatus', 'now', 'seqStart', 'endpoint', 'tickEvery', 'identity', 'security', 'pki', 'trustUnknownServer', 'timeout', 'applicationName'];
const BROWSE_KEYS = ['root', 'depth', 'max', 'standard', 'values', 'identity', 'security', 'pki', 'trustUnknownServer', 'timeout', 'applicationName'];
const DEFAULTS = { publishingInterval: 0.5, samplingInterval: 0.25, queueSize: 10, keepAliveCount: 10, timeout: 10, retryMin: 0.5, retryMax: 30 };

// Credentials are kept here, not on the object, so that printing, inspecting
// or serialising a bridge never shows them.
const SECRETS = new WeakMap<object, OpcUaIdentity>();

/** Check an identity; returns why it cannot be used, or null. Never echoes a secret. */
function identityProblem(v: unknown): string | null {
  if (v === undefined) return null;
  if (!v || typeof v !== 'object') return 'identity must be an object { type: "anonymous" | "username" | "certificate", ... }';
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  const only = (allowed: string[]) => keys.filter((k) => !allowed.includes(k));
  if (o.type === 'anonymous') {
    const extra = only(['type']);
    return extra.length ? `identity: unknown key "${extra[0]!.slice(0, 50)}" for an anonymous identity` : null;
  }
  if (o.type === 'username') {
    const extra = only(['type', 'username', 'password']);
    if (extra.length) return `identity: unknown key "${extra[0]!.slice(0, 50)}" (a username identity takes username, password)`;
    if (typeof o.username !== 'string' || o.username.length === 0 || o.username.length > 1000) return 'identity.username must be text of 1 to 1000 characters';
    if (typeof o.password !== 'string' || o.password.length > 10000) return 'identity.password must be text (of up to 10000 characters)';
    return null;
  }
  if (o.type === 'certificate') {
    const extra = only(['type', 'certificate', 'privateKey']);
    if (extra.length) return `identity: unknown key "${extra[0]!.slice(0, 50)}" (a certificate identity takes certificate, privateKey)`;
    const c = o.certificate;
    if (!(c instanceof Uint8Array ? c.length > 0 : typeof c === 'string' && /-----BEGIN CERTIFICATE-----/.test(c))) return 'identity.certificate must be the user certificate as PEM text (-----BEGIN CERTIFICATE-----) or DER bytes';
    if (typeof o.privateKey !== 'string' || !/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(o.privateKey)) return 'identity.privateKey must be the private key as PEM text (-----BEGIN PRIVATE KEY-----)';
    return null;
  }
  return `identity.type must be "anonymous", "username" or "certificate", got ${JSON.stringify(o.type)?.slice(0, 40)}`;
}

/** Check the options shared by the client and browse; `w` names the caller. */
function checkConnectOptions(w: string, o: OpcUaConnectOptions): void {
  const bad = identityProblem(o.identity);
  if (bad) throw new Error(`${w}: ${bad}`);
  if (o.security !== undefined) {
    if (!o.security || typeof o.security !== 'object') throw new Error(`${w}: security must be an object { policy, mode }`);
    for (const k of Object.keys(o.security)) if (k !== 'policy' && k !== 'mode') throw new Error(`${w}: security: unknown key "${k.slice(0, 50)}" (it takes policy, mode)`);
    const sec = opcuaSecurityProblem(o.security.policy, o.security.mode);
    if (sec) throw new Error(`${w}: security: ${sec}`);
  }
  if (o.pki !== undefined && !(typeof o.pki === 'string' && o.pki.length > 0)) throw new Error(`${w}: pki must be a folder path`);
  if (o.trustUnknownServer !== undefined && typeof o.trustUnknownServer !== 'boolean') throw new Error(`${w}: trustUnknownServer must be true or false`);
  if (o.timeout !== undefined && !(typeof o.timeout === 'number' && o.timeout >= 0.1 && o.timeout <= 300)) throw new Error(`${w}: timeout must be seconds from 0.1 to 300, got ${String(o.timeout)}`);
  if (o.applicationName !== undefined && !(typeof o.applicationName === 'string' && o.applicationName.length > 0 && o.applicationName.length <= 200)) throw new Error(`${w}: applicationName must be text of 1 to 200 characters`);
}

/** The secrets of an identity, to take out of any text shown: the password and key wherever they appear, the user name as a whole word. */
function secretsOf(id: OpcUaIdentity | undefined): { anywhere: string[]; words: string[] } {
  const anywhere: string[] = [];
  const words: string[] = [];
  if (id?.type === 'username') {
    if (id.password) anywhere.push(id.password);
    words.push(id.username);
  }
  if (id?.type === 'certificate') anywhere.push(id.privateKey);
  return { anywhere: anywhere.sort((a, b) => b.length - a.length), words };
}

/** Text with every secret replaced by "***". */
function redact(text: string, secrets: { anywhere: readonly string[]; words: readonly string[] }): string {
  let t = text;
  for (const s of secrets.anywhere) t = t.split(s).join('***');
  for (const w of secrets.words) t = t.replace(new RegExp(`(?<![\\w.-])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'g'), '***');
  return t;
}

/** The node-opcua identity for ours. */
function uaIdentity(ua: NodeOpcUa, id: OpcUaIdentity | undefined): unknown {
  if (!id || id.type === 'anonymous') return { type: ua.UserTokenType.Anonymous };
  if (id.type === 'username') return { type: ua.UserTokenType.UserName, userName: id.username, password: id.password };
  const B = nodeBuffer();
  const der =
    typeof id.certificate === 'string'
      ? B.from(
          id.certificate
            .replace(/-----BEGIN CERTIFICATE-----/, '')
            .replace(/-----END CERTIFICATE-----[\s\S]*$/, '')
            .replace(/\s+/g, ''),
          'base64',
        )
      : B.from(id.certificate);
  return { type: ua.UserTokenType.Certificate, certificateData: der, privateKey: id.privateKey };
}

interface Session {
  client: NodeOpcUa;
  session: NodeOpcUa;
  /** The server's namespace URIs, by index. */
  namespaces: string[];
}

/**
 * A client with a session. Read-only by construction: what is returned is
 * used only to browse, read and subscribe; nothing here calls a write, a
 * method call or a node management service.
 */
async function openSession(
  ua: NodeOpcUa,
  endpoint: string,
  o: { policy: OpcUaSecurityPolicy; mode: OpcUaSecurityMode; timeout: number; identity?: OpcUaIdentity; pki?: string; trustUnknownServer?: boolean; applicationName?: string },
  onClient?: (client: NodeOpcUa) => void,
): Promise<Session> {
  const certificateManager =
    o.pki !== undefined || o.trustUnknownServer
      ? new ua.OPCUACertificateManager({ ...(o.pki !== undefined ? { rootFolder: o.pki } : {}), automaticallyAcceptUnknownCertificate: !!o.trustUnknownServer })
      : undefined;
  const client = ua.OPCUAClient.create({
    applicationName: o.applicationName ?? 'openflow3d live bridge',
    endpointMustExist: false,
    securityPolicy: ua.SecurityPolicy[o.policy],
    securityMode: ua.MessageSecurityMode[o.mode],
    // One try: openflow3d reconnects itself, with its own backoff, from a fresh client.
    connectionStrategy: { maxRetry: 0, initialDelay: 100, maxDelay: 200 },
    requestedSessionTimeout: Math.max(60_000, o.timeout * 3000),
    ...(certificateManager ? { clientCertificateManager: certificateManager } : {}),
  });
  onClient?.(client);
  // With onClient the caller owns the client and closes it on failure.
  try {
    await withTimeout(client.connect(endpoint) as Promise<void>, o.timeout, `connecting to ${endpoint}`);
    const session = await withTimeout(client.createSession(uaIdentity(ua, o.identity)) as Promise<NodeOpcUa>, o.timeout, `opening a session on ${endpoint}`);
    let namespaces: string[] = [];
    try {
      const dv = await withTimeout(session.read({ nodeId: 'ns=0;i=2255', attributeId: ua.AttributeIds.Value }) as Promise<NodeOpcUa>, o.timeout, 'reading the namespace array');
      if (Array.isArray(dv?.value?.value)) namespaces = dv.value.value.map(String);
    } catch {
      // Without it, only nsu= node ids fail (each is reported).
    }
    return { client, session, namespaces };
  } catch (e) {
    if (!onClient) await withTimeout(Promise.resolve(client.disconnect()), 2, 'disconnecting').catch(() => {});
    throw e;
  }
}

/** "nsu=URI;s=x" → "ns=3;s=x" on this server; text and a problem when the namespace is not there. */
export function resolveNamespace(nodeId: string, namespaces: readonly string[]): { nodeId: string } | { problem: string } {
  const m = /^nsu=([^;]+);([\s\S]*)$/.exec(nodeId);
  if (!m) return { nodeId };
  const i = namespaces.indexOf(m[1]!);
  if (i < 0) return { problem: `namespace ${m[1]!.slice(0, 200)} is not on the server (its namespaces: ${namespaces.slice(0, 10).join(', ') || 'unknown'})` };
  return { nodeId: `ns=${i};${m[2]}` };
}

/**
 * A value from the server as a number, true or false, or text; or why not.
 * 64-bit integers (node-opcua gives [high, low]) become numbers when exact.
 */
export function rawOfVariant(variant: { dataType?: number; value?: unknown; arrayType?: number } | null | undefined, ua?: NodeOpcUa): RawValue | { problem: string } {
  const v = variant?.value;
  const typeName = (): string => {
    const t = variant?.dataType;
    return (ua?.DataType && typeof t === 'number' && ua.DataType[t]) || `data type ${String(t)}`;
  };
  if (variant?.arrayType !== undefined && variant.arrayType !== 0) return { problem: `the value is an array (${typeName()}); a point reads one value` };
  if (typeof v === 'number') return Number.isFinite(v) ? v : { problem: `the value ${String(v)} is not a finite number` };
  if (typeof v === 'boolean' || typeof v === 'string') return v;
  if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : { problem: `the 64-bit value ${String(v)} is too large to be exact` };
  // Int64 and UInt64: [high, low] 32-bit words.
  if (Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number' && Number.isInteger(x))) {
    const [hi, lo] = v as [number, number];
    const n = hi * 2 ** 32 + (lo >>> 0);
    return Number.isSafeInteger(n) ? n : { problem: `the 64-bit value is too large to be exact` };
  }
  if (v && typeof v === 'object' && typeof (v as { text?: unknown }).text === 'string') return (v as { text: string }).text; // LocalizedText
  if (v === null || v === undefined) return { problem: 'the node has no value (null)' };
  return { problem: `the value is a ${typeName()}, not a number, true or false, or text` };
}

/** "Good", "Uncertain..." or "Bad..." for a node-opcua status code. */
function severityOf(status: NodeOpcUa): 'good' | 'uncertain' | 'bad' {
  const code = typeof status?.value === 'number' ? status.value : 0;
  const s = (code >>> 30) & 3;
  return s === 0 ? 'good' : s === 1 ? 'uncertain' : 'bad';
}

/** A node subscribed to, and the points that read it. */
interface Watched {
  nodeId: string;
  samplingInterval: number;
  /** Point indexes reading it as their value, and as their reason. */
  values: number[];
  reasons: number[];
}

/**
 * Reads an OPC UA server's nodes through a subscription and sends a
 * controller message for each point whose value changed (plus a heartbeat,
 * if the map sets one). Read-only: it browses, reads and subscribes, never
 * writes or calls methods. A connection that cannot be made or is lost is
 * opened again from scratch after `retry.min` seconds, doubling to `retry.max`
 * while it keeps failing; once open, every value is sent again. Values with a
 * Bad status are not sent. Node only; needs the optional package node-opcua.
 *
 *   const bridge = new OpcUaClientBridge(map, { live, identity });
 *   bridge.start();
 *   ...
 *   await bridge.stop();
 */
export class OpcUaClientBridge {
  readonly map: BridgeMap;
  readonly endpoint: string;
  readonly securityPolicy: OpcUaSecurityPolicy;
  readonly securityMode: OpcUaSecurityMode;
  /** The nodes subscribed to (after nsu= lookup at the last connection). */
  readonly nodes: readonly string[];
  private readonly conn: Required<Omit<OpcUaClientConnection, 'retry' | 'endpoint' | 'securityPolicy' | 'securityMode'>> & { retryMin: number; retryMax: number };
  private readonly emitter: BridgeEmitter;
  private readonly onStatus?: OpcUaClientOptions['onStatus'];
  private readonly now: () => number;
  private readonly watched: Watched[];
  private readonly pki?: string;
  private readonly trustUnknownServer: boolean;
  private readonly applicationName?: string;
  private readonly tickEvery: number;
  private readonly current = new Map<number, { value?: RawValue; reason?: RawValue }>();
  private readonly counts = { connects: 0, reconnects: 0, failures: 0, dataChanges: 0, bad: 0, uncertain: 0, monitored: 0, refused: 0 };
  private client: NodeOpcUa = null;
  private session: NodeOpcUa = null;
  private subscription: NodeOpcUa = null;
  private isOpen = false;
  private running = false;
  private attempts = 0;
  private generation = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private waiters: (() => void)[] = [];
  private connecting: Promise<void> | null = null;
  /** Points changed in the notification being read, with the newest source time; flushed together. */
  private readonly pending = new Map<number, number | undefined>();
  private readonly pendingNodes = new Set<Watched>();
  private flushQueued = false;

  constructor(map: BridgeMap, opts: OpcUaClientOptions) {
    this.map = assertBridgeMap(map, 'OpcUaClientBridge');
    if (!opts || typeof opts !== 'object') throw new Error('OpcUaClientBridge: options must be an object { onMessage, live, identity, ... }');
    for (const k of Object.keys(opts)) if (!CLIENT_KEYS.includes(k)) throw new Error(`OpcUaClientBridge: unknown option "${k.slice(0, 50)}" (options: ${CLIENT_KEYS.join(', ')})`);
    if (opts.onMessage === undefined && opts.live === undefined) throw new Error('OpcUaClientBridge: give onMessage, live (a LiveConveyor), or both');
    if (opts.onMessage !== undefined && typeof opts.onMessage !== 'function') throw new Error('OpcUaClientBridge: onMessage must be a function (message) => void');
    if (opts.live !== undefined && typeof opts.live?.feed !== 'function') throw new Error('OpcUaClientBridge: live must be a LiveConveyor (something with feed)');
    if (opts.onStatus !== undefined && typeof opts.onStatus !== 'function') throw new Error('OpcUaClientBridge: onStatus must be a function (status, detail) => void');
    if (opts.now !== undefined && typeof opts.now !== 'function') throw new Error('OpcUaClientBridge: now must be a function returning Unix seconds');
    if (opts.tickEvery !== undefined && !(typeof opts.tickEvery === 'number' && opts.tickEvery >= 0.01 && opts.tickEvery <= 3600)) throw new Error('OpcUaClientBridge: tickEvery must be seconds from 0.01 to 3600');
    checkConnectOptions('OpcUaClientBridge', opts);
    const endpoint = opts.endpoint ?? map.opcuaClient?.endpoint;
    if (endpoint === undefined) throw new Error('OpcUaClientBridge: no endpoint: give the map an "opcuaClient" section { endpoint: "opc.tcp://host:4840" } or pass endpoint');
    const ep = opcuaEndpointProblem(endpoint);
    if (ep) throw new Error(`OpcUaClientBridge: endpoint ${ep}`);
    this.endpoint = endpoint;
    const c = map.opcuaClient ?? ({} as Partial<OpcUaClientConnection>);
    this.securityPolicy = opts.security?.policy ?? c.securityPolicy ?? 'None';
    this.securityMode = opts.security?.mode ?? (opts.security?.policy !== undefined ? undefined : c.securityMode) ?? (this.securityPolicy === 'None' ? 'None' : 'SignAndEncrypt');
    const sec = opcuaSecurityProblem(this.securityPolicy, this.securityMode);
    if (sec) throw new Error(`OpcUaClientBridge: ${sec}`);
    this.conn = {
      publishingInterval: c.publishingInterval ?? DEFAULTS.publishingInterval,
      samplingInterval: c.samplingInterval ?? DEFAULTS.samplingInterval,
      queueSize: c.queueSize ?? DEFAULTS.queueSize,
      keepAliveCount: c.keepAliveCount ?? DEFAULTS.keepAliveCount,
      timeout: opts.timeout ?? c.timeout ?? DEFAULTS.timeout,
      retryMin: c.retry?.min ?? DEFAULTS.retryMin,
      retryMax: Math.max(c.retry?.max ?? DEFAULTS.retryMax, c.retry?.min ?? DEFAULTS.retryMin),
    };
    if (opts.identity) SECRETS.set(this, opts.identity);
    if (opts.pki !== undefined) this.pki = opts.pki;
    this.trustUnknownServer = opts.trustUnknownServer ?? false;
    if (opts.applicationName !== undefined) this.applicationName = opts.applicationName;
    this.tickEvery = opts.tickEvery ?? 1;
    this.onStatus = opts.onStatus;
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
    // One subscription item per node and sampling interval, shared by every point that reads it.
    const byKey = new Map<string, Watched>();
    const watch = (nodeId: string, sampling: number | undefined, i: number, as: 'values' | 'reasons') => {
      const s = sampling ?? this.conn.samplingInterval;
      const key = `${s}|${nodeId}`;
      let w = byKey.get(key);
      if (!w) byKey.set(key, (w = { nodeId, samplingInterval: s, values: [], reasons: [] }));
      w[as].push(i);
    };
    map.points.forEach((p, i) => {
      if (p.opcuaNode) watch(p.opcuaNode.nodeId, p.opcuaNode.samplingInterval, i, 'values');
      if (p.reason?.opcuaNode) watch(p.reason.opcuaNode.nodeId, p.reason.opcuaNode.samplingInterval, i, 'reasons');
    });
    this.watched = [...byKey.values()];
    if (!this.watched.length) throw new Error('OpcUaClientBridge: the bridge map has no points read with opcuaNode');
    this.nodes = this.watched.map((w) => w.nodeId);
  }

  get stats(): OpcUaClientStats {
    return { ...this.emitter.stats, ...this.counts };
  }

  /** Values that could not be read or turned into messages, and why; the newest 100. */
  get problems(): readonly BridgeProblem[] {
    return this.emitter.problems;
  }

  /** True while a session with its subscription is open. */
  get connected(): boolean {
    return this.isOpen;
  }

  /** The next sequence number the bridge will send. */
  get nextSeq(): number {
    return this.emitter.nextSeq;
  }

  /** The last value (and reason) received for each point, by index in `map.points`. */
  get values(): ReadonlyMap<number, { value?: RawValue; reason?: RawValue }> {
    return this.current;
  }

  /** Connect and subscribe; connects again when the connection drops, until stopped. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.tickTimer = setInterval(() => {
      if (this.isOpen) this.emitter.tick();
    }, this.tickEvery * 1000);
    void this.connect();
  }

  /** Resolves when a session is next open (now, if it is). */
  opened(): Promise<void> {
    if (this.isOpen) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  /** Stop: delete the subscription, close the session and the connection. Resolves once closed. */
  async stop(): Promise<void> {
    this.running = false;
    this.generation++;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.retryTimer = this.tickTimer = null;
    // Close first, so a connection still being made gives up at once.
    await this.teardown(true);
    if (this.connecting) await this.connecting.catch(() => {});
    await this.teardown(false);
    if (this.isOpen) {
      this.isOpen = false;
      this.status('closed', this.endpoint);
    }
  }

  /** Text without any credential in it. */
  private safe(text: string): string {
    return redact(text, secretsOf(SECRETS.get(this)));
  }

  private status(s: 'connecting' | 'open' | 'closed' | 'error', detail?: string): void {
    try {
      this.onStatus?.(s, detail === undefined ? undefined : this.safe(detail));
    } catch {
      // A status line must not stop the bridge.
    }
  }

  private problem(reason: string, p?: BridgePoint): void {
    this.emitter.problem(this.safe(reason), p);
  }

  private async teardown(polite: boolean): Promise<void> {
    const { client, session, subscription } = this;
    this.client = this.session = this.subscription = null;
    if (polite) {
      // Each step may fail on a dead connection; none may stop the others.
      if (subscription) await withTimeout(Promise.resolve(subscription.terminate()), 2, 'deleting the subscription').catch(() => {});
      if (session) await withTimeout(Promise.resolve(session.close()), 2, 'closing the session').catch(() => {});
    }
    if (client) await withTimeout(Promise.resolve(client.disconnect()), 2, 'disconnecting').catch(() => {});
  }

  /** The connection went away (or a step failed): tear down and try again later. */
  private lost(gen: number, why: string): void {
    if (gen !== this.generation) return;
    this.generation++;
    const wasOpen = this.isOpen;
    this.isOpen = false;
    if (wasOpen) this.status('closed', `${this.endpoint}: ${why}`);
    void this.teardown(false);
    this.retry();
  }

  private retry(): void {
    if (!this.running || this.retryTimer) return;
    const wait = Math.min(this.conn.retryMax, this.conn.retryMin * 2 ** this.attempts);
    this.attempts++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.counts.reconnects++;
      void this.connect();
    }, wait * 1000);
  }

  private connect(): Promise<void> {
    const run = this.connectOnce().finally(() => {
      if (this.connecting === run) this.connecting = null;
    });
    this.connecting = run;
    return run;
  }

  private async connectOnce(): Promise<void> {
    if (!this.running) return;
    const gen = ++this.generation;
    this.status('connecting', this.endpoint);
    let ua: NodeOpcUa;
    try {
      ua = await loadNodeOpcUa('OpcUaClientBridge');
    } catch (e) {
      // Without the package nothing will change on a retry: say so and stop.
      this.running = false;
      if (this.tickTimer) clearInterval(this.tickTimer);
      this.tickTimer = null;
      this.problem((e as Error).message);
      this.status('error', (e as Error).message);
      return;
    }
    try {
      const s = await openSession(
        ua,
        this.endpoint,
        {
          policy: this.securityPolicy,
          mode: this.securityMode,
          timeout: this.conn.timeout,
          ...(SECRETS.has(this) ? { identity: SECRETS.get(this)! } : {}),
          ...(this.pki !== undefined ? { pki: this.pki } : {}),
          trustUnknownServer: this.trustUnknownServer,
          ...(this.applicationName !== undefined ? { applicationName: this.applicationName } : {}),
        },
        (client) => {
          this.client = client;
          client.on('connection_lost', () => this.lost(gen, 'the connection was lost'));
          client.on('close', () => this.lost(gen, 'the connection closed'));
        },
      );
      if (gen !== this.generation || !this.running) {
        await Promise.resolve(s.session.close()).catch(() => {});
        await Promise.resolve(s.client.disconnect()).catch(() => {});
        return;
      }
      this.session = s.session;
      s.session.on?.('session_closed', () => this.lost(gen, 'the server closed the session'));
      const sub = await withTimeout(
        s.session.createSubscription2({
          requestedPublishingInterval: this.conn.publishingInterval * 1000,
          requestedMaxKeepAliveCount: this.conn.keepAliveCount,
          requestedLifetimeCount: this.conn.keepAliveCount * 3,
          maxNotificationsPerPublish: 0,
          publishingEnabled: true,
          priority: 0,
        }) as Promise<NodeOpcUa>,
        this.conn.timeout,
        'creating the subscription',
      );
      this.subscription = sub;
      sub.on('terminated', () => this.lost(gen, 'the server ended the subscription'));
      let monitored = 0;
      let refused = 0;
      // Group the items by sampling interval: one request each.
      const groups = new Map<number, { w: Watched; nodeId: string }[]>();
      for (const w of this.watched) {
        const r = resolveNamespace(w.nodeId, s.namespaces);
        if ('problem' in r) {
          refused++;
          for (const i of [...w.values, ...w.reasons]) this.problem(`${w.nodeId}: ${r.problem}`, this.map.points[i]);
          continue;
        }
        const g = groups.get(w.samplingInterval) ?? [];
        g.push({ w, nodeId: r.nodeId });
        groups.set(w.samplingInterval, g);
      }
      for (const [sampling, items] of groups) {
        const group = await withTimeout(
          sub.monitorItems(
            items.map((x) => ({ nodeId: x.nodeId, attributeId: ua.AttributeIds.Value })),
            { samplingInterval: sampling * 1000, queueSize: this.conn.queueSize, discardOldest: true },
            ua.TimestampsToReturn.Both,
          ) as Promise<NodeOpcUa>,
          this.conn.timeout,
          'subscribing to the nodes',
        );
        if (gen !== this.generation) return;
        const results: NodeOpcUa[] = group.monitoredItems ?? [];
        items.forEach((x, k) => {
          const st = results[k]?.statusCode;
          if (st && severityOf(st) === 'bad') {
            refused++;
            for (const i of [...x.w.values, ...x.w.reasons]) this.problem(`${x.w.nodeId}: the server refused to watch it (${st.name ?? st.toString?.() ?? 'Bad'})`, this.map.points[i]);
          } else monitored++;
        });
        group.on('changed', (_item: unknown, dv: NodeOpcUa, k: number) => {
          if (gen === this.generation) this.onChange(items[k]?.w, dv, ua);
        });
      }
      if (gen !== this.generation) return;
      this.counts.monitored = monitored;
      this.counts.refused = refused;
      this.isOpen = true;
      this.attempts = 0;
      this.counts.connects++;
      // The receiver may have missed changes while we were away: send every value again.
      this.emitter.forget();
      this.status('open', `${this.endpoint} (${monitored} node${monitored === 1 ? '' : 's'}${refused ? `, ${refused} refused` : ''})`);
      for (const w of this.waiters.splice(0)) w();
    } catch (e) {
      if (gen !== this.generation) return;
      this.counts.failures++;
      const msg = this.safe(String((e as Error)?.message ?? e).split('\n')[0]!.slice(0, 300));
      this.problem(`${this.endpoint}: ${msg}`);
      this.status('error', `${this.endpoint}: ${msg}`);
      this.lost(gen, msg);
    }
  }

  private onChange(w: Watched | undefined, dv: NodeOpcUa, ua: NodeOpcUa): void {
    if (!w) return;
    this.counts.dataChanges++;
    const sev = severityOf(dv?.statusCode);
    const points = [...w.values, ...w.reasons];
    if (sev === 'bad') {
      this.counts.bad++;
      for (const i of points) this.problem(`${w.nodeId}: status ${dv?.statusCode?.name ?? 'Bad'}; the value is not known, so nothing is sent`, this.map.points[i]);
      return;
    }
    if (sev === 'uncertain') this.counts.uncertain++;
    const raw = rawOfVariant(dv?.value, ua);
    if (typeof raw === 'object') {
      for (const i of points) this.problem(`${w.nodeId}: ${raw.problem}`, this.map.points[i]);
      return;
    }
    const t = secondsOf(dv?.sourceTimestamp) ?? secondsOf(dv?.serverTimestamp);
    // A second change of the same node in one notification (a short fault, kept by the queue): send the first one first.
    if (this.pendingNodes.has(w)) this.flush();
    this.pendingNodes.add(w);
    for (const [list, slot] of [
      [w.values, 'value'],
      [w.reasons, 'reason'],
    ] as const)
      for (const i of list) {
        const c = this.current.get(i) ?? {};
        c[slot] = raw;
        this.current.set(i, c);
        const at = this.pending.get(i);
        // The newest time of what makes the message.
        this.pending.set(i, at === undefined || t === undefined ? (t ?? at) : Math.max(at, t));
      }
    // The changes of one notification arrive one after another in the same turn: a state and its
    // reason changed together make one message, not a message without the reason and then one with it.
    if (!this.flushQueued) {
      this.flushQueued = true;
      queueMicrotask(() => this.flush());
    }
  }

  private flush(): void {
    this.flushQueued = false;
    const due = [...this.pending.entries()].sort((a, b) => a[0] - b[0]);
    this.pending.clear();
    this.pendingNodes.clear();
    for (const [i, t] of due) {
      const c = this.current.get(i);
      // A reason alone, before its point's value, sends nothing yet.
      if (!c || c.value === undefined) continue;
      this.emitter.offer(i, c.value, c.reason, t);
    }
  }
}

/**
 * Start an OPC UA client bridge for a bridge map's `opcuaNode` points: connects,
 * subscribes, and keeps reconnecting until `stop()`. Returns the bridge
 * (`opened()`, `stats`, `problems`, `stop()`).
 *
 *   const bridge = opcuaClient(map, { live, identity: { type: 'username', username, password } });
 *   await bridge.opened();
 */
export function opcuaClient(map: BridgeMap, opts: OpcUaClientOptions): OpcUaClientBridge {
  const b = new OpcUaClientBridge(map, opts);
  b.start();
  return b;
}

const NODE_CLASSES: Record<number, string> = { 1: 'Object', 2: 'Variable', 4: 'Method', 8: 'ObjectType', 16: 'VariableType', 32: 'ReferenceType', 64: 'DataType', 128: 'View' };

/**
 * List the nodes of an OPC UA server, from `root` (default the Objects folder)
 * down `depth` levels, with each variable's data type and value: what to put
 * in a bridge map's `opcuaNode`. Read-only (Browse and Read only). Needs the
 * optional package node-opcua.
 */
export async function opcuaBrowse(endpoint: string, opts: OpcUaBrowseOptions = {}): Promise<OpcUaBrowseEntry[]> {
  const ep = opcuaEndpointProblem(endpoint);
  if (ep) throw new Error(`opcuaBrowse: endpoint ${ep}`);
  if (!opts || typeof opts !== 'object') throw new Error('opcuaBrowse: options must be an object { root, depth, identity, ... }');
  for (const k of Object.keys(opts)) if (!BROWSE_KEYS.includes(k)) throw new Error(`opcuaBrowse: unknown option "${k.slice(0, 50)}" (options: ${BROWSE_KEYS.join(', ')})`);
  checkConnectOptions('opcuaBrowse', opts);
  if (opts.root !== undefined && !isOpcUaNodeId(opts.root)) throw new Error(`opcuaBrowse: root must be a node id such as "i=85" or "ns=2;s=Line1", got ${JSON.stringify(opts.root)?.slice(0, 80)}`);
  if (opts.depth !== undefined && !(Number.isInteger(opts.depth) && opts.depth >= 1 && opts.depth <= 20)) throw new Error(`opcuaBrowse: depth must be a whole number from 1 to 20, got ${String(opts.depth)}`);
  if (opts.max !== undefined && !(Number.isInteger(opts.max) && opts.max >= 1 && opts.max <= 100_000)) throw new Error(`opcuaBrowse: max must be a whole number from 1 to 100000, got ${String(opts.max)}`);
  for (const k of ['standard', 'values'] as const) if (opts[k] !== undefined && typeof opts[k] !== 'boolean') throw new Error(`opcuaBrowse: ${k} must be true or false`);
  const policy = opts.security?.policy ?? 'None';
  const mode = opts.security?.mode ?? (policy === 'None' ? 'None' : 'SignAndEncrypt');
  const secrets = secretsOf(opts.identity);
  const ua = await loadNodeOpcUa('opcuaBrowse');
  const timeout = opts.timeout ?? DEFAULTS.timeout;
  let s: Session;
  try {
    s = await openSession(ua, endpoint, {
      policy,
      mode,
      timeout,
      ...(opts.identity ? { identity: opts.identity } : {}),
      ...(opts.pki !== undefined ? { pki: opts.pki } : {}),
      trustUnknownServer: opts.trustUnknownServer ?? false,
      ...(opts.applicationName !== undefined ? { applicationName: opts.applicationName } : {}),
    });
  } catch (e) {
    throw new Error(`opcuaBrowse: ${endpoint}: ${redact(String((e as Error)?.message ?? e).split('\n')[0]!.slice(0, 300), secrets)}`);
  }
  const out: OpcUaBrowseEntry[] = [];
  try {
    const rootId = resolveNamespace(opts.root ?? 'i=85', s.namespaces);
    if ('problem' in rootId) throw new Error(`opcuaBrowse: root: ${rootId.problem}`);
    const depth = opts.depth ?? 3;
    const max = opts.max ?? 1000;
    const seen = new Set<string>([rootId.nodeId]);
    let level: string[] = [rootId.nodeId];
    for (let d = 1; d <= depth && level.length && out.length < max; d++) {
      const next: string[] = [];
      const results: NodeOpcUa[] = await withTimeout(
        s.session.browse(level.map((nodeId) => ({ nodeId, browseDirection: ua.BrowseDirection.Forward, referenceTypeId: 'HierarchicalReferences', includeSubtypes: true, nodeClassMask: 0, resultMask: 63 }))) as Promise<NodeOpcUa[]>,
        timeout,
        'browsing',
      );
      const found: OpcUaBrowseEntry[] = [];
      results.forEach((r, k) => {
        for (const ref of r?.references ?? []) {
          if (out.length + found.length >= max) return;
          const id: string = ref.nodeId.toString();
          if (seen.has(id)) continue;
          seen.add(id);
          const ns: number = ref.nodeId.namespace ?? 0;
          const e: OpcUaBrowseEntry = {
            nodeId: id,
            browseName: ref.browseName?.name ?? String(ref.browseName),
            displayName: ref.displayName?.text ?? '',
            nodeClass: NODE_CLASSES[ref.nodeClass as number] ?? String(ref.nodeClass),
            depth: d,
            parent: level[k]!,
          };
          if (ns > 0 && s.namespaces[ns]) e.nodeIdWithUri = id.replace(/^ns=\d+;/, `nsu=${s.namespaces[ns]};`);
          found.push(e);
          if (e.nodeClass === 'Object' && (ns > 0 || opts.standard)) next.push(id);
        }
      });
      const vars = opts.values === false ? [] : found.filter((e) => e.nodeClass === 'Variable');
      if (vars.length) {
        const reads: NodeOpcUa[] = await withTimeout(
          s.session.read(vars.flatMap((e) => [{ nodeId: e.nodeId, attributeId: ua.AttributeIds.Value }, { nodeId: e.nodeId, attributeId: ua.AttributeIds.DataType }])) as Promise<NodeOpcUa[]>,
          timeout,
          'reading values',
        );
        vars.forEach((e, k) => {
          const v = reads[2 * k];
          const t = reads[2 * k + 1]?.value?.value;
          if (t) e.dataType = t.namespace === 0 && ua.DataType[t.value] ? String(ua.DataType[t.value]) : String(t.toString());
          if (v && severityOf(v.statusCode) !== 'bad') {
            const raw = rawOfVariant(v.value, ua);
            e.value = typeof raw === 'object' ? null : raw;
          } else e.value = null;
        });
      }
      out.push(...found);
      level = next;
    }
  } finally {
    await withTimeout(Promise.resolve(s.session.close()), 2, 'closing the session').catch(() => {});
    await withTimeout(Promise.resolve(s.client.disconnect()), 2, 'disconnecting').catch(() => {});
  }
  return out;
}
