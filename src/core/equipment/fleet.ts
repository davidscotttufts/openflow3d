import { type DecisionContext, decisionContext } from '../policy.js';
import { shortestTree } from '../shortest.js';
import type { BusySource, FailableParts, FlowNode, Load, LoadSize } from '../load.js';
import { type Pose, type Vec3, setPose } from '../math.js';
import { BusyTracker } from '../metrics.js';
import type { Activity, Simulation } from '../simulation.js';
import { samePlace } from './layout.js';
import { assertFinite, assertId, assertInteger, assertNode, assertNonNegative, assertOneOf, assertPair, assertPoint, assertPositive, checkPolicy, warnUnknownKeys } from './check.js';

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
   * fleets on grids, where waiting and detouring stall. Either way, vehicles
   * go round a failed vehicle where there is another way (`<id>.detours`).
   *
   * Either way the fleet watches for a lockup: vehicles on their way to a
   * pickup or drop-off while none has got closer to it (or loaded or
   * unloaded) for `deadlockAfter` seconds, whether they stand still or step
   * aside and back. Vehicles waiting for a failed vehicle to be repaired, and
   * those queued behind them, are left out (waiting for a repair is not a
   * lockup); the rest are still watched.
   * Each one counts in `<id>.deadlocks` and raises a `sim.warn`ing. With
   * "reserve", the fleet then plans with PIBT for `deadlockAfter` seconds to
   * untangle it (twice as long after each further lockup), then goes back to
   * reserving. If it locks up again while untangling, the next rescue
   * switches method: reserving, with vehicles that give way stepping into a
   * refuge that no other vehicle stands on or is heading for (on a corridor
   * with dead-end spurs PIBT can shuffle vehicles back and forth for good),
   * and so on, alternating. A layout that locks up often wants `traffic: "pibt"` (or fewer
   * vehicles, or more lanes).
   */
  traffic?: 'reserve' | 'pibt';
  /** Seconds without progress, while vehicles are on their way to a pickup or drop-off, that count as a lockup (see `traffic`). Default 60, or 6 × `patience` if longer. */
  deadlockAfter?: number;
  /**
   * With "reserve" traffic: seconds one vehicle may stand behind others before
   * the fleet plans with PIBT for 4 × `patience` seconds to untangle it
   * (counted in `<id>.untangles`). Default: `patience` where the lanes form a
   * mesh (at least one independent loop for every four waypoints), because
   * grids, where face-to-face standoffs keep vehicles waiting, deliver more
   * with it, and off on other lanes (a corridor, a ring), which mostly deliver
   * less with it. `Infinity` turns it off everywhere, as in 1.0-rc.8 and
   * earlier: then only a lockup of the whole fleet (`deadlockAfter`) does.
   */
  untangleAfter?: number;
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
  /** When the vehicle last stopped behind another (cleared when it moves on), or null. */
  blockedSince: number | null;
  /** The failed vehicle this one is waiting for (no route around it), or −1. */
  waitRepair: number;
  /** Record of the move in hand, if anyone listens for them. */
  act?: Activity | undefined;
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
  /** Whether the current rescue (until `rescueUntil`) answers a lockup (rather than `untangleAfter`), and how it untangles. */
  private rescueIsLockup = false;
  private rescueBy: 'pibt' | 'refuges' | 'serial' = 'pibt';
  /** One-at-a-time rescue: vehicles still to bring to their goal (leader first), their goals, the vehicles moving out of the leader's way (to the waypoint each stops at), leaders that could not be helped in a row, and whether one ever got through. */
  private serialQueue: VehicleInternal[] = [];
  private serialGoal = new Map<VehicleInternal, number>();
  private shift = new Map<VehicleInternal, number>();
  private serialMisses = 0;
  private serialWorked = false;
  /** Lockups seen so far. */
  private lockups = 0;
  /** Seconds one blocked vehicle waits before the fleet untangles with PIBT (`FleetOptions.untangleAfter`); undefined when that is off. */
  readonly untangleAfter: number | undefined;
  /** Vehicles down now. */
  private downCount = 0;
  /** Shortest ways to each goal that pass no failed vehicle (see toward), until a vehicle fails or is repaired. */
  private towardCache = new Map<number, { dist: Float64Array; prev: Int32Array }>();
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
    this.id = assertId('Fleet', opts);
    warnUnknownKeys((m) => sim.warn(m), `Fleet "${opts.id}"`, opts, ['id', 'waypoints', 'lanes', 'vehicles', 'homes', 'speed', 'handlingTime', 'kind', 'patience', 'carry', 'policy', 'traffic', 'deadlockAfter', 'untangleAfter']);
    warnUnknownKeys((m) => sim.warn(m), `Fleet "${opts.id}" carry`, opts.carry, ['ahead', 'height']);
    if (!(Number.isInteger(opts.vehicles) && opts.vehicles >= 0)) throw new Error(`"${opts.id}": vehicles must be a whole number, 0 or more (got ${opts.vehicles})`);
    if (opts.vehicles === 0) sim.warn(`"${opts.id}": no vehicles, so loads wait for ever`);
    if (opts.carry !== undefined && (opts.carry === null || typeof opts.carry !== 'object')) throw new TypeError(`"${opts.id}": carry must be { ahead?, height? }`);
    assertFinite(opts.id, 'carry.ahead', opts.carry?.ahead);
    assertFinite(opts.id, 'carry.height', opts.carry?.height);
    if (opts.homes !== undefined && !(Array.isArray(opts.homes) && opts.homes.every((h) => typeof h === 'string'))) throw new TypeError(`"${opts.id}": homes must be a list of waypoint names`);
    assertPositive(opts.id, 'speed', opts.speed);
    assertNonNegative(opts.id, 'handlingTime', opts.handlingTime);
    assertNonNegative(opts.id, 'patience', opts.patience);
    assertPositive(opts.id, 'deadlockAfter', opts.deadlockAfter);
    if (opts.untangleAfter !== Infinity) assertPositive(opts.id, 'untangleAfter', opts.untangleAfter);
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
    this.policy = checkPolicy((m) => sim.warn(m), `Fleet "${opts.id}"`, opts.id, opts.policy, ['assign', 'dropoff', 'park', 'outranks']);
    const fork = this.kind === 'forklift';
    this.carry = { ahead: opts.carry?.ahead ?? (fork ? 1.1 : 0), height: opts.carry?.height ?? (fork ? 0.15 : 0.38) };
    this.waypointIds = Object.keys(opts.waypoints);
    this.waypoints = this.waypointIds.map((k) => ({ ...(opts.waypoints[k] as Vec3) }));
    const twin = samePlace(this.waypointIds.map((k, i) => [k, this.waypoints[i]!]));
    if (twin) {
      const p = opts.waypoints[twin[1]]!;
      throw new Error(`"${this.id}": waypoints "${twin[0]}" and "${twin[1]}" are in the same place (${p.x}, ${p.y}, ${p.z}); merge them or move one`);
    }
    const index = new Map(this.waypointIds.map((k, i) => [k, i]));
    this.indexOf = index;
    const idx = (k: string, what: string) => {
      const i = index.get(k);
      if (i === undefined) throw new Error(`${this.id}: ${what} names unknown waypoint "${k}"`);
      return i;
    };
    this.adj = this.waypoints.map(() => []);
    this.lanes = opts.lanes.map((lane, k) => {
      if (!Array.isArray(lane) || lane.length < 2 || lane.length > 3) throw new TypeError(`"${opts.id}": lanes[${k}] must be [from, to] or [from, to, "one-way"]`);
      const [a, b, one] = lane;
      const ia = idx(a, 'a lane');
      const ib = idx(b, 'a lane');
      if (ia === ib) throw new Error(`${this.id}: a lane goes from waypoint "${a}" to itself`);
      if (one !== undefined && one !== 'one-way') throw new Error(`${this.id}: lane ${a} → ${b}: the third entry must be "one-way" or left out (got ${JSON.stringify(one)})`);
      const len = Math.hypot(this.waypoints[ib]!.x - this.waypoints[ia]!.x, this.waypoints[ib]!.y - this.waypoints[ia]!.y, this.waypoints[ib]!.z - this.waypoints[ia]!.z);
      this.adj[ia]!.push({ to: ib, len });
      if (one !== 'one-way') this.adj[ib]!.push({ to: ia, len });
      return [ia, ib, one === 'one-way'] as [number, number, boolean];
    });
    const untangleAfter = opts.untangleAfter ?? (this.meshed() ? this.patience : 0);
    this.untangleAfter = untangleAfter > 0 && untangleAfter < Infinity ? untangleAfter : undefined;
    this.owner = new Int32Array(this.waypoints.length).fill(-1);
    this.homes = (opts.homes ?? this.waypointIds.slice(0, opts.vehicles)).map((h) => idx(h, 'homes'));
    if (opts.vehicles > this.waypoints.length) throw new Error(`${this.id}: ${opts.vehicles} vehicles need at least as many waypoints`);
    if (opts.vehicles > 0 && opts.vehicles === this.waypoints.length)
      sim.warn(`"${this.id}": ${opts.vehicles} vehicles on ${this.waypoints.length} waypoints: every waypoint has a vehicle on it, so none can ever move (a vehicle enters a waypoint only once it is free). Add waypoints or use fewer vehicles`);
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
        blockedSince: null,
        waitRepair: -1,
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
    assertId(`"${this.id}" pickup`, opts);
    warnUnknownKeys((m) => this.sim.warn(m), `Fleet "${this.id}" pickup "${opts.id}"`, opts, ['id', 'at', 'capacity', 'place', 'queueHeading']);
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
    assertId(`"${this.id}" drop-off`, opts);
    warnUnknownKeys((m) => this.sim.warn(m), `Fleet "${this.id}" drop-off "${opts.id}"`, opts, ['id', 'at', 'output', 'place']);
    assertNode(opts.id, 'output', opts.output);
    checkPlace(opts.id, opts.place);
    const d = new FleetDropoff(this, opts.id, this.waypointIndex(opts.at), opts.output, opts.place ?? [0, 0]);
    this.dropoffList.push(d);
    this.leadsOnCache.clear();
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
    if (v.down !== down) {
      this.downCount += down ? 1 : -1;
      // A way round may have opened or closed.
      this.towardCache.clear();
    }
    v.down = down;
    if (down && v.pickup && !v.load && (v.state === 'toPickup' || v.state === 'loading')) {
      v.pickup.claimed--;
      this.endRecord(v, true);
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
    t = shortestTree(this.waypoints.length, this.adj, a);
    this.tree.set(a, t);
    return t;
  }

  /** Waypoints after `a` on the shortest path to `b` (empty if a = b, null if unreachable); `t`: a tree from `a`. */
  private path(a: number, b: number, t = this.treeFrom(a)): number[] | null {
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

  /**
   * The drop-off a load picked up at waypoint `from` goes to by the built-in
   * rule: of those a vehicle can drive to from there, the one fewest hops from
   * the load's destination, though the way there may be down for now (the
   * first, if none leads there). Null if no drop-off can be reached from `from`.
   */
  private dropoffFor(load: Load, from: number): FleetDropoff | null {
    const reach = this.dropoffList.filter((d) => Number.isFinite(this.distance(from, d.waypoint)));
    return (this.sim.wayOut(this, reach, load.dest) as FleetDropoff | null) ?? reach[0] ?? null;
  }

  /** Pickups by whether a drop-off can be reached from them (lanes don't change; cleared when a drop-off is added). */
  private readonly leadsOnCache = new Map<FleetPickup, boolean>();

  private leadsOn(p: FleetPickup): boolean {
    let ok = this.leadsOnCache.get(p);
    if (ok === undefined) this.leadsOnCache.set(p, (ok = this.dropoffList.some((d) => Number.isFinite(this.distance(p.waypoint, d.waypoint)))));
    return ok;
  }

  /** Count (`<id>.unreachable`) and warn about a waiting load no vehicle can take where it must go. */
  private markUnreachable(load: Load, why: string): void {
    if (this.unreachable.has(load)) return;
    this.unreachable.add(load);
    this.sim.metrics.inc(`${this.id}.unreachable`);
    this.sim.warn(`"${this.id}": ${why}; loads there wait (counted in ${this.id}.unreachable)`);
  }

  // What a fleet whose vehicles need drivers or charging changes (`ManagedFleet` in openflow3d/operations).

  /** May this vehicle be given work, as far as anything but its task and failures is concerned? */
  protected ready(_v: Vehicle): boolean {
    return true;
  }

  /** Send a vehicle with nothing to do to a waypoint. False if it can't get there. */
  protected send(v: Vehicle, waypoint: number): boolean {
    return this.go(v as VehicleInternal, waypoint, 'parking');
  }

  /** Waypoints with a pickup or drop-off. */
  protected servicePoints(): ReadonlySet<number> {
    return this.service;
  }

  /** The waypoint a vehicle is on its way to, or stands at. */
  protected goalOf(v: Vehicle): number {
    const i = v as VehicleInternal;
    return i.route.at(-1) ?? (i.moving ? i.segTo : i.node);
  }

  /** Pickups with loads not yet promised to a vehicle. */
  protected unclaimed(): FleetPickupView[] {
    const out: FleetPickupView[] = [];
    for (const p of this.pickupList) {
      const unclaimed = p.waiting.length - p.claimed;
      if (unclaimed > 0) out.push({ id: p.id, waypoint: this.waypointIds[p.waypoint]!, waiting: p.waiting.length, unclaimed, next: p.waiting[p.claimed] ?? null });
    }
    return out;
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
      // No lane leads on from this pickup to a drop-off: don't send a vehicle to collect a load it could never deliver.
      if (!this.leadsOn(pick)) {
        this.markUnreachable(pick.waiting[pick.claimed]!, this.dropoffList.length ? `no lane leads from pickup "${pick.id}" to any drop-off` : 'it has no drop-off');
        (skip ??= new Set()).add(pick);
        continue;
      }
      let best: VehicleInternal | null = null;
      let bestD = Infinity;
      let free = false;
      for (const v of this.vehicleList) {
        if (v.down || v.load || (v.state !== 'idle' && v.state !== 'parking') || !this.ready(v)) continue;
        free = true;
        const d = this.distance(v.moving ? v.segTo : v.node, pick.waypoint);
        if (d < bestD) {
          best = v;
          bestD = d;
        }
      }
      if (!free) return;
      if (!best || !this.go(best, pick.waypoint, 'toPickup')) {
        // A vehicle that can reach it, busy or failed now, collects it later: not unreachable.
        if (!best && this.vehicleList.some((v) => this.distance(v.moving ? v.segTo : v.node, pick.waypoint) < Infinity)) {
          (skip ??= new Set()).add(pick);
          continue;
        }
        this.markUnreachable(pick.waiting[pick.claimed]!, `no free vehicle can reach pickup "${pick.id}"`);
        (skip ??= new Set()).add(pick);
        continue;
      }
      best.pickup = pick;
      best.busy.set(this.sim.time, true);
      this.record(best, pick);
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
      const pickups = this.unclaimed();
      if (!pickups.length) return true;
      const free = this.vehicleList.filter((v) => !v.down && !v.load && (v.state === 'idle' || v.state === 'parking') && this.ready(v));
      if (!free.length) return true;
      const choice = policy.assign!({ fleet: this, pickups, vehicles: free }, this.context('assign'));
      if (choice === undefined) return false;
      if (choice === null) return true;
      const pick = this.pickupList.find((p) => p.id === choice.pickup);
      const v = free.find((x) => x.index === choice.vehicle);
      if (!pick || !v || pick.waiting.length - pick.claimed <= 0) throw new Error(`${this.id}: policy assigned vehicle ${choice.vehicle} to "${choice.pickup}", which isn't a free vehicle and a pickup with an unclaimed load`);
      if (!this.leadsOn(pick)) {
        this.markUnreachable(pick.waiting[pick.claimed]!, this.dropoffList.length ? `no lane leads from pickup "${pick.id}" to any drop-off` : 'it has no drop-off');
        return true;
      }
      if (!this.go(v, pick.waypoint, 'toPickup')) return true;
      v.pickup = pick;
      v.busy.set(this.sim.time, true);
      this.record(v, pick);
      pick.claimed++;
    }
  }

  private record(v: VehicleInternal, p: FleetPickup, asked = p.cameAt(p.waiting[p.claimed])): void {
    v.act = this.sim.begin(() => ({ kind: 'move', actor: `${this.id}/vehicle/${v.index}`, place: p.id, ...(asked !== undefined && { asked }), began: this.sim.time }));
  }

  private endRecord(v: VehicleInternal, dropped = false): void {
    if (!v.act) return;
    v.act.ended = this.sim.time;
    if (dropped) v.act.dropped = true;
    v.act = undefined;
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
    if (!b || !p || v.state !== 'toPickup' || b.down || b.moving || b.load || b.route.length || b.state !== 'idle' || b.node !== p.waypoint || !this.ready(b)) return false;
    b.pickup = p;
    b.state = 'toPickup';
    b.busy.set(this.sim.time, true);
    const asked = v.act?.asked;
    this.endRecord(v, true);
    this.record(b, p, asked);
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
   * While untangling a lockup with clear refuges (see `FleetOptions.traffic`),
   * the refuge must also be clear of every other vehicle's place and route if
   * there is such a one: on a corridor, a spur a third vehicle is heading for
   * is no refuge, and stepping into it rebuilds the lockup.
   */
  private refuge(v: VehicleInternal, other: VehicleInternal): number[] | null {
    const near = this.refugeAvoiding(v, other, new Set([other.node, ...(other.moving ? [other.segTo] : []), ...other.route]));
    if (!(this.lockupRescue() && this.rescueBy === 'refuges')) return near;
    const all = new Set<number>();
    for (const o of this.vehicleList) if (o !== v) for (const w of [o.node, ...(o.moving ? [o.segTo] : []), ...o.route]) all.add(w);
    return this.refugeAvoiding(v, other, all) ?? near;
  }

  /** The shortest route over free waypoints from `v` to the nearest waypoint not in `avoid`, never through `other`'s waypoint. */
  private refugeAvoiding(v: VehicleInternal, other: VehicleInternal, avoid: Set<number>): number[] | null {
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
      if (typeof r === 'boolean') return r;
      if (r !== undefined) throw new Error(`${this.id}: policy outranks must return true, false or undefined (got ${JSON.stringify(r) ?? String(r)})`);
    }
    if ((a.load === null) !== (b.load === null)) return a.load !== null;
    return a.index < b.index;
  }

  /** Shortest path from `a` to `b` that passes through none of `avoid` (except b). */
  private pathAvoiding(a: number, b: number, avoid: Set<number>): number[] | null {
    return this.path(a, b, shortestTree(this.waypoints.length, this.adj.map((es) => es.filter((e) => e.to === b || !avoid.has(e.to))), a));
  }

  /**
   * Shortest ways to `goal` from every waypoint that pass no failed vehicle
   * on the way (`prev` is the next hop), worked out backwards from the goal.
   */
  private toward(goal: number): { dist: Float64Array; prev: Int32Array } {
    let t = this.towardCache.get(goal);
    if (!t) {
      const down = this.downAt();
      const back: { to: number; len: number }[][] = this.waypoints.map(() => []);
      this.adj.forEach((es, u) => es.forEach((e) => (e.to === goal || !down.has(e.to)) && back[e.to]!.push({ to: u, len: e.len })));
      this.towardCache.set(goal, (t = shortestTree(this.waypoints.length, back, goal)));
    }
    return t;
  }

  /** The hops from `c` to the goal of `toward`'s tree `t`. */
  private hops(t: { prev: Int32Array }, c: number): number[] {
    const out: number[] = [];
    for (let u = t.prev[c]!; u >= 0; u = t.prev[u]!) out.push(u);
    return out;
  }

  /** Waypoints failed vehicles stand on or were heading into. */
  private downAt(): Set<number> {
    const at = new Set<number>();
    for (const o of this.vehicleList)
      if (o.down) {
        at.add(o.node);
        if (o.moving) at.add(o.segTo);
      }
    return at;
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
    const rescue = this.lockupRescue() ? this.rescueBy : sim.time < this.rescueUntil ? 'pibt' : null;
    const hold = rescue === 'serial' ? this.planSerial() : this.traffic === 'pibt' || rescue === 'pibt' ? this.planPibt() : null;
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
        if (this.downCount) this.aroundFailed(v, hold);
        else v.waitRepair = -1;
        if (hold?.has(v)) {
          if (v.waitingSince === null) {
            v.waitingSince = sim.time;
            sim.metrics.inc(`${this.id}.blockedWaits`);
          } else if (rescue !== 'serial' && sim.time - v.waitingSince > this.patience) {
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
          v.blockedSince = null;
          sim.metrics.inc(`${this.id}.moves`);
          this.trackGoal(v, next);
        } else {
          if (v.waitingSince === null) {
            v.waitingSince = sim.time;
            sim.metrics.inc(`${this.id}.blockedWaits`);
          }
          if (v.blockedSince === null) v.blockedSince = sim.time;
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

  /**
   * A stopped vehicle whose route runs through a failed vehicle takes a way
   * round it if there is one (`<id>.detours`). While a planner moves the
   * vehicles (`hold`: PIBT, or a rescue), that is only a vehicle it keeps
   * still, or one whose planned hop starts the way round; it steers the rest
   * round itself (see planPibt). With no way round, the vehicle waits for the
   * repair: counted once per wait in `<id>.blockedByFailure`, with a warning.
   */
  private aroundFailed(v: VehicleInternal, hold: Set<VehicleInternal> | null): void {
    const downAt = this.downAt();
    // A failed vehicle on the goal itself is waited for like any busy waypoint; one on the way is the problem.
    const hit = v.route.find((w, i) => downAt.has(w) && i < v.route.length - 1);
    if (hit === undefined) {
      v.waitRepair = -1;
      return;
    }
    const blocker = this.vehicleList.find((o) => o.down && (o.node === hit || (o.moving && o.segTo === hit)));
    if (!blocker) return;
    const goal = v.route.at(-1) as number;
    const t = this.toward(goal);
    if (Number.isFinite(t.dist[v.node]!)) {
      v.waitRepair = -1;
      const around = this.hops(t, v.node);
      if (!hold || hold.has(v) || around[0] === v.route[0]) {
        v.route = around;
        v.waitingSince = null;
        this.sim.metrics.inc(`${this.id}.detours`);
      }
      return;
    }
    if (v.waitRepair === blocker.index) return;
    v.waitRepair = blocker.index;
    this.sim.metrics.inc(`${this.id}.blockedByFailure`);
    this.sim.warn(
      `"${this.id}": vehicle ${v.index} waits for failed vehicle ${blocker.index}, which stands on its only way to waypoint "${this.waypointIds[goal]}" (at "${this.waypointIds[hit]}"); it goes on once that vehicle is repaired`,
    );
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
   * Whether the lanes form a mesh, with a way round most places: at least one
   * independent loop for every four waypoints with lanes. A 4 × 3 grid has one
   * for every two, a ring of twelve only one in all, a corridor with bays none.
   * Untangling with PIBT helps on a mesh and costs deliveries elsewhere.
   */
  private meshed(): boolean {
    const root = this.waypoints.map((_, i) => i);
    const find = (i: number): number => {
      while (root[i] !== i) i = root[i] = root[root[i]!]!;
      return i;
    };
    const lanes = new Set<number>();
    const used = new Set<number>();
    let loops = 0;
    for (const [a, b] of this.lanes) {
      // Two lanes between the same two waypoints (one each way) are one way through.
      const key = Math.min(a, b) * this.waypoints.length + Math.max(a, b);
      if (lanes.has(key)) continue;
      lanes.add(key);
      used.add(a).add(b);
      if (find(a) === find(b)) loops++;
      else root[find(a)] = find(b);
    }
    return loops > 0 && loops >= used.size / 4;
  }

  /**
   * Lockup watch: if vehicles wait on traffic and none has moved, loaded or
   * unloaded for `deadlockAfter` seconds, count it, warn, and untangle it:
   * with "reserve" traffic by planning with PIBT for a while (then by the other
   * ways, see below), with "pibt" traffic one vehicle at a time.
   */
  private watchTraffic(): void {
    const sim = this.sim;
    let waiting = 0;
    // `untangleAfter`: one vehicle stuck behind others for that long is enough to plan with PIBT for a while.
    if (this.untangleAfter !== undefined && this.traffic === 'reserve' && sim.time >= this.rescueUntil) {
      for (const v of this.vehicleList) {
        if (v.down || v.moving || !v.route.length || v.waitRepair >= 0 || v.blockedSince === null || sim.time - v.blockedSince < this.untangleAfter) continue;
        sim.metrics.inc(`${this.id}.untangles`);
        this.rescueUntil = sim.time + 4 * this.patience;
        this.rescueIsLockup = false;
        for (const o of this.vehicleList) o.blockedSince = null;
        break;
      }
    }
    // Waiting for a failed vehicle to be repaired is not a lockup, and nor is queueing behind a vehicle that waits
    // for one: those vehicles are left out, and the rest are still watched.
    const downAt = this.downAt();
    const excused = new Set<VehicleInternal>();
    const at = (o: VehicleInternal) => {
      downAt.add(o.node);
      if (o.moving) downAt.add(o.segTo);
    };
    for (let more = downAt.size > 0; more; ) {
      more = false;
      for (const v of this.vehicleList)
        if (!v.down && !excused.has(v) && (v.waitRepair >= 0 || v.route.some((w) => downAt.has(w)))) {
          excused.add(v);
          at(v);
          more = true;
        }
    }
    for (const v of this.vehicleList) {
      if (v.down || excused.has(v)) continue;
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
    if (this.traffic === 'pibt') this.rescueBy = 'serial';
    else {
      // A lockup during a lockup rescue means that way of untangling isn't working here: try the other.
      // PIBT untangles crowds on grids; on a corridor with dead-end spurs it can shuffle three vehicles
      // back and forth for good, and reservation with clear refuges (see refuge) gets them past each other.
      // If both fail, the vehicles go one at a time (see planSerial), which gets through any lockup that has a way out;
      // once that has worked, later lockups go straight to it.
      const order = ['pibt', 'refuges', 'serial'] as const;
      this.rescueBy = this.lockupRescue() ? order[(order.indexOf(this.rescueBy) + 1) % 3]! : this.serialWorked ? 'serial' : 'pibt';
    }
    this.rescueIsLockup = true;
    // Each lockup untangles for twice as long as the one before.
    this.rescueUntil = sim.time + this.deadlockAfter * 2 ** Math.min(20, this.lockups - 1);
    if (this.rescueBy === 'serial') this.startSerial();
    sim.warn(
      `"${this.id}": vehicles locked up (on their way to a pickup or drop-off, none got closer for ${this.deadlockAfter} s)` +
        `; untangling ${this.rescueBy === 'pibt' ? 'with PIBT' : this.rescueBy === 'refuges' ? 'with reservation and clear refuges' : 'one vehicle at a time'} for a while. If it happens often, try ${this.traffic === 'pibt' ? '' : 'traffic: "pibt", '}fewer vehicles or more lanes`,
    );
    if (this.noPassingPlace())
      sim.warn(
        `"${this.id}": the lanes form a corridor with no passing place (no waypoint has more than two neighbours and there is no loop), so vehicles heading toward each other can never get past each other. Add a lay-by (a waypoint to one side) or a loop`,
      );
  }

  /** Begin the one-at-a-time rescue: forget any giving way, re-plan each route by the shortest path, and queue the vehicles on a task (loaded first). */
  private startSerial(): void {
    this.shift.clear();
    this.serialGoal.clear();
    this.serialMisses = 0;
    for (const v of this.vehicleList) {
      v.yieldTo = null;
      v.yieldAt = -1;
      v.waitingSince = null;
      const goal = v.route.at(-1);
      if (goal === undefined) continue;
      v.route = this.path(v.moving ? v.segTo : v.node, goal) ?? v.route;
      if (!v.down && v.route.length && (v.state === 'toPickup' || v.state === 'toDropoff')) this.serialGoal.set(v, goal);
    }
    this.serialQueue = [...this.serialGoal.keys()].sort((a, b) => Number(!a.load) - Number(!b.load) || a.index - b.index);
  }

  /**
   * The one-at-a-time rescue, each step: the leader (first in the queue) drives
   * its shortest path while every other vehicle waits, except those moving out
   * of its way. The first vehicle on the leader's path moves to the nearest
   * free waypoint off that path, and any vehicles between slide along with it
   * (each into the place of the one ahead), so every move takes one vehicle off
   * the path. A leader that can't be helped goes to the back of the queue; the
   * rescue ends when the queue is empty, or with a warning if no leader can be.
   * Returns the vehicles that wait this step.
   */
  private planSerial(): Set<VehicleInternal> {
    const sim = this.sim;
    const hold = new Set<VehicleInternal>();
    for (const [v, to] of this.shift) if (v.down || (!v.moving && v.node === to)) this.shift.delete(v);
    let lead = this.serialQueue[0];
    while (lead && !lead.moving && (lead.down || lead.route.at(-1) !== this.serialGoal.get(lead))) {
      if (!lead.down && !this.shift.size) this.serialWorked = true;
      this.serialQueue.shift();
      this.serialMisses = 0;
      lead = this.serialQueue[0];
    }
    const end = (): Set<VehicleInternal> => {
      this.rescueUntil = sim.time;
      this.rescueIsLockup = false;
      this.shift.clear();
      return hold;
    };
    if (!lead) return end();
    // While vehicles move out of its way, the leader waits too (their way may cross its path).
    for (const v of this.vehicleList) if (!this.shift.has(v) && (v !== lead || this.shift.size)) hold.add(v);
    if (this.shift.size || this.vehicleList.some((v) => v.moving && v !== lead)) return hold;
    const ahead = new Set([...(lead.moving ? [lead.segTo] : []), ...lead.route]);
    const at = new Map<number, VehicleInternal>();
    for (const v of this.vehicleList) if (v !== lead) at.set(v.node, v);
    const blocker = [...ahead].map((w) => at.get(w)).find((v) => v);
    if (!blocker) return hold;
    const fixed = (v: VehicleInternal | undefined) => !!v && (v.down || v.state === 'loading' || v.state === 'unloading');
    if (fixed(blocker)) return hold;
    // Breadth-first from the blocker, not through the leader or a vehicle that can't move, to the nearest free waypoint off the path.
    const prev = new Map<number, number>([[blocker.node, -1]]);
    const queue = [blocker.node];
    let hole = -1;
    for (let i = 0; i < queue.length && hole < 0; i++) {
      for (const e of this.adj[queue[i]!]!) {
        const o = at.get(e.to);
        if (prev.has(e.to) || e.to === lead.node || (lead.moving && e.to === lead.segTo) || fixed(o)) continue;
        prev.set(e.to, queue[i]!);
        queue.push(e.to);
        if (!o && !ahead.has(e.to)) {
          hole = e.to;
          break;
        }
      }
    }
    if (hole < 0) {
      // No way to clear this leader's path now: try the next; if none can be helped, say so and stop.
      this.serialQueue.push(this.serialQueue.shift()!);
      if (++this.serialMisses >= this.serialQueue.length) {
        sim.warn(`"${this.id}": no free waypoint to move vehicles out of each other's way, so the lockup stays; add lanes or use fewer vehicles`);
        return end();
      }
      return hold;
    }
    const way: number[] = [];
    for (let w = hole; w >= 0; w = prev.get(w)!) way.unshift(w);
    // Slide each vehicle on the way to the place of the next one (the last to the free waypoint), then on toward its goal.
    let to = way.length - 1;
    for (let i = way.length - 2; i >= 0; i--) {
      const v = at.get(way[i]!);
      if (!v) continue;
      const goal = v.route.at(-1);
      v.route = [...way.slice(i + 1, to + 1), ...(goal === undefined ? [] : (this.path(way[to]!, goal) ?? []))];
      this.shift.set(v, way[to]!);
      hold.delete(v);
      to = i;
    }
    hold.add(lead);
    this.serialMisses = 0;
    this.lastProgress = sim.time;
    return hold;
  }

  /** True while untangling a lockup. Refuges then also keep clear of every other vehicle's place and route. */
  private lockupRescue(): boolean {
    return this.rescueIsLockup && this.sim.time < this.rescueUntil;
  }

  /** True if the lanes (either way) form only simple corridors: no waypoint with more than two neighbours, and no loop. */
  private noPassingPlace(): boolean {
    const nb = this.waypoints.map(() => new Set<number>());
    for (const [a, b] of this.lanes) {
      nb[a]!.add(b);
      nb[b]!.add(a);
    }
    let edges = 0;
    for (const s of nb) {
      if (s.size > 2) return false;
      edges += s.size;
    }
    // A forest of paths has fewer edges than waypoints in every part; any loop adds one.
    edges /= 2;
    const seen = new Uint8Array(nb.length);
    let parts = 0;
    for (let i = 0; i < nb.length; i++) {
      if (seen[i]) continue;
      parts++;
      const stack = [i];
      seen[i] = 1;
      while (stack.length) for (const j of nb[stack.pop()!]!) if (!seen[j]) (seen[j] = 1), stack.push(j);
    }
    return edges === nb.length - parts;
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
    // With a vehicle down, steer round it where there is a way round; where there isn't, the plain
    // distance still orders the choices, after every choice that has one.
    const down = this.downCount > 0;
    const far = (c: number, goal: number) => {
      const d = this.distance(c, goal);
      const a = down && Number.isFinite(d) ? this.toward(goal).dist[c]! : d;
      return Number.isFinite(a) ? a : 1e12 + d;
    };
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
      const key = (c: number) => (goal >= 0 ? far(c, goal) : (this.service.has(c) ? 1 : 0));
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
    // A vehicle at a pickup or drop-off in a dead end goes before all others: whoever wants in stands on its only way
    // out. (Not from a home in a dead end: beside a busy lane, parked vehicles would push passing ones in, over and over.)
    const stuck = (v: VehicleInternal) => {
      const out = this.adj[v.node]!;
      return Number(this.service.has(v.node) && out.length === 1 && this.adj[out[0]!.to]!.some((e) => e.to === v.node));
    };
    const order = stopped
      .filter((v) => v.route.length && pushable.has(v))
      .sort((a, b) => stuck(b) - stuck(a) || this.ages[b.index]! - this.ages[a.index]! || Number(b.load !== null) - Number(a.load !== null) || a.index - b.index);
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
      const rest = down && Number.isFinite(this.toward(goal).dist[c]!) ? this.hops(this.toward(goal), c) : c === goal ? [] : this.path(c, goal);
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
        if (v.act) v.act.reached = sim.time;
        v.handleUntil = sim.time + this.handlingTime;
        this.face(v, (v.pickup as FleetPickup).place);
        return;
      case 'loading': {
        if (sim.time + 1e-9 < v.handleUntil) return;
        const p = v.pickup as FleetPickup;
        const load = p.waiting.shift();
        p.claimed--;
        v.pickup = null;
        if (!load) {
          this.endRecord(v, true);
          return this.park(v);
        }
        v.load = load;
        load.holder = this;
        load.log(sim.time, this.id, 'picked-up');
        let node: FleetDropoff | null | undefined;
        const chosen = this.policy?.dropoff?.({ fleet: this, vehicle: v, load, dropoffs: this.dropoffList.map((d) => d.id) }, this.context('dropoff'));
        if (chosen !== undefined) {
          node = this.dropoffList.find((d) => d.id === chosen);
          if (!node) throw new Error(`${this.id}: policy chose unknown drop-off "${chosen}"`);
          if (!Number.isFinite(this.distance(v.node, node.waypoint))) {
            this.sim.metrics.inc(`${this.id}.unreachable`);
            this.sim.warn(`"${this.id}": the policy sent a load to drop-off "${chosen}", which no lane leads to from "${this.waypointIds[v.node]}"; it goes to the nearest drop-off that can be reached instead`);
            node = null;
          }
        }
        // Assignment checked that a drop-off can be reached from this pickup.
        node ??= this.dropoffFor(load, v.node);
        if (!node || !this.go(v, node.waypoint, 'toDropoff')) throw new Error(`${this.id}: no lane leads from "${this.waypointIds[v.node]}" to a drop-off`);
        v.dropoff = node;
        if (v.act) {
          v.act.load = load.id;
          v.act.to = node.id;
          v.act.lifted = sim.time;
        }
        return;
      }
      case 'toDropoff': {
        const load = v.load as Load;
        if (!(v.dropoff as FleetDropoff).output.canAccept(load)) return;
        v.state = 'unloading';
        if (v.act) v.act.delivered = sim.time;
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
        this.endRecord(v);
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
  assertPair(id, 'place', place, 'dx, dz');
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
    this.came.set(load, this.fleet.sim.time);
  }

  private readonly came = new WeakMap<Load, number>();

  /** When a load came here to be collected. */
  cameAt(load: Load | undefined): number | undefined {
    return load && this.came.get(load);
  }

  poseOf(load: Load, out: Pose): Pose {
    const p = this.fleet.waypoints[this.waypoint] as Vec3;
    // Waiting loads queue behind each other from the place, by their own lengths: on the floor
    // for forklifts, on a stand at deck height for other vehicles.
    const i = Math.max(0, this.waiting.indexOf(load));
    const f = this.fleet;
    const first = this.waiting[0]?.length ?? load.length;
    let d = 0;
    // A vehicle still standing on the place with a load it took: the queue starts behind that load.
    for (const v of f['vehicleList']) if (v.load && Math.hypot(f.poseOf(v.load, out).x - p.x - this.place[0], out.z - p.z - this.place[1]) < (v.load.length + first) / 2) d = v.load.length / 2 + first / 2 + 0.1;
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
