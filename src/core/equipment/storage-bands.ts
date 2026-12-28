// Shuttles that serve several levels for a StorageAisle (`shuttle.levels` or `shuttle.bands`; docs/equipment.md,
// "Shuttles that serve several levels"). Kept out of storage.ts so the scripts that never need them stay as small as
// they were: importing this module registers it with `aisleExtensions` (and its checks with the scenario validator),
// and an aisle built with bands of more than one level hands its shuttle dispatching over to it. An aisle without
// those fields never reaches this code.
//
// Each band has `perBand` shuttles (default 1). Buffers, retrieval queues and the built-in rules stay per level: the
// aisle's per-level shuttle entries become views of the shuttle on that level (else the band's first), so
// `setShuttleDown(level)` and the failure target "<aisle>/shuttle/<level>" name the shuttle serving that level. A
// shuttle with no work on its level and work on another of its band changes level empty, by one of two ways:
// - `change: "lift"`: it books the aisle's lift (the first idle lift in index order; a waiting shuttle goes before
//   loads), drives to the front of its level while the lift comes, gets on (`changeTime`), rides to the other level and
//   gets off (`changeTime`);
// - `change: "climb"`: it climbs the rack where it stands (a trapezoid at `climbSpeed`, `climbAccel`), then latches
//   onto the new level (`changeTime`).
// With `changeLift` (and `change: "lift"`), a shuttle books a lift of its own at one end of the aisle instead, which
// carries shuttles only (bookings in the order they were made), and the aisle's lifts carry loads only.
// No two shuttles are ever on one level: each holds a lock on the level it is on and the one it is going to, and a
// climbing shuttle on every level it passes; a shuttle only picks a level whose locks are free.
import type { Load } from '../load.js';
import { BusyTracker } from '../metrics.js';
import { Mover } from '../motion.js';
import type { Simulation } from '../simulation.js';
import { SCENARIO_LIMITS } from '../../scenario/limits.js';
import { frontLaneCheck } from '../../scenario/aisle-checks.js';
import { AISLE_WORK_THRESHOLD, type AisleGroupLimits, type AisleLimits, type AisleTimeSplit, TimeSplit, aisleLimits } from './storage-limits.js';
import { type AisleShuttleBand, type AisleShuttleState, type HandlerSpec, StorageAisle, aisleExtensions } from './storage.js';

interface Lift { readonly mover: Mover; readonly busy: BusyTracker; readonly split: TimeSplit; readonly z?: number; active: boolean; down: boolean }
interface Shuttle { readonly mover: Mover; readonly busy: BusyTracker; readonly split: TimeSplit; retrieveQueue: Load[]; active: boolean; preferRetrieve: boolean; down: boolean }
interface Unit extends Shuttle, AisleShuttleBand {
  level: number;
  /** When it came to its level. */
  since: number;
  changes: number;
  readonly levels: number[];
  /** Its height while it climbs (`change: "climb"`). */
  readonly climb: Mover;
  /** Storages and retrievals it made (several shuttles in a band). */
  stored: number;
  retrieved: number;
}
/** A shuttle's booking of the lift: the level it goes to; `ready` once it is at the front of its level, `at` once the lift is there. */
interface Booking { u: Unit; to: number; ready: boolean; at: boolean; lift?: Lift }

/** The aisle's own members this module works with (private in storage.ts; read through this view only). */
interface Inner {
  sim: Simulation;
  id: string;
  levels: number;
  handoverX: number;
  slotOffset: number;
  bufferCapacity: number;
  shuttleSpec: HandlerSpec;
  liftList: Lift[];
  shuttleList: Shuttle[];
  inBuf: Load[][];
  outBuf: Load[][];
  outBufReserved: number[];
  claimed: Set<Load>;
  storedBy: number[];
  retrievedBy: number[];
  shuttleBands?: readonly AisleShuttleBand[];
  climbedTo?: (level: number) => number;
  frontLength: number;
  rackLength: number;
  liftSpec: HandlerSpec;
  liftX: number;
  levelY(level: number): number;
  shuttleStates(): AisleShuttleState[];
  shuttleLiftState(): { x: number; y: number } | null;
  walledIn(load: Load, level: number): boolean;
  dispatchShuttle(sh: Shuttle, level: number): void;
  liftDone(lift: Lift): void;
  liftOrder(): readonly Lift[];
  shuttleDone(sh: Shuttle): void;
  trackFront(): void;
  after(delay: number, fn: () => void): void;
  moveThen(m: Mover, target: number, fn: () => void): void;
  // replaced below
  dispatch(): void;
  dispatchLift(lift: Lift): void;
  limits(opts?: { margin?: number }): AisleLimits;
}

/** The bands, from the bottom: `levels` per shuttle, or the given ranges in order. */
function bandsOf(s: Partial<HandlerSpec>, n: number): number[][] {
  const k = s.levels ?? 1;
  const r = s.bands?.map(([f, t]) => [f, t] as const).sort((p, q) => p[0] - q[0]) ?? Array.from({ length: Math.ceil(n / k) }, (_, i) => [i * k, Math.min(n, (i + 1) * k) - 1] as const);
  return r.map(([f, t]) => Array.from({ length: t - f + 1 }, (_, i) => f + i));
}

const CHANGE_LIFT_KEYS = ['speed', 'accel', 'transferTime', 'position'];

/**
 * @internal The checks of an aisle shuttle's band fields, shared by the aisle and the scenario validator: `err` gets
 * a path after "shuttle" (".bands[1]") and a message.
 */
export function checkBands(s: Record<string, unknown>, levels: number, err: (at: string, m: string) => void): void {
  const n = Math.min(SCENARIO_LIMITS.maxLevels, Math.max(1, Math.floor(levels) || 1));
  const { levels: k, bands, change, changeTime: ct, climbSpeed, climbAccel, perBand } = s;
  if (k !== undefined && bands !== undefined) err('', 'give levels or bands, not both');
  const kOk = Number.isInteger(k) && (k as number) >= 1 && (k as number) <= n;
  if (k !== undefined && !kOk) err('.levels', `must be the levels each shuttle serves, a whole number from 1 to ${n} (the aisle's levels)`);
  let whole = bands === undefined;
  if (bands !== undefined) {
    if (!Array.isArray(bands) || !bands.length) err('.bands', 'must be a list of [from, to] level ranges, such as [[0, 3], [4, 7]]');
    else {
      const owner: number[] = [];
      whole = true;
      bands.forEach((b: unknown, j) => {
        const [f, t] = Array.isArray(b) ? (b as number[]) : [];
        if (!(Array.isArray(b) && b.length === 2 && Number.isInteger(f) && Number.isInteger(t) && f! >= 0 && f! <= t! && t! < n)) return (whole = false), err(`.bands[${j}]`, `must be [from, to]: whole level numbers, 0 ≤ from ≤ to ≤ ${n - 1}`);
        let told = false;
        for (let v = f!; v <= t!; v++)
          if (owner[v] === undefined) owner[v] = j;
          else if (!told) (told = true), (whole = false), err(`.bands[${j}]`, `overlaps band ${owner[v]} at level ${v}: each level has one shuttle`);
      });
      for (let v = 0; whole && v < n; v++) if (owner[v] === undefined) return err('.bands', `leave level ${v} unserved: the bands must cover every level, 0 to ${n - 1}`);
    }
  }
  if (change !== undefined && change !== 'lift' && change !== 'climb') err('.change', 'must be "lift" (riding the aisle\'s lift) or "climb" (climbing the rack)');
  if (ct !== undefined && !(typeof ct === 'number' && ct >= 0 && ct <= 3600)) err('.changeTime', 'must be seconds to get on or off the lift, or to latch onto a level, 0 to 3600');
  for (const [key, v, max, unit] of [['climbSpeed', climbSpeed, 20, 'm/s'], ['climbAccel', climbAccel, 50, 'm/s²']] as const) {
    if (v === undefined) continue;
    if (change !== 'climb') err(`.${key}`, 'only applies with change "climb"');
    else if (!(typeof v === 'number' && v > 0 && v <= max)) err(`.${key}`, `must be above 0 and at most ${max} ${unit}`);
  }
  const cl = s.changeLift;
  if (cl !== undefined) {
    if (change === 'climb') err('.changeLift', 'is a lift for shuttles that change level by lift; a climbing shuttle (change "climb") uses none: leave one of them out');
    else if (k === undefined && bands === undefined) err('.changeLift', 'only applies with levels or bands (shuttles that change level)');
    if (!(cl !== null && typeof cl === 'object' && !Array.isArray(cl))) err('.changeLift', 'must be { speed?, accel?, transferTime?, position? }');
    else {
      const c = cl as Record<string, unknown>;
      for (const key of Object.keys(c)) if (!CHANGE_LIFT_KEYS.includes(key)) err(`.changeLift.${key}`, `is not a changeLift field (${CHANGE_LIFT_KEYS.join(', ')})`);
      for (const [key, max, unit] of [['speed', 20, 'm/s'], ['accel', 50, 'm/s²']] as const) {
        const v = c[key];
        if (v !== undefined && !(typeof v === 'number' && v > 0 && v <= max)) err(`.changeLift.${key}`, `must be above 0 and at most ${max} ${unit}`);
      }
      const tt = c.transferTime;
      if (tt !== undefined && !(typeof tt === 'number' && tt >= 0 && tt <= 3600)) err('.changeLift.transferTime', 'must be seconds to get on or off the shuttle lift, 0 to 3600');
      if (c.position !== undefined && c.position !== 'front-end' && c.position !== 'far-end') err('.changeLift.position', 'must be "front-end" (by the aisle\'s lifts) or "far-end" (beyond the rack\'s far end)');
    }
  }
  // (without levels or bands, a band is one level)
  if (Number.isInteger(perBand) && (perBand as number) > 1 && k === undefined && bands === undefined) err('.perBand', 'needs levels or bands');
  else if (perBand !== undefined && (k === undefined || kOk) && whole) {
    // the smallest band: shuttles in a band can't outnumber its levels (one shuttle on a level at a time)
    const most = Math.min(...bandsOf({ levels: k as number | undefined, bands: bands as [number, number][] | undefined }, n).map((b) => b.length));
    if (!(Number.isInteger(perBand) && (perBand as number) >= 1 && (perBand as number) <= most)) err('.perBand', `must be the shuttles in each band, a whole number from 1 to ${most} (the levels of the smallest band: never two shuttles on one level)`);
  }
}

/** Give `a` banded shuttles: `perBand` per band in `s`, changing level by the aisle's lift or by climbing. */
function installBands(a: StorageAisle, s: Partial<HandlerSpec>): void {
  const A = a as unknown as Inner;
  const { sim, id } = A;
  checkBands(s as Record<string, unknown>, A.levels, (at, m) => {
    throw new Error(`"${id}": shuttle${at} ${m}`);
  });
  const bands = bandsOf(s, A.levels);
  // a shuttle per level: today's aisle, untouched
  if (bands.every((b) => b.length < 2)) return;
  // changeTime: 5 s to get on or off the lift, or to latch onto a level, unless given (an assumption; docs/defaults.md)
  const ct = s.changeTime ?? 5, t0 = sim.time;
  const climbing = s.change === 'climb', perBand = s.perBand ?? 1;
  // climbing: 1 m/s and 1 m/s² unless given (assumptions; docs/defaults.md)
  const climbSpec = { speed: s.climbSpeed ?? 1, accel: s.climbAccel ?? 1 };
  const units: Unit[] = bands.flatMap((levels) =>
    Array.from({ length: perBand }, (_, j) => ({
      mover: new Mover(A.handoverX, A.shuttleSpec), busy: new BusyTracker(t0), split: new TimeSplit(t0), retrieveQueue: [], active: false, preferRetrieve: true, down: false,
      levels, band: [levels[0]!, levels.at(-1)!] as const, level: levels[j]!, since: t0, changes: 0, climb: new Mover(A.levelY(levels[j]!), climbSpec), stored: 0, retrieved: 0,
    })),
  );
  A.shuttleBands = units;
  /** The shuttle holding each level's lock: on it, going to it, or (climbing) passing it. */
  const lock: (Unit | undefined)[] = [];
  for (const u of units) lock[u.level] = u;
  /** The band's first shuttle, for a level none is on. */
  const home: Unit[] = [];
  units.forEach((u) => u.levels.forEach((v) => (home[v] ??= u)));
  const who = (v: number) => lock[v] ?? home[v]!;
  // With several shuttles in a band, a level's busy time is the time a shuttle worked there (a level change counted
  // on the level it goes to), so the levels' figures add up to the shuttles' (energy, utilisation KPIs).
  const levelBusy = perBand > 1 ? Array.from({ length: A.levels }, () => new BusyTracker(t0)) : null;
  // Each level's entry: its own retrieval queue, the rest the shuttle serving it.
  A.shuttleList.forEach((_, v) => {
    const sh = { retrieveQueue: [] };
    for (const k of ['mover', 'busy', 'split', 'active', 'preferRetrieve', 'down'] as const) if (k !== 'busy' || !levelBusy) Object.defineProperty(sh, k, { get: () => who(v)[k], set: (x: never) => ((who(v) as Record<typeof k, unknown>)[k] = x), enumerable: true });
    if (levelBusy) {
      const lb = levelBusy[v]!;
      const busy = { set: (t: number, b: boolean) => (lb.set(t, b), who(v).busy.set(t, b)), busyTime: (t: number) => lb.busyTime(t), utilisation: (t: number) => lb.utilisation(t) };
      Object.defineProperty(sh, 'busy', { get: () => busy, enumerable: true });
    }
    A.shuttleList[v] = sh as unknown as Shuttle;
  });
  // Each shuttle's own storages and retrievals: a level's count moves only when the shuttle on it finishes a task.
  const seenStored = A.storedBy.slice(), seenRetrieved = A.retrievedBy.slice();
  if (perBand > 1) {
    const done = A.shuttleDone;
    A.shuttleDone = (sh) => {
      const v = A.shuttleList.indexOf(sh);
      if (v >= 0) {
        const u = who(v);
        u.stored += A.storedBy[v]! - seenStored[v]!;
        u.retrieved += A.retrievedBy[v]! - seenRetrieved[v]!;
        seenStored[v] = A.storedBy[v]!;
        seenRetrieved[v] = A.retrievedBy[v]!;
      }
      done.call(A, sh);
    };
  }
  const y = (v: number) => A.levelY(v) + A.slotOffset;
  // When each load to store reached its level's in-buffer and each retrieval was asked for.
  const seen = new WeakMap<Load, number>();
  const stamp = (q: Load[]) => (q.push = (...ls) => (ls.forEach((l) => seen.set(l, sim.time)), Array.prototype.push.apply(q, ls)));
  A.inBuf.forEach(stamp);
  A.shuttleList.forEach((sh) => stamp(sh.retrieveQueue));
  /**
   * Since when the oldest work on level v has waited that its shuttle could start now (a load to store, or the first
   * request it can serve: room in the out-buffer, not walled in); Infinity when there is none.
   */
  const oldest = (v: number) => {
    const l = A.inBuf[v]!.find((x) => !A.claimed.has(x));
    const r = A.outBuf[v]!.length + A.outBufReserved[v]! < A.bufferCapacity ? A.shuttleList[v]!.retrieveQueue.find((x) => !A.walledIn(x, v)) : undefined;
    return Math.min(l ? (seen.get(l) ?? 0) : Infinity, r ? (seen.get(r) ?? 0) : Infinity);
  };
  /** The levels from v to w (both included). */
  const span = (v: number, w: number) => Array.from({ length: Math.abs(w - v) + 1 }, (_, i) => Math.min(v, w) + i);
  /** True when u may go to level w: nobody else holds its lock (climbing: nor any level on the way). */
  const open = (u: Unit, w: number) => (climbing ? span(u.level, w) : [w]).every((x) => !lock[x] || lock[x] === u);
  const queue: Booking[] = [];
  // The lift for shuttles only (`changeLift`): at one end of the aisle, starting at the lowest level; the aisle's lift
  // speed and accel and `changeTime` unless given. A shuttle drives to the front (its handover) or to the rack's far end.
  const cs = climbing ? undefined : s.changeLift;
  const cl: Lift | undefined = cs && { mover: new Mover(y(0), { speed: cs.speed ?? A.liftSpec.speed, accel: cs.accel ?? A.liftSpec.accel }), busy: new BusyTracker(t0), split: new TimeSplit(t0), active: false, down: false };
  const clTime = cs?.transferTime ?? ct, clX = cs?.position === 'far-end' ? A.frontLength + A.rackLength : A.handoverX;
  const clQueue: Booking[] = [];
  const liftSeconds = A.liftList.map(() => 0), since = A.liftList.map(() => NaN);
  const climbed: number[] = [];
  let changes = 0;
  if (climbing) A.climbedTo = (v) => climbed[v] ?? 0;

  /** The lift each shuttle riding one is on (from getting on until it is off), for drawing. */
  const riding = new Map<Unit, Lift>();
  A.shuttleStates = () => {
    const t = sim.time;
    return units.map((u) => {
      const l = riding.get(u);
      if (l) return { x: l === cl ? clX : A.liftX, y: l.mover.positionAt(t) - A.slotOffset, z: l.z ?? 0, level: u.level };
      return { x: u.mover.positionAt(t), y: climbing ? u.climb.positionAt(t) : A.levelY(u.level), z: 0, level: u.level };
    });
  };
  if (cl) A.shuttleLiftState = () => ({ x: clX, y: cl.mover.positionAt(sim.time) - A.slotOffset });

  /** u has arrived at level `to`. */
  const arrive = (u: Unit, to: number) => {
    riding.delete(u);
    u.level = to;
    u.since = sim.time;
    u.changes++;
    changes++;
    u.active = false;
    u.busy.set(sim.time, false);
    levelBusy?.[to]!.set(sim.time, false);
    u.split.set(sim.time, 'starved');
  };

  /** The lift (when it has come for a shuttle and the shuttle is at the front): on, across, off. */
  const board = (b: Booking): boolean => {
    if (!b.ready || !b.at) return false;
    const { u, lift } = b;
    const own = lift === cl, on = own ? clTime : ct;
    if (own) {
      cl!.busy.set(sim.time, true);
      cl!.split.set(sim.time, 'busy');
    } else if (!(since[A.liftList.indexOf(lift!)]! >= 0)) {
      // a load lift that waited at the level for the shuttle: busy again, moving it
      since[A.liftList.indexOf(lift!)] = sim.time;
      lift!.busy.set(sim.time, true);
      lift!.split.set(sim.time, 'busy');
    }
    u.busy.set(sim.time, true);
    levelBusy?.[b.to]!.set(sim.time, true);
    u.split.set(sim.time, 'busy');
    // it leaves its level as it gets on
    if (lock[u.level] === u) lock[u.level] = undefined;
    riding.set(u, lift!);
    A.after(on, () =>
      A.moveThen(lift!.mover, y(b.to), () =>
        A.after(on, () => {
          if (own) {
            cl!.active = false;
            cl!.busy.set(sim.time, false);
            cl!.split.set(sim.time, 'starved');
            arrive(u, b.to);
            toShuttleLift();
            return A.dispatch();
          }
          const i = A.liftList.indexOf(lift!);
          liftSeconds[i]! += sim.time - since[i]!;
          since[i] = NaN;
          arrive(u, b.to);
          A.liftDone(lift!);
        }),
      ),
    );
    return true;
  };

  // A lift serves a waiting shuttle before loads, bookings in the order they were made.
  const loads = A.dispatchLift;
  A.dispatchLift = (lift) => {
    const b = queue.shift();
    if (!b) return loads.call(A, lift);
    b.lift = lift;
    lift.active = true;
    lift.busy.set(sim.time, true);
    lift.split.set(sim.time, 'busy');
    since[A.liftList.indexOf(lift)] = sim.time;
    A.moveThen(lift.mover, y(b.u.level), () => {
      b.at = true;
      if (!board(b)) {
        // there before the shuttle: waiting for it, as the lift for shuttles only does (not moving shuttles)
        const i = A.liftList.indexOf(lift);
        liftSeconds[i]! += sim.time - since[i]!;
        since[i] = NaN;
        lift.busy.set(sim.time, false);
        lift.split.set(sim.time, 'waiting');
      }
    });
  };

  /** The lift for shuttles only takes the oldest booking, if it is idle: to the shuttle's level, then (once the shuttle is there) on, across, off. */
  const toShuttleLift = () => {
    if (!cl || cl.active) return;
    const b = clQueue.shift();
    if (!b) return;
    b.lift = cl;
    cl.active = true;
    cl.busy.set(sim.time, true);
    cl.split.set(sim.time, 'busy');
    A.moveThen(cl.mover, y(b.u.level), () => {
      b.at = true;
      if (!board(b)) {
        // there before the shuttle: waiting for it
        cl.busy.set(sim.time, false);
        cl.split.set(sim.time, 'waiting');
      }
    });
  };

  /** Climb the rack where it stands, from its level to `to`, then latch on (`changeTime`). */
  const climb = (u: Unit, to: number) => {
    const from = u.level, path = span(from, to);
    for (const x of path) lock[x] = u;
    u.active = true;
    u.busy.set(sim.time, true);
    levelBusy?.[to]!.set(sim.time, true);
    u.split.set(sim.time, 'busy');
    A.moveThen(u.climb, A.levelY(to), () =>
      A.after(ct, () => {
        for (const x of path) if (x !== to && lock[x] === u) lock[x] = undefined;
        const up = A.levelY(to) - A.levelY(from);
        if (up > 0) climbed[to] = (climbed[to] ?? 0) + up;
        arrive(u, to);
        A.dispatch();
      }),
    );
  };

  /** An idle shuttle: work on its level; else to the level of its band with the oldest work whose locks are free. */
  const next = (u: Unit) => {
    const v = u.level, here = oldest(v);
    // the level of its band whose work has waited longest (ties: the nearer, then the lower)
    let to = -1, first = Infinity;
    for (const w of u.levels) {
      const o = w === v || !open(u, w) ? Infinity : oldest(w);
      if (o < first || (o === first && o < Infinity && Math.abs(w - v) < Math.abs(to - v))) (first = o), (to = w);
    }
    // It stays while its level has work that was waiting when it came, or work older than any elsewhere (served
    // as a batch, oldest level next: no level waits for ever, and it doesn't change level for every load).
    if (here <= u.since || here <= first || to < 0) return A.dispatchShuttle(A.shuttleList[v]!, v);
    if (climbing) return climb(u, to);
    lock[to] = u;
    const b: Booking = { u, to, ready: false, at: false };
    u.active = true;
    u.busy.set(sim.time, true);
    levelBusy?.[v]!.set(sim.time, true);
    u.split.set(sim.time, 'busy');
    (cl ? clQueue : queue).push(b);
    A.moveThen(u.mover, cl ? clX : A.handoverX, () => {
      b.ready = true;
      levelBusy?.[v]!.set(sim.time, false);
      if (!board(b)) {
        u.busy.set(sim.time, false);
        u.split.set(sim.time, 'waiting');
      }
    });
    if (cl) return toShuttleLift();
    for (const l of A.liftList) if (queue.length && !l.active && !l.down) A.dispatchLift(l);
  };

  A.dispatch = () => {
    const t = sim.time;
    // (a shuttle waiting for a lift takes the first idle one in index order)
    for (const lift of queue.length ? A.liftList : A.liftOrder()) {
      if (!lift.active && !lift.down) A.dispatchLift(lift);
      else if (!lift.active) lift.split.set(t, 'down');
    }
    for (const u of units) {
      if (!u.active && !u.down) next(u);
      else if (!u.active) u.split.set(t, 'down');
    }
    A.trackFront();
  };

  // limits(): one member per shuttle, its band's rates (with several in a band, its own), and the lift time spent moving shuttles.
  const limits = A.limits;
  A.limits = (opts = {}) => {
    const r = limits.call(A, opts), t = sim.time;
    const front = r.groups.front.members.map(({ id, busy, blocked, starved, waiting, down }) => ({ id, split: { busy, blocked, starved, waiting, down } }));
    const l = aisleLimits({
      aisle: id, elapsed: r.elapsed, margin: r.margin, shuttles: units.map((u) => u.split.read(t)), lifts: A.liftList.map((l) => l.split.read(t)),
      infeed: front[0]!.split, outfeed: front[0]!.split, front, passThrough: r.passThrough, stored: A.storedBy.slice(), retrieved: A.retrievedBy.slice(),
      bands: { levels: units.map((u) => u.levels), liftSeconds: liftSeconds.map((s, i) => s + (since[i]! >= 0 ? t - since[i]! : 0)), changes, ...(perBand > 1 && { byShuttle: [units.map((u) => u.stored), units.map((u) => u.retrieved)] as [number[], number[]] }) },
    });
    return cl ? withShuttleLift(l, cl.split.read(t)) : l;
  };
}

const pct = (x: number): string => `${Math.round(x * 100)}%`;

/**
 * `l` with the lift for shuttles only as its own group (`shuttleLift`, member `shuttle-lift`), ranked with the others
 * by the rule of `aisleLimits` (ties keep the order shuttles, lifts, front, shuttle-lift).
 */
function withShuttleLift(l: AisleLimits, s: AisleTimeSplit): AisleLimits {
  const e = l.elapsed, share = (x: number) => (e > 0 ? x / e : 0);
  const m = { id: 'shuttle-lift', ...s, utilisation: share(s.busy), active: share(s.busy + s.blocked) };
  const g: AisleGroupLimits = { members: [m], utilisation: { mean: m.utilisation, max: m.utilisation }, score: m.active, starved: share(s.starved) };
  const groups: [string, AisleGroupLimits][] = [...(['shuttles', 'lifts', 'front'] as const).map((k): [string, AisleGroupLimits] => [k, l.groups[k]]), ['shuttle-lift', g]];
  const order = groups.slice().sort((a, b) => b[1].score - a[1].score);
  const first = order[0]![0], top = order[0]![1].score;
  let limitedBy: string[], text: string;
  if (top < AISLE_WORK_THRESHOLD) {
    limitedBy = ['work'];
    text = `work: no part is busy half the time (most: ${first} ${pct(top)})`;
  } else {
    const close = order.filter(([, x]) => top - x.score <= l.margin + 1e-12);
    limitedBy = close.map(([k]) => k);
    const rest = order.filter((x) => !close.includes(x)).map(([k, x]) => `${k} ${pct(x.score)}`);
    text = close.length > 1 ? `${limitedBy.slice(0, -1).join(', ')} and ${limitedBy.at(-1)}, ${close.map(([, x]) => pct(x.score)).join(' vs ')}` : `${first}, ${pct(top)}${rest.length ? ` (${rest.join(', ')})` : ''}`;
  }
  return { ...l, limitedBy, text, shuttleLift: g };
}

aisleExtensions.bands = installBands;
frontLaneCheck.bands = checkBands;
