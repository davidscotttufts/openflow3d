// From the simulation's dispatch decisions to VDA 5050 orders: each time a
// simulated vehicle of a Fleet is sent somewhere (to a pickup, a drop-off or
// to park), the vehicle with the same index on the allow-list gets that trip
// as order nodes, through a FleetController and all of its guards.
import { assertKnownKeys } from '../core/keys.js';
import type { Fleet, Vehicle } from '../core/equipment/fleet.js';
import type { FleetController, SendResult } from './controller.js';
import type { Vda5050Action, Vda5050Edge, Vda5050Node } from './messages.js';

export interface FleetOrderBridgeOptions {
  /** Serial number for each simulated vehicle, by index (vehicle 0 is the first). Each must be on the controller's allow-list. */
  vehicles: string[];
  /**
   * Map frame from the simulation's world: map x = world x + offset.x, map y = −world z + offset.y
   * (the inverse of `vda5050Report` with the same origin and no rotation). Default no offset.
   */
  offset?: { x?: number; y?: number };
  /** allowedDeviationXY on every node, metres. Default 0.5. */
  allowedDeviation?: number;
  /** Released nodes per message; at most the controller's limits.maxBaseNodes (the default). */
  baseNodes?: number;
}

interface Task {
  goal: number;
  action: 'pick' | 'drop' | null;
}

interface PlanEntry {
  wp: number;
  actions: Vda5050Action[];
}

interface VehiclePlan {
  serial: string;
  /** What the simulated vehicle was last seen doing. */
  seen: string;
  queue: Task[];
  /** Plan of the order in hand; entry k has sequenceId 2k. */
  plan: PlanEntry[];
  /** Index of the last released entry, −1 when there is no order. */
  released: number;
  /** Entries sent so far (released or horizon). */
  shown: number;
  orderId: string | null;
  tasks: number;
}

const DECIDING: ReadonlySet<string> = new Set(['toPickup', 'toDropoff', 'parking']);

/**
 * Turns a `Fleet`'s decisions into orders. Call `update()` after each step of
 * the simulation (and the controller's `tick()`); it reads which waypoint each
 * simulated vehicle is heading for and, when that changes, plans the trip over
 * the fleet's lanes (shortest path, one-way lanes kept) with a pick or drop
 * action at the end. A trip becomes a new order when the vehicle has finished
 * the last one, else it is added to the current order as an update. Nodes are
 * released a few at a time (`baseNodes`) as the vehicle's state shows it
 * getting on; the rest are sent as the horizon.
 *
 * It reads the fleet through public members and `goalOf`, the hook
 * `ManagedFleet` uses; it changes nothing in the simulation.
 */
export class FleetOrderBridge {
  readonly fleet: Fleet;
  readonly controller: FleetController;
  private readonly plans: VehiclePlan[];
  private readonly offset: { x: number; y: number };
  private readonly deviation: number;
  private readonly baseNodes: number;
  private readonly adj: { to: number; len: number }[][];
  /** Trips planned, and messages that were not sent (suppressed or failed), since the start. */
  readonly counts = { trips: 0, orders: 0, updates: 0, notSent: 0 };

  constructor(fleet: Fleet, controller: FleetController, opts: FleetOrderBridgeOptions) {
    const where = 'FleetOrderBridge';
    if (!fleet || !Array.isArray(fleet.waypointIds) || !Array.isArray(fleet.lanes)) throw new Error(`${where}: fleet must be a Fleet (with waypoints and lanes)`);
    if (!controller || typeof controller.sendOrder !== 'function') throw new Error(`${where}: controller must be a FleetController`);
    if (!opts || typeof opts !== 'object') throw new Error(`${where}: options must be an object { vehicles, offset, allowedDeviation, baseNodes }`);
    assertKnownKeys(opts, ['vehicles', 'offset', 'allowedDeviation', 'baseNodes'], where);
    if (typeof (fleet as unknown as { goalOf?: unknown }).goalOf !== 'function') throw new Error(`${where}: this fleet has no goalOf(): it needs a Fleet from openflow3d`);
    if (!Array.isArray(opts.vehicles) || opts.vehicles.length === 0) throw new Error(`${where}: vehicles must be a non-empty list of serial numbers, one per simulated vehicle`);
    if (opts.vehicles.length > fleet.vehicles.length) throw new Error(`${where}: ${opts.vehicles.length} serial numbers for a fleet of ${fleet.vehicles.length} vehicles`);
    const allowed = new Set(controller.serialNumbers);
    opts.vehicles.forEach((s, i) => {
      if (typeof s !== 'string' || !allowed.has(s)) throw new Error(`${where}: vehicles[${i}] "${String(s)}" is not on the controller's allow-list`);
    });
    if (new Set(opts.vehicles).size !== opts.vehicles.length) throw new Error(`${where}: a serial number is listed twice in vehicles`);
    const off = opts.offset ?? {};
    if (typeof off !== 'object') throw new Error(`${where}: offset must be { x, y }`);
    assertKnownKeys(off, ['x', 'y'], `${where}: offset`, 'key');
    for (const k of ['x', 'y'] as const) if (off[k] !== undefined && !Number.isFinite(off[k])) throw new Error(`${where}: offset.${k} must be a finite number`);
    this.offset = { x: off.x ?? 0, y: off.y ?? 0 };
    if (opts.allowedDeviation !== undefined && !(Number.isFinite(opts.allowedDeviation) && opts.allowedDeviation >= 0)) throw new Error(`${where}: allowedDeviation must be a number ≥ 0`);
    this.deviation = opts.allowedDeviation ?? 0.5;
    const maxBase = controller.limits.maxBaseNodes;
    if (opts.baseNodes !== undefined && !(Number.isInteger(opts.baseNodes) && opts.baseNodes >= 2 && opts.baseNodes <= maxBase)) throw new Error(`${where}: baseNodes must be a whole number from 2 to the controller's limits.maxBaseNodes (${maxBase})`);
    if (maxBase < 2) throw new Error(`${where}: the controller's limits.maxBaseNodes must be at least 2 (the node the vehicle is on and the next)`);
    this.baseNodes = opts.baseNodes ?? maxBase;
    this.fleet = fleet;
    this.controller = controller;
    this.adj = fleet.waypointIds.map(() => []);
    for (const [a, b, oneWay] of fleet.lanes) {
      const len = Math.hypot(fleet.waypoints[a]!.x - fleet.waypoints[b]!.x, fleet.waypoints[a]!.z - fleet.waypoints[b]!.z);
      this.adj[a]!.push({ to: b, len });
      if (!oneWay) this.adj[b]!.push({ to: a, len });
    }
    this.plans = opts.vehicles.map((serial) => ({ serial, seen: '', queue: [], plan: [], released: -1, shown: 0, orderId: null, tasks: 0 }));
  }

  /** A waypoint's position on the vehicles' map. */
  mapPosition(waypoint: string | number): { x: number; y: number } {
    const i = typeof waypoint === 'number' ? waypoint : this.fleet.waypointIndex(waypoint);
    const w = this.fleet.waypoints[i];
    if (!w) throw new Error(`FleetOrderBridge: no waypoint ${JSON.stringify(waypoint)}`);
    return { x: w.x + this.offset.x, y: -w.z + this.offset.y };
  }

  private path(a: number, b: number): number[] | null {
    const n = this.adj.length;
    const dist = new Float64Array(n).fill(Infinity);
    const prev = new Int32Array(n).fill(-1);
    const done = new Uint8Array(n);
    dist[a] = 0;
    for (;;) {
      let u = -1;
      for (let i = 0; i < n; i++) if (!done[i] && dist[i]! < Infinity && (u < 0 || dist[i]! < dist[u]!)) u = i;
      if (u < 0 || u === b) break;
      done[u] = 1;
      for (const { to, len } of this.adj[u]!) if (dist[u]! + len < dist[to]!) {
        dist[to] = dist[u]! + len;
        prev[to] = u;
      }
    }
    if (dist[b] === Infinity) return null;
    const out = [b];
    while (out[0] !== a) out.unshift(prev[out[0]!]!);
    return out;
  }

  private nearestWaypoint(x: number, y: number): number {
    let best = 0;
    let bd = Infinity;
    this.fleet.waypoints.forEach((_, i) => {
      const p = this.mapPosition(i);
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    return best;
  }

  private node(p: VehiclePlan, k: number, released: boolean): Vda5050Node {
    const e = p.plan[k]!;
    const pos = this.mapPosition(e.wp);
    return {
      nodeId: this.fleet.waypointIds[e.wp]!,
      sequenceId: 2 * k,
      released,
      nodePosition: { x: pos.x, y: pos.y, allowedDeviationXY: this.deviation, mapId: this.controller.mapId },
      actions: e.actions,
    };
  }

  private message(p: VehiclePlan, from: number, releaseTo: number): { nodes: Vda5050Node[]; edges: Vda5050Edge[] } {
    const last = Math.min(p.plan.length - 1, from + this.controller.limits.maxNodes - 1);
    const nodes: Vda5050Node[] = [];
    const edges: Vda5050Edge[] = [];
    for (let k = from; k <= last; k++) {
      nodes.push(this.node(p, k, k <= releaseTo));
      if (k > from) {
        const a = this.fleet.waypointIds[p.plan[k - 1]!.wp]!;
        const b = this.fleet.waypointIds[p.plan[k]!.wp]!;
        edges.push({ edgeId: `${a}-${b}`, sequenceId: 2 * k - 1, released: k <= releaseTo, startNodeId: a, endNodeId: b, actions: [] });
      }
    }
    return { nodes, edges };
  }

  /** Add a trip's nodes to a plan, from its last node; false if no lane leads there. */
  private append(p: VehiclePlan, t: Task): boolean {
    const from = p.plan.at(-1)!.wp;
    const route = this.path(from, t.goal);
    if (!route) return false;
    for (const w of route.slice(1)) p.plan.push({ wp: w, actions: [] });
    if (t.action) {
      p.tasks++;
      p.plan.at(-1)!.actions.push({ actionType: t.action, actionId: `${p.serial}-trip${p.tasks}-${t.action}`, blockingType: 'HARD' });
    }
    return true;
  }

  /** Watch the simulation and send what changed. Returns what the controller made of each message sent this call. */
  update(): SendResult[] {
    const out: SendResult[] = [];
    const goalOf = (this.fleet as unknown as { goalOf(v: Vehicle): number }).goalOf.bind(this.fleet);
    this.plans.forEach((p, i) => {
      const v = this.fleet.vehicles[i]!;
      const goal = goalOf(v);
      const seen = `${v.state}:${goal}`;
      if (seen !== p.seen) {
        p.seen = seen;
        if (DECIDING.has(v.state)) {
          const action = v.state === 'toPickup' ? 'pick' : v.state === 'toDropoff' ? 'drop' : null;
          const last = p.queue.at(-1);
          if (!last || last.goal !== goal || last.action !== action || action !== null) {
            p.queue.push({ goal, action });
            this.counts.trips++;
          }
        }
      }
      const r = this.send(p);
      if (r) out.push(r);
    });
    return out;
  }

  private send(p: VehiclePlan): SendResult | null {
    const info = this.controller.vehicle(p.serial);
    // Held or stopped: nothing is asked for (the alarm or the stop is already in the log); trips wait.
    if (!info || info.hold || this.controller.isStopped) return null;
    const s = info.state;
    const done = p.orderId === null || (this.controller.idle(p.serial) && s?.orderId === p.orderId);
    if (done) {
      if (!p.queue.length || !s) return null;
      // A new order from where the vehicle is.
      const at = s.lastNodeId ? this.fleet.waypointIds.indexOf(s.lastNodeId) : -1;
      const pos = s.agvPosition;
      const start = at >= 0 && pos && Math.hypot(this.mapPosition(at).x - pos.x, this.mapPosition(at).y - pos.y) <= Math.max(this.deviation, 0.5) ? at : pos ? this.nearestWaypoint(pos.x, pos.y) : at;
      if (start < 0) return null;
      const plan: VehiclePlan = { ...p, plan: [{ wp: start, actions: [] }] };
      const tasks = p.tasks;
      // A trip no lane leads to is dropped.
      for (const t of p.queue) this.append(plan, t);
      if (plan.plan.length < 2 && !plan.plan[0]!.actions.length) {
        p.queue = [];
        return null;
      }
      const releaseTo = Math.min(plan.plan.length - 1, this.baseNodes - 1);
      const r = this.controller.newOrder(p.serial, this.message(plan, 0, releaseTo));
      if (r.outcome === 'sent' || r.outcome === 'dry-run' || r.outcome === 'disabled') {
        p.plan = plan.plan;
        p.tasks = plan.tasks;
        p.queue = [];
        p.released = releaseTo;
        p.shown = Math.min(plan.plan.length, this.controller.limits.maxNodes);
        p.orderId = (r.message as { orderId: string }).orderId;
        this.counts.orders++;
      } else {
        p.tasks = tasks;
        this.counts.notSent++;
      }
      return r;
    }
    // An order in hand: add new trips, release more as the vehicle gets on.
    const before = p.plan.length;
    const saved = p.plan.map((e) => ({ wp: e.wp, actions: [...e.actions] }));
    const tasks = p.tasks;
    for (const t of p.queue) this.append(p, t);
    const passed = s && s.orderId === p.orderId && Number.isInteger(s.lastNodeSequenceId) ? (s.lastNodeSequenceId as number) / 2 : 0;
    const releaseTo = Math.min(p.plan.length - 1, p.released + this.baseNodes - 1, passed + this.baseNodes - 1);
    const grew = p.plan.length > before || Math.min(p.plan.length, p.released + this.controller.limits.maxNodes) > p.shown;
    if (releaseTo <= p.released && !grew) return null;
    const r = this.controller.updateOrder(p.serial, this.message(p, p.released, Math.max(releaseTo, p.released)));
    if (r.outcome === 'sent' || r.outcome === 'dry-run' || r.outcome === 'disabled') {
      p.queue = [];
      p.shown = Math.min(p.plan.length, p.released + this.controller.limits.maxNodes);
      p.released = Math.max(releaseTo, p.released);
      this.counts.updates++;
    } else {
      // Not sent: the plan goes back to what the vehicle has; the trips wait for the next call.
      p.plan = saved;
      p.tasks = tasks;
      this.counts.notSent++;
    }
    return r;
  }
}
