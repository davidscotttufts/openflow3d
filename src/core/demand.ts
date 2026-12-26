import { type DecisionContext, decisionContext } from './policy.js';
import { type Dist, checkDist, sample } from './dist.js';
import type { Station } from './equipment/station.js';
import type { Workstation } from './equipment/workstation.js';
import type { StorageAisle } from './equipment/storage.js';
import type { Load } from './load.js';
import type { Rng } from './rng.js';
import type { Simulation } from './simulation.js';
import { assertInteger, assertOneOf, assertPositive, checkPolicy, warnUnknownKeys } from './equipment/check.js';

// ---------------------------------------------------------------- rate profile

/**
 * An arrival rate that changes over the day: points of [hour, rate per hour],
 * joined by straight lines and repeated every `period` hours (default 24).
 * A single number is a constant rate. Hours must lie in [0, period] (a point
 * at `period` closes the day); a point at hour 30 of a 24-hour day would never
 * be reached, so it throws.
 */
export class RateProfile {
  private readonly pts: [number, number][];
  readonly period: number;
  readonly peak: number;

  constructor(points: number | [number, number][], period = 24) {
    if (!(Number.isFinite(period) && period > 0)) throw new RangeError(`RateProfile: period must be a positive number of hours, got ${period}`);
    this.period = period;
    if (typeof points === 'number') this.pts = [[0, points]];
    else {
      if (!Array.isArray(points)) throw new TypeError(`RateProfile: expected a rate per hour or a list of [hour, rate] points, got ${JSON.stringify(points)}`);
      if (!points.length) throw new Error('RateProfile needs at least one point');
      for (const p of points) if (!Array.isArray(p) || p.length !== 2) throw new TypeError(`RateProfile: each point must be [hour, rate], got ${JSON.stringify(p)}`);
      this.pts = [...points].sort((a, b) => a[0] - b[0]);
    }
    for (const [h, r] of this.pts) {
      if (!Number.isFinite(h)) throw new RangeError(`RateProfile: hour must be a finite number, got ${h}`);
      if (h < 0 || h > period) throw new RangeError(`RateProfile: hour ${h} is outside the period (0 to ${period} hours); it would never be reached`);
      if (!(Number.isFinite(r) && r >= 0)) throw new RangeError(`RateProfile: rate must be a non-negative finite number, got ${r} at hour ${h}`);
    }
    this.peak = Math.max(...this.pts.map((p) => p[1]));
  }

  /** Arrivals per hour at simulation time `t` (seconds). */
  rateAt(t: number): number {
    const pts = this.pts;
    if (pts.length === 1) return pts[0]![1];
    const h = (((t / 3600) % this.period) + this.period) % this.period;
    // The last point at or before h; before the first point, wrap to the previous day's last.
    let i = pts.length - 1;
    while (i >= 0 && pts[i]![0] > h) i--;
    if (i < 0) i = pts.length - 1;
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    let span = b[0] - a[0];
    let into = h - a[0];
    if (span <= 0) span += this.period; // wraps past midnight
    if (into < 0) into += this.period;
    return a[1] + ((b[1] - a[1]) * into) / span;
  }

  /**
   * Time of the next arrival after `t` (a Poisson process with this rate, by
   * thinning), or Infinity when the rate is 0 everywhere. However long a
   * stretch at rate 0 lasts, arrivals resume where the rate turns positive.
   */
  next(t: number, rng: Rng): number {
    if (this.peak <= 0) return Infinity;
    const meanGap = 3600 / this.peak;
    let x = t;
    for (let n = 0; ; n++) {
      // After many misses, jump over any stretch at rate 0: the gaps are memoryless, so this is exact
      // (and the first 100000 draws are as before, so runs that never got this far are unchanged).
      if (n >= 100000) x = this.zeroEnd(x);
      x += rng.exp(meanGap);
      if (rng.next() * this.peak <= this.rateAt(x)) return x;
    }
  }

  /** The end of the stretch at rate 0 that time `x` (seconds) is in, or `x` when the rate there is not 0. */
  private zeroEnd(x: number): number {
    const pts = this.pts;
    const P = this.period;
    for (let k = 0; k <= pts.length; k++) {
      const h = (((x / 3600) % P) + P) % P;
      let i = pts.length - 1;
      while (i > 0 && pts[i]![0] > h) i--;
      if (pts[i]![0] > h) i = pts.length - 1;
      const b = pts[(i + 1) % pts.length]!;
      if (pts[i]![1] > 0 || b[1] > 0) return x;
      const end = b[0] > h ? b[0] : b[0] + P;
      x += Math.max((end - h) * 3600, 1e-6);
    }
    return x;
  }
}

// ---------------------------------------------------------------- SKU mix

export interface SkuMix {
  /** Number of SKUs: a whole number, 1 or more. */
  count: number;
  /** Zipf exponent: 0 = all equally popular, 1 = classic long tail. A finite number. Default 1. */
  zipf?: number;
}

/** Draws SKU indexes (0-based) with a Zipf popularity curve. Throws on a bad `count` or `zipf`. */
export class SkuSampler {
  private readonly cdf: Float64Array;
  constructor(readonly mix: SkuMix) {
    if (!mix || typeof mix !== 'object') throw new TypeError(`SkuSampler: expected { count, zipf? }, got ${String(mix)}`);
    if (!(Number.isInteger(mix.count) && mix.count >= 1)) throw new RangeError(`SkuSampler: count must be a whole number, 1 or more, got ${mix.count}`);
    if (mix.zipf !== undefined && !(typeof mix.zipf === 'number' && Number.isFinite(mix.zipf))) throw new RangeError(`SkuSampler: zipf must be a finite number, got ${mix.zipf}`);
    const n = mix.count;
    const s = mix.zipf ?? 1;
    this.cdf = new Float64Array(n);
    let total = 0;
    for (let i = 0; i < n; i++) {
      total += 1 / (i + 1) ** s;
      this.cdf[i] = total;
    }
    for (let i = 0; i < n; i++) this.cdf[i]! /= total;
  }

  draw(rng: Rng): number {
    const u = rng.next();
    let lo = 0;
    let hi = this.cdf.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.cdf[mid]! < u) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
}

/** The default SKU name for index i: SKU-0001, SKU-0002, ... */
export const skuName = (i: number): string => `SKU-${String(i + 1).padStart(4, '0')}`;

// ---------------------------------------------------------------- orders

export interface OrderLine {
  order: Order;
  sku: string;
  /** When the line was picked, once it has been. */
  pickedAt?: number;
}

export interface Order {
  id: number;
  /** Id of the `OrderStream` it came from. Each stream numbers its orders from 1. */
  stream?: string;
  /** Its number in the system it was imported from, e.g. "SO-1042". */
  ref?: string;
  createdAt: number;
  lines: OrderLine[];
  completedAt?: number;
}

export interface OrderStreamOptions {
  id?: string;
  /** Orders per hour: a constant or a daily profile of [hour, orders per hour]. */
  rate: number | [number, number][];
  /** Lines per order (rounded to a whole number, at least 1). Checked like any `Dist`. Default 1. */
  lines?: Dist;
  skus: SkuMix;
  /** SKU name for an index. Default SKU-0001 style. */
  skuName?: (i: number) => string;
  /** Called with each new order. */
  onOrder: (order: Order, sim: Simulation) => void;
  /** Stop after this many orders: a whole number, 1 or more. Default unlimited. */
  limit?: number;
}

/** Creates customer orders over time, each with lines drawn from a SKU mix. */
export class OrderStream {
  readonly id: string;
  readonly profile: RateProfile;
  private readonly sampler: SkuSampler;
  private n = 0;
  /** Generator for this stream's draws: `sim.rngFor('demand:<id>')` (`sim.rng` with `streams: 'shared'`). */
  readonly rng: Rng;

  constructor(
    readonly sim: Simulation,
    private readonly opts: OrderStreamOptions,
  ) {
    this.id = opts.id ?? 'orders';
    warnUnknownKeys((m) => sim.warn(m), `OrderStream "${this.id}"`, opts, ['id', 'rate', 'lines', 'skus', 'skuName', 'onOrder', 'limit']);
    if (!opts.skus) throw new Error(`OrderStream "${this.id}": skus is required ({ count, zipf? })`);
    if (typeof opts.onOrder !== 'function') throw new TypeError(`OrderStream "${this.id}": onOrder must be a function (called with each new order)`);
    if (opts.lines !== undefined) {
      const err = checkDist(opts.lines, { nonNegative: true });
      if (err) throw new RangeError(`OrderStream "${this.id}": lines ${err}`);
    }
    if (opts.limit !== undefined && !(Number.isInteger(opts.limit) && opts.limit >= 1)) throw new RangeError(`OrderStream "${this.id}": limit must be a whole number, 1 or more, got ${opts.limit}`);
    if (opts.skuName !== undefined && typeof opts.skuName !== 'function') throw new TypeError(`OrderStream "${this.id}": skuName must be a function`);
    this.rng = sim.rngFor(`demand:${this.id}`);
    this.profile = new RateProfile(opts.rate);
    this.sampler = new SkuSampler(opts.skus);
    this.scheduleNext();
  }

  get count(): number {
    return this.n;
  }

  private scheduleNext(): void {
    if (this.n >= (this.opts.limit ?? Infinity)) return;
    const from = this.sim.time;
    const next = () => {
      this.create();
      this.scheduleNext();
    };
    this.sim.atDrawn(() => [this.profile.next(from, this.rng), next]);
  }

  private create(): void {
    const sim = this.sim;
    const name = this.opts.skuName ?? skuName;
    const lineCount = Math.max(1, Math.round(sample(this.opts.lines ?? 1, this.rng)));
    const order: Order = { id: ++this.n, stream: this.id, createdAt: sim.time, lines: [] };
    for (let i = 0; i < lineCount; i++) order.lines.push({ order, sku: name(this.sampler.draw(this.rng)) });
    sim.metrics.mark(`${this.id}.created`, sim.time);
    sim.metrics.inc(`${this.id}.lines`, lineCount);
    sim.emit('ordered', order);
    this.opts.onOrder(order, sim);
  }
}

// ---------------------------------------------------------------- pick release

export interface PickReleaseOptions {
  id?: string;
  /** Where totes are stored. */
  storage: StorageAisle[];
  /**
   * Pick stations to send totes to. Workstations are accepted too (typed as `ReleaseTarget`): a tote goes to
   * `<id>.source` and keeps that `dest` until the workstation is finished with it, which counts as its line picked.
   */
  stations: Station[];
  /** Totes sent to a station and not yet picked (on the way or there), at most: a whole number, 1 or more. Default 3. */
  wip?: number;
  /**
   * Where a picked tote goes: `'any'` (default) clears its destination, so it takes the
   * first open exit back; `'origin'` sends it back to the aisle it came from, which a
   * layout with several aisles on one loop needs.
   */
  returnTo?: 'any' | 'origin';
  /**
   * How the built-in rule picks among aisles whose retrieval queues are equally
   * short (usually all of them, as retrievals start at once): `'rotate'`
   * (default) starts each choice at the aisle after the one that served the
   * last line, which spreads the work over the aisles that hold the item; `'first'` (the default in 1.0-rc.8 and earlier) takes
   * them in `storage` order, which concentrates work on the first aisles when
   * every aisle stocks every SKU. A `policy.aisles` overrides both.
   */
  aisleChoice?: 'first' | 'rotate';
  /** SKU of a tote. Default `load.data.sku`. */
  skuOf?: (load: Load) => string | undefined;
  /** How many lines from the front of the backlog to consider each time (avoids head-of-line blocking): a whole number, 1 or more. Default 20. Lines for a SKU with no tote in or on its way to its aisles are passed over (with a warning) and not counted. */
  lookahead?: number;
  /** Seconds between release passes: a finite number above 0. Default 1. */
  every?: number;
  /** Decisions to replace (docs/policies.md). */
  policy?: ReleasePolicy;
}

/** What an order release sends totes to (`PickReleaseOptions.stations`): a station, or a workstation's source port. */
export type ReleaseTarget = Station | Workstation;

/** Where a release sends a tote for `s`: a workstation's source port, or the station. */
const toId = (s: ReleaseTarget) => ('sourcePort' in s ? s.sourcePort.id : s.id);

/**
 * Decisions order release makes that a policy can take over. Return undefined
 * from either to use the built-in rule.
 */
export interface ReleasePolicy {
  /**
   * Which station gets the next line (a station id), or null to release nothing
   * more this pass. `stations` are the open ones under the WIP cap. Built-in: the
   * one with the fewest totes assigned.
   */
  station?(obs: { release: PickRelease; line: OrderLine; stations: { station: Station; assigned: number }[] }, ctx: DecisionContext): string | null | undefined;
  /** Which aisles to try for the line's tote, in order (aisle ids). Built-in: the shortest retrieval queue first. */
  aisles?(obs: { release: PickRelease; line: OrderLine; station: Station; aisles: StorageAisle[] }, ctx: DecisionContext): string[] | undefined;
}

/**
 * Turns order lines into tote retrievals for goods-to-person picking: each
 * line asks for a tote with its SKU, which is sent to the open station with the
 * fewest totes assigned. Picked totes go back to storage (their destination is
 * cleared, or set to the aisle it came from with `returnTo: 'origin'`). Work is redirected when a station or a shuttle level fails.
 *
 * Metrics: `<id>.lines` (picked), `orders.completed`, stat `orders.cycleTime`.
 */
/** Every PickRelease made on a simulation, for the sanity checks (internal: not exported from the package). */
const RELEASES = new WeakMap<Simulation, PickRelease[]>();
/** @internal The PickReleases made on `sim`, in the order made. */
export function releasesOf(sim: Simulation): readonly PickRelease[] {
  return RELEASES.get(sim) ?? [];
}

export class PickRelease {
  readonly id: string;
  readonly backlog: OrderLine[] = [];
  private ordersAdded = 0;
  private ordersDone = 0;
  private readonly wip = new Map<string, number>();
  private readonly lineOf = new Map<Load, OrderLine>();
  private readonly stationOf = new Map<Load, Station>();
  private readonly aisleOf = new Map<Load, StorageAisle>();
  /** Where the next aisle choice starts, unless `aisleChoice` is `'first'`. */
  private turn = 0;
  private readonly cap: number;
  private readonly skuOf: (l: Load) => string | undefined;
  /** The policy in use, if any (`PickReleaseOptions.policy`). */
  readonly policy: ReleasePolicy | null;
  private readonly ctx: Record<string, DecisionContext> = {};

  constructor(
    readonly sim: Simulation,
    private readonly opts: PickReleaseOptions,
  ) {
    if (!opts || typeof opts !== 'object') throw new TypeError(`PickRelease: options are required ({ storage, stations, ... })`);
    if (opts.id !== undefined && !(typeof opts.id === 'string' && opts.id)) throw new TypeError(`PickRelease: id must be a non-empty string, got ${JSON.stringify(opts.id)}`);
    this.id = opts.id ?? 'release';
    const id = this.id;
    warnUnknownKeys((m) => sim.warn(m), `PickRelease "${id}"`, opts, ['id', 'storage', 'stations', 'wip', 'returnTo', 'aisleChoice', 'skuOf', 'lookahead', 'every', 'policy']);
    if (!Array.isArray(opts.stations) || !opts.stations.length) throw new TypeError(`PickRelease "${id}": stations must be a non-empty list of stations, got ${opts.stations === undefined ? 'nothing' : JSON.stringify(opts.stations)}`);
    opts.stations.forEach((st, i) => {
      if (!st || typeof st.id !== 'string' || !(st.canAccept || 'sourcePort' in st)) throw new TypeError(`PickRelease "${id}": stations[${i}] is not a station`);
    });
    if (!Array.isArray(opts.storage)) throw new TypeError(`PickRelease "${id}": storage must be a list of storage aisles, got ${opts.storage === undefined ? 'nothing' : typeof opts.storage}`);
    opts.storage.forEach((a, i) => {
      if (!a || typeof (a as Partial<StorageAisle>).retrieveWhere !== 'function') throw new TypeError(`PickRelease "${id}": storage[${i}] is not a storage aisle`);
    });
    assertInteger(id, 'wip', opts.wip);
    assertInteger(id, 'lookahead', opts.lookahead);
    assertPositive(id, 'every', opts.every);
    assertOneOf(id, 'returnTo', opts.returnTo, ['any', 'origin'] as const);
    assertOneOf(id, 'aisleChoice', opts.aisleChoice, ['first', 'rotate'] as const);
    if (opts.skuOf !== undefined && typeof opts.skuOf !== 'function') throw new TypeError(`PickRelease "${id}": skuOf must be a function (load) => SKU`);
    const dup = opts.stations.find((st, i) => opts.stations.findIndex((o) => o.id === st.id) !== i);
    if (dup) throw new Error(`PickRelease "${id}": station "${dup.id}" is listed twice`);
    this.cap = opts.wip ?? 3;
    this.policy = checkPolicy((m) => sim.warn(m), `PickRelease "${id}"`, id, opts.policy, ['station', 'aisles']);
    this.skuOf = opts.skuOf ?? ((l) => l.data.sku as string | undefined);
    for (const st of opts.stations as ReleaseTarget[]) {
      this.wip.set(st.id, 0);
      if ('sourcePort' in st) {
        const was = st['srcDone'];
        st['srcDone'] = (l) => {
          was?.(l);
          this.onProcessed(st.id, l);
        };
      }
    }
    const list = RELEASES.get(sim);
    if (list) list.push(this);
    else RELEASES.set(sim, [this]);
    sim.on('processed', ({ station, load }) => this.onProcessed(station, load));
    sim.on('availability', ({ target, down }) => {
      if (down) this.onFailure(target);
      this.pass();
    });
    const tick = () => {
      this.pass();
      sim.schedule(opts.every ?? 1, tick);
    };
    sim.schedule(0, tick);
  }

  private context(point: string): DecisionContext {
    let c = this.ctx[point];
    if (!c) c = this.ctx[point] = decisionContext(this.sim, this.id, point);
    return c;
  }

  /** Orders given to it (`add`) and not yet completed: waiting for release, released or being picked. */
  get openOrders(): number {
    return this.ordersAdded - this.ordersDone;
  }

  /**
   * Add an order's lines to the backlog. The order needs a finite `createdAt`
   * and a non-empty list of `lines`, each `{ order, sku }` with `order` the
   * order itself (as `OrderStream` makes them); anything else throws.
   */
  add(order: Order): void {
    const bad = (field: string, want: string, got: unknown): never => {
      throw new TypeError(`PickRelease "${this.id}": add: ${field} must be ${want} (got ${typeof got === 'string' ? JSON.stringify(got) : String(got)})`);
    };
    if (!order || typeof order !== 'object') bad('the order', 'an object', order);
    if (!(typeof order.createdAt === 'number' && Number.isFinite(order.createdAt))) bad('createdAt', 'a finite number', order.createdAt);
    if (!Array.isArray(order.lines) || !order.lines.length) bad('lines', 'a non-empty list', order.lines);
    order.lines.forEach((l, i) => {
      if (!l || typeof l !== 'object') bad(`lines[${i}]`, 'an object', l);
      if (typeof l.sku !== 'string') bad(`lines[${i}].sku`, 'a string', l.sku);
      if (l.order !== order) bad(`lines[${i}].order`, 'the order itself', l.order);
    });
    if (order.completedAt === undefined) this.ordersAdded++;
    for (const line of order.lines) this.backlog.push(line);
    this.pass();
  }

  /** The stations it releases to, in order. */
  get stationIds(): string[] {
    return this.opts.stations.map((s) => s.id);
  }

  /** Totes assigned to a station and not yet picked. */
  assigned(stationId: string): number {
    return this.wip.get(stationId) ?? 0;
  }

  private openStations(): Station[] {
    return this.opts.stations.filter((s) => !s.down && s.open !== false);
  }

  /** SKUs of totes in or heading to its aisles, as of the last full look (`skusAt`). */
  private readonly skus = new Set<string | undefined>();
  private skusAt = NaN;
  /** Picked totes sent back toward storage, until they are in a slot again or leave the simulation. */
  private readonly returning = new Set<Load>();

  /**
   * True if a tote with this SKU is in one of the release's storage aisles or
   * on its way to one: retrieved for a line (it comes back once picked),
   * picked and heading back, or with an aisle as its destination. A tote that
   * has left for good (removed, or anywhere else) doesn't count. Asked only
   * for a line that couldn't be released; the full look over all loads runs
   * at most once per simulation time, and only when the totes out for picking
   * or on their way back don't settle it.
   */
  private stocked(sku: string): boolean {
    const sim = this.sim;
    const has = (l: Load) => {
      try {
        return this.skuOf(l) === sku;
      } catch {
        return false; // skuOf is written for totes; a load of another kind may not suit it.
      }
    };
    for (const l of this.lineOf.keys()) if (has(l)) return true;
    for (const l of this.returning) {
      if (sim.getLoad(l.id) !== l || ((this.opts.storage as unknown[]).includes(l.holder) && (l.holder as StorageAisle).locate(l)?.at === 'slot')) this.returning.delete(l);
      else if (has(l)) return true;
    }
    if (this.skusAt !== sim.time) {
      this.skusAt = sim.time;
      this.skus.clear();
      const aisles: unknown[] = this.opts.storage;
      for (const l of sim.loads)
        if (aisles.includes(l.holder) ? (l.holder as StorageAisle).heldFor(l) === undefined : (l.dest != null && this.opts.storage.some((a) => a.id === l.dest)))
          try {
            this.skus.add(this.skuOf(l));
          } catch {
            // as above
          }
    }
    if (this.skus.has(sku)) return true;
    sim.warn(`"${this.id}": no tote in or on its way to its aisles has SKU "${sku}"; its lines wait, passed over`);
    return false;
  }

  /**
   * Release as many lines as station capacity allows, looking at up to
   * `lookahead` lines from the front of the backlog. Lines for a SKU not in
   * stock (see `stocked`) are passed over and don't count toward the lookahead.
   */
  pass(): void {
    const stations = this.openStations();
    if (!stations.length || !this.backlog.length) return;
    const look = this.opts.lookahead ?? 20;
    let unstocked = 0;
    for (let i = 0; i - unstocked < look && i < this.backlog.length; ) {
      let st: Station | null = null;
      let least = Infinity;
      const viaPolicy = this.policy?.station
        ? this.policy.station(
            { release: this, line: this.backlog[i]!, stations: stations.filter((s) => (this.wip.get(s.id) ?? 0) < this.cap).map((s) => ({ station: s, assigned: this.wip.get(s.id) ?? 0 })) },
            this.context('station'),
          )
        : undefined;
      if (viaPolicy === null) return;
      if (viaPolicy !== undefined) {
        st = stations.find((s) => s.id === viaPolicy && (this.wip.get(s.id) ?? 0) < this.cap) ?? null;
        if (!st) throw new Error(`${this.id}: policy chose station "${viaPolicy}", which isn't open with room`);
      }
      // The open station with the fewest assigned totes.
      if (!st) for (const s of stations) {
        const w = this.wip.get(s.id) ?? 0;
        if (w < this.cap && w < least) {
          least = w;
          st = s;
        }
      }
      if (!st) return;
      const line = this.backlog[i]!;
      if (this.request(line, st)) this.backlog.splice(i, 1);
      else {
        if (!this.stocked(line.sku)) unstocked++;
        i++;
      }
    }
  }

  private request(line: OrderLine, st: Station): boolean {
    // The aisle with the shortest retrieval queue that has the SKU; ties starting at the aisle after the
    // last one that served a line, or (aisleChoice 'first') in storage order. Moving on past the aisle
    // that served, not by one each time, keeps the turns even when only some aisles hold the item.
    const all = this.opts.storage;
    let up = [...all].filter((a) => !a.down);
    if (this.opts.aisleChoice !== 'first' && up.length > 1) {
      const from = this.turn % all.length;
      const k = Math.max(0, up.findIndex((a) => all.indexOf(a) >= from));
      up = [...up.slice(k), ...up.slice(0, k)];
    }
    let aisles = up.sort((a, b) => a.pendingRetrievals().length - b.pendingRetrievals().length);
    const order = this.policy?.aisles?.({ release: this, line, station: st, aisles }, this.context('aisles'));
    if (order !== undefined) {
      if (!Array.isArray(order)) throw new TypeError(`${this.id}: policy.aisles must return a list of aisle ids`);
      for (const id of order) if (!this.opts.storage.some((a) => a.id === id)) throw new Error(`${this.id}: policy.aisles chose unknown aisle "${id}"`);
      // An aisle that is down is passed over, as the built-in rule does.
      aisles = order.map((id) => aisles.find((a) => a.id === id)).filter((a): a is StorageAisle => !!a);
    }
    for (const a of aisles) {
      const tote = a.retrieveWhere((l) => this.skuOf(l) === line.sku, toId(st));
      if (tote) {
        this.turn = all.indexOf(a) + 1;
        this.lineOf.set(tote, line);
        this.stationOf.set(tote, st);
        this.aisleOf.set(tote, a);
        this.wip.set(st.id, (this.wip.get(st.id) ?? 0) + 1);
        return true;
      }
    }
    return false;
  }

  private release(tote: Load): void {
    const st = this.stationOf.get(tote);
    if (st) this.wip.set(st.id, Math.max(0, (this.wip.get(st.id) ?? 0) - 1));
    this.stationOf.delete(tote);
    this.lineOf.delete(tote);
    this.aisleOf.delete(tote);
  }

  private onProcessed(stationId: string, tote: Load): void {
    const line = this.lineOf.get(tote);
    if (!line || this.stationOf.get(tote)?.id !== stationId) return;
    const sim = this.sim;
    line.pickedAt = sim.time;
    tote.dest = this.opts.returnTo === 'origin' ? (this.aisleOf.get(tote)?.id ?? null) : null;
    this.release(tote);
    this.returning.add(tote);
    sim.metrics.mark(`${this.id}.lines`, sim.time);
    const order = line.order;
    if (order.completedAt === undefined && order.lines.every((l) => l.pickedAt !== undefined)) {
      order.completedAt = sim.time;
      this.ordersDone++;
      sim.metrics.mark('orders.completed', sim.time);
      sim.metrics.stat('orders.cycleTime').add(sim.time - order.createdAt);
    }
    this.pass();
  }

  private onFailure(target: string): void {
    const sim = this.sim;
    const [id, part, idx] = target.split('/');
    for (const [tote, st] of [...this.stationOf]) {
      const line = this.lineOf.get(tote)!;
      const aisle = this.aisleOf.get(tote)!;
      const stationDown = st.id === id && !part;
      const levelDown = part === 'shuttle' && aisle.id === id && aisle.levelOf(tote) === Number(idx);
      const aisleDown = !part && aisle.id === id;
      if (stationDown) {
        // Send it to another open station, if one has room; it keeps its place.
        if (tote.holder === st || tote.holder === (st as ReleaseTarget as Workstation).sourcePort) continue; // already there: it finishes
        const alt = this.openStations().find((s) => (this.wip.get(s.id) ?? 0) < this.cap);
        if (alt) {
          this.wip.set(st.id, Math.max(0, (this.wip.get(st.id) ?? 0) - 1));
          this.wip.set(alt.id, (this.wip.get(alt.id) ?? 0) + 1);
          this.stationOf.set(tote, alt);
          tote.dest = toId(alt);
          sim.metrics.inc(`${this.id}.redirected`);
        }
      } else if ((levelDown || aisleDown) && aisle.cancelRetrieve(tote)) {
        // Not started yet: ask again for the same SKU elsewhere.
        tote.dest = null;
        this.release(tote);
        this.backlog.unshift(line);
        sim.metrics.inc(`${this.id}.reissued`);
      }
    }
  }
}
