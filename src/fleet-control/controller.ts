// FleetController: the one place where VDA 5050 orders and instant actions
// leave openflow3d, behind every safety guard. Off by default and dry-run
// first: nothing is published unless `enabled: true` and `mode: 'live'`.
// docs/fleet-control.md has the safety rules that go with it.
import { assertKnownKeys } from '../core/keys.js';
import {
  type FleetInstantAction,
  type Vda5050Action,
  type Vda5050Connection,
  type Vda5050Edge,
  type Vda5050InstantActions,
  type Vda5050Node,
  type Vda5050Order,
  type Vda5050VehicleState,
  VDA5050_VERSION,
  orderBodyProblems,
  parseVda5050Topic,
  releasedCount,
  vda5050ControlTopic,
} from './messages.js';
import type { Vda5050Transport } from './transport.js';

/** A vehicle that may be given orders. */
export interface FleetVehicleRef {
  manufacturer: string;
  serialNumber: string;
}

/** An area vehicles may be sent into: a polygon on the vehicle map, metres. */
export interface GeofenceZone {
  /** A name for messages. */
  id?: string;
  /** Corners in order, at least 3, as [x, y] on the map. */
  polygon: [x: number, y: number][];
}

/** A number of messages in a sliding window of seconds. */
export interface RateLimit {
  messages: number;
  seconds: number;
}

export interface FleetControlLimits {
  /** Messages per vehicle. Default 10 in 10 s. */
  perVehicle?: RateLimit;
  /** Messages to all vehicles together. Default 50 in 10 s. */
  global?: RateLimit;
  /** Most nodes in one order message, released and horizon. Default 50. */
  maxNodes?: number;
  /** Most released (base) nodes in one order message. Default 5. */
  maxBaseNodes?: number;
  /** Top speed allowed on an edge, m/s. Edges without `maxSpeed` get this one; faster edges are refused. Default 1.5. */
  maxSpeed?: number;
  /** Longest edge, metres (straight line between its nodes). Default 50. */
  maxEdgeLength?: number;
  /**
   * The action types an order may carry on its nodes and edges. Any other is
   * refused. Default ["pick", "drop"]; an empty list allows none.
   */
  actionTypes?: string[];
}

export interface FleetControlWatchdog {
  /** Seconds without a state message before a vehicle is held and an alarm raised. Default 10. */
  stateTimeout?: number;
  /** Hold a vehicle on WARNING errors too, not only FATAL ones. Default false. */
  warnings?: boolean;
  /** On any vehicle alarm, call `stop()` for the whole fleet. Default false: only that vehicle is held. */
  stopAllOnAlarm?: boolean;
}

/** What the host is asked to approve before an order goes out. */
export interface OrderApprovalRequest {
  serialNumber: string;
  /** True for an update of the vehicle's current order. */
  update: boolean;
  order: Vda5050Order;
}

export type FleetAlarmKind = 'state-lost' | 'e-stop' | 'fatal-error' | 'order-rejected' | 'not-automatic' | 'connection' | 'publish-failed' | 'restarted';

export interface FleetAlarm {
  /** Controller time, seconds. */
  t: number;
  serialNumber: string;
  kind: FleetAlarmKind;
  text: string;
}

export type AuditOutcome = 'sent' | 'dry-run' | 'disabled' | 'suppressed' | 'failed';

/** One line of the audit log: a message sent, or one that was not, and why. */
export interface AuditEntry {
  /** Counts up from 1. */
  seq: number;
  t: number;
  serialNumber: string;
  kind: 'order' | 'instantActions';
  outcome: AuditOutcome;
  /** Why it was suppressed or failed, or what it was for (e.g. "stop"). */
  reason?: string;
  topic?: string;
  orderId?: string;
  orderUpdateId?: number;
  /** The message as it was (or would have been) published. */
  message?: Vda5050Order | Vda5050InstantActions;
}

/** What happened to one request. */
export interface SendResult {
  outcome: AuditOutcome;
  /** True only when the message was published. */
  sent: boolean;
  reason?: string;
  message?: Vda5050Order | Vda5050InstantActions;
}

export interface FleetControlOptions {
  /** Where messages go and states come from. Needed for live mode; without one, states are fed with `handleMessage`. */
  transport?: Vda5050Transport;
  /** Must be true, together with `mode: 'live'`, for anything to be published. Default false. */
  enabled?: boolean;
  /** 'dry-run' (default): log what would be sent and send nothing. 'live': publish. */
  mode?: 'dry-run' | 'live';
  /** The allow-list: only these vehicles are ever given orders. */
  vehicles: FleetVehicleRef[];
  /** The map the orders are for (each node's nodePosition.mapId). */
  mapId: string;
  /** Where vehicles may be sent: every node and every point along every edge must be inside one zone. */
  geofence: GeofenceZone[];
  /** First topic level. Default "uagv". */
  interfaceName?: string;
  /** Second topic level. Default "v2". */
  majorVersion?: string;
  limits?: FleetControlLimits;
  watchdog?: FleetControlWatchdog;
  /** Called for every order (new and updated); return true to approve. Not called for stopping messages. */
  confirm?: (request: OrderApprovalRequest) => boolean;
  /** Clock in seconds. Default wall time. */
  now?: () => number;
  /** Header timestamps. Default the wall clock as ISO 8601. */
  timestamp?: () => string;
  onAlarm?: (alarm: FleetAlarm) => void;
  onAudit?: (entry: AuditEntry) => void;
  /** Audit entries kept in memory (oldest dropped first; use `onAudit` to keep them all). Default 10000. */
  auditLimit?: number;
  /** Start of generated order ids. Default "of3d". */
  orderIdPrefix?: string;
}

interface VehicleRecord {
  ref: FleetVehicleRef;
  state: Vda5050VehicleState | null;
  lastStateAt: number | null;
  hold: FleetAlarm | null;
  orderId: string | null;
  orderUpdateId: number;
  /** The last released node of the current order, as sent. */
  lastBase: { nodeId: string; sequenceId: number } | null;
  usedOrderIds: Set<string>;
  orders: number;
  headerIds: { order: number; instantActions: number };
  sentAt: number[];
  /** Was given an order (or would have been, in dry-run): stop() reaches it. */
  ordered: boolean;
  /** Paused by stop(): resume() unpauses it. */
  pausedByStop: boolean;
  /** Alarm kinds raised since the last clearHold(): each is raised once per hold. */
  raised: Set<FleetAlarmKind>;
  /** Its state headerId fell (it restarted): at clearHold() the order it no longer reports is forgotten. */
  restarted: boolean;
  /** The order a cancelOrder was sent for: once the vehicle reports no order and stands still, it is finished with it. */
  cancelled: string | null;
}

const OPTION_KEYS = ['transport', 'enabled', 'mode', 'vehicles', 'mapId', 'geofence', 'interfaceName', 'majorVersion', 'limits', 'watchdog', 'confirm', 'now', 'timestamp', 'onAlarm', 'onAudit', 'auditLimit', 'orderIdPrefix'];
const REJECTIONS = new Set(['orderError', 'orderUpdateError', 'noRouteError', 'validationError']);
const LEVEL = /^[^/+#\u0000]+$/;

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

// The fields an order may carry: the ones the guards check (docs/fleet-control.md, schema/vda5050-order-subset.json).
const ORDER_FIELDS = ['orderId', 'orderUpdateId', 'nodes', 'edges'];
const NODE_FIELDS = ['nodeId', 'sequenceId', 'released', 'nodePosition', 'actions'];
const POSITION_FIELDS = ['x', 'y', 'theta', 'allowedDeviationXY', 'mapId'];
const EDGE_FIELDS = ['edgeId', 'sequenceId', 'released', 'startNodeId', 'endNodeId', 'maxSpeed', 'actions'];
const ACTION_FIELDS = ['actionType', 'actionId', 'blockingType', 'actionParameters'];
const WHY_NOT: Record<string, string> = {
  trajectory: 'trajectories are not sent: the geofence checks the straight line between nodes',
  corridor: 'corridors are not sent: the geofence checks the straight line between nodes',
};

/** The first field not in `known`, as a refusal, or null. */
function unknownField(o: object, known: readonly string[], where: string): string | null {
  const k = Object.keys(o).find((x) => !known.includes(x));
  if (k === undefined) return null;
  // Own keys only: a field named __proto__ or constructor must not read an Object method.
  return `${where}.${k} is not sent (${Object.hasOwn(WHY_NOT, k) ? WHY_NOT[k] : `fleet-control sends only ${known.join(', ')}`})`;
}

/** True if (x, y) is inside the polygon (even-odd rule; points on an edge count as inside). */
export function insidePolygon(x: number, y: number, poly: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    // On the edge: inside.
    const cross = (x - xi) * (yj - yi) - (y - yi) * (xj - xi);
    if (Math.abs(cross) < 1e-9 && x >= Math.min(xi, xj) - 1e-9 && x <= Math.max(xi, xj) + 1e-9 && y >= Math.min(yi, yj) - 1e-9 && y <= Math.max(yi, yj) + 1e-9) return true;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Sends VDA 5050 orders and instant actions to an allow-listed set of
 * vehicles, behind these guards, in this order:
 * allow-list; stop switch; per-vehicle hold (watchdog alarms); a fresh state
 * heard from the vehicle; order shape; only known fields and allowed
 * action types (no trajectories or corridors); order ids (a new order only once the
 * last is finished, an update only with a higher orderUpdateId that starts
 * where the last base ended, never the same message twice); length and
 * horizon limits; speed and edge length; geofence; rate limits; the host's
 * approval; and finally the mode. Every message, sent or not, goes in the
 * audit log with the reason. Messages that stop vehicles (startPause,
 * cancelOrder) skip the rate limits, the approval and the holds, but never
 * the allow-list or the mode. Nothing is ever retried.
 */
export class FleetController {
  readonly enabled: boolean;
  readonly mode: 'dry-run' | 'live';
  readonly mapId: string;
  readonly interfaceName: string;
  readonly majorVersion: string;
  readonly limits: Readonly<Required<FleetControlLimits>>;
  readonly watchdog: Readonly<Required<FleetControlWatchdog>>;
  readonly geofence: readonly GeofenceZone[];
  /** The audit log, oldest first (the last `auditLimit` entries). */
  readonly audit: AuditEntry[] = [];
  /** Alarms raised, oldest first. */
  readonly alarms: FleetAlarm[] = [];
  private readonly vehicles = new Map<string, VehicleRecord>();
  private readonly transport: Vda5050Transport | undefined;
  private readonly opts: FleetControlOptions;
  private readonly clock: () => number;
  private readonly stamp: () => string;
  private readonly auditLimit: number;
  private readonly prefix: string;
  private globalSentAt: number[] = [];
  private auditSeq = 0;
  private stopped: string | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(opts: FleetControlOptions) {
    const where = 'FleetController';
    if (!opts || typeof opts !== 'object') throw new Error(`${where}: options must be an object { vehicles, mapId, geofence, ... }`);
    assertKnownKeys(opts, OPTION_KEYS, where);
    if (opts.enabled !== undefined && typeof opts.enabled !== 'boolean') throw new Error(`${where}: enabled must be true or false, got ${JSON.stringify(opts.enabled)}`);
    if (opts.mode !== undefined && opts.mode !== 'dry-run' && opts.mode !== 'live') throw new Error(`${where}: mode must be "dry-run" or "live", got ${JSON.stringify(opts.mode)}`);
    this.enabled = opts.enabled === true;
    this.mode = opts.mode ?? 'dry-run';
    if (this.enabled && this.mode === 'live' && !opts.transport) throw new Error(`${where}: live mode needs a transport to publish with`);
    if (opts.transport !== undefined && (typeof opts.transport !== 'object' || typeof opts.transport.publish !== 'function' || typeof opts.transport.subscribe !== 'function'))
      throw new Error(`${where}: transport must have publish(topic, payload) and subscribe(topics, onMessage)`);
    if (typeof opts.mapId !== 'string' || !opts.mapId) throw new Error(`${where}: mapId must be a non-empty string (the map the orders' node positions are on)`);
    this.mapId = opts.mapId;
    this.interfaceName = opts.interfaceName ?? 'uagv';
    this.majorVersion = opts.majorVersion ?? 'v2';
    for (const [k, v] of [['interfaceName', this.interfaceName], ['majorVersion', this.majorVersion]] as const)
      if (typeof v !== 'string' || !LEVEL.test(v)) throw new Error(`${where}: ${k} must be a topic level without "/", "+" or "#", got ${JSON.stringify(v)}`);
    // Allow-list.
    if (!Array.isArray(opts.vehicles) || !opts.vehicles.length) throw new Error(`${where}: vehicles (the allow-list) must be a non-empty list of { manufacturer, serialNumber }`);
    opts.vehicles.forEach((v, i) => {
      if (!v || typeof v !== 'object') throw new Error(`${where}: vehicles[${i}] must be an object { manufacturer, serialNumber }`);
      assertKnownKeys(v, ['manufacturer', 'serialNumber'], `${where}: vehicles[${i}]`, 'key');
      for (const k of ['manufacturer', 'serialNumber'] as const)
        if (typeof v[k] !== 'string' || !LEVEL.test(v[k])) throw new Error(`${where}: vehicles[${i}].${k} must be a topic level without "/", "+" or "#", got ${JSON.stringify(v[k])}`);
      if (this.vehicles.has(v.serialNumber)) throw new Error(`${where}: vehicles[${i}]: serial number "${v.serialNumber}" is listed twice`);
      this.vehicles.set(v.serialNumber, {
        ref: { manufacturer: v.manufacturer, serialNumber: v.serialNumber },
        state: null,
        lastStateAt: null,
        hold: null,
        orderId: null,
        orderUpdateId: -1,
        lastBase: null,
        usedOrderIds: new Set(),
        orders: 0,
        headerIds: { order: 0, instantActions: 0 },
        sentAt: [],
        ordered: false,
        pausedByStop: false,
        raised: new Set(),
        restarted: false,
        cancelled: null,
      });
    });
    // Geofence.
    if (!Array.isArray(opts.geofence) || !opts.geofence.length) throw new Error(`${where}: geofence must be a non-empty list of zones { id, polygon: [[x, y], ...] } that vehicles may be sent into`);
    opts.geofence.forEach((z, i) => {
      if (!z || typeof z !== 'object') throw new Error(`${where}: geofence[${i}] must be an object { id, polygon }`);
      assertKnownKeys(z, ['id', 'polygon'], `${where}: geofence[${i}]`, 'key');
      if (z.id !== undefined && (typeof z.id !== 'string' || !z.id)) throw new Error(`${where}: geofence[${i}].id must be a non-empty string`);
      if (!Array.isArray(z.polygon) || z.polygon.length < 3 || !z.polygon.every((p) => Array.isArray(p) && p.length === 2 && isNum(p[0]) && isNum(p[1])))
        throw new Error(`${where}: geofence[${i}].polygon must be at least 3 corners [x, y] with finite numbers`);
    });
    this.geofence = opts.geofence.map((z) => ({ ...(z.id !== undefined && { id: z.id }), polygon: z.polygon.map((p) => [p[0], p[1]] as [number, number]) }));
    // Limits.
    const L = opts.limits ?? {};
    if (typeof L !== 'object') throw new Error(`${where}: limits must be an object`);
    assertKnownKeys(L, ['perVehicle', 'global', 'maxNodes', 'maxBaseNodes', 'maxSpeed', 'maxEdgeLength', 'actionTypes'], `${where}: limits`, 'key');
    if (L.actionTypes !== undefined && !(Array.isArray(L.actionTypes) && L.actionTypes.every((t) => typeof t === 'string' && t.length > 0 && t.length <= 64)))
      throw new Error(`${where}: limits.actionTypes must be a list of action type names (e.g. ["pick", "drop"])`);
    const rate = (r: RateLimit | undefined, d: RateLimit, name: string): RateLimit => {
      if (r === undefined) return d;
      if (!r || typeof r !== 'object') throw new Error(`${where}: limits.${name} must be { messages, seconds }`);
      assertKnownKeys(r, ['messages', 'seconds'], `${where}: limits.${name}`, 'key');
      if (!(Number.isInteger(r.messages) && r.messages >= 1)) throw new Error(`${where}: limits.${name}.messages must be a whole number ≥ 1, got ${String(r.messages)}`);
      if (!(isNum(r.seconds) && r.seconds > 0)) throw new Error(`${where}: limits.${name}.seconds must be a number > 0, got ${String(r.seconds)}`);
      return { messages: r.messages, seconds: r.seconds };
    };
    const pos = (v: number | undefined, d: number, name: string, int: boolean): number => {
      if (v === undefined) return d;
      if (!(isNum(v) && v > 0 && (!int || Number.isInteger(v)))) throw new Error(`${where}: limits.${name} must be ${int ? 'a whole number' : 'a number'} > 0, got ${String(v)}`);
      return v;
    };
    this.limits = {
      perVehicle: rate(L.perVehicle, { messages: 10, seconds: 10 }, 'perVehicle'),
      global: rate(L.global, { messages: 50, seconds: 10 }, 'global'),
      maxNodes: pos(L.maxNodes, 50, 'maxNodes', true),
      maxBaseNodes: pos(L.maxBaseNodes, 5, 'maxBaseNodes', true),
      maxSpeed: pos(L.maxSpeed, 1.5, 'maxSpeed', false),
      maxEdgeLength: pos(L.maxEdgeLength, 50, 'maxEdgeLength', false),
      actionTypes: L.actionTypes ? [...L.actionTypes] : ['pick', 'drop'],
    };
    if (this.limits.maxBaseNodes > this.limits.maxNodes) throw new Error(`${where}: limits.maxBaseNodes (${this.limits.maxBaseNodes}) must not be over limits.maxNodes (${this.limits.maxNodes})`);
    const W = opts.watchdog ?? {};
    if (typeof W !== 'object') throw new Error(`${where}: watchdog must be an object`);
    assertKnownKeys(W, ['stateTimeout', 'warnings', 'stopAllOnAlarm'], `${where}: watchdog`, 'key');
    if (W.stateTimeout !== undefined && !(isNum(W.stateTimeout) && W.stateTimeout > 0)) throw new Error(`${where}: watchdog.stateTimeout must be a number of seconds > 0, got ${String(W.stateTimeout)}`);
    for (const k of ['warnings', 'stopAllOnAlarm'] as const) if (W[k] !== undefined && typeof W[k] !== 'boolean') throw new Error(`${where}: watchdog.${k} must be true or false`);
    this.watchdog = { stateTimeout: W.stateTimeout ?? 10, warnings: W.warnings ?? false, stopAllOnAlarm: W.stopAllOnAlarm ?? false };
    for (const k of ['confirm', 'now', 'timestamp', 'onAlarm', 'onAudit'] as const) if (opts[k] !== undefined && typeof opts[k] !== 'function') throw new Error(`${where}: ${k} must be a function`);
    if (opts.auditLimit !== undefined && !(Number.isInteger(opts.auditLimit) && opts.auditLimit >= 1)) throw new Error(`${where}: auditLimit must be a whole number ≥ 1, got ${String(opts.auditLimit)}`);
    if (opts.orderIdPrefix !== undefined && (typeof opts.orderIdPrefix !== 'string' || !opts.orderIdPrefix)) throw new Error(`${where}: orderIdPrefix must be a non-empty string`);
    this.opts = opts;
    this.transport = opts.transport;
    this.clock = opts.now ?? (() => Date.now() / 1000);
    this.stamp = opts.timestamp ?? (() => new Date().toISOString());
    this.auditLimit = opts.auditLimit ?? 10_000;
    this.prefix = opts.orderIdPrefix ?? 'of3d';
    // Listen to the allow-listed vehicles' state and connection (reading is harmless in any mode).
    if (this.transport) {
      const topics = [...this.vehicles.values()].flatMap((v) => ['state', 'connection'].map((t) => this.topic(v, t)));
      this.unsubscribe = this.transport.subscribe(topics, (topic, payload) => this.handleMessage(topic, payload));
    }
  }

  /** True when messages are really published: `enabled` and `mode: 'live'`. */
  get live(): boolean {
    return this.enabled && this.mode === 'live';
  }

  /** True after `stop()`, until `resume()`. */
  get isStopped(): boolean {
    return this.stopped !== null;
  }

  /** The allow-listed serial numbers. */
  get serialNumbers(): string[] {
    return [...this.vehicles.keys()];
  }

  /** What the controller knows of one vehicle: its last state, its hold, its current order. */
  vehicle(serialNumber: string): { state: Vda5050VehicleState | null; lastStateAt: number | null; hold: FleetAlarm | null; orderId: string | null; orderUpdateId: number; lastBase: { nodeId: string; sequenceId: number } | null } | null {
    const v = this.vehicles.get(serialNumber);
    return v ? { state: v.state, lastStateAt: v.lastStateAt, hold: v.hold, orderId: v.orderId, orderUpdateId: v.orderUpdateId, lastBase: v.lastBase } : null;
  }

  private topic(v: VehicleRecord, t: string): string {
    return vda5050ControlTopic({ interfaceName: this.interfaceName, majorVersion: this.majorVersion, manufacturer: v.ref.manufacturer, serialNumber: v.ref.serialNumber, topic: t });
  }

  // ---------------------------------------------------------------- reading

  /**
   * Feed a message from the broker (the transport does this by itself). Only
   * `state` and `connection` of allow-listed vehicles are read; anything else is ignored.
   */
  handleMessage(topic: string, payload: unknown): void {
    const p = parseVda5050Topic(topic);
    if (!p || p.interfaceName !== this.interfaceName || p.majorVersion !== this.majorVersion) return;
    const v = this.vehicles.get(p.serialNumber);
    if (!v || v.ref.manufacturer !== p.manufacturer) return;
    if (!payload || typeof payload !== 'object') return;
    if (p.topic === 'state') this.onState(v, payload as Vda5050VehicleState);
    else if (p.topic === 'connection') {
      const c = payload as Vda5050Connection;
      if (c.connectionState !== 'ONLINE') this.alarm(v, 'connection', `connection is ${String(c.connectionState)}`);
    }
  }

  private onState(v: VehicleRecord, s: Vda5050VehicleState): void {
    const last = v.state && isNum(v.state.headerId) ? v.state.headerId : null;
    if (last !== null && isNum(s.headerId) && s.headerId <= last) {
      // The same headerId again: a repeat. Its safety content is still read, never dropped.
      if (s.headerId === last) return this.safetyAlarms(v, s);
      // A lower headerId (other than the 32-bit wrap): the vehicle restarted, or its
      // messages are out of order. Either way take the new numbering, hold the
      // vehicle, and let the host resynchronise it with clearHold().
      if (!(last > 0xffffffff - 1000 && s.headerId < 1000)) {
        v.restarted = true;
        v.state = s;
        v.lastStateAt = this.clock();
        this.alarm(v, 'restarted', `state headerId fell from ${last} to ${s.headerId} (the vehicle restarted, or its messages are out of order)`);
        return this.safetyAlarms(v, s);
      }
    }
    v.state = s;
    v.lastStateAt = this.clock();
    this.safetyAlarms(v, s);
  }

  private safetyAlarms(v: VehicleRecord, s: Vda5050VehicleState): void {
    const eStop = s.safetyState?.eStop;
    if (eStop !== undefined && eStop !== 'NONE') this.alarm(v, 'e-stop', `emergency stop (${String(eStop)})`);
    const errors = Array.isArray(s.errors) ? s.errors.filter((e) => e && typeof e === 'object') : [];
    const rejected = errors.find((e) => REJECTIONS.has(e.errorType));
    if (rejected) this.alarm(v, 'order-rejected', `the vehicle reports ${rejected.errorType}${rejected.errorDescription ? `: ${rejected.errorDescription}` : ''}`);
    const fatal = errors.find((e) => e.errorLevel === 'FATAL' || (this.watchdog.warnings && e.errorLevel === 'WARNING'));
    if (fatal) this.alarm(v, 'fatal-error', `${fatal.errorLevel} error ${fatal.errorType}${fatal.errorDescription ? `: ${fatal.errorDescription}` : ''}`);
    if (typeof s.operatingMode === 'string' && s.operatingMode !== 'AUTOMATIC' && s.operatingMode !== 'SEMIAUTOMATIC') this.alarm(v, 'not-automatic', `operating mode is ${s.operatingMode}`);
  }

  private alarm(v: VehicleRecord, kind: FleetAlarmKind, text: string): void {
    // One alarm of each kind per hold: a vehicle already held is not raised again for the same thing.
    if (v.hold && v.raised.has(kind)) return;
    const a: FleetAlarm = { t: this.clock(), serialNumber: v.ref.serialNumber, kind, text };
    if (!v.hold) v.hold = a;
    v.raised.add(kind);
    this.alarms.push(a);
    this.opts.onAlarm?.(a);
    if (this.watchdog.stopAllOnAlarm && !this.stopped) this.stop(`alarm on ${v.ref.serialNumber}: ${text}`);
  }

  /**
   * The watchdog: call it often (each step of a loop). A vehicle that has
   * been heard from and then is silent for `stateTimeout` seconds is held,
   * with an alarm. Returns the alarms raised by this call.
   */
  tick(): FleetAlarm[] {
    const before = this.alarms.length;
    const now = this.clock();
    for (const v of this.vehicles.values()) if (v.lastStateAt !== null && now - v.lastStateAt > this.watchdog.stateTimeout) this.alarm(v, 'state-lost', `no state for ${(now - v.lastStateAt).toFixed(1)} s (limit ${this.watchdog.stateTimeout} s)`);
    return this.alarms.slice(before);
  }

  /**
   * Let a held vehicle have orders again. Only the host does this, and only
   * when the vehicle's latest state is fresh, without an emergency stop or a
   * FATAL error, in automatic mode; otherwise it throws and says why.
   */
  clearHold(serialNumber: string): void {
    const v = this.vehicles.get(serialNumber);
    if (!v) throw new Error(`FleetController.clearHold: "${serialNumber}" is not on the allow-list`);
    if (!v.hold) return;
    const why = this.unhealthy(v, true);
    if (why) throw new Error(`FleetController.clearHold: ${serialNumber} cannot be released: ${why}`);
    v.hold = null;
    v.raised.clear();
    // After a restart the vehicle may have lost its order: forget one it no longer reports.
    if (v.restarted) {
      v.restarted = false;
      if (v.orderId !== null && v.state?.orderId !== v.orderId) {
        v.orderId = null;
        v.orderUpdateId = -1;
        v.lastBase = null;
      }
    }
  }

  /** Why a vehicle may not have orders now, from its own state, or null. */
  private unhealthy(v: VehicleRecord, forRelease = false): string | null {
    if (!v.state || v.lastStateAt === null) return 'no state heard from it yet';
    const age = this.clock() - v.lastStateAt;
    if (age > this.watchdog.stateTimeout) return `its last state is ${age.toFixed(1)} s old (limit ${this.watchdog.stateTimeout} s)`;
    if (!forRelease) return null;
    const s = v.state;
    if (s.safetyState?.eStop !== undefined && s.safetyState.eStop !== 'NONE') return 'it reports an emergency stop';
    const errors = Array.isArray(s.errors) ? s.errors : [];
    if (errors.some((e) => e?.errorLevel === 'FATAL' || (this.watchdog.warnings && e?.errorLevel === 'WARNING'))) return 'it reports an error';
    if (errors.some((e) => REJECTIONS.has(e?.errorType))) return 'it still reports a rejected order';
    if (typeof s.operatingMode === 'string' && s.operatingMode !== 'AUTOMATIC' && s.operatingMode !== 'SEMIAUTOMATIC') return `it is in ${s.operatingMode} mode`;
    return null;
  }

  /** True when the vehicle's last state shows no order in hand: nothing left to drive, no action waiting or running. */
  idle(serialNumber: string): boolean {
    const v = this.vehicles.get(serialNumber);
    if (!v?.state) return false;
    return this.finished(v);
  }

  private finished(v: VehicleRecord): boolean {
    const s = v.state;
    if (!s) return false;
    // The vehicle has not taken our last order yet: it is not finished with it. Unless that order was
    // cancelled and the vehicle reports none (the order was lost on the way, or the cancel took it away).
    if (v.orderId !== null && s.orderId !== v.orderId && !(v.cancelled === v.orderId && !s.orderId)) return false;
    if (Array.isArray(s.nodeStates) && s.nodeStates.length > 0) return false;
    if (Array.isArray(s.actionStates) && s.actionStates.some((a) => a && a.actionStatus !== 'FINISHED' && a.actionStatus !== 'FAILED')) return false;
    return s.driving !== true;
  }

  // ---------------------------------------------------------------- writing

  private record(e: Omit<AuditEntry, 'seq' | 't'>): AuditEntry {
    const entry: AuditEntry = { seq: ++this.auditSeq, t: this.clock(), ...e };
    this.audit.push(entry);
    if (this.audit.length > this.auditLimit) this.audit.splice(0, this.audit.length - this.auditLimit);
    this.opts.onAudit?.(entry);
    return entry;
  }

  private suppress(v: { ref: FleetVehicleRef } | null, serialNumber: string, kind: 'order' | 'instantActions', reason: string, extra: Partial<AuditEntry> = {}): SendResult {
    this.record({ serialNumber: v?.ref.serialNumber ?? serialNumber, kind, outcome: 'suppressed', reason, ...extra });
    return { outcome: 'suppressed', sent: false, reason };
  }

  private rateOk(v: VehicleRecord): string | null {
    const now = this.clock();
    const { perVehicle, global } = this.limits;
    v.sentAt = v.sentAt.filter((t) => now - t < perVehicle.seconds);
    this.globalSentAt = this.globalSentAt.filter((t) => now - t < global.seconds);
    if (v.sentAt.length >= perVehicle.messages) return `rate limit: ${perVehicle.messages} messages in ${perVehicle.seconds} s to this vehicle`;
    if (this.globalSentAt.length >= global.messages) return `rate limit: ${global.messages} messages in ${global.seconds} s to the fleet`;
    return null;
  }

  private geofenceProblem(nodes: readonly Vda5050Node[]): string | null {
    const inside = (x: number, y: number) => this.geofence.some((z) => insidePolygon(x, y, z.polygon));
    for (const n of nodes) {
      const p = n.nodePosition;
      if (!p) return `node "${n.nodeId}" has no nodePosition, so it cannot be checked against the geofence`;
      if (p.mapId !== this.mapId) return `node "${n.nodeId}" is on map "${p.mapId}", not "${this.mapId}"`;
      if (!inside(p.x, p.y)) return `node "${n.nodeId}" at (${p.x}, ${p.y}) is outside the geofence`;
    }
    for (let i = 0; i + 1 < nodes.length; i++) {
      const a = nodes[i]!.nodePosition!;
      const b = nodes[i + 1]!.nodePosition!;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const steps = Math.ceil(len / 0.25);
      for (let k = 1; k < steps; k++) {
        const x = a.x + ((b.x - a.x) * k) / steps;
        const y = a.y + ((b.y - a.y) * k) / steps;
        if (!inside(x, y)) return `the edge from "${nodes[i]!.nodeId}" to "${nodes[i + 1]!.nodeId}" leaves the geofence near (${x.toFixed(2)}, ${y.toFixed(2)})`;
      }
    }
    return null;
  }

  private edgeProblem(nodes: readonly Vda5050Node[], edges: Vda5050Edge[]): string | null {
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i]!;
      if (e.maxSpeed !== undefined && e.maxSpeed > this.limits.maxSpeed) return `edge "${e.edgeId}" allows ${e.maxSpeed} m/s, over the limit of ${this.limits.maxSpeed} m/s`;
      const a = nodes[i]?.nodePosition;
      const b = nodes[i + 1]?.nodePosition;
      if (a && b && Math.hypot(b.x - a.x, b.y - a.y) > this.limits.maxEdgeLength) return `edge "${e.edgeId}" is ${Math.hypot(b.x - a.x, b.y - a.y).toFixed(1)} m long, over the limit of ${this.limits.maxEdgeLength} m`;
    }
    return null;
  }

  /** A field the guards do not check, or an action type not allowed, as a refusal; null if none. */
  private fieldProblem(order: object): string | null {
    const o = order as { nodes: Vda5050Node[]; edges: Vda5050Edge[] };
    const allowed = this.limits.actionTypes;
    const actions = (list: Vda5050Action[], where: string): string | null => {
      for (let j = 0; j < list.length; j++) {
        const a = list[j]!;
        const bad = unknownField(a, ACTION_FIELDS, `${where}.actions[${j}]`);
        if (bad) return bad;
        if (!allowed.includes(a.actionType)) return `${where}.actions[${j}]: action type "${a.actionType}" is not allowed (limits.actionTypes: ${allowed.length ? allowed.join(', ') : 'none'})`;
        for (let k = 0; k < (a.actionParameters ?? []).length; k++) {
          const bad2 = unknownField(a.actionParameters![k]!, ['key', 'value'], `${where}.actions[${j}].actionParameters[${k}]`);
          if (bad2) return bad2;
        }
      }
      return null;
    };
    const top = unknownField(order, ORDER_FIELDS, 'order');
    if (top) return top;
    for (let i = 0; i < o.nodes.length; i++) {
      const n = o.nodes[i]!;
      const bad = unknownField(n, NODE_FIELDS, `nodes[${i}]`) ?? (n.nodePosition ? unknownField(n.nodePosition, POSITION_FIELDS, `nodes[${i}].nodePosition`) : null) ?? actions(n.actions, `nodes[${i}]`);
      if (bad) return bad;
      if (n.nodePosition?.theta !== undefined && Math.abs(n.nodePosition.theta) > Math.PI + 1e-9) return `nodes[${i}].nodePosition.theta must be between -π and π, got ${n.nodePosition.theta}`;
    }
    for (let i = 0; i < o.edges.length; i++) {
      const bad = unknownField(o.edges[i]!, EDGE_FIELDS, `edges[${i}]`) ?? actions(o.edges[i]!.actions, `edges[${i}]`);
      if (bad) return bad;
    }
    return null;
  }

  /**
   * Send an order whose ids the caller chose. Every guard applies (see the
   * class). `orderUpdateId` 0 with a new `orderId` starts an order; the same
   * `orderId` with a higher `orderUpdateId` updates the current one. Edges
   * without `maxSpeed` are given `limits.maxSpeed`.
   */
  sendOrder(serialNumber: string, order: { orderId: string; orderUpdateId: number; nodes: Vda5050Node[]; edges: Vda5050Edge[] }): SendResult {
    const v = this.vehicles.get(serialNumber);
    if (!v) return this.suppress(null, String(serialNumber), 'order', 'not on the allow-list');
    if (!order || typeof order !== 'object') return this.suppress(v, serialNumber, 'order', 'invalid: an order must be an object { orderId, orderUpdateId, nodes, edges }');
    const ids = { orderId: order.orderId, orderUpdateId: order.orderUpdateId };
    if (this.stopped) return this.suppress(v, serialNumber, 'order', `stopped: ${this.stopped} (the host must call resume())`, ids);
    if (v.hold) return this.suppress(v, serialNumber, 'order', `held: ${v.hold.kind}: ${v.hold.text} (the host must call clearHold())`, ids);
    const sick = this.unhealthy(v);
    if (sick) {
      if (v.lastStateAt !== null) this.alarm(v, 'state-lost', sick);
      return this.suppress(v, serialNumber, 'order', `no fresh state: ${sick}`, ids);
    }
    if (typeof order.orderId !== 'string' || !order.orderId || order.orderId.length > 256) return this.suppress(v, serialNumber, 'order', 'invalid: orderId must be a non-empty string', ids);
    if (!Number.isInteger(order.orderUpdateId) || order.orderUpdateId < 0) return this.suppress(v, serialNumber, 'order', 'invalid: orderUpdateId must be a whole number ≥ 0', ids);
    const shape = orderBodyProblems(order.nodes, order.edges);
    if (shape.length) return this.suppress(v, serialNumber, 'order', `invalid: ${shape.join('; ')}`, ids);
    const field = this.fieldProblem(order);
    if (field) return this.suppress(v, serialNumber, 'order', `refused: ${field}`, ids);
    // Ids: never the same message twice, never a step back.
    const update = order.orderId === v.orderId;
    if (update) {
      if (order.orderUpdateId === v.orderUpdateId) return this.suppress(v, serialNumber, 'order', `duplicate: order "${order.orderId}" update ${order.orderUpdateId} was already sent (send a new update with a higher orderUpdateId)`, ids);
      if (order.orderUpdateId < v.orderUpdateId) return this.suppress(v, serialNumber, 'order', `not incremented: update ${order.orderUpdateId} of "${order.orderId}" is below the last sent (${v.orderUpdateId})`, ids);
      const first = order.nodes[0]!;
      if (v.lastBase && (first.nodeId !== v.lastBase.nodeId || first.sequenceId !== v.lastBase.sequenceId))
        return this.suppress(v, serialNumber, 'order', `update must start at the last released node of the order, "${v.lastBase.nodeId}" (sequence ${v.lastBase.sequenceId}), not "${first.nodeId}" (sequence ${first.sequenceId})`, ids);
    } else {
      if (v.usedOrderIds.has(order.orderId)) return this.suppress(v, serialNumber, 'order', `order id "${order.orderId}" was used before for this vehicle`, ids);
      if (order.orderUpdateId !== 0) return this.suppress(v, serialNumber, 'order', `a new order starts at orderUpdateId 0, got ${order.orderUpdateId}`, ids);
      if (v.orderId !== null && !this.finished(v)) return this.suppress(v, serialNumber, 'order', `busy: the vehicle has not finished order "${v.orderId}" (update it, or send cancelOrder and wait until the vehicle reports no order)`, ids);
    }
    if (order.nodes.length > this.limits.maxNodes) return this.suppress(v, serialNumber, 'order', `too long: ${order.nodes.length} nodes, over limits.maxNodes ${this.limits.maxNodes}`, ids);
    const base = releasedCount(order);
    if (base > this.limits.maxBaseNodes) return this.suppress(v, serialNumber, 'order', `horizon: ${base} released nodes, over limits.maxBaseNodes ${this.limits.maxBaseNodes}`, ids);
    // Only the allow-listed fields are copied: the message carries exactly what the guards checked.
    const action = (a: Vda5050Action): Vda5050Action => ({
      actionType: a.actionType,
      actionId: a.actionId,
      blockingType: a.blockingType,
      ...(a.actionParameters !== undefined && { actionParameters: a.actionParameters.map((q) => ({ key: q.key, value: q.value })) }),
    });
    const nodes = order.nodes.map(
      (n): Vda5050Node => ({
        nodeId: n.nodeId,
        sequenceId: n.sequenceId,
        released: n.released,
        ...(n.nodePosition && {
          nodePosition: {
            x: n.nodePosition.x,
            y: n.nodePosition.y,
            ...(n.nodePosition.theta !== undefined && { theta: n.nodePosition.theta }),
            ...(n.nodePosition.allowedDeviationXY !== undefined && { allowedDeviationXY: n.nodePosition.allowedDeviationXY }),
            mapId: n.nodePosition.mapId,
          },
        }),
        actions: n.actions.map(action),
      }),
    );
    const edges = order.edges.map(
      (e): Vda5050Edge => ({
        edgeId: e.edgeId,
        sequenceId: e.sequenceId,
        released: e.released,
        startNodeId: e.startNodeId,
        endNodeId: e.endNodeId,
        maxSpeed: e.maxSpeed ?? this.limits.maxSpeed,
        actions: e.actions.map(action),
      }),
    );
    const speed = this.edgeProblem(nodes, edges);
    if (speed) return this.suppress(v, serialNumber, 'order', `limit: ${speed}`, ids);
    const fence = this.geofenceProblem(nodes);
    if (fence) return this.suppress(v, serialNumber, 'order', `geofence: ${fence}`, ids);
    const rate = this.rateOk(v);
    if (rate) return this.suppress(v, serialNumber, 'order', rate, ids);
    const message: Vda5050Order = {
      headerId: v.headerIds.order + 1,
      timestamp: this.stamp(),
      version: VDA5050_VERSION,
      manufacturer: v.ref.manufacturer,
      serialNumber: v.ref.serialNumber,
      orderId: order.orderId,
      orderUpdateId: order.orderUpdateId,
      nodes,
      edges,
    };
    if (this.opts.confirm) {
      let ok: unknown;
      try {
        ok = this.opts.confirm({ serialNumber, update, order: message });
      } catch (e) {
        return this.suppress(v, serialNumber, 'order', `not approved: the approval hook threw: ${e instanceof Error ? e.message : String(e)}`, ids);
      }
      if (ok !== true) return this.suppress(v, serialNumber, 'order', 'not approved by the host', ids);
    }
    // From here the ids are spent, whatever happens: a failed message is never sent again as it was.
    v.headerIds.order++;
    if (!update) {
      v.usedOrderIds.add(order.orderId);
      v.orders++;
    }
    v.orderId = order.orderId;
    v.orderUpdateId = order.orderUpdateId;
    const lastBase = [...order.nodes].reverse().find((n) => n.released)!;
    v.lastBase = { nodeId: lastBase.nodeId, sequenceId: lastBase.sequenceId };
    v.ordered = true;
    const now = this.clock();
    v.sentAt.push(now);
    this.globalSentAt.push(now);
    return this.emit(v, 'order', this.topic(v, 'order'), message, update ? 'update' : 'new order', ids);
  }

  /** Start a new order (the controller picks the order id) from a body of nodes and edges. */
  newOrder(serialNumber: string, body: { nodes: Vda5050Node[]; edges: Vda5050Edge[] }): SendResult {
    const v = this.vehicles.get(serialNumber);
    const orderId = v ? `${this.prefix}-${serialNumber}-${v.orders + 1}` : '';
    return this.sendOrder(serialNumber, { ...(body && typeof body === 'object' ? body : {}), orderId, orderUpdateId: 0, nodes: body?.nodes, edges: body?.edges });
  }

  /** Update the vehicle's current order: same order id, orderUpdateId one higher than the last sent. */
  updateOrder(serialNumber: string, body: { nodes: Vda5050Node[]; edges: Vda5050Edge[] }): SendResult {
    const v = this.vehicles.get(serialNumber);
    if (v && v.orderId === null) return this.suppress(v, serialNumber, 'order', 'no order to update: start one with newOrder()');
    return this.sendOrder(serialNumber, { ...(body && typeof body === 'object' ? body : {}), orderId: v?.orderId ?? '', orderUpdateId: (v?.orderUpdateId ?? -1) + 1, nodes: body?.nodes, edges: body?.edges });
  }

  private emit(v: VehicleRecord, kind: 'order' | 'instantActions', topic: string, message: Vda5050Order | Vda5050InstantActions, why: string, ids: Partial<AuditEntry> = {}): SendResult {
    if (!this.enabled) {
      this.record({ serialNumber: v.ref.serialNumber, kind, outcome: 'disabled', reason: `${why}: not enabled, nothing sent`, topic, message, ...ids });
      return { outcome: 'disabled', sent: false, reason: 'not enabled', message };
    }
    if (this.mode !== 'live') {
      this.record({ serialNumber: v.ref.serialNumber, kind, outcome: 'dry-run', reason: `${why}: dry run, nothing sent`, topic, message, ...ids });
      return { outcome: 'dry-run', sent: false, reason: 'dry run', message };
    }
    const fail = (e: unknown): SendResult => {
      const reason = `publish failed: ${e instanceof Error ? e.message : String(e)} (not retried)`;
      this.record({ serialNumber: v.ref.serialNumber, kind, outcome: 'failed', reason, topic, message, ...ids });
      this.alarm(v, 'publish-failed', reason);
      return { outcome: 'failed', sent: false, reason, message };
    };
    let r: void | Promise<void>;
    try {
      r = this.transport!.publish(topic, JSON.stringify(message));
    } catch (e) {
      return fail(e);
    }
    if (r && typeof (r as Promise<void>).then === 'function') (r as Promise<void>).then(undefined, fail);
    this.record({ serialNumber: v.ref.serialNumber, kind, outcome: 'sent', reason: why, topic, message, ...ids });
    return { outcome: 'sent', sent: true, message };
  }

  private instant(v: VehicleRecord, types: FleetInstantAction[], why: string): SendResult {
    v.headerIds.instantActions++;
    if (types.includes('cancelOrder') && v.orderId !== null) v.cancelled = v.orderId;
    const message: Vda5050InstantActions = {
      headerId: v.headerIds.instantActions,
      timestamp: this.stamp(),
      version: VDA5050_VERSION,
      manufacturer: v.ref.manufacturer,
      serialNumber: v.ref.serialNumber,
      actions: types.map((t): Vda5050Action => ({ actionType: t, actionId: `${this.prefix}-${v.ref.serialNumber}-ia${v.headerIds.instantActions}-${t}`, blockingType: 'HARD' })),
    };
    return this.emit(v, 'instantActions', this.topic(v, 'instantActions'), message, why);
  }

  /**
   * Send an instant action to one vehicle. cancelOrder and startPause stop a
   * vehicle and are always let through to an allow-listed vehicle (no rate
   * limit, no approval, even when held or stopped). stopPause lets it drive
   * again, so it passes the same guards as an order: not when stopped or
   * held, not without a fresh state, within the rate limits.
   */
  instantAction(serialNumber: string, type: FleetInstantAction): SendResult {
    const v = this.vehicles.get(serialNumber);
    if (!v) return this.suppress(null, String(serialNumber), 'instantActions', 'not on the allow-list');
    if (type !== 'cancelOrder' && type !== 'startPause' && type !== 'stopPause') return this.suppress(v, serialNumber, 'instantActions', `invalid: instant action must be "cancelOrder", "startPause" or "stopPause", got ${JSON.stringify(type)}`);
    if (type === 'stopPause') {
      const r = this.unpause(v, type);
      if (r.outcome !== 'suppressed') v.pausedByStop = false;
      return r;
    }
    return this.instant(v, [type], type);
  }

  /** stopPause behind the guards of an order: not stopped or held, a fresh state, within the rate limits. */
  private unpause(v: VehicleRecord, why: string): SendResult {
    const serialNumber = v.ref.serialNumber;
    if (this.stopped) return this.suppress(v, serialNumber, 'instantActions', `stopped: ${this.stopped} (the host must call resume())`);
    if (v.hold) return this.suppress(v, serialNumber, 'instantActions', `held: ${v.hold.kind}: ${v.hold.text}${why === 'resume' ? ' (stays paused)' : ''}`);
    const sick = this.unhealthy(v);
    if (sick) return this.suppress(v, serialNumber, 'instantActions', `no fresh state: ${sick}${why === 'resume' ? ' (stays paused: send stopPause once it reports)' : ''}`);
    const rate = this.rateOk(v);
    if (rate) return this.suppress(v, serialNumber, 'instantActions', rate);
    const now = this.clock();
    v.sentAt.push(now);
    this.globalSentAt.push(now);
    return this.instant(v, ['stopPause'], why);
  }

  /**
   * The stop switch. Pauses and cancels the order of every vehicle this
   * controller has ordered (startPause, then cancelOrder, in one instantActions
   * message each), and refuses every further order until the host calls
   * `resume()`. Returns what was sent.
   */
  stop(reason = 'stop() called by the host'): SendResult[] {
    if (typeof reason !== 'string' || !reason) throw new Error('FleetController.stop: reason must be a non-empty string');
    this.stopped = reason;
    const out: SendResult[] = [];
    for (const v of this.vehicles.values()) {
      if (!v.ordered) continue;
      v.pausedByStop = true;
      out.push(this.instant(v, ['startPause', 'cancelOrder'], `stop: ${reason}`));
    }
    return out;
  }

  /**
   * Undo `stop()`: orders are accepted again, and vehicles paused by it get
   * stopPause (their orders were cancelled, so they stand where they are).
   * Held vehicles stay held and paused.
   */
  resume(): SendResult[] {
    if (!this.stopped) return [];
    this.stopped = null;
    const out: SendResult[] = [];
    for (const v of this.vehicles.values()) {
      if (!v.pausedByStop) continue;
      // stopPause lets it drive again: the same guards as instantAction('stopPause').
      const r = this.unpause(v, 'resume');
      if (r.outcome !== 'suppressed') v.pausedByStop = false;
      out.push(r);
    }
    return out;
  }

  /** A plain-text summary of the safety settings, for a log or a console. */
  safetySummary(): string {
    const l = this.limits;
    return [
      `mode: ${this.live ? 'LIVE: messages are published' : this.enabled ? 'dry-run: nothing is published' : 'disabled: nothing is published'} (enabled ${this.enabled}, mode ${this.mode})`,
      `allow-list: ${[...this.vehicles.values()].map((v) => `${v.ref.manufacturer}/${v.ref.serialNumber}`).join(', ')}`,
      `topics: ${this.interfaceName}/${this.majorVersion}/<manufacturer>/<serialNumber>/order and /instantActions`,
      `map: ${this.mapId}; geofence: ${this.geofence.length} zone(s) ${this.geofence.map((z, i) => z.id ?? `#${i + 1}`).join(', ')}`,
      `limits: ${l.perVehicle.messages} messages per ${l.perVehicle.seconds} s per vehicle, ${l.global.messages} per ${l.global.seconds} s in all; at most ${l.maxNodes} nodes and ${l.maxBaseNodes} released per order; ${l.maxSpeed} m/s; edges up to ${l.maxEdgeLength} m; actions ${l.actionTypes.length ? l.actionTypes.join(', ') : 'none'}; no trajectories or corridors`,
      `watchdog: hold a vehicle silent for ${this.watchdog.stateTimeout} s, on an emergency stop, a FATAL error${this.watchdog.warnings ? ' or warning' : ''}, a rejected order, a lost connection or manual mode${this.watchdog.stopAllOnAlarm ? '; then stop everything' : ''}`,
      `approval: ${this.opts.confirm ? 'the host approves each order' : 'no approval hook'}; stop switch: stop() pauses and cancels every ordered vehicle until resume()`,
    ].join('\n');
  }

  /** Stop listening to the broker. Sends nothing. */
  close(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }
}
