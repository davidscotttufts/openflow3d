import { type BusySource, type Failable, type FlowNode, type Load, type LoadSize, stopOver } from '../load.js';
import { type Frame, type Pose, type Vec3, toWorld } from '../math.js';
import { BusyTracker } from '../metrics.js';
import type { Simulation } from '../simulation.js';
import { assertFinite, assertId, assertInteger, assertNode, assertNonNegative, assertOneOf, assertPair, assertPoint, assertType, checkTime, warnUnknownKeys } from './check.js';

export interface WorkstationOptions {
  id: string;
  position: Vec3;
  /** Heading in radians. Default 0. */
  yaw?: number;
  /** Order positions (put walls hold several). Default 1. */
  orderPorts?: number;
  /** Source loads that can wait at the station, including the one being picked from. Default 1. */
  sourcePorts?: number;
  /** Seconds per unit picked: a constant or a function of the pair. Default 4. */
  pickTime?: number | ((source: Load, order: Load, sim: Simulation) => number);
  /**
   * Units to pick from `source` into `order`; 0 means they don't match.
   * Default: `order.data.need[source.data.sku]` when both are set, else 1.
   */
  picks?: (source: Load, order: Load, sim: Simulation) => number;
  /**
   * True when an order load is complete and can leave. Default: its
   * `data.need` lists no SKU with more than 0 units, or it has no `need`
   * and has had one pick visit.
   */
  orderDone?: (order: Load, sim: Simulation) => boolean;
  /** Where source loads go when nothing more can be picked from them. Without one, they are removed. */
  sourceOutput?: FlowNode;
  /** Where complete order loads go. Without one, they are removed. */
  orderOutput?: FlowNode;
  /**
   * Keep a source load at the station while an order that needs it is on its
   * way, instead of sending it away as soon as no order here needs it.
   * `true` looks for loads anywhere in the simulation whose destination is
   * this station (its id or `<id>.order`) and whose `data.need` has the
   * source's `data.sku`; a function decides instead. Holding stops after
   * `maxHold` seconds. Default false.
   */
  holdSource?: boolean | ((source: Load, sim: Simulation) => boolean);
  /** Longest a source load is held for an inbound order, in seconds. Default 120. */
  maxHold?: number;
  /**
   * Let loads bound elsewhere pass: a load whose `dest` is set and is neither this station's id nor the port's
   * own id goes straight to that port's output (`orderOutput` or `sourceOutput`), with no pick, holding a place
   * at the port while it waits for room. Counted in `<id>.passed`, `<id>.passed.order` and `<id>.passed.source`.
   * Default false: every load that enters is worked on.
   */
  passThrough?: boolean;
  /** Who picks, for display. Default "human". */
  operator?: 'human' | 'robot';
  /** Where the operator (or robot) stands, in the station's frame as [x, z]. Default [0.95, 0] ([0.75, 0] for a robot). */
  operatorAt?: [number, number];
}

type Need = Record<string, number>;

const needOf = (l: Load): Need | null => {
  const n = l.data.need;
  return n && typeof n === 'object' ? (n as Need) : null;
};

/**
 * A goods-to-person workstation with paired ports: source loads (product
 * totes) arrive at the source port, order loads at the order ports. The
 * operator picks units from the source into each order that needs them, one
 * order at a time. A source leaves when no order at the station needs
 * anything from it; an order leaves when it is complete.
 *
 * Ports are separate nodes (`sourcePort`, `orderPort`, ids `<id>.source` and
 * `<id>.order`), so conveyors can lead into each. Counters: `<id>.picks`
 * (units), `<id>.lines` (source-order pairs), `<id>.orders`, `<id>.sources`.
 */
export class Workstation implements BusySource, Failable {
  readonly id: string;
  readonly frame: Frame;
  readonly busy: BusyTracker;
  readonly operator: 'human' | 'robot';
  /** Where the operator (or robot) stands, in the station's frame as [x, z]. */
  readonly operatorAt: readonly [number, number];
  readonly sourcePort: WorkstationPort;
  readonly orderPort: WorkstationPort;
  private downFlag = false;
  /**
   * True while failed: no new picks start, ports take no new loads (a pick under way finishes). Routing avoids it. Setting it directly works like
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

  /** Fail or repair the station (a failure target: its id). On repair it starts picking again. */
  setDown(down: boolean): void {
    if (down === this.down) return;
    this.down = down;
    if (!down) this.kick();
  }
  private working = false;
  /** The pick under way: when it started, seconds per unit, units (read by `equipmentPose`). */
  private pickStart = 0;
  private pickEach = 0;
  private pickUnits = 0;
  private readonly visits = new WeakMap<Load, number>();
  private readonly leaving: { load: Load; to: FlowNode | undefined; from: WorkstationPort }[] = [];

  constructor(
    readonly sim: Simulation,
    private readonly opts: WorkstationOptions,
  ) {
    this.id = assertId('Workstation', opts);
    warnUnknownKeys((m) => sim.warn(m), `Workstation "${opts.id}"`, opts, ['id', 'position', 'yaw', 'orderPorts', 'sourcePorts', 'pickTime', 'picks', 'orderDone', 'sourceOutput', 'orderOutput', 'holdSource', 'maxHold', 'passThrough', 'operator', 'operatorAt']);
    assertPoint(opts.id, 'position', opts.position, true);
    assertFinite(opts.id, 'yaw', opts.yaw);
    assertInteger(opts.id, 'orderPorts', opts.orderPorts);
    assertInteger(opts.id, 'sourcePorts', opts.sourcePorts);
    assertOneOf(opts.id, 'operator', opts.operator, ['human', 'robot'] as const);
    if (typeof opts.pickTime === 'number') assertNonNegative(opts.id, 'pickTime', opts.pickTime);
    else if (opts.pickTime !== undefined && typeof opts.pickTime !== 'function') throw new TypeError(`"${opts.id}": pickTime must be a number of seconds or a function (got ${typeof opts.pickTime})`);
    assertNode(opts.id, 'sourceOutput', opts.sourceOutput, false);
    assertNode(opts.id, 'orderOutput', opts.orderOutput, false);
    assertNonNegative(opts.id, 'maxHold', opts.maxHold);
    assertPair(opts.id, 'operatorAt', opts.operatorAt);
    assertType(opts.id, 'picks', opts.picks, 'function');
    assertType(opts.id, 'orderDone', opts.orderDone, 'function');
    if (typeof opts.holdSource !== 'function') assertType(opts.id, 'holdSource', opts.holdSource, 'boolean');
    assertType(opts.id, 'passThrough', opts.passThrough, 'boolean');
    if (opts.maxHold !== undefined && !opts.holdSource) sim.warn(`"${opts.id}": maxHold does nothing without holdSource`);
    this.frame = { origin: { ...opts.position }, yaw: opts.yaw ?? 0 };
    this.busy = new BusyTracker(sim.time);
    this.operator = opts.operator ?? 'human';
    this.operatorAt = opts.operatorAt ?? [this.operator === 'robot' ? 0.75 : 0.95, 0];
    this.sourcePort = new WorkstationPort(this, `${opts.id}.source`, opts.sourcePorts ?? 1, 'source');
    this.orderPort = new WorkstationPort(this, `${opts.id}.order`, opts.orderPorts ?? 1, 'order');
    sim.add(this.sourcePort);
    sim.add(this.orderPort);
    sim.add(this);
  }

  get sourceOutput(): FlowNode | undefined {
    return this.opts.sourceOutput;
  }

  set sourceOutput(n: FlowNode | undefined) {
    this.opts.sourceOutput = n;
    this.sim.invalidateRoutes();
  }

  get orderOutput(): FlowNode | undefined {
    return this.opts.orderOutput;
  }

  set orderOutput(n: FlowNode | undefined) {
    this.opts.orderOutput = n;
    this.sim.invalidateRoutes();
  }

  utilisation(): number {
    return this.busy.utilisation(this.sim.time);
  }

  /** True while a pick is under way. */
  get picking(): boolean {
    return this.working;
  }

  *busyTimes(now: number): Iterable<[string, number]> {
    yield [this.id, this.busy.busyTime(now)];
  }

  private picksFor(source: Load, order: Load): number {
    if (this.opts.picks) return this.opts.picks(source, order, this.sim);
    const need = needOf(order);
    const sku = source.data.sku;
    if (need && typeof sku === 'string') return need[sku] ?? 0;
    return (this.visits.get(order) ?? 0) === 0 ? 1 : 0;
  }

  /**
   * @internal Called by the order port when a load arrives.
   * Throws if an order's `data.need` (used by the built-in `picks` or
   * `orderDone`) holds a quantity that isn't a finite number: a NaN would
   * otherwise complete the order without a pick.
   */
  checkNeed(order: Load): void {
    if (this.opts.picks && this.opts.orderDone) return;
    const n = order.data.need;
    if (n === undefined || n === null) return;
    if (typeof n !== 'object' || Array.isArray(n)) throw new Error(`"${this.id}": order load ${order.id} has data.need ${JSON.stringify(n)}; it must be an object of SKU → units`);
    for (const [sku, q] of Object.entries(n)) {
      if (!(typeof q === 'number' && Number.isFinite(q) && q >= 0)) throw new Error(`"${this.id}": order load ${order.id} has data.need.${sku} = ${typeof q === 'string' ? JSON.stringify(q) : String(q)}; each quantity must be a finite number of units, 0 or more`);
    }
  }

  private isDone(order: Load): boolean {
    if (this.opts.orderDone) return this.opts.orderDone(order, this.sim);
    const need = needOf(order);
    // Done when nothing more is needed: no SKUs left, or only zero (or negative) quantities.
    if (need) return Object.values(need).every((n) => !(n > 0));
    return (this.visits.get(order) ?? 0) > 0;
  }

  /** Start the next pick, or send away what is finished. Called when anything changes. */
  kick(): void {
    this.release();
    if (this.working || this.down) return;
    // Orders that are already complete (nothing to pick) leave at once, even while a source is held.
    for (const o of [...this.orderPort.loads]) if (this.isDone(o)) this.send(o, 'order');
    if (!this.sourcePort.loads.length) return;
    // Sources in arrival order. One held for an inbound order doesn't stop picks from the others.
    for (const source of [...this.sourcePort.loads]) {
      for (const order of this.orderPort.loads) {
        const n = this.picksFor(source, order);
        if (n <= 0) continue;
        const pt = this.opts.pickTime ?? 4;
        const each = typeof pt === 'number' ? pt : checkTime(this.id, 'pickTime', pt(source, order, this.sim), ` (returned for source load ${source.id}, order load ${order.id})`);
        checkTime(this.id, 'picks', n, ` (for source load ${source.id}, order load ${order.id})`);
        this.working = true;
        this.pickStart = this.sim.time;
        this.pickEach = each;
        this.pickUnits = n;
        this.heldSince.delete(source);
        this.busy.set(this.sim.time, true);
        const { sku } = source.data;
        const act = this.sim.begin(() => ({ kind: 'process', work: 'pick', actor: this.id, place: this.id, load: order.id, ...(typeof sku === 'string' && { about: { sku } }), began: this.sim.time }));
        this.sim.schedule(n * each, () => {
          if (act) act.ended = this.sim.time;
          this.picked(source, order, n);
        });
        return;
      }
      // Nothing at the station needs this source: hold it if an order for it is coming.
      if (this.shouldHold(source)) {
        if (!this.heldSince.has(source)) this.heldSince.set(source, this.sim.time);
        continue;
      }
      this.heldSince.delete(source);
      this.send(source, 'source');
      this.kick();
      return;
    }
  }

  /** Sources waiting for an inbound order, with when each started waiting. */
  private readonly heldSince = new Map<Load, number>();
  private lastHoldCheck = -Infinity;

  /** True while a source is held for an inbound order. */
  get holding(): boolean {
    return this.heldSince.size > 0;
  }

  private shouldHold(source: Load): boolean {
    const rule = this.opts.holdSource;
    if (!rule) return false;
    const sim = this.sim;
    const since = this.heldSince.get(source);
    if (since !== undefined && sim.time - since >= (this.opts.maxHold ?? 120)) return false;
    if (typeof rule === 'function') return rule(source, sim);
    const sku = source.data.sku;
    if (typeof sku !== 'string') return false;
    const here = new Set([this.id, this.orderPort.id]);
    for (const l of sim.loads) {
      if (l.holder === this.orderPort || !l.dest || !here.has(l.dest)) continue;
      const need = needOf(l);
      if (need && (need[sku] ?? 0) > 0) return true;
    }
    return false;
  }

  private picked(source: Load, order: Load, n: number): void {
    const sim = this.sim;
    this.working = false;
    this.busy.set(sim.time, false);
    const need = needOf(order);
    const sku = source.data.sku;
    if (!this.opts.picks && need && typeof sku === 'string') delete need[sku];
    this.visits.set(order, (this.visits.get(order) ?? 0) + 1);
    sim.metrics.mark(`${this.id}.picks`, sim.time, n);
    sim.metrics.mark(`${this.id}.lines`, sim.time);
    order.log(sim.time, this.id, 'picked');
    sim.emit('processed', { station: this.id, load: order });
    if (this.isDone(order)) this.send(order, 'order');
    this.kick();
  }

  /** Called with each source load the station is finished with, before it leaves (an order release that sent it). */
  private srcDone?: (load: Load) => void;

  /** A load bound elsewhere passes (`passThrough`): no pick; it leaves by the port's output. */
  private pass(load: Load, port: WorkstationPort): void {
    const sim = this.sim;
    const p = `${this.id}.passed`;
    const to = port.outlets()[0];
    sim.metrics.mark(p, sim.time);
    sim.metrics.mark(`${p}.${port.role}`, sim.time);
    load.log(sim.time, port.id, 'passed');
    if (!to) sim.warn(`"${port.id}": a passing load has no output and is removed`);
    this.leaving.push({ load, to, from: port });
    this.release();
  }

  private send(load: Load, from: 'source' | 'order'): void {
    const port = from === 'source' ? this.sourcePort : this.orderPort;
    port.take(load);
    stopOver(this.sim, load, port.id);
    if (from === 'source') this.srcDone?.(load);
    if (from === 'order') this.sim.metrics.mark(`${this.id}.orders`, this.sim.time);
    else this.sim.metrics.mark(`${this.id}.sources`, this.sim.time);
    this.leaving.push({ load, to: from === 'source' ? this.opts.sourceOutput : this.opts.orderOutput, from: port });
    this.release();
  }

  private release(): void {
    for (let i = 0; i < this.leaving.length; ) {
      const { load, to } = this.leaving[i]!;
      if (!to) {
        this.leaving.splice(i, 1);
        this.sim.removeLoad(load);
      } else if (to.canAccept(load)) {
        this.leaving.splice(i, 1);
        to.accept(load);
      } else i++;
    }
  }

  /** Loads that are finished but waiting for room downstream. */
  get waitingToLeave(): readonly Load[] {
    return this.leaving.map((l) => l.load);
  }

  step(): void {
    if (this.leaving.length) this.kick();
    // A held source: look again every second (the order may have arrived, or the hold run out).
    else if (this.heldSince.size && this.sim.time - this.lastHoldCheck >= 1) {
      this.lastHoldCheck = this.sim.time;
      this.kick();
    }
  }

  /** Where a load at this station is shown: the source on one side, orders on the other. */
  poseIn(load: Load, out: Pose): Pose {
    const s = this.sourcePort.loads.indexOf(load);
    if (s >= 0) return toWorld(this.frame, 0, 0, -0.8 - s * 0.7, out);
    const o = this.orderPort.loads.indexOf(load);
    if (o >= 0) return toWorld(this.frame, 0, 0, 0.8 + o * 0.7, out);
    // A finished load waiting for room downstream keeps a slot of its port, after the loads still there.
    const w = this.leaving.findIndex((l) => l.load === load);
    const port = this.leaving[w]?.from ?? this.orderPort;
    const k = port.loads.length + this.leaving.slice(0, w).filter((l) => l.from === port).length;
    return port === this.sourcePort ? toWorld(this.frame, 0, 0, -0.8 - k * 0.7, out) : toWorld(this.frame, 0, 0, 0.8 + k * 0.7, out);
  }

  /** Finished loads from `port` still waiting for room downstream. */
  leavingFrom(port: WorkstationPort): number {
    let n = 0;
    for (const l of this.leaving) if (l.from === port) n++;
    return n;
  }
}

/** One side of a workstation: loads wait here to be picked from or into. */
export class WorkstationPort implements FlowNode {
  readonly loads: Load[] = [];

  constructor(
    readonly station: Workstation,
    readonly id: string,
    readonly capacity: number,
    readonly role: 'source' | 'order',
  ) {}

  get down(): boolean {
    return this.station.down;
  }

  outlets(): readonly FlowNode[] {
    const out = this.role === 'source' ? this.station.sourceOutput : this.station.orderOutput;
    return out ? [out] : [];
  }

  canAccept(_load: LoadSize): boolean {
    // Finished loads that can't leave yet still take a place.
    return !this.station.down && this.loads.length + this.station.leavingFrom(this) < this.capacity;
  }

  accept(load: Load): void {
    const st = this.station;
    const d = load.dest;
    const pass = st['opts'].passThrough && d && d !== st.id && d !== this.id;
    if (this.role === 'order' && !pass) st.checkNeed(load);
    load.holder = this;
    load.log(st.sim.time, this.id, 'enter');
    if (pass) return st['pass'](load, this);
    this.loads.push(load);
    st.kick();
  }

  take(load: Load): void {
    const i = this.loads.indexOf(load);
    if (i >= 0) this.loads.splice(i, 1);
  }

  poseOf(load: Load, out: Pose): Pose {
    return this.station.poseIn(load, out);
  }
}
