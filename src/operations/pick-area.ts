import type { Order, OrderLine } from '../core/demand.js';
import { type Dist, checkDist, sample } from '../core/dist.js';
import type { FlowNode, Load, LoadInit, LoadSize } from '../core/load.js';
import { type Frame, type Pose, type Vec3, pose, toWorld } from '../core/math.js';
import type { Rng } from '../core/rng.js';
import type { Simulation } from '../core/simulation.js';
import { assertFinite, assertId, assertInteger, assertNode, assertNonNegative, assertOneOf, assertPair, assertPoint, assertPositive, assertSizes, assertType, warnUnknownKeys } from '../core/equipment/check.js';
import { Crew, type CrewTask } from '../core/equipment/crew.js';
import { orderKey } from './order-key.js';

/** A storage place in a pick area. */
export interface PickPlace {
  aisle: number;
  bay: number;
  /** 0: the rack on the side of the lower aisle numbers (−z in the area's frame); 1: the other. */
  side: 0 | 1;
  level: number;
}

export interface PickAreaOptions {
  id: string;
  /** Where the front cross-aisle meets the first aisle's centre line. */
  position: Vec3;
  /** Heading of the aisles in radians. Default 0: they run along +x, and follow each other along +z. */
  yaw?: number;
  /** Aisles people walk down, with a rack on either side. */
  aisles: number;
  /** Bays along each rack. */
  bays: number;
  /** Levels a picker reaches. Default 1. */
  levels?: number;
  /** Length of a bay in metres. Default 1.4. */
  bayPitch?: number;
  /** From one aisle's centre line to the next, in metres. Default 4. */
  aislePitch?: number;
  /** From a cross-aisle's centre line to the racks, in metres. Default 1.5. */
  crossAisle?: number;
  /** Who picks. Their walking speed is the crew's `speed`. */
  crew: Crew;
  /** Seconds to pick one line, once at its place. Default 12. */
  pickTime?: Dist;
  /** Seconds at the desk before a tour: take the list and an empty cart. Default 180. */
  setupTime?: number;
  /** Seconds at the desk after a tour: hand over what was picked. Default 20. */
  dropTime?: number;
  /** Where tours start and end, as an [x, z] offset in the area's frame. Default [-2, 0]. Keep x at 0 or below: in front of the racks. */
  desk?: [x: number, z: number];
  /** Orders picked on one tour, at most. A tour takes what is waiting when it starts. Default 1. */
  batch?: number;
  /**
   * Seconds to wait for a full batch before a picker is called: with fewer than
   * `batch` orders waiting, the call waits until the oldest of them has waited
   * this long (or the batch fills). Default 0: a picker is called at once.
   */
  batchWait?: number;
  /**
   * The way round: "serpentine" (default) goes through every aisle with a pick
   * in it, up one and down the next; "return" goes in and comes back out at the
   * front; "short" takes the shortest of those two and a nearest-next tour,
   * improved by swapping stops. It isn't proven to be the shortest possible.
   */
  route?: 'serpentine' | 'return' | 'short';
  /**
   * Where items are kept: "spread" (default) over the whole area, or "near":
   * lower SKU numbers, which sell most with `skus.zipf`, closest to the desk.
   * Places follow the number at the end of the SKU name.
   */
  slotting?: 'spread' | 'near';
  /** Where an item is kept, instead of `slotting`. */
  locate?: (sku: string) => PickPlace;
  /** Where each picked order goes, as one load. It waits at the desk until there is room. Default: nowhere. */
  output?: FlowNode;
  /** The load a picked order becomes, or a function that makes it. Default a 0.6 × 0.4 × 0.3 m tote. Its `data.order` is the order's id, and `data.orderStream` the stream it came from. */
  load?: LoadInit | ((order: Order) => LoadInit);
  /** Priority of its tours among the crew's tasks. Default 0. */
  priority?: number;
  /** Skill a picker must have. Default anyone. */
  needs?: string;
}

interface Stop {
  line: OrderLine;
  /** Its bay, in `picked`. */
  from: number;
  x: number;
  /** Aisle number. */
  a: number;
  /** The end of the aisle to leave it by for the next one. Default the nearer way round. */
  end?: 'front' | 'back';
}

const areas = new WeakMap<Simulation, PickArea[]>();

/** The pick areas of a simulation, in the order they were made. */
export function pickAreasOf(sim: Simulation): readonly PickArea[] {
  return areas.get(sim) ?? [];
}

/**
 * Person-to-goods picking: people walk (or ride) down rack aisles through a
 * pick list and bring the order back to a desk. Give it orders with `add`.
 *
 * Aisles have a cross-aisle at either end. People in the same aisle pass each
 * other freely: waiting for one another isn't modelled.
 *
 * Counters: `<id>.lines`, `<id>.tours`, and `orders.completed` as for
 * `PickRelease`; statistics `<id>.tourTime` (seconds from desk to desk),
 * `<id>.tourDistance` (metres), `<id>.tourLines` and `orders.cycleTime`.
 */
export class PickArea implements FlowNode {
  readonly id: string;
  readonly frame: Frame;
  readonly aisles: number;
  readonly bays: number;
  readonly levels: number;
  readonly bayPitch: number;
  readonly aislePitch: number;
  readonly crossAisle: number;
  readonly desk: readonly [number, number];
  /** Orders not yet on a tour, oldest first. */
  readonly backlog: Order[] = [];
  /** Generator for pick times: `sim.rngFor('picks:<id>')`. */
  readonly rng: Rng;
  private readonly crew: Crew;
  private readonly batch: number;
  private readonly batchWait: number;
  /** When each order in the backlog came, in the same order (for `batchWait`). */
  private readonly addedAt: number[] = [];
  /** A call to look again for a batch is scheduled. */
  private waiting = false;
  /** Picked orders' loads, waiting at the desk for room. */
  private readonly ready: LoadInit[] = [];
  private asked = 0;
  private open = 0;
  private near: number[] | null = null;
  private readonly step1: number;
  /** Lines picked so far from each bay: aisle by aisle, bay by bay, side 0 then 1. */
  private readonly picked: number[];

  constructor(
    readonly sim: Simulation,
    private readonly opts: PickAreaOptions,
  ) {
    const id = (this.id = assertId('PickArea', opts));
    warnUnknownKeys((m) => sim.warn(m), `PickArea "${id}"`, opts, ['id', 'position', 'yaw', 'aisles', 'bays', 'levels', 'bayPitch', 'aislePitch', 'crossAisle', 'crew', 'pickTime', 'setupTime', 'dropTime', 'desk', 'batch', 'batchWait', 'route', 'slotting', 'locate', 'output', 'load', 'priority', 'needs']);
    assertPoint(id, 'position', opts.position, true);
    assertFinite(id, 'yaw', opts.yaw);
    for (const k of ['aisles', 'bays'] as const) if (opts[k] === undefined) throw new TypeError(`"${id}": ${k} is required`);
    for (const k of ['aisles', 'bays', 'levels', 'batch'] as const) assertInteger(id, k, opts[k]);
    for (const k of ['bayPitch', 'aislePitch', 'crossAisle'] as const) assertPositive(id, k, opts[k]);
    for (const k of ['setupTime', 'dropTime'] as const) assertNonNegative(id, k, opts[k]);
    if (!(opts.crew instanceof Crew)) throw new TypeError(`"${id}": crew is required (a Crew)`);
    if (opts.pickTime !== undefined) {
      const err = checkDist(opts.pickTime, { nonNegative: true });
      if (err) throw new Error(`"${id}": pickTime ${err} (got ${JSON.stringify(opts.pickTime)})`);
    }
    assertPair(id, 'desk', opts.desk);
    if (opts.desk && opts.desk[0] > 0) throw new RangeError(`"${id}": desk must be in front of the racks, at x 0 or below (got ${opts.desk[0]})`);
    assertOneOf(id, 'route', opts.route, ['serpentine', 'return', 'short']);
    assertOneOf(id, 'slotting', opts.slotting, ['spread', 'near']);
    if (opts.locate !== undefined) assertType(id, 'locate', opts.locate, 'function');
    assertNode(id, 'output', opts.output, false);
    if (typeof opts.load !== 'function') assertSizes(id, 'load', opts.load);
    assertFinite(id, 'priority', opts.priority);
    if (opts.needs !== undefined && !opts.crew.hasSkill(opts.needs)) throw new Error(`"${id}": needs skill "${opts.needs}", which nobody in the crew "${opts.crew.id}" has`);
    this.frame = { origin: { ...opts.position }, yaw: opts.yaw ?? 0 };
    this.aisles = opts.aisles;
    this.bays = opts.bays;
    this.levels = opts.levels ?? 1;
    this.bayPitch = opts.bayPitch ?? 1.4;
    this.aislePitch = opts.aislePitch ?? 4;
    this.crossAisle = opts.crossAisle ?? 1.5;
    this.desk = opts.desk ?? [-2, 0];
    this.batch = opts.batch ?? 1;
    if (opts.batchWait !== undefined && !(typeof opts.batchWait === 'number' && opts.batchWait >= 0 && Number.isFinite(opts.batchWait))) throw new RangeError(`"${id}": batchWait must be a number of seconds, 0 or more (got ${String(opts.batchWait)})`);
    this.batchWait = opts.batchWait ?? 0;
    this.crew = opts.crew;
    // Steps of about 0.618 of the places, sharing no factor with them, reach each place once and spread neighbours out.
    const n = this.places;
    let k = Math.max(1, Math.round(n * 0.618));
    while (gcd(k, n) !== 1) k++;
    this.step1 = k;
    this.picked = Array.from({ length: this.aisles * this.bays * 2 }, () => 0);
    sim.add(this);
    areas.set(sim, [...pickAreasOf(sim), this]);
    this.rng = sim.rngFor(`picks:${id}`);
  }

  /** Storage places in the area. */
  get places(): number {
    return this.aisles * this.bays * 2 * this.levels;
  }

  /** Height of the racks in metres, as drawn. */
  get height(): number {
    return this.levels * 0.55 + 0.15;
  }

  /** Lines picked so far from each bay that any were picked from. */
  picksByBay(): { aisle: number; bay: number; side: 0 | 1; picks: number }[] {
    return this.picked.flatMap((picks, i) => (picks ? [{ aisle: Math.floor(i / 2 / this.bays), bay: Math.floor(i / 2) % this.bays, side: (i % 2) as 0 | 1, picks }] : []));
  }

  /** Orders given to it and not yet completed. */
  get openOrders(): number {
    return this.open;
  }

  get output(): FlowNode | undefined {
    return this.opts.output;
  }

  set output(n: FlowNode | undefined) {
    this.opts.output = n;
    this.sim.invalidateRoutes();
  }

  outlets(): readonly FlowNode[] {
    return this.opts.output ? [this.opts.output] : [];
  }

  /** Depth of a rack in metres, as drawn: the aisle between two racks is `aislePitch` less two of these. */
  get rackDepth(): number {
    return Math.min(1.1, this.aislePitch * 0.3);
  }

  /** Its racks, for the walk view. */
  solids(): { length: number; width: number; height: number; at: { x: number; y: number; z: number; yaw: number } }[] {
    const p = pose();
    return Array.from({ length: this.aisles + 1 }, (_, i) => {
      // The racks between two aisles, or the single one at either end.
      const one = i === 0 || i === this.aisles;
      const z = (i - 0.5) * this.aislePitch + (i === 0 ? this.rackDepth / 2 : i === this.aisles ? -this.rackDepth / 2 : 0);
      toWorld(this.frame, this.back / 2, 0, z, p);
      return { length: this.bays * this.bayPitch, width: this.rackDepth * (one ? 1 : 2), height: 2, at: { x: p.x, y: this.frame.origin.y, z: p.z, yaw: this.frame.yaw } };
    });
  }

  // It holds no loads; it is a node so renderers and inspectors can find it.
  canAccept(_load: LoadSize): boolean {
    return false;
  }

  accept(_load: Load): void {
    throw new Error(`PickArea "${this.id}" takes orders (add), not loads`);
  }

  poseOf(_load: Load, out: Pose): Pose {
    return out;
  }

  /** x of the cross-aisle at the back, in the area's frame. */
  get back(): number {
    return 2 * this.crossAisle + this.bays * this.bayPitch;
  }

  /** Where an item is kept. */
  locate(sku: string): PickPlace {
    if (this.opts.locate) {
      const p = this.opts.locate(sku);
      const ok = (v: number, n: number) => Number.isInteger(v) && v >= 0 && v < n;
      if (!p || !ok(p.aisle, this.aisles) || !ok(p.bay, this.bays) || !ok(p.side, 2) || !ok(p.level, this.levels)) throw new RangeError(`"${this.id}": locate("${sku}") gave ${JSON.stringify(p)}, which is no place in this area`);
      return p;
    }
    // The last run of digits (/(\d+)\D*$/ took time growing with the square of a long code's length).
    const runs = sku.match(/\d+/g);
    let n: number;
    if (runs) n = Math.max(0, Number(runs[runs.length - 1]) - 1);
    else {
      n = 0;
      for (let i = 0; i < sku.length; i++) n = (n * 31 + sku.charCodeAt(i)) % 2147483647;
    }
    n %= this.places;
    return this.place(this.opts.slotting === 'near' ? this.nearest()[n]! : (n * this.step1) % this.places);
  }

  private place(i: number): PickPlace {
    const level = i % this.levels;
    const j = (i - level) / this.levels;
    const side = (j % 2) as 0 | 1;
    const k = (j - side) / 2;
    return { aisle: Math.floor(k / this.bays), bay: k % this.bays, side, level };
  }

  /** Places by the walk from the desk to them. */
  private nearest(): number[] {
    if (!this.near) {
      const d = Array.from({ length: this.places }, (_, i) => {
        const p = this.place(i);
        return this.bayX(p.bay) + Math.abs(p.aisle * this.aislePitch - this.desk[1]);
      });
      this.near = d.map((_, i) => i).sort((a, b) => d[a]! - d[b]! || a - b);
    }
    return this.near;
  }

  private bayX(bay: number): number {
    return this.crossAisle + (bay + 0.5) * this.bayPitch;
  }

  /** Where a picker stands to pick at a place, in the world. */
  standAt(p: PickPlace): Vec3 {
    return this.world(this.bayX(p.bay), p.aisle * this.aislePitch);
  }

  private world(x: number, z: number): Vec3 {
    const w = toWorld(this.frame, x, 0, z, pose());
    return { x: w.x, y: w.y, z: w.z };
  }

  /** Give it an order to pick. */
  add(order: Order): void {
    if (!order || !Array.isArray(order.lines) || !order.lines.length) throw new TypeError(`"${this.id}": add needs an order with at least one line`);
    this.open++;
    this.backlog.push(order);
    this.addedAt.push(this.sim.time);
    this.ask();
  }

  /** Ask for a person for each tour the backlog needs. */
  private ask(): void {
    while (this.asked * this.batch < this.backlog.length) {
      // Fewer than a batch not yet on a tour: wait for more, until the oldest of them has waited batchWait.
      const first = this.asked * this.batch;
      if (this.batchWait > 0 && this.backlog.length - first < this.batch) {
        const due = this.addedAt[first]! + this.batchWait;
        if (this.sim.time < due - 1e-9) {
          if (!this.waiting) {
            this.waiting = true;
            this.sim.schedule(due - this.sim.time, () => {
              this.waiting = false;
              this.ask();
            });
          }
          return;
        }
      }
      this.asked++;
      const tour: { orders: Order[]; stops: Stop[]; began: number; metres: number } = { orders: [], stops: [], began: 0, metres: 0 };
      const base = { from: this.id, priority: this.opts.priority ?? 0, needs: this.opts.needs };
      /** Filled in when the tour begins, once its orders are known. */
      const about: { orders: string[] } = { orders: [] };
      let at: Stop | null = null; // null: at the desk
      const next = (): CrewTask => {
        const s = tour.stops.shift();
        const way = this.way(at, s ?? null);
        tour.metres += way.metres;
        at = s ?? null;
        if (!s)
          return {
            ...base,
            about,
            at: this.world(...this.desk),
            via: way.via,
            work: this.opts.dropTime ?? 20,
            onDone: () => this.finish(tour),
          };
        return {
          ...base,
          about: { order: orderKey(s.line.order), sku: s.line.sku },
          at: this.world(s.x, s.a * this.aislePitch),
          via: way.via,
          work: () => sample(this.opts.pickTime ?? 12, this.rng),
          onDone: () => {
            s.line.pickedAt = this.sim.time;
            this.picked[s.from]!++;
            this.sim.metrics.mark(`${this.id}.lines`, this.sim.time);
          },
          then: next,
        };
      };
      this.crew.request({
        ...base,
        about,
        at: this.world(...this.desk),
        work: this.opts.setupTime ?? 180,
        onArrive: () => {
          // Take what is waiting now, not when the tour was asked for.
          this.asked--;
          tour.began = this.sim.time;
          tour.orders = this.backlog.splice(0, this.batch);
          this.addedAt.splice(0, tour.orders.length);
          about.orders = tour.orders.map(orderKey);
          tour.stops = this.sequence(tour.orders.flatMap((o) => o.lines));
        },
        then: () => (tour.orders.length ? next() : null),
      });
    }
  }

  private finish(tour: { orders: Order[]; began: number; metres: number }): void {
    const { sim, id } = this;
    const m = sim.metrics;
    m.mark(`${id}.tours`, sim.time);
    m.stat(`${id}.tourTime`).add(sim.time - tour.began);
    m.stat(`${id}.tourDistance`).add(tour.metres);
    m.stat(`${id}.tourLines`).add(tour.orders.reduce((n, o) => n + o.lines.length, 0));
    for (const o of tour.orders) {
      this.open--;
      o.completedAt = sim.time;
      m.mark('orders.completed', sim.time);
      m.stat('orders.cycleTime').add(sim.time - o.createdAt);
      if (this.opts.output) {
        const made = typeof this.opts.load === 'function' ? this.opts.load(o) : this.opts.load;
        this.ready.push({ kind: 'tote', length: 0.6, width: 0.4, height: 0.3, ...made, data: { ...made?.data, order: o.ref ?? o.id, ...(o.stream !== undefined && { orderStream: o.stream }) } });
      }
    }
  }

  /** Hand picked orders on as there is room. */
  step(): void {
    const out = this.opts.output;
    while (out && this.ready.length) {
      const next = this.ready[0]!;
      if (!out.canAccept(next as LoadSize)) return;
      this.ready.shift();
      out.accept(this.sim.createLoad(next, this.id));
    }
  }

  /** The stops for these lines in walking order. */
  private sequence(lines: OrderLine[]): Stop[] {
    const stops = lines.map((line): Stop => {
      const p = this.locate(line.sku);
      return { line, from: (p.aisle * this.bays + p.bay) * 2 + p.side, x: this.bayX(p.bay), a: p.aisle };
    });
    const way = this.opts.route ?? 'serpentine';
    if (way === 'serpentine') return this.serpentine(stops);
    if (way === 'return') return this.inAndOut(stops);
    // Always the nearer way round: as short as either named route, or shorter.
    const tours = [this.serpentine(stops), this.inAndOut(stops), this.nearestNext(stops)].map((t) => this.improve(t.map(({ end: _, ...s }) => s)));
    return tours.reduce((a, b) => (this.length(b) < this.length(a) - 1e-9 ? b : a));
  }

  private byAisle(stops: Stop[]): Stop[][] {
    const rows = new Map<number, Stop[]>();
    for (const s of stops) rows.set(s.a, [...(rows.get(s.a) ?? []), s]);
    return [...rows.keys()].sort((a, b) => a - b).map((a) => rows.get(a)!.sort((p, q) => p.x - q.x));
  }

  private serpentine(stops: Stop[]): Stop[] {
    return this.byAisle(stops).flatMap((r, i) => (i % 2 ? r.reverse() : r).map((s): Stop => ({ ...s, end: i % 2 ? 'front' : 'back' })));
  }

  private inAndOut(stops: Stop[]): Stop[] {
    return this.byAisle(stops).flat().map((s): Stop => ({ ...s, end: 'front' }));
  }

  private nearestNext(stops: Stop[]): Stop[] {
    const left = [...stops];
    const out: Stop[] = [];
    let at: Stop | null = null;
    while (left.length) {
      let best = 0;
      for (let i = 1; i < left.length; i++) if (this.way(at, left[i]!).metres < this.way(at, left[best]!).metres - 1e-9) best = i;
      at = left.splice(best, 1)[0]!;
      out.push(at);
    }
    return out;
  }

  /** Turn round stretches of the tour while that makes it shorter. */
  private improve(t: Stop[]): Stop[] {
    let tour = t;
    let len = this.length(tour);
    for (let better = true, pass = 0; better && pass < 20; pass++) {
      better = false;
      for (let i = 0; i < tour.length - 1; i++)
        for (let j = i + 1; j < tour.length; j++) {
          const alt = [...tour.slice(0, i), ...tour.slice(i, j + 1).reverse(), ...tour.slice(j + 1)];
          const l = this.length(alt);
          if (l < len - 1e-9) {
            tour = alt;
            len = l;
            better = true;
          }
        }
    }
    return tour;
  }

  private length(t: Stop[]): number {
    let d = 0;
    for (let i = 0; i <= t.length; i++) d += this.way(t[i - 1] ?? null, t[i] ?? null).metres;
    return d;
  }

  /** The walk between two stops (null: the desk), along the aisles and round the end the first one says, else the nearer. */
  private way(from: Stop | null, to: Stop | null): { metres: number; via: Vec3[] } {
    const [dx, dz] = this.desk;
    if (from && to && from.a === to.a) return { metres: Math.abs(from.x - to.x), via: [] };
    const za = from ? from.a * this.aislePitch : dz;
    const zb = to ? to.a * this.aislePitch : dz;
    const xa = from ? from.x : dx;
    const xb = to ? to.x : dx;
    const front = Math.abs(xa) + Math.abs(xb);
    const back = from && to ? this.back - xa + (this.back - xb) : Infinity;
    const round = back < Infinity && (from?.end ? from.end === 'back' : back < front - 1e-9);
    const x = round ? this.back : 0;
    return { metres: (round ? back : front) + Math.abs(za - zb), via: [this.world(x, za), this.world(x, zb)] };
  }
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
