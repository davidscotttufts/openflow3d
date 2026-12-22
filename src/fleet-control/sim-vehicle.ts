// A simulated VDA 5050 vehicle, for tests and examples: it takes orders and
// instant actions from a broker, drives along the released nodes in straight
// lines, runs pick and drop actions, and publishes its state. It is not a
// model of any real vehicle and has no traffic control or safety system of
// its own: it exists so fleet-control can be tried without a real one.
import { assertKnownKeys } from '../core/keys.js';
import {
  type Vda5050Action,
  type Vda5050Edge,
  type Vda5050InstantActions,
  type Vda5050Node,
  type Vda5050Order,
  type Vda5050VehicleState,
  VDA5050_VERSION,
  orderBodyProblems,
  vda5050ControlTopic,
} from './messages.js';
import type { Vda5050Transport } from './transport.js';

export interface SimulatedVehicleOptions {
  transport: Vda5050Transport;
  manufacturer: string;
  serialNumber: string;
  mapId: string;
  /** Where it starts on the map (metres, radians), and the node it stands on, if any. */
  start: { x: number; y: number; theta?: number; nodeId?: string };
  /** m/s. Default 1.5. Lower than an edge's maxSpeed wins. */
  speed?: number;
  /** Seconds a pick or drop takes. Default 4. */
  handlingTime?: number;
  /** Seconds between state messages when nothing changes. Default 1. */
  stateInterval?: number;
  interfaceName?: string;
  majorVersion?: string;
  /** Header timestamps. Default the wall clock as ISO 8601. */
  timestamp?: () => string;
}

interface Running {
  orderId: string;
  orderUpdateId: number;
  /** Nodes still to reach; [0] is the next one (or the one being handled). */
  nodes: Vda5050Node[];
  edges: Vda5050Edge[];
}

type ActionStatus = 'WAITING' | 'INITIALIZING' | 'RUNNING' | 'PAUSED' | 'FINISHED' | 'FAILED';

/** A simulated vehicle that follows VDA 5050 orders. Advance it with `step(now)`. */
export class SimulatedVda5050Vehicle {
  readonly manufacturer: string;
  readonly serialNumber: string;
  readonly mapId: string;
  readonly speed: number;
  readonly handlingTime: number;
  x: number;
  y: number;
  theta: number;
  /** Loads picked up and dropped since it started. */
  picked = 0;
  delivered = 0;
  /** Orders and updates refused (with an error in its state). */
  rejected = 0;
  private order: Running | null = null;
  private lastNodeId: string;
  private lastNodeSequenceId = 0;
  private loads: { loadId: string }[] = [];
  private actionStates: { actionId: string; actionType: string; actionStatus: ActionStatus }[] = [];
  private errors: { errorType: string; errorLevel: 'WARNING' | 'FATAL'; errorDescription: string }[] = [];
  private paused = false;
  private eStop = false;
  private silent = false;
  private manual = false;
  private driving = false;
  private busyUntil: number | null = null;
  private busyAction: { actionId: string; actionType: string } | null = null;
  private headerId = 0;
  private lastSent = -Infinity;
  private dirty = true;
  private t = 0;
  private readonly transport: Vda5050Transport;
  private readonly stateInterval: number;
  private readonly prefix: string;
  private readonly stamp: () => string;
  private readonly unsub: () => void;

  constructor(opts: SimulatedVehicleOptions) {
    const where = 'SimulatedVda5050Vehicle';
    if (!opts || typeof opts !== 'object') throw new Error(`${where}: options must be an object { transport, manufacturer, serialNumber, mapId, start }`);
    assertKnownKeys(opts, ['transport', 'manufacturer', 'serialNumber', 'mapId', 'start', 'speed', 'handlingTime', 'stateInterval', 'interfaceName', 'majorVersion', 'timestamp'], where);
    if (!opts.transport || typeof opts.transport.publish !== 'function' || typeof opts.transport.subscribe !== 'function') throw new Error(`${where}: transport must have publish and subscribe`);
    for (const k of ['manufacturer', 'serialNumber', 'mapId'] as const) if (typeof opts[k] !== 'string' || !opts[k]) throw new Error(`${where}: ${k} must be a non-empty string`);
    const s = opts.start;
    if (!s || typeof s !== 'object' || !Number.isFinite(s.x) || !Number.isFinite(s.y) || (s.theta !== undefined && !Number.isFinite(s.theta))) throw new Error(`${where}: start must be { x, y, theta?, nodeId? } with finite numbers`);
    const pos = (v: number | undefined, d: number, name: string) => {
      if (v === undefined) return d;
      if (!(typeof v === 'number' && Number.isFinite(v) && v > 0)) throw new Error(`${where}: ${name} must be a number > 0, got ${String(v)}`);
      return v;
    };
    this.transport = opts.transport;
    this.manufacturer = opts.manufacturer;
    this.serialNumber = opts.serialNumber;
    this.mapId = opts.mapId;
    this.speed = pos(opts.speed, 1.5, 'speed');
    this.handlingTime = pos(opts.handlingTime, 4, 'handlingTime');
    this.stateInterval = pos(opts.stateInterval, 1, 'stateInterval');
    this.stamp = opts.timestamp ?? (() => new Date().toISOString());
    this.x = s.x;
    this.y = s.y;
    this.theta = s.theta ?? 0;
    this.lastNodeId = s.nodeId ?? '';
    this.prefix = vda5050ControlTopic({ interfaceName: opts.interfaceName ?? 'uagv', majorVersion: opts.majorVersion ?? 'v2', manufacturer: this.manufacturer, serialNumber: this.serialNumber, topic: 'x' }).slice(0, -1);
    this.unsub = this.transport.subscribe([`${this.prefix}order`, `${this.prefix}instantActions`], (topic, payload) => {
      if (topic.endsWith('/order')) this.onOrder(payload as Vda5050Order);
      else this.onInstant(payload as Vda5050InstantActions);
    });
    this.publish(`${this.prefix}connection`, { headerId: 1, timestamp: this.stamp(), version: VDA5050_VERSION, manufacturer: this.manufacturer, serialNumber: this.serialNumber, connectionState: 'ONLINE' });
  }

  /** The order in hand, if any (its id and update id). */
  get current(): { orderId: string; orderUpdateId: number; nodesLeft: number } | null {
    return this.order ? { orderId: this.order.orderId, orderUpdateId: this.order.orderUpdateId, nodesLeft: this.order.nodes.length } : null;
  }

  /** Press or release the emergency stop: it stops at once and says so in its state. */
  setEmergencyStop(on: boolean): void {
    this.eStop = on;
    this.dirty = true;
  }

  /** Stop publishing state (a lost link), or start again. */
  setSilent(on: boolean): void {
    this.silent = on;
    this.dirty = true;
  }

  /** Switch to MANUAL operating mode (it ignores orders), or back to AUTOMATIC. */
  setManual(on: boolean): void {
    this.manual = on;
    this.dirty = true;
  }

  /** Raise an error in its state (FATAL stops it), or clear them all with null. */
  setError(e: { errorType: string; errorLevel: 'WARNING' | 'FATAL'; errorDescription?: string } | null): void {
    this.errors = e ? [{ errorType: e.errorType, errorLevel: e.errorLevel, errorDescription: e.errorDescription ?? '' }] : [];
    this.dirty = true;
  }

  private reject(errorType: string, text: string): void {
    this.rejected++;
    this.errors = [{ errorType, errorLevel: 'WARNING', errorDescription: text }];
    this.dirty = true;
  }

  private onOrder(o: Vda5050Order): void {
    if (!o || typeof o !== 'object') return;
    if (this.manual) return this.reject('orderError', 'in manual mode');
    const shape = orderBodyProblems(o.nodes, o.edges);
    if (shape.length) return this.reject('validationError', shape[0]!);
    if (o.nodes.some((n) => n.nodePosition && n.nodePosition.mapId !== this.mapId)) return this.reject('validationError', 'a node is on another map');
    const cur = this.order;
    if (cur && o.orderId === cur.orderId) {
      if (o.orderUpdateId === cur.orderUpdateId) return; // the same update again: ignored, as VDA 5050 asks
      if (o.orderUpdateId < cur.orderUpdateId) return this.reject('orderUpdateError', `update ${o.orderUpdateId} is older than ${cur.orderUpdateId}`);
      // Stitch: the update starts at the last released node of what it has.
      const lastBase = [...cur.nodes].reverse().find((n) => n.released) ?? { nodeId: this.lastNodeId, sequenceId: this.lastNodeSequenceId };
      const first = o.nodes[0]!;
      if (first.nodeId !== lastBase.nodeId || first.sequenceId !== lastBase.sequenceId) return this.reject('orderUpdateError', `update starts at ${first.nodeId}/${first.sequenceId}, not at the last released node ${lastBase.nodeId}/${lastBase.sequenceId}`);
      const stitch = cur.nodes.find((n) => n.sequenceId === first.sequenceId);
      const keep = cur.nodes.filter((n) => n.released && n.sequenceId < first.sequenceId);
      const keepEdges = cur.edges.filter((e) => e.released && e.sequenceId < first.sequenceId);
      cur.nodes = [...keep, ...(stitch ? [{ ...stitch, released: true }] : []), ...o.nodes.slice(1).map((n) => ({ ...n }))];
      cur.edges = [...keepEdges, ...o.edges.map((e) => ({ ...e }))];
      cur.orderUpdateId = o.orderUpdateId;
      // Actions of nodes dropped from the horizon go; new ones wait.
      const live = new Set(cur.nodes.flatMap((n) => n.actions.map((a) => a.actionId)));
      this.actionStates = this.actionStates.filter((a) => a.actionStatus !== 'WAITING' || live.has(a.actionId));
      for (const n of cur.nodes) for (const a of n.actions) if (!this.actionStates.some((x) => x.actionId === a.actionId)) this.actionStates.push({ actionId: a.actionId, actionType: a.actionType, actionStatus: 'WAITING' });
      this.errors = this.errors.filter((e) => e.errorLevel === 'FATAL');
      this.dirty = true;
      return;
    }
    // A new order: only when nothing is left of the last one.
    if (cur && (cur.nodes.length > 0 || this.busyUntil !== null)) return this.reject('orderError', `still on order ${cur.orderId}`);
    const first = o.nodes[0]!;
    const p = first.nodePosition;
    const near = p ? Math.hypot(p.x - this.x, p.y - this.y) <= Math.max(0.5, p.allowedDeviationXY ?? 0) : first.nodeId === this.lastNodeId;
    if (!near) return this.reject('noRouteError', `the first node ${first.nodeId} is not where the vehicle stands`);
    this.order = { orderId: o.orderId, orderUpdateId: o.orderUpdateId, nodes: o.nodes.map((n) => ({ ...n })), edges: o.edges.map((e) => ({ ...e })) };
    this.actionStates = o.nodes.flatMap((n) => n.actions.map((a) => ({ actionId: a.actionId, actionType: a.actionType, actionStatus: 'WAITING' as ActionStatus })));
    this.errors = this.errors.filter((e) => e.errorLevel === 'FATAL');
    this.dirty = true;
  }

  private onInstant(m: Vda5050InstantActions): void {
    if (!m || typeof m !== 'object' || !Array.isArray(m.actions)) return;
    for (const a of m.actions) {
      if (!a || typeof a !== 'object') continue;
      if (a.actionType === 'startPause') this.paused = true;
      else if (a.actionType === 'stopPause') this.paused = false;
      else if (a.actionType === 'cancelOrder') {
        // Simplified: it stops where it is (VDA 5050 lets a vehicle go on to the next node first).
        if (this.order) this.order.nodes = [];
        if (this.order) this.order.edges = [];
        for (const s of this.actionStates) if (s.actionStatus !== 'FINISHED') s.actionStatus = 'FAILED';
        this.busyUntil = null;
        this.busyAction = null;
      }
      this.dirty = true;
    }
  }

  private stopped(): boolean {
    return this.paused || this.eStop || this.manual || this.errors.some((e) => e.errorLevel === 'FATAL');
  }

  /** Advance to time `now` (seconds): drive, handle, and publish state when it changed or the interval is up. */
  step(now: number): void {
    if (!Number.isFinite(now)) throw new Error('SimulatedVda5050Vehicle.step: now must be a finite number of seconds');
    let dt = Math.max(0, now - this.t);
    this.t = now;
    const wasDriving = this.driving;
    this.driving = false;
    while (dt > 1e-9 && !this.stopped()) {
      if (this.busyUntil !== null) {
        if (now < this.busyUntil) break;
        this.finishAction();
        continue;
      }
      const o = this.order;
      const next = o?.nodes[0];
      if (!o || !next || !next.released) break;
      const p = next.nodePosition;
      const dx = p ? p.x - this.x : 0;
      const dy = p ? p.y - this.y : 0;
      const d = Math.hypot(dx, dy);
      const edge = o.edges.find((e) => e.endNodeId === next.nodeId && e.sequenceId === next.sequenceId - 1);
      const v = Math.min(this.speed, edge?.maxSpeed ?? Infinity);
      if (d > 1e-6) {
        this.theta = Math.atan2(dy, dx);
        const go = Math.min(d, v * dt);
        this.x += (dx / d) * go;
        this.y += (dy / d) * go;
        dt -= go / v;
        this.driving = true;
        if (go < d - 1e-9) break;
      }
      // At the node.
      this.lastNodeId = next.nodeId;
      this.lastNodeSequenceId = next.sequenceId;
      o.edges = o.edges.filter((e) => e.sequenceId > next.sequenceId);
      this.dirty = true;
      const todo = next.actions.find((a) => this.actionStates.find((s) => s.actionId === a.actionId)?.actionStatus === 'WAITING');
      if (todo) {
        this.startAction(todo, now - dt);
        continue;
      }
      o.nodes.shift();
    }
    if (this.driving !== wasDriving) this.dirty = true;
    if (!this.silent && (this.dirty || now - this.lastSent >= this.stateInterval)) this.publishState(now);
  }

  private startAction(a: Vda5050Action, at: number): void {
    const s = this.actionStates.find((x) => x.actionId === a.actionId);
    if (s) s.actionStatus = 'RUNNING';
    this.busyAction = { actionId: a.actionId, actionType: a.actionType };
    this.busyUntil = a.actionType === 'pick' || a.actionType === 'drop' ? at + this.handlingTime : at;
    this.dirty = true;
  }

  private finishAction(): void {
    const a = this.busyAction!;
    const s = this.actionStates.find((x) => x.actionId === a.actionId);
    if (a.actionType === 'pick') {
      this.loads.push({ loadId: `${this.serialNumber}-load-${this.picked + 1}` });
      this.picked++;
    } else if (a.actionType === 'drop') {
      if (this.loads.length) {
        this.loads.shift();
        this.delivered++;
      } else if (s) s.actionStatus = 'FAILED';
    }
    if (s && s.actionStatus === 'RUNNING') s.actionStatus = 'FINISHED';
    this.busyAction = null;
    this.busyUntil = null;
    this.dirty = true;
    const o = this.order;
    const head = o?.nodes[0];
    if (o && head && !head.actions.some((x) => this.actionStates.find((y) => y.actionId === x.actionId)?.actionStatus === 'WAITING')) o.nodes.shift();
  }

  /** The state message it would publish now. */
  state(): Vda5050VehicleState & { headerId: number } {
    const o = this.order;
    return {
      headerId: this.headerId,
      timestamp: this.stamp(),
      version: VDA5050_VERSION,
      manufacturer: this.manufacturer,
      serialNumber: this.serialNumber,
      orderId: o?.orderId ?? '',
      orderUpdateId: o?.orderUpdateId ?? 0,
      lastNodeId: this.lastNodeId,
      lastNodeSequenceId: this.lastNodeSequenceId,
      nodeStates: (o?.nodes ?? []).map((n) => ({ nodeId: n.nodeId, sequenceId: n.sequenceId, released: n.released, ...(n.nodePosition && { nodePosition: n.nodePosition }) })),
      edgeStates: (o?.edges ?? []).map((e) => ({ edgeId: e.edgeId, sequenceId: e.sequenceId, released: e.released })),
      driving: this.driving,
      paused: this.paused,
      operatingMode: this.manual ? 'MANUAL' : 'AUTOMATIC',
      agvPosition: { x: this.x, y: this.y, theta: this.theta, mapId: this.mapId, positionInitialized: true },
      velocity: { vx: this.driving ? this.speed * Math.cos(this.theta) : 0, vy: this.driving ? this.speed * Math.sin(this.theta) : 0, omega: 0 },
      loads: this.loads.map((l) => ({ ...l })),
      actionStates: this.actionStates.map((a) => ({ ...a })),
      batteryState: { batteryCharge: 80, charging: false },
      errors: this.errors.map((e) => ({ ...e })),
      safetyState: { eStop: this.eStop ? 'MANUAL' : 'NONE', fieldViolation: false },
    };
  }

  private publishState(now: number): void {
    this.headerId++;
    this.publish(`${this.prefix}state`, this.state());
    this.lastSent = now;
    this.dirty = false;
  }

  private publish(topic: string, msg: unknown): void {
    try {
      const r = this.transport.publish(topic, JSON.stringify(msg));
      if (r && typeof (r as Promise<void>).then === 'function') (r as Promise<void>).then(undefined, () => {});
    } catch {
      // A simulated vehicle that cannot publish just carries on.
    }
  }

  /** Stop listening and publishing. */
  close(): void {
    this.unsub();
    this.silent = true;
  }
}
