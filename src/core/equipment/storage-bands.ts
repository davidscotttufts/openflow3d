// Shuttles that serve several levels for a StorageAisle (`shuttle.levels` or `shuttle.bands`; docs/equipment.md,
// "Shuttles that serve several levels"). Kept out of storage.ts so the scripts that never need them stay as small as
// they were: importing this module registers it with `aisleExtensions` (and its checks with the scenario validator),
// and an aisle built with bands of more than one level hands its shuttle dispatching over to it. An aisle without
// those fields never reaches this code.
//
// Each band has one shuttle. Buffers, retrieval queues and the built-in rules stay per level: the aisle's per-level
// shuttle entries become views of their band's shuttle (its motion, busy time, state and failure), so
// `setShuttleDown(level)`, `shuttleUtilisation(level)` and the failure target "<aisle>/shuttle/<level>" name the
// shuttle serving that level. A shuttle with no work on its level and work on another of its band books the aisle's
// lift (the first idle lift in index order; a waiting shuttle goes before loads), drives to the front of its level
// while the lift comes, gets on (`changeTime`), rides to the other level and gets off (`changeTime`). It changes level
// empty.
import type { Load } from '../load.js';
import { BusyTracker } from '../metrics.js';
import { Mover } from '../motion.js';
import type { Simulation } from '../simulation.js';
import { SCENARIO_LIMITS } from '../../scenario/limits.js';
import { frontLaneCheck } from '../../scenario/validate.js';
import { type AisleLimits, TimeSplit, aisleLimits } from './storage-limits.js';
import { type AisleShuttleBand, type HandlerSpec, StorageAisle, aisleExtensions } from './storage.js';

interface Lift { readonly mover: Mover; readonly busy: BusyTracker; readonly split: TimeSplit; active: boolean; down: boolean }
interface Shuttle { readonly mover: Mover; readonly busy: BusyTracker; readonly split: TimeSplit; retrieveQueue: Load[]; active: boolean; preferRetrieve: boolean; down: boolean }
interface Unit extends Shuttle, AisleShuttleBand {
  level: number;
  /** When it came to its level. */
  since: number;
  changes: number;
  readonly levels: number[];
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
  levelY(level: number): number;
  walledIn(load: Load, level: number): boolean;
  dispatchShuttle(sh: Shuttle, level: number): void;
  liftDone(lift: Lift): void;
  trackFront(): void;
  after(delay: number, fn: () => void): void;
  moveThen(m: Mover, target: number, fn: () => void): void;
  // replaced below
  dispatch(): void;
  dispatchLift(lift: Lift): void;
  limits(opts?: { margin?: number }): AisleLimits;
}

/**
 * @internal The checks of an aisle shuttle's band fields, shared by the aisle and the scenario validator: `err` gets
 * a path after "shuttle" (".bands[1]") and a message.
 */
export function checkBands(s: Record<string, unknown>, levels: number, err: (at: string, m: string) => void): void {
  const n = Math.min(SCENARIO_LIMITS.maxLevels, Math.max(1, Math.floor(levels) || 1));
  const { levels: k, bands, change, changeTime: ct } = s;
  if (k !== undefined && bands !== undefined) err('', 'give levels or bands, not both');
  if (k !== undefined && !(Number.isInteger(k) && (k as number) >= 1 && (k as number) <= n)) err('.levels', `must be the levels each shuttle serves, a whole number from 1 to ${n} (the aisle's levels)`);
  if (bands !== undefined) {
    if (!Array.isArray(bands) || !bands.length) err('.bands', 'must be a list of [from, to] level ranges, such as [[0, 3], [4, 7]]');
    else {
      const owner: number[] = [];
      let whole = true;
      bands.forEach((b: unknown, j) => {
        const [f, t] = Array.isArray(b) ? (b as number[]) : [];
        if (!(Array.isArray(b) && b.length === 2 && Number.isInteger(f) && Number.isInteger(t) && f! >= 0 && f! <= t! && t! < n)) return (whole = false), err(`.bands[${j}]`, `must be [from, to]: whole level numbers, 0 ≤ from ≤ to ≤ ${n - 1}`);
        let told = false;
        for (let v = f!; v <= t!; v++)
          if (owner[v] === undefined) owner[v] = j;
          else if (!told) (told = true), err(`.bands[${j}]`, `overlaps band ${owner[v]} at level ${v}: each level has one shuttle`);
      });
      for (let v = 0; whole && v < n; v++) if (owner[v] === undefined) return err('.bands', `leave level ${v} unserved: the bands must cover every level, 0 to ${n - 1}`);
    }
  }
  if (change !== undefined && change !== 'lift') err('.change', change === 'climb' ? '"climb" (shuttles that climb the rack) is not built yet; use "lift"' : 'must be "lift" (riding the aisle\'s lift)');
  if (ct !== undefined && !(typeof ct === 'number' && ct >= 0 && ct <= 3600)) err('.changeTime', 'must be seconds to get on or off the lift, 0 to 3600');
}

/** The bands, from the bottom: `levels` per shuttle, or the given ranges in order. */
function bandsOf(s: Partial<HandlerSpec>, n: number): number[][] {
  const k = s.levels ?? 1;
  const r = s.bands?.map(([f, t]) => [f, t] as const).sort((p, q) => p[0] - q[0]) ?? Array.from({ length: Math.ceil(n / k) }, (_, i) => [i * k, Math.min(n, (i + 1) * k) - 1] as const);
  return r.map(([f, t]) => Array.from({ length: t - f + 1 }, (_, i) => f + i));
}

/** Give `a` banded shuttles: one per band in `s`, changing level by the aisle's lift. */
function installBands(a: StorageAisle, s: Partial<HandlerSpec>): void {
  const A = a as unknown as Inner;
  const { sim, id } = A;
  checkBands(s as Record<string, unknown>, A.levels, (at, m) => {
    throw new Error(`"${id}": shuttle${at} ${m}`);
  });
  const bands = bandsOf(s, A.levels);
  // a shuttle per level: today's aisle, untouched
  if (bands.every((b) => b.length < 2)) return;
  // changeTime: 5 s to get on or off the lift unless given (an assumption; docs/defaults.md)
  const ct = s.changeTime ?? 5, t0 = sim.time;
  const units: Unit[] = bands.map((levels) => ({
    mover: new Mover(A.handoverX, A.shuttleSpec), busy: new BusyTracker(t0), split: new TimeSplit(t0), retrieveQueue: [], active: false, preferRetrieve: true, down: false,
    levels, band: [levels[0]!, levels.at(-1)!], level: levels[0]!, since: t0, changes: 0,
  }));
  A.shuttleBands = units;
  // Each level's entry: its own retrieval queue, the rest its band's shuttle.
  units.forEach((u) =>
    u.levels.forEach((v) => {
      const sh = { retrieveQueue: [] };
      for (const k of ['mover', 'busy', 'split', 'active', 'preferRetrieve', 'down'] as const) Object.defineProperty(sh, k, { get: () => u[k], set: (x: never) => ((u as Record<typeof k, unknown>)[k] = x), enumerable: true });
      A.shuttleList[v] = sh as unknown as Shuttle;
    }),
  );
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
  const queue: Booking[] = [];
  const liftSeconds = A.liftList.map(() => 0), since = A.liftList.map(() => NaN);
  let changes = 0;

  /** The lift (when it has come for a shuttle and the shuttle is at the front): on, across, off. */
  const board = (b: Booking): boolean => {
    if (!b.ready || !b.at) return false;
    const { u, lift } = b;
    u.busy.set(sim.time, true);
    u.split.set(sim.time, 'busy');
    A.after(ct, () =>
      A.moveThen(lift!.mover, y(b.to), () =>
        A.after(ct, () => {
          const i = A.liftList.indexOf(lift!);
          u.level = b.to;
          u.since = sim.time;
          u.changes++;
          changes++;
          liftSeconds[i]! += sim.time - since[i]!;
          since[i] = NaN;
          u.active = false;
          u.busy.set(sim.time, false);
          u.split.set(sim.time, 'starved');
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
      board(b);
    });
  };

  /** An idle shuttle: work on its level; else to the nearest level of its band with work (ties: the lower). */
  const next = (u: Unit) => {
    const v = u.level, here = oldest(v);
    // the level of its band whose work has waited longest (ties: the nearer, then the lower)
    let to = -1, first = Infinity;
    for (const w of u.levels) {
      const o = w === v ? Infinity : oldest(w);
      if (o < first || (o === first && o < Infinity && Math.abs(w - v) < Math.abs(to - v))) (first = o), (to = w);
    }
    // It stays while its level has work that was waiting when it came, or work older than any elsewhere (served
    // as a batch, oldest level next: no level waits for ever, and it doesn't change level for every load).
    if (here <= u.since || here <= first || to < 0) return A.dispatchShuttle(A.shuttleList[v]!, v);
    const b: Booking = { u, to, ready: false, at: false };
    u.active = true;
    u.busy.set(sim.time, true);
    u.split.set(sim.time, 'busy');
    queue.push(b);
    A.moveThen(u.mover, A.handoverX, () => {
      b.ready = true;
      if (!board(b)) {
        u.busy.set(sim.time, false);
        u.split.set(sim.time, 'waiting');
      }
    });
    for (const l of A.liftList) if (queue.length && !l.active && !l.down) A.dispatchLift(l);
  };

  A.dispatch = () => {
    const t = sim.time;
    for (const lift of A.liftList) {
      if (!lift.active && !lift.down) A.dispatchLift(lift);
      else if (!lift.active) lift.split.set(t, 'down');
    }
    for (const u of units) {
      if (!u.active && !u.down) next(u);
      else if (!u.active) u.split.set(t, 'down');
    }
    A.trackFront();
  };

  // limits(): one member per shuttle, its band's rates, and the lift time spent moving shuttles.
  const limits = A.limits;
  A.limits = (opts = {}) => {
    const r = limits.call(A, opts), t = sim.time;
    const front = r.groups.front.members.map(({ id, busy, blocked, starved, waiting, down }) => ({ id, split: { busy, blocked, starved, waiting, down } }));
    return aisleLimits({
      aisle: id, elapsed: r.elapsed, margin: r.margin, shuttles: units.map((u) => u.split.read(t)), lifts: A.liftList.map((l) => l.split.read(t)),
      infeed: front[0]!.split, outfeed: front[0]!.split, front, passThrough: r.passThrough, stored: A.storedBy.slice(), retrieved: A.retrievedBy.slice(),
      bands: { levels: bands, liftSeconds: liftSeconds.map((s, i) => s + (since[i]! >= 0 ? t - since[i]! : 0)), changes },
    });
  };
}

aisleExtensions.bands = installBands;
frontLaneCheck.bands = checkBands;
