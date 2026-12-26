import { STATION_COST, type FlowNode, type Load, type LoadSize, stopOver } from '../load.js';
import { type Frame, type Pose, type Vec3, toWorld } from '../math.js';
import { BusyTracker } from '../metrics.js';
import type { Activity, Simulation } from '../simulation.js';
import { assertFinite, assertId, assertInteger, assertNode, assertNonNegative, assertOneOf, assertPair, assertPoint, assertPositive, checkTime, assertType, warnUnknownKeys } from './check.js';
import type { Crew } from './crew.js';

export interface StationOptions {
  id: string;
  /** Where the station stands. */
  position: Vec3;
  /** Heading in radians (from +x toward +z). Default 0. */
  yaw?: number;
  /** Loads processed at the same time: a whole number, 1 or more. Default 1. */
  capacity?: number;
  /**
   * Processing time in seconds: a constant or a function of the load
   * (required). A function must return a finite number ≥ 0; anything else
   * throws, naming the station and the load.
   */
  processTime: number | ((load: Load, sim: Simulation) => number);
  /** Where finished loads go. Without an output, finished loads are removed. */
  output?: FlowNode;
  /** Called when a load finishes processing, before release; set `load.dest` here. */
  onDone?: (load: Load, sim: Simulation) => void;
  /** Spacing between load positions at the station, in metres. Default 0.7. */
  slotPitch?: number;
  /**
   * Load positions across the station (local x); the rest go in rows along
   * local z. Use more than 1 for a buffer area. Default 1 (one line).
   */
  columns?: number;
  /** Who works here, for display: a person, or "none" for a machine. Default "human". */
  operator?: 'human' | 'none';
  /** Where the operator stands, in the station's frame as [x, z]. Default: just behind the table, on +x. */
  operatorAt?: [number, number];
  /**
   * A shared crew instead of a dedicated operator: each load waits until a crew
   * member has walked here, then is processed (the person works for the process
   * time). The station is then drawn without its own person.
   */
  crew?: Crew;
  /** Crew task priority for this station (higher first). Default 0. */
  crewPriority?: number;
  /** A skill the crew member must have to work here (`CrewOptions.skills`). */
  crewSkill?: string;
  /**
   * Seconds each load takes to move into its place before work starts (it
   * holds the place meanwhile). Adds to `entrySpeed`. A number, 0 or more.
   * Changes timing. Default: none (work starts as a load arrives).
   */
  entryTime?: number;
  /**
   * Speed in m/s at which each load moves into its place before work
   * starts: it takes its length / entrySpeed seconds (after `entryTime`).
   * A number above 0. Changes timing. Default: none.
   */
  entrySpeed?: number;
}

/**
 * A workstation: accepts up to `capacity` loads, holds each for its processing
 * time, then releases it to `output` as soon as there is room. Utilisation is
 * the fraction of time at least one load is being processed.
 */
export class Station implements FlowNode {
  readonly id: string;
  readonly frame: Frame;
  readonly capacity: number;
  private readonly processing: Load[] = [];
  private readonly finished: Load[] = [];
  readonly busy: BusyTracker;
  private served = 0;
  private servedAt: number;
  /** When false the station takes no new loads (for example, staff on a break). */
  open = true;
  private downFlag = false;
  /**
   * True while failed: takes no new loads; loads already here finish. Routing avoids it. Setting it directly works like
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
  private outputNode: FlowNode | undefined;
  /**
   * Where finished loads go (can be set after construction; routes are then
   * re-planned). Without one, they are removed.
   */
  get output(): FlowNode | undefined {
    return this.outputNode;
  }
  set output(n: FlowNode | undefined) {
    if (n === this.outputNode) return;
    assertNode(this.id, 'output', n, false);
    this.outputNode = n;
    this.sim.invalidateRoutes();
  }
  /** Spacing between load positions, in metres. */
  readonly slotPitch: number;
  /** Load positions across the station (local x). */
  readonly columns: number;
  /** Rows of load positions along local z. */
  readonly rows: number;
  /** Who works here, for display. */
  readonly operator: 'human' | 'none';
  /** Where the operator stands, in the station's frame as [x, z]. */
  readonly operatorAt: readonly [number, number];
  /** The shared crew that works here, if any. */
  readonly crew: Crew | null;

  constructor(
    readonly sim: Simulation,
    private readonly opts: StationOptions,
  ) {
    this.id = assertId('Station', opts);
    warnUnknownKeys((m) => sim.warn(m), `Station "${opts.id}"`, opts, ['id', 'position', 'yaw', 'capacity', 'processTime', 'output', 'onDone', 'slotPitch', 'columns', 'operator', 'operatorAt', 'crew', 'crewPriority', 'crewSkill', 'entryTime', 'entrySpeed']);
    assertPoint(opts.id, 'position', opts.position, true);
    assertFinite(opts.id, 'yaw', opts.yaw);
    assertInteger(opts.id, 'capacity', opts.capacity);
    if (typeof opts.processTime === 'number') assertNonNegative(opts.id, 'processTime', opts.processTime);
    else if (typeof opts.processTime !== 'function') throw new TypeError(`"${opts.id}": processTime is required: a number of seconds or a function of the load (got ${opts.processTime === undefined ? 'nothing' : typeof opts.processTime})`);
    assertInteger(opts.id, 'columns', opts.columns);
    assertOneOf(opts.id, 'operator', opts.operator, ['human', 'none'] as const);
    assertNode(opts.id, 'output', opts.output, false);
    assertFinite(opts.id, 'crewPriority', opts.crewPriority);
    assertPair(opts.id, 'operatorAt', opts.operatorAt);
    assertPositive(opts.id, 'slotPitch', opts.slotPitch);
    assertType(opts.id, 'onDone', opts.onDone, 'function');
    assertNonNegative(opts.id, 'entryTime', opts.entryTime);
    assertPositive(opts.id, 'entrySpeed', opts.entrySpeed);
    if (opts.crewSkill !== undefined && !opts.crew) sim.warn(`"${opts.id}": crewSkill does nothing without crew`);
    const c = opts.crew as Partial<Crew> | null | undefined;
    if (c !== undefined && typeof c?.request !== 'function') throw new TypeError(`"${opts.id}": crew must be a Crew`);
    if (opts.crew && opts.crewSkill !== undefined && !opts.crew.hasSkill(opts.crewSkill)) throw new Error(`"${opts.id}": crewSkill "${opts.crewSkill}" is a skill nobody in crew "${opts.crew.id}" has`);
    this.frame = { origin: { ...opts.position }, yaw: opts.yaw ?? 0 };
    this.capacity = opts.capacity ?? 1;
    this.outputNode = opts.output;
    this.slotPitch = opts.slotPitch ?? 0.7;
    this.columns = Math.max(1, Math.min(this.capacity, Math.floor(opts.columns ?? 1)));
    this.rows = Math.ceil(this.capacity / this.columns);
    this.operator = opts.operator ?? 'human';
    this.crew = opts.crew ?? null;
    this.operatorAt = opts.operatorAt ?? [Math.max(0.95, (this.columns * this.slotPitch) / 2 + 0.5), 0];
    this.busy = new BusyTracker(sim.time);
    this.servedAt = sim.time;
    sim.add(this);
  }

  /** Loads currently at the station (processing or waiting to leave). */
  get occupancy(): number {
    return this.processing.length + this.finished.length + this.entering;
  }

  /** Loads moving into their places (`entryTime`, `entrySpeed`), work not yet begun. */
  private entering = 0;

  /** Extra hops a route through a station counts: one is taken only when no other way leads to the destination. */
  readonly routeCost: number = STATION_COST;

  /**
   * Where loads go next, for routing by destination: its output, when the
   * simulation routes through stations (`SimulationOptions.routeThroughStations`);
   * otherwise none, and routing stops here.
   */
  outlets(): readonly FlowNode[] {
    return this.outputNode && this.sim.routeThroughStations ? [this.outputNode] : [];
  }

  canAccept(_load: LoadSize): boolean {
    return this.open && !this.down && this.occupancy < this.capacity;
  }

  private tight = false;

  /** Warn once when a load is too big for `slotPitch`, so it stands inside its neighbour. */
  private checkPitch(load: Load): void {
    const need = Math.max(this.columns > 1 ? load.length : 0, this.rows > 1 ? load.width : 0);
    if (need <= this.slotPitch + 1e-9) return;
    this.tight = true;
    this.sim.warn(`"${this.id}": loads ${+load.length.toFixed(2)} × ${+load.width.toFixed(2)} m overlap at a slotPitch of ${this.slotPitch} m. Results are not affected; to draw them apart, set slotPitch to ${+need.toFixed(2)} or more`);
  }

  /** Records of the work in hand, if anyone listens for them. */
  private acts: Map<Load, Activity> | undefined;

  /** The position each load holds, from when it arrives until it leaves. */
  private readonly slots = new Map<Load, number>();
  /** The position each load handed on held, so poseOf can still say where it left from (the 3D view's station-exit motion). */
  private readonly left = new WeakMap<Load, number>();

  accept(load: Load): void {
    const sim = this.sim;
    // The lowest free position; a load keeps it until it leaves, so loads don't shuffle.
    const used = new Set(this.slots.values());
    let k = 0;
    while (used.has(k)) k++;
    this.slots.set(load, k);
    if (!this.tight && this.slots.size > 1) this.checkPitch(load);
    load.holder = this;
    load.log(sim.time, this.id, 'enter');
    const es = this.opts.entrySpeed;
    const wait = (this.opts.entryTime ?? 0) + (es ? load.length / es : 0);
    if (wait) {
      this.entering++;
      sim.schedule(wait, () => {
        this.entering--;
        // Taken away while it moved in (removed from the simulation, or picked up elsewhere): free its place instead.
        if (load.holder !== this) {
          this.slots.delete(load);
          return;
        }
        this.start(load);
      });
    } else this.start(load);
  }

  /** Work on `load` begins. */
  private start(load: Load): void {
    const sim = this.sim;
    this.serverBusyTime();
    this.processing.push(load);
    const act = sim.begin(() => ({ kind: 'process', actor: this.id, place: this.id, load: load.id, began: sim.time }));
    if (act) (this.acts ??= new Map()).set(load, act);
    this.busy.set(sim.time, true);
    const pt = this.opts.processTime;
    const crew = this.crew;
    if (crew) {
      const at = toWorld(this.frame, this.operatorAt[0], 0, this.operatorAt[1], { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 });
      const asked = sim.time;
      crew.request({
        at: { x: at.x, y: 0, z: at.z },
        from: this.id,
        about: { load: load.id },
        priority: this.opts.crewPriority,
        needs: this.opts.crewSkill,
        work: (s) => (typeof pt === 'number' ? pt : checkTime(this.id, 'processTime', pt(load, s), ` (returned for load ${load.id})`)),
        onArrive: (s) => s.metrics.stat(`${this.id}.operatorWait`).add(s.time - asked),
        onDone: () => this.finish(load),
      });
      return;
    }
    const dur = typeof pt === 'number' ? pt : checkTime(this.id, 'processTime', pt(load, sim), ` (returned for load ${load.id})`);
    sim.schedule(dur, () => this.finish(load));
  }

  private finish(load: Load): void {
    const sim = this.sim;
    const i = this.processing.indexOf(load);
    const act = this.acts?.get(load);
    if (act) {
      act.ended = sim.time;
      this.acts!.delete(load);
    }
    this.serverBusyTime();
    if (i >= 0) this.processing.splice(i, 1);
    if (!this.processing.length) this.busy.set(sim.time, false);
    load.log(sim.time, this.id, 'processed');
    stopOver(sim, load, this.id);
    sim.metrics.mark(`${this.id}.processed`, sim.time);
    this.opts.onDone?.(load, sim);
    sim.emit('processed', { station: this.id, load });
    this.finished.push(load);
    this.release();
  }

  private release(): void {
    const out = this.output;
    while (this.finished.length) {
      const load = this.finished[0] as Load;
      if (!out) {
        this.finished.shift();
        this.slots.delete(load);
        this.sim.removeLoad(load);
        continue;
      }
      if (!out.canAccept(load)) return;
      this.finished.shift();
      // Hand over before letting go of the position, so the next holder can see where it was.
      out.accept(load);
      this.left.set(load, this.slots.get(load)!);
      this.slots.delete(load);
    }
  }

  step(): void {
    if (this.finished.length) this.release();
  }

  utilisation(): number {
    return this.busy.utilisation(this.sim.time);
  }

  /**
   * Server-seconds worked so far: each load in work counts, so a station of
   * capacity 4 with 2 loads in work adds 2 a second (`busy` counts 1 while any
   * works). Divided by capacity, the time its capacity was in use.
   */
  serverBusyTime(): number {
    const now = this.sim.time;
    this.served += this.processing.length * (now - this.servedAt);
    this.servedAt = now;
    return this.served;
  }

  /** Where `load` stands: its position in the grid; for a load handed on, the position it left from. */
  poseOf(load: Load, out: Pose): Pose {
    const idx = this.slots.get(load) ?? this.left.get(load) ?? 0;
    // A grid: `columns` across (x), rows along z.
    const pitch = this.slotPitch;
    const cols = this.columns;
    const x = ((idx % cols) - (cols - 1) / 2) * pitch;
    const z = (Math.floor(idx / cols) - (this.rows - 1) / 2) * pitch;
    return toWorld(this.frame, x, 0, z, out);
  }
}
