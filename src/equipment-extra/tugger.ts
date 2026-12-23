// Tugger (milk-run) trains: a tug pulling trailers round a fixed route, leaving
// its depot on a timetable or when full, stopping at every station on the way
// to drop the loads for it and pick up what waits there, and bringing those
// back to the depot. Checked against the milk-run relations in
// docs/equipment-extra.md (test/equipment-extra-tugger.test.ts).
import type { BusySource, FailableParts, FlowNode, Load, LoadInit } from '../core/load.js';
import { type Frame, type Pose, toWorld } from '../core/math.js';
import { BusyTracker } from '../core/metrics.js';
import type { Rng } from '../core/rng.js';
import type { Simulation } from '../core/simulation.js';
import { assertId, assertInteger, assertNonNegative, assertOneOf, assertPositive } from '../core/equipment/check.js';

/** A station on the route. */
export interface TuggerStopOptions {
  /** A name for it, unique on the route; loads with `data.stop` set to it are dropped here. Default `stop<k>`. */
  id?: string;
  /** The route point it stands at (index into `route`, not 0: that is the depot). */
  at: number;
  /** Share of the loads without a stop that are for this one. Default: all alike. */
  share?: number;
  /** Where dropped loads go. Without one they leave the model here. */
  output?: FlowNode;
  /** Seconds between loads waiting here to go back (empties, finished goods), drawn each time; leave out for none. */
  pickInterval?: (rng: Rng) => number;
  /** Loads that can wait here to go back. Default 20. */
  pickCapacity?: number;
}

export interface TuggerOptions {
  id: string;
  /** The route on the floor, [x, z] points in metres, closed back to the first, which is the depot. */
  route: [number, number][];
  /** m/s. Default 1.5. */
  speed?: number;
  /** Trains on the route. Default 1. */
  trains?: number;
  /** Trailers each tug pulls. Default 3. */
  trailers?: number;
  /** Loads per trailer. Default 4. */
  trailerCapacity?: number;
  /** Seconds a train stands at each stop, drawn each time. Default 30. */
  dwell?: (rng: Rng) => number;
  /** `"timetable"` (default): a train leaves every `interval` seconds, late if none is back; `"full"`: a train leaves once full, or after `interval` if it has a load. */
  departure?: 'timetable' | 'full';
  /** Seconds between departures (timetable), or the longest a train with loads waits to fill. Default 600. */
  interval?: number;
  /** Loads that can wait at the depot for a train. Default 50. */
  depotCapacity?: number;
  /** Where loads brought back go, at the depot. Without one they leave the model there. */
  returnTo?: FlowNode;
  stops: TuggerStopOptions[];
}

interface Stop {
  id: string;
  at: number;
  /** Metres along the route from the depot. */
  s: number;
  share: number;
  output?: FlowNode;
  pickInterval?: (rng: Rng) => number;
  pickCapacity: number;
  /** Loads waiting to go back. */
  waiting: Load[];
  /** Dropped loads waiting for the output to take them. */
  dropped: Load[];
}

interface Train {
  /** Loads aboard, by trailer. */
  trailers: Load[][];
  /** Metres along the route of the tug at t0, moving at `speed` while `moving`. */
  s0: number;
  t0: number;
  moving: boolean;
  atDepot: boolean;
  busy: BusyTracker;
  down: boolean;
  /** When it left the depot. */
  left: number;
}

/**
 * Tugger trains (experimental, `openflow3d/equipment-extra`) on a closed
 * route. Loads handed to the node wait at the depot (route point 0) and ride a
 * train to their stop.
 *
 * Statistics: `<id>.cycle` (depot to depot), `<id>.leadTime` (handed in to
 * dropped), `<id>.depotWait`, `<id>.ride` (aboard to dropped), `<id>.load`
 * (loads aboard on leaving). Counters: `<id>.departures`, `<id>.late`,
 * `<id>.delivered`, `<id>.picked`, `<id>.returned`. Each train is
 * `<id>/train/<i>`, busy while away from the depot.
 */
export class TuggerTrain implements FlowNode, BusySource, FailableParts {
  /** Its kind in the energy model (openflow3d/energy): "tugger". */
  readonly energyKind = 'tugger';
  readonly id: string;
  /** At the depot, heading along the first leg (for the "connected" sanity check). */
  readonly frame: Frame;
  /** Where loads are handed in, in `frame`: the depot. */
  readonly inputPoint: [number, number] = [0, 0];
  readonly route: [number, number][];
  /** Metres along the route to each point; the last entry is the whole loop. */
  readonly along: number[];
  readonly speed: number;
  readonly trailers: number;
  readonly trailerCapacity: number;
  readonly departure: 'timetable' | 'full';
  readonly interval: number;
  readonly depotCapacity: number;
  readonly stops: Stop[];
  readonly trains: Train[];
  /** Loads waiting at the depot, with the time each came. */
  readonly depot: Load[] = [];
  /** Loads brought back, waiting for `returnTo`. */
  readonly back: Load[] = [];
  /** Trains at the depot, first back first: the next to load and to leave. */
  private readonly yard: Train[] = [];
  returnTo?: FlowNode;
  private readonly dwell: (rng: Rng) => number;
  private readonly rng: Rng;
  private readonly came = new Map<Load, number>();
  private readonly boarded = new Map<Load, number>();
  private readonly stopOf = new Map<Load, Stop>();
  private nextDeparture = 0;
  private downFlag = false;
  /** Load-seconds aboard so far, and when last added to. */
  private aboardArea = 0;
  private aboardNow = 0;
  private aboardAt = 0;

  constructor(
    readonly sim: Simulation,
    opts: TuggerOptions,
  ) {
    this.id = assertId('TuggerTrain', opts);
    for (const k of ['trains', 'trailers', 'trailerCapacity', 'depotCapacity'] as const) assertInteger(opts.id, k, opts[k]);
    assertPositive(opts.id, 'speed', opts.speed);
    assertNonNegative(opts.id, 'interval', opts.interval);
    assertOneOf(opts.id, 'departure', opts.departure, ['timetable', 'full'] as const);
    const r = opts.route;
    if (!Array.isArray(r) || r.length < 2 || !r.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))) throw new Error(`"${this.id}": route must be at least two [x, z] points`);
    this.route = r.map((p) => [p[0], p[1]]);
    this.along = [0];
    for (let i = 1; i <= r.length; i++) {
      const a = r[i - 1]!;
      const b = r[i % r.length]!;
      this.along.push(this.along[i - 1]! + Math.hypot(b[0] - a[0], b[1] - a[1]));
    }
    if (!(this.length > 0)) throw new Error(`"${this.id}": route has no length`);
    const [x1, z1] = r[1]!;
    this.frame = { origin: { x: r[0]![0], y: 0, z: r[0]![1] }, yaw: Math.atan2(-(z1 - r[0]![1]), x1 - r[0]![0]) };
    this.speed = opts.speed ?? 1.5;
    this.trailers = opts.trailers ?? 3;
    this.trailerCapacity = opts.trailerCapacity ?? 4;
    this.departure = opts.departure ?? 'timetable';
    this.interval = opts.interval ?? 600;
    this.depotCapacity = opts.depotCapacity ?? 50;
    this.dwell = opts.dwell ?? (() => 30);
    this.returnTo = opts.returnTo;
    this.rng = sim.rngFor(`tugger:${this.id}`);
    if (!opts.stops?.length) throw new Error(`"${this.id}": needs at least one stop`);
    const seen = new Set<string>();
    this.stops = opts.stops
      .map((o, k) => {
        if (!Number.isInteger(o.at) || o.at < 1 || o.at >= r.length) throw new Error(`"${this.id}": stops[${k}].at must be a route point from 1 to ${r.length - 1} (0 is the depot)`);
        const id = o.id ?? `stop${k}`;
        if (seen.has(id)) throw new Error(`"${this.id}": two stops are called "${id}"`);
        seen.add(id);
        return { id, at: o.at, s: this.along[o.at]!, share: o.share ?? 1, output: o.output, pickInterval: o.pickInterval, pickCapacity: o.pickCapacity ?? 20, waiting: [], dropped: [] };
      })
      .sort((a, b) => a.s - b.s);
    const trains = opts.trains ?? 1;
    this.trains = Array.from({ length: trains }, () => ({ trailers: Array.from({ length: this.trailers }, () => []), s0: 0, t0: 0, moving: false, atDepot: true, busy: new BusyTracker(sim.time), down: false, left: 0 }));
    this.yard.push(...this.trains);
    sim.add(this);
    for (const st of this.stops) {
      const iv = st.pickInterval;
      if (!iv) continue;
      const rng = sim.rngFor(`tugger:${this.id}:${st.id}`);
      const next = () =>
        sim.schedule(Math.max(1e-6, iv(rng)), () => {
          if (st.waiting.length < st.pickCapacity) {
            const load = sim.createLoad({ kind: 'tote', length: 0.6, width: 0.4, height: 0.3, data: { from: st.id } }, this.id);
            load.holder = this;
            st.waiting.push(load);
          } else sim.metrics.inc(`${this.id}.${st.id}.full`);
          next();
        });
      next();
    }
    if (this.departure === 'timetable') {
      const tick = () => {
        this.nextDeparture = this.sim.time + this.interval;
        this.depart(true);
        sim.schedule(this.interval, tick);
      };
      sim.schedule(this.interval, tick);
    } else {
      this.nextDeparture = this.interval;
    }
  }

  // ------------------------------------------------------------ geometry

  /** Metres round the loop. */
  get length(): number {
    return this.along[this.along.length - 1]!;
  }

  /** The [x, z] point `s` metres along the route (wrapping round). */
  pointAt(s: number): [number, number] {
    const L = this.length;
    s = ((s % L) + L) % L;
    let i = 1;
    while (i < this.along.length - 1 && this.along[i]! < s) i++;
    const a = this.route[i - 1]!;
    const b = this.route[i % this.route.length]!;
    const seg = this.along[i]! - this.along[i - 1]!;
    const f = seg > 0 ? (s - this.along[i - 1]!) / seg : 0;
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  }

  /** Where train `i`'s tug is, in metres along the route. */
  trainAt(i: number, now = this.sim.time): number {
    const t = this.trains[i]!;
    return t.moving ? t.s0 + (now - t.t0) * this.speed : t.s0;
  }

  /** Loads train `i` can carry. */
  get capacity(): number {
    return this.trailers * this.trailerCapacity;
  }

  /** The mean number of loads aboard trains so far (for Little's law). */
  meanAboard(now = this.sim.time): number {
    return now > 0 ? (this.aboardArea + this.aboardNow * (now - this.aboardAt)) / now : 0;
  }

  /** Seconds one round takes with every stop's dwell at `dwell` seconds: length / speed + stops × dwell. */
  roundTime(dwell: number): number {
    return this.length / this.speed + this.stops.length * dwell;
  }

  // ------------------------------------------------------------ flow

  get down(): boolean {
    return this.downFlag;
  }
  set down(v: boolean) {
    if (v === this.downFlag) return;
    this.downFlag = v;
    this.sim.invalidateRoutes();
  }

  outlets(): readonly FlowNode[] {
    const out = this.stops.flatMap((s) => (s.output ? [s.output] : []));
    return this.returnTo ? [...out, this.returnTo] : out;
  }

  /** Where loads leave the node, for the "connected" sanity check: each stop's output at its stop, `returnTo` at the depot. */
  handoffs(): { to: FlowNode; x: number; z: number }[] {
    const out = this.stops.flatMap((s) => (s.output ? [{ to: s.output, x: this.route[s.at]![0], z: this.route[s.at]![1] }] : []));
    if (this.returnTo) out.push({ to: this.returnTo, x: this.route[0]![0], z: this.route[0]![1] });
    return out;
  }

  canAccept(): boolean {
    return !this.downFlag && this.depot.length < this.depotCapacity;
  }

  /** Loads waiting at the depot, and loads delivered (for the "requests waiting" sanity check). */
  backlog(): { what: string; count: number; served: number } {
    return { what: 'loads waiting at the depot', count: this.depot.length, served: this.sim.metrics.count(`${this.id}.delivered`) };
  }

  accept(load: Load): void {
    load.holder = this;
    load.log(this.sim.time, this.id, 'enter');
    this.stopOf.set(load, this.chooseStop(load));
    this.came.set(load, this.sim.time);
    this.depot.push(load);
    this.board();
    if (this.departure === 'full') this.depart(false);
  }

  /** The stop a load is for: `data.stop`, else the stop whose output is its `dest`, else drawn by share. */
  private chooseStop(load: Load): Stop {
    const named = load.data?.stop;
    if (typeof named === 'string') {
      const s = this.stops.find((x) => x.id === named);
      if (s) return s;
    }
    if (load.dest) {
      const s = this.stops.find((x) => x.output?.id === load.dest);
      if (s) return s;
    }
    const total = this.stops.reduce((a, s) => a + s.share, 0);
    let u = this.rng.next() * total;
    for (const s of this.stops) if ((u -= s.share) < 0) return s;
    return this.stops[this.stops.length - 1]!;
  }

  poseOf(load: Load, out: Pose): Pose {
    for (let i = 0; i < this.trains.length; i++) {
      const t = this.trains[i]!;
      for (let k = 0; k < t.trailers.length; k++) {
        const j = t.trailers[k]!.indexOf(load);
        if (j < 0) continue;
        const s = this.trainAt(i) - this.trailerOffset(k);
        const [x, z] = this.pointAt(s);
        const [x2, z2] = this.pointAt(s + 0.05);
        const yaw = Math.atan2(-(z2 - z), x2 - x);
        // Two by two along the trailer.
        const lx = (Math.floor(j / 2) - (this.trailerCapacity / 2 - 1) / 2) * 0.65;
        const lz = (j % 2 ? 1 : -1) * 0.3;
        out.x = x + Math.cos(yaw) * lx + Math.sin(yaw) * lz;
        out.y = 0.55;
        out.z = z - Math.sin(yaw) * lx + Math.cos(yaw) * lz;
        out.yaw = yaw;
        out.pitch = 0;
        return out;
      }
    }
    const d = this.depot.indexOf(load);
    if (d >= 0) return toWorld(this.frame, -1.5 - Math.floor(d / 3) * 0.7, 0, 1.5 + (d % 3) * 0.5, out);
    const b = this.back.indexOf(load);
    if (b >= 0) return toWorld(this.frame, -1.5 - Math.floor(b / 3) * 0.7, 0, -1.5 - (b % 3) * 0.5, out);
    for (const st of this.stops) {
      const w = st.waiting.indexOf(load);
      const k = w >= 0 ? w : st.dropped.indexOf(load);
      if (k < 0) continue;
      const [x, z] = this.route[st.at]!;
      out.x = x + 1.4 + Math.floor(k / 3) * 0.7;
      out.y = 0;
      out.z = z + (w >= 0 ? 1 : -1) * (0.8 + (k % 3) * 0.5);
      out.yaw = 0;
      out.pitch = 0;
      return out;
    }
    return toWorld(this.frame, 0, 0, 0, out);
  }

  /** Metres behind the tug of trailer `k`'s middle. */
  trailerOffset(k: number): number {
    return 1.6 + k * (0.7 * Math.ceil(this.trailerCapacity / 2) + 0.4) + (0.7 * Math.ceil(this.trailerCapacity / 2)) / 2;
  }

  busyTimes(now: number): Iterable<[string, number]> {
    return this.trains.map((t, i) => [`${this.id}/train/${i}`, t.busy.busyTime(now)] as [string, number]);
  }

  checkPart(part: string, index: number): string | null {
    return part === 'train' && Number.isInteger(index) && index >= 0 && index < this.trains.length ? null : `"${this.id}" has trains 0–${this.trains.length - 1}`;
  }

  /** A failed train finishes its round and stays at the depot until repaired. */
  setPartDown(_part: string, index: number, down: boolean): void {
    this.trains[index]!.down = down;
    if (!down && this.departure === 'full') this.depart(false);
  }

  step(): void {
    for (const st of this.stops) this.handOn(st.dropped, st.output);
    this.handOn(this.back, this.returnTo);
  }

  private handOn(queue: Load[], next: FlowNode | undefined): void {
    while (queue.length) {
      const load = queue[0]!;
      if (next) {
        if (!next.canAccept(load)) return;
        queue.shift();
        next.accept(load);
      } else {
        queue.shift();
        this.sim.removeLoad(load);
      }
    }
  }

  // ------------------------------------------------------------ trains

  private aboard(delta: number): void {
    const now = this.sim.time;
    this.aboardArea += this.aboardNow * (now - this.aboardAt);
    this.aboardAt = now;
    this.aboardNow += delta;
  }

  private count(t: Train): number {
    return t.trailers.reduce((a, l) => a + l.length, 0);
  }

  /** Put depot loads on the trains standing there, the next to leave first. */
  private board(): void {
    for (const t of this.yard) {
      if (t.down) continue;
      for (const tr of t.trailers)
        while (tr.length < this.trailerCapacity && this.depot.length) {
          const load = this.depot.shift()!;
          tr.push(load);
          this.boarded.set(load, this.sim.time);
          this.sim.metrics.stat(`${this.id}.depotWait`).add(this.sim.time - this.came.get(load)!);
          this.aboard(1);
        }
    }
  }

  /** Send a train off: on the timetable (`due`), or one that is full or has waited `interval`. */
  private depart(due: boolean): void {
    if (this.downFlag) return;
    const ready = this.yard.filter((t) => !t.down);
    if (due) {
      const t = ready[0];
      if (t) this.go(t);
      else {
        this.sim.metrics.inc(`${this.id}.late`);
        this.owed = true;
      }
      return;
    }
    for (const t of ready) {
      const n = this.count(t);
      if (n === this.capacity) this.go(t);
      else if (n > 0 && !t.moving) this.waitToFill(t);
    }
  }

  /** A timetabled departure missed: the next train back leaves at once. */
  private owed = false;
  private filling = new Set<Train>();

  private waitToFill(t: Train): void {
    if (this.filling.has(t)) return;
    this.filling.add(t);
    this.sim.schedule(this.interval, () => {
      this.filling.delete(t);
      if (t.atDepot && !t.down && !this.downFlag && this.count(t) > 0) this.go(t);
    });
  }

  private go(t: Train): void {
    this.filling.delete(t);
    this.yard.splice(this.yard.indexOf(t), 1);
    t.atDepot = false;
    t.left = this.sim.time;
    t.busy.set(this.sim.time, true);
    this.sim.metrics.inc(`${this.id}.departures`);
    this.sim.metrics.stat(`${this.id}.load`).add(this.count(t));
    let s = 0;
    const legs: (() => number)[] = [];
    const drive = (to: number) => () => {
      const d = (to - s) / this.speed;
      t.s0 = s;
      t.t0 = this.sim.time;
      t.moving = true;
      s = to;
      return d;
    };
    for (const st of this.stops) {
      legs.push(drive(st.s));
      legs.push(() => {
        t.moving = false;
        t.s0 = st.s;
        this.serve(t, st);
        return Math.max(0, this.dwell(this.rng));
      });
    }
    legs.push(drive(this.length));
    const run = () => {
      const leg = legs.shift();
      if (leg) return this.sim.schedule(leg(), run);
      this.home(t);
    };
    run();
  }

  /** At a stop: drop the loads for it, pick up what waits there. */
  private serve(t: Train, st: Stop): void {
    for (const tr of t.trailers)
      for (let j = tr.length - 1; j >= 0; j--) {
        const load = tr[j]!;
        if (this.stopOf.get(load) !== st) continue;
        tr.splice(j, 1);
        this.aboard(-1);
        const now = this.sim.time;
        this.sim.metrics.stat(`${this.id}.ride`).add(now - this.boarded.get(load)!);
        this.sim.metrics.stat(`${this.id}.leadTime`).add(now - this.came.get(load)!);
        this.sim.metrics.inc(`${this.id}.delivered`);
        this.boarded.delete(load);
        this.came.delete(load);
        this.stopOf.delete(load);
        load.log(now, this.id, `dropped at ${st.id}`);
        st.dropped.push(load);
      }
    for (const tr of t.trailers)
      while (tr.length < this.trailerCapacity && st.waiting.length) {
        const load = st.waiting.shift()!;
        tr.push(load);
        this.boarded.set(load, this.sim.time);
        this.aboard(1);
        this.sim.metrics.inc(`${this.id}.picked`);
      }
    this.step();
  }

  private home(t: Train): void {
    const now = this.sim.time;
    t.moving = false;
    t.s0 = 0;
    t.atDepot = true;
    this.yard.push(t);
    t.busy.set(now, false);
    this.sim.metrics.stat(`${this.id}.cycle`).add(now - t.left);
    // Loads picked on the way leave the train here.
    for (const tr of t.trailers) {
      for (const load of tr) {
        this.aboard(-1);
        this.sim.metrics.stat(`${this.id}.ride`).add(now - this.boarded.get(load)!);
        this.boarded.delete(load);
        this.sim.metrics.inc(`${this.id}.returned`);
        this.back.push(load);
      }
      tr.length = 0;
    }
    this.step();
    if (t.down) return;
    this.board();
    if (this.departure === 'timetable') {
      if (this.owed) {
        this.owed = false;
        this.go(t);
      }
    } else this.depart(false);
  }
}

/** For tests and docs: a load for stop `stop`. */
export function tuggerLoad(stop: string, extra: LoadInit = {}): LoadInit {
  return { kind: 'tote', length: 0.6, width: 0.4, height: 0.3, ...extra, data: { ...(extra.data ?? {}), stop } };
}
