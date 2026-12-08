import { type DecisionContext, decisionContext } from '../policy.js';
import { shortestTree } from '../shortest.js';
import type { BusySource, FailableParts, FlowNode, Load, LoadSize } from '../load.js';
import { type Pose, type Vec3, setPose } from '../math.js';
import { BusyTracker } from '../metrics.js';
import type { Simulation } from '../simulation.js';
import { assertInteger, assertNode, assertNonNegative, assertOneOf, assertPoint, assertPositive } from './check.js';

export type VehicleKind = 'amr' | 'agv' | 'forklift';

export interface FleetOptions {
  id: string;
  /** Waypoints by id, in metres. */
  waypoints: Record<string, Vec3>;
  /** Lanes between waypoints, usable both ways unless marked "one-way" (from → to). */
  lanes: [from: string, to: string, oneWay?: 'one-way'][];
  /** Number of vehicles. */
  vehicles: number;
  /** Waypoints where vehicles start and wait when idle. Default: the first waypoints. */
  homes?: string[];
  /** Travel speed in m/s. Default 1.5. */
  speed?: number;
  /** Seconds to pick up or set down a load. Default 4. */
  handlingTime?: number;
  /** How vehicles look. Default "amr". */
  kind?: VehicleKind;
  /** Seconds a vehicle waits for a blocked waypoint before it tries another route. Default 8. */
  patience?: number;
  /**
   * Where a carried load sits: `ahead` metres in front of the vehicle's
   * position and `height` metres above it. Default 1.1 and 0.15 for a
   * forklift (on the forks), 0 and 0.38 otherwise (on the deck).
   */
  carry?: { ahead?: number; height?: number };
  /** Decisions to replace (docs/policies.md). Parts left out, or answered with undefined, keep the built-in rules. */
  policy?: FleetPolicy;
  /**
   * Traffic control. "reserve" (default): each vehicle reserves its next
   * waypoint, waits, and after `patience` seconds detours or steps aside.
   * "pibt": a central planner (priority inheritance with backtracking) picks
   * every stopped vehicle's next hop together each step; a vehicle may push
   * a lower-priority one out of its way, which pushes in turn. Suits dense
   * fleets on grids, where waiting and detouring stall.
   *
   * Either way the fleet watches for a lockup: vehicles on their way to a
   * pickup or drop-off while none has got closer to it (or loaded or
   * unloaded) for `deadlockAfter` seconds, whether they stand still or step
   * aside and back (not while a vehicle is down: waiting for a repair is not
   * a lockup).
   * Each one counts in `<id>.deadlocks` and raises a `sim.warn`ing. With
   * "reserve", the fleet then plans with PIBT for `deadlockAfter` seconds to
   * untangle it (twice as long after each further lockup), then goes back to
   * reserving. A layout that locks up often wants `traffic: "pibt"` (or fewer
   * vehicles, or more lanes).
   */
  traffic?: 'reserve' | 'pibt';
  /** Seconds without progress, while vehicles are on their way to a pickup or drop-off, that count as a lockup (see `traffic`). Default 60, or 6 × `patience` if longer. */
  deadlockAfter?: number;
}

export interface PickupOptions {
  id: string;
  /** Waypoint where vehicles collect loads. */
  at: string;
  /** Loads that can wait here. Default 4. */
  capacity?: number;
  /**
   * Where the first waiting load stands, as an [x, z] offset in metres from
   * the waypoint. Default [0, 0], on the waypoint. A vehicle that loads here
   * turns to face this place, so put it `carry.ahead` in front of where the
   * vehicle stops.
   */
  place?: [dx: number, dz: number];
  /**
   * Direction in degrees, in the floor plane, in which further waiting loads
   * queue away from the place (0 = +x, 90 = +z). Loads are turned to lie along
   * it. Default: along −x with loads unturned.
   */
  queueHeading?: number;
}

export interface DropoffOptions {
  id: string;
  /** Waypoint where vehicles set loads down. */
  at: string;
  /** Where loads go from here. */
  output: FlowNode;
  /**
   * Where loads are set down, as an [x, z] offset in metres from the waypoint.
   * Default [0, 0]. A vehicle that unloads here turns to face it.
   */
  place?: [dx: number, dz: number];
}

export type VehicleState = 'idle' | 'toPickup' | 'loading' | 'toDropoff' | 'unloading' | 'parking';

/** A pickup as a fleet policy sees it. */
export interface FleetPickupView {
  id: string;
  /** Its waypoint name. */
  waypoint: string;
  /** Loads waiting there. */
  waiting: number;
  /** Waiting loads not yet promised to a vehicle. */
  unclaimed: number;
  /** The next unclaimed load, or null. */
  next: Load | null;
}

/** What the fleet's `assign` decision sees: pickups with unclaimed loads and the vehicles free to take them. */
export interface FleetAssignObservation {
  fleet: Fleet;
  pickups: FleetPickupView[];
  /** Idle or parking, empty, working vehicles. */
  vehicles: readonly Vehicle[];
}

/**
 * Decisions a fleet makes that a policy can take over. Each is optional; return
 * undefined from any of them to use the built-in rule for that one decision.
 */
export interface FleetPolicy {
  /**
   * Which free vehicle goes to which pickup. Called repeatedly while loads
   * wait and vehicles are free; return null to leave the rest waiting for now.
   * Built-in: the oldest waiting load, by the nearest free vehicle.
   */
  assign?(obs: FleetAssignObservation, ctx: DecisionContext): { pickup: string; vehicle: number } | null | undefined;
  /** Where a vehicle that has just picked up a load sets it down (a drop-off id). Built-in: the drop-off nearest the load's destination. */
  dropoff?(obs: { fleet: Fleet; vehicle: Vehicle; load: Load; dropoffs: string[] }, ctx: DecisionContext): string | undefined;
  /** Where a vehicle with nothing to do waits (a waypoint name), or null to stay put. Built-in: the nearest free home. */
  park?(obs: { fleet: Fleet; vehicle: Vehicle; homes: string[] }, ctx: DecisionContext): string | null | undefined;
  /** In a standoff, true if `a` has right of way over `b`. Built-in: a loaded vehicle first, then the lower index. */
  outranks?(obs: { fleet: Fleet; a: Vehicle; b: Vehicle }, ctx: DecisionContext): boolean | undefined;
}

export interface Vehicle {
  readonly index: number;
  /** Current position and heading. */
  readonly pos: Vec3;
  yaw: number;
  state: VehicleState;
  load: Load | null;
  down: boolean;
  /** Waypoint index the vehicle is at, or last left. */
  node: number;
}

interface VehicleInternal extends Vehicle {
  pos: Vec3;
  route: number[];
  moving: boolean;
  segTo: number;
  segS: number;
  segLen: number;
  from: Vec3;
  pickup: FleetPickup | null;
  dropoff: FleetDropoff | null;
  handleUntil: number;
  waitingSince: number | null;
  busy: BusyTracker;
  /** Waypoint of the refuge this vehicle is using to let another pass, or −1. */
  yieldAt: number;
  /** Metres into its segment at which a forklift backing out turns to face its way; 0 when not backing out. */
  backOut: number;
  /** Index of the vehicle it is letting pass, or null. */
  yieldTo: number | null;
  /** Lockup watch: the goal of the current task, the closest the vehicle has been to it (metres of path), and whether the current hop gets closer still. */
  goalW: number;
  bestD: number;
  improving: boolean;
}

/**
 * A fleet of mobile robots (AMRs, AGVs or forklifts) that carry loads
 * between pickup and drop-off points over a graph of waypoints and lanes.
 *
 * - Tasks: a load waiting at a pickup is assigned to the nearest idle
 *   vehicle; it is carried to the drop-off whose output is fewest hops from
 *   the load's destination.
 * - Paths: shortest path over the lanes (Dijkstra).
 * - Traffic: a vehicle reserves the next waypoint before it drives to it, so
 *   two vehicles never share a waypoint. A vehicle blocked for `patience`
 *   seconds tries a route around; an idle vehicle in the way moves aside.
 *   Speed is constant (no acceleration), and turns take no time.
 *
 * Counters: `<id>.moves`, `<id>.blockedWaits`, `<id>.deadlocks` (see
 * `FleetOptions.traffic`). Utilisation per vehicle: `<id>/vehicle/<i>`.
 */
export class Fleet implements FlowNode, BusySource, FailableParts {
  readonly id: string;
  readonly kind: VehicleKind;
  speed: number;
  readonly handlingTime: number;
  /** Where a carried load sits relative to its vehicle. */
  readonly carry: { readonly ahead: number; readonly height: number };
  readonly patience: number;
  /** Traffic control in use (`FleetOptions.traffic`). */
  readonly traffic: 'reserve' | 'pibt';
  /** Seconds without progress that count as a lockup (`FleetOptions.deadlockAfter`). */
  readonly deadlockAfter: number;
  /** When a vehicle last moved, loaded or unloaded (or none was waiting on traffic). */
  private lastProgress: number;
  /** With "reserve" traffic: plan with PIBT until this time, to untangle a lockup. */
  private rescueUntil = -Infinity;
  /** Lockups seen so far. */
  private lockups = 0;
  readonly waypointIds: readonly string[];
  readonly waypoints: readonly Vec3[];
  /** Lanes as [from, to, oneWay] waypoint indices. */
  readonly lanes: readonly [number, number, boolean][];
  private downFlag = false;
  /**
   * True while failed; routing avoids it. Setting it directly works like
   * `failures(sim).set(id, ...)` for routing: cached routes are re-planned.
   */
  get down(): boolean {
    return this.downFlag;
  }
  set down(v: boolean) {
    if (v === this.downFlag) return;
    this.downFlag = v;
    this.sim.invalidateRoutes();
  }
  private readonly adj: { to: number; len: number }[][];
  private readonly owner: Int32Array;
  private readonly vehicleList: VehicleInternal[] = [];
  private readonly pickupList: FleetPickup[] = [];
  private readonly dropoffList: FleetDropoff[] = [];
  private readonly homes: number[];
  /** Waypoints of pickups and drop-offs: idle vehicles don't stay on them. */
  private readonly service = new Set<number>();
  private readonly tree = new Map<number, { dist: Float64Array; prev: Int32Array }>();
  /** The policy in use, if any (`FleetOptions.policy`). */
  readonly policy: FleetPolicy | null;
  private readonly indexOf: Map<string, number>;
  private readonly ctx: Record<string, DecisionContext> = {};

  constructor(
    readonly sim: Simulation,
    opts: FleetOptions,
  ) {
    this.id = opts.id;
    if (!(Number.isInteger(opts.vehicles) && opts.vehicles >= 0)) throw new Error(`"${opts.id}": vehicles must be a whole number, 0 or more (got ${opts.vehicles})`);
    assertPositive(opts.id, 'speed', opts.speed);
    assertNonNegative(opts.id, 'handlingTime', opts.handlingTime);
    assertNonNegative(opts.id, 'patience', opts.patience);
    assertPositive(opts.id, 'deadlockAfter', opts.deadlockAfter);
    assertOneOf(opts.id, 'kind', opts.kind, ['amr', 'agv', 'forklift'] as const);
    assertOneOf(opts.id, 'traffic', opts.traffic, ['reserve', 'pibt'] as const);
    if (!opts.waypoints || typeof opts.waypoints !== 'object') throw new Error(`"${opts.id}": waypoints must be an object of named points`);
    if (!Array.isArray(opts.lanes)) throw new Error(`"${opts.id}": lanes must be a list of [from, to] waypoint names`);
    for (const [k, p] of Object.entries(opts.waypoints)) assertPoint(opts.id, `waypoints.${k}`, p);
    this.kind = opts.kind ?? 'amr';
    this.speed = opts.speed ?? 1.5;
    this.handlingTime = opts.handlingTime ?? 4;
    this.patience = opts.patience ?? 8;
    this.traffic = opts.traffic ?? 'reserve';
    this.deadlockAfter = opts.deadlockAfter ?? Math.max(60, 6 * this.patience);
    this.lastProgress = sim.time;
    this.policy = opts.policy ?? null;
    const fork = this.kind === 'forklift';
    this.carry = { ahead: opts.carry?.ahead ?? (fork ? 1.1 : 0), height: opts.carry?.height ?? (fork ? 0.15 : 0.38) };
    this.waypointIds = Object.keys(opts.waypoints);
    this.waypoints = this.waypointIds.map((k) => ({ ...(opts.waypoints[k] as Vec3) }));
    const index = new Map(this.waypointIds.map((k, i) => [k, i]));
    this.indexOf = index;
    const idx = (k: string, what: string) => {
      const i = index.get(k);
      if (i === undefined) throw new Error(`${this.id}: ${what} names unknown waypoint "${k}"`);
      return i;
    };
    this.adj = this.waypoints.map(() => []);
    this.lanes = opts.lanes.map(([a, b, one]) => {
      const ia = idx(a, 'a lane');
      const ib = idx(b, 'a lane');
      if (ia === ib) throw new Error(`${this.id}: a lane goes from waypoint "${a}" to itself`);
      if (one !== undefined && one !== 'one-way') throw new Error(`${this.id}: lane ${a} → ${b}: the third entry must be "one-way" or left out (got ${JSON.stringify(one)})`);
      const len = Math.hypot(this.waypoints[ib]!.x - this.waypoints[ia]!.x, this.waypoints[ib]!.y - this.waypoints[ia]!.y, this.waypoints[ib]!.z - this.waypoints[ia]!.z);
      this.adj[ia]!.push({ to: ib, len });
      if (one !== 'one-way') this.adj[ib]!.push({ to: ia, len });
      return [ia, ib, one === 'one-way'] as [number, number, boolean];
    });
    this.owner = new Int32Array(this.waypoints.length).fill(-1);
    this.homes = (opts.homes ?? this.waypointIds.slice(0, opts.vehicles)).map((h) => idx(h, 'homes'));
    if (opts.vehicles > this.waypoints.length) throw new Error(`${this.id}: ${opts.vehicles} vehicles need at least as many waypoints`);
    // Each vehicle starts on its own waypoint: the homes first (a repeated home only once), then the rest in order.
    const start = [...new Set(this.homes), ...this.waypoints.map((_, i) => i).filter((i) => !this.homes.includes(i))];
    for (let v = 0; v < opts.vehicles; v++) {
      const node = start[v] as number;
      this.owner[node] = v;
      const p = this.waypoints[node] as Vec3;
      this.vehicleList.push({
        index: v,
        pos: { ...p },
        yaw: 0,
        state: 'idle',
        load: null,
        down: false,
        node,
        route: [],
        moving: false,
        segTo: node,
        segS: 0,
        segLen: 0,
        from: { ...p },
        pickup: null,
        dropoff: null,
        handleUntil: 0,
        waitingSince: null,
        busy: new BusyTracker(sim.time),
        yieldAt: -1,
        yieldTo: null,
        backOut: 0,
        goalW: -1,
        bestD: Infinity,
        improving: false,
      });
    }
    sim.add(this);
  }

  /** The vehicles, for display. */
  get vehicles(): readonly Vehicle[] {
    return this.vehicleList;
  }

  waypointIndex(id: string): number {
    const i = this.waypointIds.indexOf(id);
    if (i < 0) throw new Error(`${this.id}: unknown waypoint "${id}"`);
    return i;
  }

  /** Add a pickup point; returns the node that conveyors lead into. */
  /**
   * Move an idle vehicle to a waypoint at once (for example, to start a run from
   * observed positions). The waypoint must be free.
   */
  placeVehicle(index: number, waypoint: string): void {
    const v = this.vehicleList[index];
    if (!v) throw new Error(`${this.id}: no vehicle ${index}`);
    if (v.state !== 'idle' || v.moving || v.load || v.route.length) throw new Error(`${this.id}: vehicle ${index} is busy; place vehicles before the run starts`);
    const w = this.waypointIndex(waypoint);
    if (w < 0) throw new Error(`${this.id}: unknown waypoint "${waypoint}"`);
    const owner = this.owner[w] as number;
    if (owner >= 0 && owner !== index) throw new Error(`${this.id}: waypoint "${waypoint}" is taken by vehicle ${owner}`);
    this.owner[v.node] = -1;
    this.owner[w] = index;
    const p = this.waypoints[w] as Vec3;
    v.node = v.segTo = w;
    v.pos.x = v.from.x = p.x;
    v.pos.y = v.from.y = p.y;
    v.pos.z = v.from.z = p.z;
  }

  addPickup(opts: PickupOptions): FlowNode {
    assertInteger(opts.id, 'capacity', opts.capacity);
    checkPlace(opts.id, opts.place);
    if (opts.queueHeading !== undefined && !Number.isFinite(opts.queueHeading)) throw new Error(`"${opts.id}": queueHeading must be a finite number of degrees (got ${opts.queueHeading})`);
    const p = new FleetPickup(this, opts.id, this.waypointIndex(opts.at), opts.capacity ?? 4, opts.place ?? [0, 0], opts.queueHeading);
    this.pickupList.push(p);
    this.service.add(p.waypoint);
    this.sim.add(p);
    return p;
  }

  /** Add a drop-off point. Returns its node (it only passes loads on to `output`). */
  addDropoff(opts: DropoffOptions): FlowNode {
    assertNode(opts.id, 'output', opts.output);
    checkPlace(opts.id, opts.place);
    const d = new FleetDropoff(this, opts.id, this.waypointIndex(opts.at), opts.output, opts.place ?? [0, 0]);
    this.dropoffList.push(d);
    this.service.add(d.waypoint);
    this.sim.add(d);
    return d;
  }

  get pickups(): readonly FlowNode[] {
    return this.pickupList;
  }

  get dropoffs(): readonly FlowNode[] {
    return this.dropoffList;
  }

  canAccept(_load: LoadSize): boolean {
    return false;
  }

  accept(_load: Load): void {
    throw new Error(`${this.id}: loads join a fleet at a pickup`);
  }

  poseOf(load: Load, out: Pose): Pose {
    const v = this.vehicleList.find((x) => x.load === load);
    if (!v) return setPose(out, 0, 0, 0);
    const { ahead, height } = this.carry;
    return setPose(out, v.pos.x + Math.cos(v.yaw) * ahead, v.pos.y + height, v.pos.z + Math.sin(v.yaw) * ahead, v.yaw);
  }

  *busyTimes(now: number): Iterable<[string, number]> {
    for (const v of this.vehicleList) yield [`${this.id}/vehicle/${v.index}`, v.busy.busyTime(now)];
  }

  checkPart(part: string, index: number): string | null {
    if (part !== 'vehicle') return `"${this.id}" parts are vehicle/<index>`;
    return index >= 0 && index < this.vehicleList.length ? null : `"${this.id}" has vehicles 0–${this.vehicleList.length - 1}`;
  }

  /**
   * A failed vehicle stops where it is, keeping its waypoints and any load.
   * A pickup it was on its way to (or loading at) goes back to the pool, so
   * another vehicle takes it.
   */
  setPartDown(_part: string, index: number, down: boolean): void {
    const v = this.vehicleList[index];
    if (!v) return;
    v.down = down;
    if (down && v.pickup && !v.load && (v.state === 'toPickup' || v.state === 'loading')) {
      v.pickup.claimed--;
      v.pickup = null;
      v.route = [];
      v.state = 'idle';
      v.waitingSince = null;
      v.busy.set(this.sim.time, false);
    }
  }

  // ------------------------------------------------------------ paths

  /** Shortest-path tree from waypoint `a` (cached). */
  private treeFrom(a: number): { dist: Float64Array; prev: Int32Array } {
    let t = this.tree.get(a);
    if (t) return t;
    t = this.dijkstra(a, -1);
    this.tree.set(a, t);
    return t;
  }

  private dijkstra(a: number, avoid: number): { dist: Float64Array; prev: Int32Array } {
    return shortestTree(this.waypoints.length, this.adj, a, avoid);
  }

  /** Waypoints after `a` on the shortest path to `b` (empty if a = b, null if unreachable). */
  private path(a: number, b: number, avoid = -1): number[] | null {
    const t = avoid < 0 ? this.treeFrom(a) : this.dijkstra(a, avoid);
    if (a !== b && t.prev[b] === -1) return null;
    const out: number[] = [];
    for (let u = b; u !== a; u = t.prev[u]!) out.push(u);
    return out.reverse();
  }

  /** Distance a vehicle would drive to reach a waypoint (by name), from where its route continues. */
  distanceTo(vehicle: number, waypoint: string): number {
    const v = this.vehicleList[vehicle];
    const w = this.indexOf.get(waypoint);
    if (!v || w === undefined) return Infinity;
    return this.distance(v.moving ? v.segTo : v.node, w);
  }

  /** Length of the shortest path between two waypoints. */
  distance(a: number, b: number): number {
    return this.treeFrom(a).dist[b]!;
  }

  // ------------------------------------------------------------ tasks

  private go(v: VehicleInternal, target: number, state: VehicleState): boolean {
    const from = v.moving ? v.segTo : v.node;
    const route = this.path(from, target);
    if (!route) return false;
    v.route = route;
    v.state = state;
    v.waitingSince = null;
    return true;
  }

  /** Give waiting loads to idle vehicles, oldest load first, each to the nearest idle vehicle. */
  private assign(): void {
    if (this.policy?.assign) {
      if (this.assignByPolicy()) return;
    }
    // Pickups no free vehicle can reach this round: skip them, so they don't hold up the rest.
    let skip: Set<FleetPickup> | null = null;
    for (;;) {
      let pick: FleetPickup | null = null;
      for (const p of this.pickupList) {
        const next = p.waiting[p.claimed];
        if (next && !skip?.has(p) && (!pick || next.createdAt < pick.waiting[pick.claimed]!.createdAt)) pick = p;
      }
      if (!pick) return;
      let best: VehicleInternal | null = null;
      let bestD = Infinity;
      let free = false;
      for (const v of this.vehicleList) {
        if (v.down || v.load || (v.state !== 'idle' && v.state !== 'parking')) continue;
        free = true;
        const d = this.distance(v.moving ? v.segTo : v.node, pick.waypoint);
        if (d < bestD) {
          best = v;
          bestD = d;
        }
      }
      if (!free) return;
      if (!best || !this.go(best, pick.waypoint, 'toPickup')) {
        const load = pick.waiting[pick.claimed]!;
        if (!this.unreachable.has(load)) {
          this.unreachable.add(load);
          this.sim.metrics.inc(`${this.id}.unreachable`);
        }
        (skip ??= new Set()).add(pick);
        continue;
      }
      best.pickup = pick;
      best.busy.set(this.sim.time, true);
      pick.claimed++;
    }
  }

  private context(point: string): DecisionContext {
    let c = this.ctx[point];
    if (!c) c = this.ctx[point] = decisionContext(this.sim, this.id, point);
    return c;
  }

  /** Assignments by the policy. True if it decided (even to assign nothing); false to fall back to the built-in rule. */
  private assignByPolicy(): boolean {
    const policy = this.policy!;
    for (;;) {
      const pickups: FleetPickupView[] = [];
      for (const p of this.pickupList) {
        const unclaimed = p.waiting.length - p.claimed;
        if (unclaimed > 0) pickups.push({ id: p.id, waypoint: this.waypointIds[p.waypoint]!, waiting: p.waiting.length, unclaimed, next: p.waiting[p.claimed] ?? null });
      }
      if (!pickups.length) return true;
      const free = this.vehicleList.filter((v) => !v.down && !v.load && (v.state === 'idle' || v.state === 'parking'));
      if (!free.length) return true;
      const choice = policy.assign!({ fleet: this, pickups, vehicles: free }, this.context('assign'));
      if (choice === undefined) return false;
      if (choice === null) return true;
      const pick = this.pickupList.find((p) => p.id === choice.pickup);
      const v = free.find((x) => x.index === choice.vehicle);
      if (!pick || !v || pick.waiting.length - pick.claimed <= 0) throw new Error(`${this.id}: policy assigned vehicle ${choice.vehicle} to "${choice.pickup}", which isn't a free vehicle and a pickup with an unclaimed load`);
      if (!this.go(v, pick.waypoint, 'toPickup')) return true;
      v.pickup = pick;
      v.busy.set(this.sim.time, true);
      pick.claimed++;
    }
  }

  private park(v: VehicleInternal): void {
    if (this.policy?.park) {
      const here = v.moving ? v.segTo : v.node;
      const taken = new Set(this.vehicleList.filter((o) => o !== v && o.state === 'parking').map((o) => o.route.at(-1)));
      const homes = this.homes.filter((h) => !this.service.has(h) && !taken.has(h) && (this.owner[h] === -1 || this.owner[h] === v.index)).map((h) => this.waypointIds[h]!);
      const to = this.policy.park({ fleet: this, vehicle: v, homes }, this.context('park'));
      if (to !== undefined) {
        v.busy.set(this.sim.time, false);
        const w = to === null ? -1 : this.waypointIds.indexOf(to);
        if (to !== null && w < 0) throw new Error(`${this.id}: policy parked at unknown waypoint "${to}"`);
        if (w < 0 || w === here) {
          v.state = 'idle';
          v.route = [];
          return;
        }
        if (!this.go(v, w, 'parking')) {
          v.state = 'idle';
          v.route = [];
        }
        return;
      }
    }
    v.busy.set(this.sim.time, false);
    const here = v.moving ? v.segTo : v.node;
    const taken = new Set(this.vehicleList.filter((o) => o !== v && o.state === 'parking').map((o) => o.route.at(-1)));
    let best = -1;
    let bestD = Infinity;
    for (const h of this.homes) {
      if (this.service.has(h) || taken.has(h) || (this.owner[h] !== -1 && this.owner[h] !== v.index)) continue;
      const d = this.distance(here, h);
      if (d < bestD) {
        best = h;
        bestD = d;
      }
    }
    // No home free: wait on the nearest free waypoint that isn't a pickup or drop-off.
    if (best < 0 && this.service.has(here)) {
      for (let w = 0; w < this.waypoints.length; w++) {
        if (this.service.has(w) || taken.has(w) || (this.owner[w] !== -1 && this.owner[w] !== v.index)) continue;
        const d = this.distance(here, w);
        if (d < bestD) {
          best = w;
          bestD = d;
        }
      }
    }
    if (best < 0 || best === here || bestD === Infinity) {
      v.state = 'idle';
      v.route = [];
      return;
    }
    this.go(v, best, 'parking');
  }

  /**
   * `v` is on its way to a pickup whose waypoint an idle, empty vehicle is
   * standing on: hand the job to that vehicle, which is already there, and
   * send `v` to park. True if handed over.
   */
  private handOver(v: VehicleInternal, holder: number): boolean {
    const b = this.vehicleList[holder];
    const p = v.pickup;
    if (!b || !p || v.state !== 'toPickup' || b.down || b.moving || b.load || b.route.length || b.state !== 'idle' || b.node !== p.waypoint) return false;
    b.pickup = p;
    b.state = 'toPickup';
    b.busy.set(this.sim.time, true);
    v.pickup = null;
    v.route = [];
    v.waitingSince = null;
    this.park(v);
    this.sim.metrics.inc(`${this.id}.handovers`);
    return true;
  }

  /** Ask an idle vehicle at waypoint `w` to move to a free neighbour that `except` doesn't need next. */
  private nudge(w: number, except: number): void {
    const v = this.vehicleList[this.owner[w]!];
    if (!v || v.down || v.moving || v.state !== 'idle') return;
    const free = this.adj[w]!.filter((e) => this.owner[e.to] === -1 && e.to !== except);
    // Prefer a waypoint that isn't a pickup or drop-off.
    const e = free.find((x) => !this.service.has(x.to)) ?? free[0];
    if (!e) return;
    v.route = [e.to];
    v.state = 'parking';
  }

  /**
   * A way out of `other`'s path for `v`: the shortest route over free
   * waypoints to the nearest waypoint that `other` doesn't need. Null if none.
   */
  private refuge(v: VehicleInternal, other: VehicleInternal): number[] | null {
    const avoid = new Set([other.node, ...(other.moving ? [other.segTo] : []), ...other.route]);
    const prev = new Map<number, number>([[v.node, -1]]);
    const queue = [v.node];
    for (let i = 0; i < queue.length; i++) {
      const u = queue[i] as number;
      if (u !== v.node && !avoid.has(u)) {
        const out: number[] = [];
        for (let x = u; x !== v.node; x = prev.get(x)!) out.push(x);
        return out.reverse();
      }
      for (const e of this.adj[u]!) {
        if (prev.has(e.to) || e.to === other.node || (this.owner[e.to] !== -1 && this.owner[e.to] !== v.index)) continue;
        prev.set(e.to, u);
        queue.push(e.to);
      }
    }
    return null;
  }

  /**
   * Break a standoff with the vehicle in the way (when it is waiting too):
   * the one without priority (priority: carrying a load, then the lower
   * index) steps into a refuge off the other's path and waits there until
   * the other has gone by. If it has no refuge, the one with priority does.
   */
  private evade(v: VehicleInternal, holder: number, goal: number): void {
    const b = this.vehicleList[holder];
    if (!b || b.moving || b.waitingSince === null || v.yieldTo !== null) return;
    const bFirst = this.outranks(b, v);
    const mine = this.refuge(v, b);
    if (!mine || (!bFirst && this.refuge(b, v))) return;
    const back = this.path(mine.at(-1) as number, goal);
    if (!back) return;
    v.route = [...mine, ...back];
    v.yieldAt = mine.at(-1) as number;
    v.yieldTo = b.index;
    this.sim.metrics.inc(`${this.id}.evasions`);
  }

  /** Priority in standoffs: carrying a load first, then the lower index. */
  private outranks(a: VehicleInternal, b: VehicleInternal): boolean {
    if (this.policy?.outranks) {
      const r = this.policy.outranks({ fleet: this, a, b }, this.context('outranks'));
      if (r !== undefined) return r;
    }
    if ((a.load === null) !== (b.load === null)) return a.load !== null;
    return a.index < b.index;
  }

  /** Shortest path from `a` to `b` that passes through none of `avoid` (except b). */
  private pathAvoiding(a: number, b: number, avoid: Set<number>): number[] | null {
    const n = this.waypoints.length;
    const dist = new Float64Array(n).fill(Infinity);
    const prev = new Int32Array(n).fill(-1);
    const done = new Uint8Array(n);
    dist[a] = 0;
    for (;;) {
      let u = -1;
      for (let i = 0; i < n; i++) if (!done[i] && dist[i]! < Infinity && (u < 0 || dist[i]! < dist[u]!)) u = i;
      if (u < 0 || u === b) break;
      done[u] = 1;
      for (const e of this.adj[u]!) {
        if (e.to !== b && avoid.has(e.to)) continue;
        const d = dist[u]! + e.len;
        if (d < dist[e.to]!) {
          dist[e.to] = d;
          prev[e.to] = u;
        }
      }
    }
    if (a !== b && prev[b] === -1) return null;
    const out: number[] = [];
    for (let u = b; u !== a; u = prev[u]!) out.push(u);
    return out.reverse();
  }

  /** True while `v` waits in its refuge for the vehicle it gave way to. */
  private yielding(v: VehicleInternal): boolean {
    if (v.yieldTo === null) return false;
    if (v.node !== v.yieldAt || v.moving) return v.node !== v.yieldAt;
    const o = this.vehicleList[v.yieldTo]!;
    const mine = new Set(v.route);
    const inWay = mine.has(o.node) || (o.moving && mine.has(o.segTo)) || o.route.some((w) => mine.has(w));
    const waited = v.waitingSince !== null && this.sim.time - v.waitingSince > 4 * this.patience;
    if (inWay && !waited && !o.down) {
      if (v.waitingSince === null) v.waitingSince = this.sim.time;
      return true;
    }
    v.yieldTo = null;
    v.yieldAt = -1;
    v.waitingSince = null;
    return false;
  }

  // ------------------------------------------------------------ motion

  step(): void {
    const sim = this.sim;
    if (this.down) return;
    this.assign();
    const hold = this.traffic === 'pibt' || sim.time < this.rescueUntil ? this.planPibt() : null;
    const adv = this.speed * sim.dt;
    for (const v of this.vehicleList) {
      if (v.down) continue;
      if (v.moving) {
        v.segS += adv;
        const to = this.waypoints[v.segTo] as Vec3;
        if (v.segS >= v.segLen) {
          v.pos.x = to.x;
          v.pos.y = to.y;
          v.pos.z = to.z;
          if (this.owner[v.node] === v.index) this.owner[v.node] = -1;
          v.node = v.segTo;
          v.moving = false;
          // The planner picks the next hop at the start of the next step.
          if (hold && v.route.length) continue;
        } else {
          const f = v.segS / v.segLen;
          if (v.backOut > 0 && v.segS >= v.backOut) {
            v.backOut = 0;
            v.yaw = Math.atan2(to.z - v.from.z, to.x - v.from.x);
          }
          v.pos.x = v.from.x + (to.x - v.from.x) * f;
          v.pos.y = v.from.y + (to.y - v.from.y) * f;
          v.pos.z = v.from.z + (to.z - v.from.z) * f;
          continue;
        }
      }
      if (v.route.length) {
        if (v.yieldTo !== null && v.node === v.yieldAt && this.yielding(v)) continue;
        if (hold?.has(v)) {
          if (v.waitingSince === null) {
            v.waitingSince = sim.time;
            sim.metrics.inc(`${this.id}.blockedWaits`);
          } else if (sim.time - v.waitingSince > this.patience) {
            // Face to face where pushing can't help (a corridor): one steps into a refuge, as with "reserve" (evade checks the rest).
            const u = this.owner[v.route[0]!]!;
            if (this.vehicleList[u]?.route[0] === v.node) this.evade(v, u, v.route.at(-1) as number);
          }
          continue;
        }
        const next = v.route[0] as number;
        const holder = this.owner[next]!;
        if (holder === -1 || holder === v.index) {
          this.owner[next] = v.index;
          v.route.shift();
          const a = this.waypoints[v.node] as Vec3;
          const b = this.waypoints[next] as Vec3;
          v.from = { ...a };
          v.segTo = next;
          v.segS = 0;
          v.segLen = Math.max(1e-6, Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z));
          // A forklift that has just set a load down and leaves the way it came backs out, still
          // facing the load, and turns once clear (2 m, or half the way), rather than swinging its
          // counterweight through the load.
          const back = this.kind === 'forklift' && !v.load && this.service.has(v.node) && Math.cos(Math.atan2(b.z - a.z, b.x - a.x) - v.yaw) < -0.5;
          v.yaw = back ? Math.atan2(a.z - b.z, a.x - b.x) : Math.atan2(b.z - a.z, b.x - a.x);
          v.backOut = back ? Math.min(2, v.segLen / 2) : 0;
          v.moving = true;
          v.waitingSince = null;
          sim.metrics.inc(`${this.id}.moves`);
          this.trackGoal(v, next);
        } else {
          if (v.waitingSince === null) {
            v.waitingSince = sim.time;
            sim.metrics.inc(`${this.id}.blockedWaits`);
          }
          if (next === v.route.at(-1) && this.handOver(v, holder)) continue;
          // The planner decides again next step; the holder is on its way out.
          if (hold) continue;
          this.nudge(next, v.node);
          const waited = sim.time - v.waitingSince;
          if (waited > this.patience) {
            const b = this.vehicleList[holder] as VehicleInternal;
            // In a standoff the vehicle without priority acts first; the other waits a while longer.
            const standoff = !b.moving && b.waitingSince !== null;
            if (!standoff || !this.outranks(v, b) || waited > 3 * this.patience) {
              const goal = v.route.at(-1) as number;
              const parked = new Set(this.vehicleList.filter((o) => o !== v && !o.moving).map((o) => o.node));
              const around = goal === next ? null : this.pathAvoiding(v.node, goal, parked);
              if (around) v.route = around;
              else this.evade(v, holder, goal);
              v.waitingSince = sim.time;
            }
          }
        }
        continue;
      }
      if (v.state === 'idle' && !v.load && this.service.has(v.node) && this.sim.time - this.lastClear >= 1) {
        this.lastClear = this.sim.time;
        this.park(v);
        continue;
      }
      this.arrive(v);
    }
    this.watchTraffic();
  }

  /** Lockup watch: note whether the hop `v` starts toward `next` takes it closer to its task's goal than it has been. */
  private trackGoal(v: VehicleInternal, next: number): void {
    if (v.state !== 'toPickup' && v.state !== 'toDropoff') {
      v.goalW = -1;
      v.improving = false;
      return;
    }
    const goal = v.route.length ? (v.route.at(-1) as number) : next;
    if (goal !== v.goalW) {
      v.goalW = goal;
      v.bestD = this.distance(v.node, goal);
    }
    const d = this.distance(next, goal);
    v.improving = d < v.bestD - 1e-9;
    if (v.improving) v.bestD = d;
  }

  /**
   * Lockup watch: if vehicles wait on traffic and none has moved, loaded or
   * unloaded for `deadlockAfter` seconds, count it, warn, and (with
   * "reserve" traffic) plan with PIBT for a while to untangle it.
   */
  private watchTraffic(): void {
    const sim = this.sim;
    let waiting = 0;
    for (const v of this.vehicleList) {
      // Waiting for a failed vehicle to be repaired is not a lockup.
      if (v.down) {
        this.lastProgress = sim.time;
        return;
      }
      // Progress (a hop that gets a vehicle closer to its pickup or drop-off than it has been), or waiting
      // on something other than traffic (handling a load, a full output). Stepping aside and back is not progress.
      if ((v.moving && v.improving) || v.state === 'loading' || v.state === 'unloading' || ((v.state === 'toDropoff' || v.state === 'toPickup') && !v.route.length)) {
        this.lastProgress = sim.time;
        return;
      }
      if ((v.state === 'toPickup' || v.state === 'toDropoff') && (v.route.length || v.moving)) waiting++;
    }
    if (!waiting) {
      this.lastProgress = sim.time;
      return;
    }
    if (sim.time - this.lastProgress < this.deadlockAfter) return;
    this.lastProgress = sim.time;
    this.lockups++;
    sim.metrics.inc(`${this.id}.deadlocks`);
    sim.warn(
      `"${this.id}": vehicles locked up (on their way to a pickup or drop-off, none got closer for ${this.deadlockAfter} s)` +
        (this.traffic === 'reserve' ? '; untangling with PIBT for a while. If it happens often, try traffic: "pibt", fewer vehicles or more lanes' : ''),
    );
    // Each lockup untangles for twice as long as the one before: a layout that keeps locking up ends up mostly on PIBT.
    if (this.traffic === 'reserve') this.rescueUntil = sim.time + this.deadlockAfter * 2 ** Math.min(20, this.lockups - 1);
  }

  /**
   * One planning round of PIBT (Okumura et al., 2022) for the vehicles that
   * are stopped. Vehicles with a route are planned in priority order (longest
   * on their way, then carrying a load, then lower index); each takes the free
   * neighbour (or stays) that is nearest its goal. Taking a waypoint where a
   * lower-priority stopped vehicle stands pushes that vehicle, which must move
   * anywhere but back onto the pusher; if it can't, the pusher tries its next
   * choice. Vehicles that are handling a load, down, or driving keep their
   * waypoints. Returns the vehicles that should stay this step; the rest
   * get a route that starts with their chosen hop.
   */
  private ages: number[] = [];

  private planPibt(): Set<VehicleInternal> {
    if (this.ages.length !== this.vehicleList.length) this.ages = this.vehicleList.map(() => 0);
    const hold = new Set<VehicleInternal>();
    const stopped = this.vehicleList.filter((v) => !v.down && !v.moving);
    if (!stopped.some((v) => v.route.length)) return hold;
    const claimed = new Set<number>();
    const at = new Map<number, VehicleInternal>();
    const pushable = new Set<VehicleInternal>();
    for (const v of this.vehicleList) {
      if (v.down) claimed.add(v.node);
      else if (v.moving) claimed.add(v.segTo);
    }
    for (const v of stopped) {
      at.set(v.node, v);
      const inRefuge = v.yieldTo !== null && v.node === v.yieldAt;
      if (!inRefuge && (v.route.length || (v.state === 'idle' && !v.load) || (v.state === 'parking' && !v.route.length))) pushable.add(v);
      else claimed.add(v.node);
    }
    const decided = new Map<VehicleInternal, number>();
    // A vehicle giving way heads for its refuge first.
    const goalOf = (v: VehicleInternal) => (!v.route.length ? -1 : v.yieldTo !== null && v.yieldAt >= 0 && v.node !== v.yieldAt ? v.yieldAt : (v.route.at(-1) as number));
    /** True if following the chain of planned moves from `u` (into the next vehicle's waypoint, and so on) reaches `v`. */
    const closesCycle = (u: VehicleInternal, v: VehicleInternal): boolean => {
      let x: VehicleInternal | undefined = u;
      for (let k = 0; x && k <= this.vehicleList.length; k++) {
        const c = decided.get(x);
        if (c === undefined || c === x.node) return false;
        const y = at.get(c);
        if (y === v) return true;
        x = y;
      }
      return false;
    };
    const pibt = (v: VehicleInternal, forbidden: number): boolean => {
      const goal = goalOf(v);
      const options = forbidden < 0 ? [v.node, ...this.adj[v.node]!.map((e) => e.to)] : this.adj[v.node]!.map((e) => e.to);
      const key = (c: number) => (goal >= 0 ? this.distance(c, goal) : (this.service.has(c) ? 1 : 0));
      options.sort((p, q) => key(p) - key(q) || (p === v.node ? -1 : q === v.node ? 1 : p - q));
      for (const c of options) {
        if (c === forbidden || claimed.has(c) || !Number.isFinite(key(c))) continue;
        claimed.add(c);
        decided.set(v, c);
        const u = c === v.node ? undefined : at.get(c);
        if (!u) return true;
        if (decided.has(u)) {
          // Vehicles only enter a waypoint once it is free, so a rotation would never start.
          if (!closesCycle(u, v)) return true;
          claimed.delete(c);
          decided.delete(v);
          continue;
        }
        if (!pushable.has(u)) {
          claimed.delete(c);
          decided.delete(v);
          continue;
        }
        if (pibt(u, v.node)) return true;
        // u stays: c stays claimed by u; try the next option.
        decided.delete(v);
      }
      decided.set(v, v.node);
      claimed.add(v.node);
      return false;
    };
    // Priority (as in PIBT): rounds since the vehicle last had no route, so the order stays stable while two vehicles work around each other.
    for (const v of this.vehicleList) this.ages[v.index] = v.route.length || v.moving ? this.ages[v.index]! + 1 : 0;
    const order = stopped
      .filter((v) => v.route.length && pushable.has(v))
      .sort((a, b) => this.ages[b.index]! - this.ages[a.index]! || Number(b.load !== null) - Number(a.load !== null) || a.index - b.index);
    for (const v of order) if (!decided.has(v)) pibt(v, -1);
    for (const [v, c] of decided) {
      if (c === v.node) {
        if (v.route.length) hold.add(v);
        continue;
      }
      const goal = goalOf(v);
      if (goal < 0) {
        v.route = [c];
        v.state = 'parking';
        continue;
      }
      if (c === v.route[0]) continue;
      const end = v.route.at(-1) as number;
      const rest = c === goal ? [] : this.path(c, goal);
      const after = goal === end ? [] : this.path(goal, end);
      if (rest && after) v.route = [c, ...rest, ...after];
      else hold.add(v);
    }
    return hold;
  }

  /** Waiting loads already counted in `<id>.unreachable`. */
  private readonly unreachable = new WeakSet<Load>();

  /** When an idle vehicle was last sent off a pickup or drop-off waypoint. */
  private lastClear = -Infinity;

  /** Turn a stopped vehicle towards a place offset from its waypoint. */
  private face(v: VehicleInternal, place: readonly [number, number]): void {
    const w = this.waypoints[v.node] as Vec3;
    const dx = w.x + place[0] - v.pos.x;
    const dz = w.z + place[1] - v.pos.z;
    if (Math.hypot(dx, dz) > 1e-6) v.yaw = Math.atan2(dz, dx);
  }

  /** At the end of a route: pick up, set down, or rest. */
  private arrive(v: VehicleInternal): void {
    const sim = this.sim;
    switch (v.state) {
      case 'toPickup':
        v.state = 'loading';
        v.handleUntil = sim.time + this.handlingTime;
        this.face(v, (v.pickup as FleetPickup).place);
        return;
      case 'loading': {
        if (sim.time + 1e-9 < v.handleUntil) return;
        const p = v.pickup as FleetPickup;
        const load = p.waiting.shift();
        p.claimed--;
        v.pickup = null;
        if (!load) return this.park(v);
        v.load = load;
        load.holder = this;
        load.log(sim.time, this.id, 'picked-up');
        let node: FlowNode | undefined;
        const chosen = this.policy?.dropoff?.({ fleet: this, vehicle: v, load, dropoffs: this.dropoffList.map((d) => d.id) }, this.context('dropoff'));
        if (chosen !== undefined) {
          node = this.dropoffList.find((d) => d.id === chosen);
          if (!node) throw new Error(`${this.id}: policy chose unknown drop-off "${chosen}"`);
        } else node = sim.closestTo(this.dropoffList, load.dest) ?? this.dropoffList[0];
        if (!node) throw new Error(`${this.id}: no drop-off`);
        v.dropoff = node as FleetDropoff;
        if (!this.go(v, v.dropoff.waypoint, 'toDropoff')) throw new Error(`${this.id}: no lane leads to drop-off "${node.id}"`);
        return;
      }
      case 'toDropoff': {
        const load = v.load as Load;
        if (!(v.dropoff as FleetDropoff).output.canAccept(load)) return;
        v.state = 'unloading';
        v.handleUntil = sim.time + this.handlingTime;
        this.face(v, (v.dropoff as FleetDropoff).place);
        return;
      }
      case 'unloading': {
        const load = v.load as Load;
        const out = (v.dropoff as FleetDropoff).output;
        if (sim.time + 1e-9 < v.handleUntil || !out.canAccept(load)) return;
        load.log(sim.time, this.id, 'set-down');
        // Hand over while the vehicle still holds it, so the next holder can see where it was.
        out.accept(load);
        v.load = null;
        v.dropoff = null;
        this.park(v);
        return;
      }
      case 'parking':
        v.state = 'idle';
        return;
      default:
        return;
    }
  }
}

function checkPlace(id: string, place: unknown): void {
  if (place !== undefined && !(Array.isArray(place) && place.length === 2 && place.every((v) => typeof v === 'number' && Number.isFinite(v)))) throw new Error(`"${id}": place must be [dx, dz] with finite numbers (got ${JSON.stringify(place)})`);
}

/** Where vehicles collect loads. */
export class FleetPickup implements FlowNode {
  readonly waiting: Load[] = [];
  /** Waiting loads already promised to a vehicle. */
  claimed = 0;

  constructor(
    readonly fleet: Fleet,
    readonly id: string,
    readonly waypoint: number,
    readonly capacity: number,
    /** Where the first waiting load stands, as an [x, z] offset from the waypoint. */
    readonly place: readonly [number, number] = [0, 0],
    /** Direction further loads queue in, in degrees; undefined for −x with loads unturned. */
    readonly queueHeading?: number,
  ) {}

  outlets(): readonly FlowNode[] {
    return this.fleet.dropoffs;
  }

  canAccept(_load: LoadSize): boolean {
    return this.waiting.length < this.capacity;
  }

  accept(load: Load): void {
    load.holder = this;
    load.log(this.fleet.sim.time, this.id, 'enter');
    this.waiting.push(load);
  }

  poseOf(load: Load, out: Pose): Pose {
    const p = this.fleet.waypoints[this.waypoint] as Vec3;
    // Waiting loads queue behind each other from the place, by their own lengths: on the floor
    // for forklifts, on a stand at deck height for other vehicles.
    const i = Math.max(0, this.waiting.indexOf(load));
    let d = 0;
    for (let j = 1; j <= i; j++) d += (this.waiting[j - 1] as Load).length / 2 + (this.waiting[j] as Load).length / 2 + 0.1;
    const q = this.queueHeading;
    const h = q === undefined ? 0 : (q * Math.PI) / 180;
    const dx = q === undefined ? -d : Math.cos(h) * d;
    const dz = q === undefined ? 0 : Math.sin(h) * d;
    return setPose(out, p.x + this.place[0] + dx, p.y + (this.fleet.kind === 'forklift' ? 0 : 0.38), p.z + this.place[1] + dz, h);
  }
}

/** Where vehicles set loads down; it passes them straight to its output. */
export class FleetDropoff implements FlowNode {
  constructor(
    readonly fleet: Fleet,
    readonly id: string,
    readonly waypoint: number,
    readonly output: FlowNode,
    /** Where loads are set down, as an [x, z] offset from the waypoint. */
    readonly place: readonly [number, number] = [0, 0],
  ) {}

  outlets(): readonly FlowNode[] {
    return [this.output];
  }

  canAccept(_load: LoadSize): boolean {
    return false;
  }

  accept(_load: Load): void {
    throw new Error(`${this.id}: drop-offs only pass loads on`);
  }

  poseOf(_load: Load, out: Pose): Pose {
    const p = this.fleet.waypoints[this.waypoint] as Vec3;
    return setPose(out, p.x + this.place[0], p.y, p.z + this.place[1]);
  }
}
