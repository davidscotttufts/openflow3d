// Racks more than one load deep for a StorageAisle (`depth` up to 8, `placement`, `rehandleTo`, `shuttle.deepTime`;
// docs/equipment.md, "Racks more than one load deep"). Kept out of storage.ts so the scripts that never need them stay
// as small as they were: importing this module registers it with `aisleExtensions` (and its checks with the scenario
// validator), and an aisle built with one of those fields hands its slot choice and its shuttles' work over to it. An
// aisle without them never reaches this code (a double-deep aisle with none of them runs storage.ts's own rules).
//
// A bay side is a lane of `depth` positions, 0 next to the aisle. A shuttle reaches position d only past empty
// positions 0..d−1, so to retrieve a load it first moves the loads in front of it, front first, one trip each, to free
// places on the same level (`rehandleTo`); each costs its travel, 2 × handlingTime and deepTime × its position at both
// ends. New loads go as deep into a lane as the shuttle can reach (`placement` picks the lane) and never take a
// level's last depth − 1 free places, so the loads in front of the deepest one always have somewhere to go. With
// depth 2 and no other field set, every rule here is storage.ts's.
import type { Load } from '../load.js';
import type { Mover } from '../motion.js';
import type { Activity, ActivityWork, Simulation } from '../simulation.js';
import { frontLaneCheck } from '../../scenario/aisle-checks.js';
import type { TimeSplit } from './storage-limits.js';
import { type HandlerSpec, type StorageAisleOptions, type StoragePolicy, StorageAisle, aisleExtensions } from './storage.js';
import type { DecisionContext } from '../policy.js';

/** The deepest rack: loads per bay per side. */
export const MAX_DEPTH = 8;
const PLACEMENTS = ['front-first', 'by-class', 'same-sku'];
const REHANDLE_TO = ['first', 'nearest'];

interface Shuttle { readonly mover: Mover; readonly busy: BusyLike; readonly split: TimeSplit; readonly retrieveQueue: Load[]; active: boolean; preferRetrieve: boolean; down: boolean }
interface BusyLike { set(t: number, busy: boolean): void }
type Spot = { k: string; slot?: number; level?: number };

/** The aisle's own members this module works with (private in storage.ts; read through this view only). */
interface Inner {
  sim: Simulation;
  id: string;
  levels: number;
  bays: number;
  tiers: number;
  depth: number;
  slotOffset: number;
  handoverX: number;
  bufferCapacity: number;
  queueCapacity: number;
  readyAt: WeakMap<Load, number>;
  shuttleSpec: HandlerSpec;
  policy: StoragePolicy | null;
  opts: StorageAisleOptions;
  slots: (Load | null)[];
  reserved: boolean[];
  reservedCount: number;
  storedCount: number;
  aloft: number;
  spot: Map<Load, Spot>;
  left(load: Load): number;
  targetSlot: Map<Load, number>;
  claimed: Set<Load>;
  requested: Set<Load>;
  walled: WeakSet<Load>;
  inBuf: Load[][];
  outBuf: Load[][];
  outBufReserved: number[];
  storedBy: number[];
  retrievedBy: number[];
  slotIndex(a: { level: number; side: -1 | 1; bay: number; deep: number; tier?: number }): number;
  slotLocal(slot: number): [number, number, number];
  levelY(level: number): number;
  freeOn(level: number): number;
  freeUnreserved(): number;
  context(point: string): DecisionContext;
  begin(part: string, work: ActivityWork, load: Load): Activity | undefined;
  note(acts: readonly (Activity | undefined)[], at: 'reached' | 'lifted' | 'delivered' | 'ended'): void;
  transfer(load: Load, h: number, to: [number, number, number], from?: [number, number, number], armLevel?: number): void;
  outDrop(len: number): [number, number];
  shifting(list: Load[], change: () => void, joining?: Load[]): void;
  after(delay: number, fn: () => void): void;
  moveThen(m: Mover, target: number, fn: () => void): void;
  shuttleDone(sh: Shuttle): void;
  // replaced below
  chooseFreeSlot(level: number | null, exclude?: { bay: number; side: number; tier?: number }, store?: boolean): number | null;
  storeSlot(level: number): number | null;
  storable(): number;
  walledIn(load: Load, level: number): boolean;
  pickInboundLevel(load?: Load): { level: number; slot: number } | null;
  dispatchShuttle(sh: Shuttle, level: number): void;
  compact(sh: Shuttle, level: number): void;
  relocate(sh: Shuttle, level: number, from: number, to: number, then: () => void): void;
  retrieveFrom(sh: Shuttle, level: number, load: Load, slot: number): void;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * @internal The checks of an aisle's deep-rack fields (`depth`, `placement`, `rehandleTo`, `shuttle.deepTime`), shared
 * by the aisle and the scenario validator: `err` gets a path (".depth", ".shuttle.deepTime") and a message.
 */
export function checkDeep(n: Record<string, unknown>, err: (at: string, m: string) => void): void {
  const { depth, placement, rehandleTo, shuttle } = n;
  if (depth !== undefined && !(Number.isInteger(depth) && (depth as number) >= 1 && (depth as number) <= MAX_DEPTH)) err('.depth', `must be the loads per bay per side, a whole number from 1 to ${MAX_DEPTH}`);
  if (placement !== undefined && !PLACEMENTS.includes(placement as string)) err('.placement', 'must be "front-first", "by-class" or "same-sku"');
  if (rehandleTo !== undefined && !REHANDLE_TO.includes(rehandleTo as string)) err('.rehandleTo', 'must be "first" or "nearest"');
  const dt = isObj(shuttle) ? shuttle.deepTime : undefined;
  if (dt !== undefined && !(typeof dt === 'number' && dt >= 0 && dt <= 3600)) err('.shuttle.deepTime', 'must be seconds per position deeper, 0 to 3600');
}

/** Hand `a`'s slot choice and shuttle work over to deep-rack rules. */
function installDeep(a: StorageAisle, opts: StorageAisleOptions): void {
  const A = a as unknown as Inner;
  const { sim, id } = A;
  checkDeep(opts as unknown as Record<string, unknown>, (at, m) => {
    throw new Error(`"${id}": ${at.slice(1)} ${m}`);
  });
  const D = A.depth, keep = D - 1, slots = A.slots, reserved = A.reserved;
  const deepTime = opts.shuttle?.deepTime ?? 0, placement = opts.placement ?? 'front-first', nearest = opts.rehandleTo === 'nearest';
  /** The load being placed, while pickInboundLevel asks for a slot (by-class and same-sku read it). */
  let placing: Load | undefined;

  const free = (i: number) => !slots[i] && !reserved[i];
  /** First slot (position 0) of each lane on a level, in the order the built-in rules scan them: bays from the front, tiers, then sides. */
  const lanes = (level: number): number[] => {
    const out: number[] = [];
    for (let bay = 0; bay < A.bays; bay++) for (let tier = 0; tier < A.tiers; tier++) for (const side of [-1, 1] as const) out.push(A.slotIndex({ level, side, bay, deep: 0, tier }));
    return out;
  };
  /**
   * The deepest position of the lane at `base` a load can be set into now (every position in front of it empty), or
   * −1: none, or (with `store`) setting one there would wall in a load on its way in or (store) one asked for.
   */
  const reach = (base: number, store: boolean): number => {
    let k = -1;
    while (k + 1 < D && free(base + k + 1)) k++;
    if (k < 0) return -1;
    for (let j = k + 1; j < D; j++) if (reserved[base + j] || (store && A.requested.has(slots[base + j] as Load))) return -1;
    return k;
  };
  const sameLane = (base: number, ex?: { bay: number; side: number; tier?: number }) => !!ex && base === A.slotIndex({ level: Math.floor(base / (2 * A.bays * A.tiers * D)), side: ex.side as -1 | 1, bay: ex.bay, deep: 0, tier: ex.tier });

  /** The first lane from the front with room (front-first), as deep as it reaches. */
  A.chooseFreeSlot = (level, exclude, store = false) => {
    for (let lv = level ?? 0; lv < (level === null ? A.levels : level + 1); lv++)
      for (const base of lanes(lv)) {
        if (sameLane(base, exclude)) continue;
        const k = reach(base, store);
        if (k >= 0) return base + k;
      }
    return null;
  };

  /** A slot on `level` for the load being placed, by `placement`; never the level's last depth − 1 free places. */
  A.storeSlot = (level) => {
    if (A.freeOn(level) <= keep) return null;
    const load = placing, data = load?.data ?? {};
    const cls = placement === 'by-class' ? data.class : undefined, sku = placement === 'same-sku' ? data.sku : undefined;
    if (cls !== 'A' && cls !== 'C' && sku === undefined) return A.chooseFreeSlot(level, undefined, true);
    let best = -1, score = Infinity, empty = -1;
    for (const base of lanes(level)) {
      const k = reach(base, true);
      if (k < 0) continue;
      if (sku !== undefined) {
        // a lane holding this SKU only, else the first empty lane, else front-first
        let mine = false, other = false;
        for (let j = k + 1; j < D; j++) {
          const l = slots[base + j];
          if (l) (l.data.sku === sku ? (mine = true) : (other = true));
        }
        if (mine && !other) return base + k;
        if (!mine && !other && empty < 0 && k === D - 1) empty = base + k;
        continue;
      }
      // A: front positions near the lift; C: rear positions far from it (lanes are scanned from the front)
      const s = cls === 'A' ? k : -k;
      if (cls === 'A' ? s < score : s <= score) (score = s), (best = base + k);
    }
    if (sku !== undefined) return empty >= 0 ? empty : A.chooseFreeSlot(level, undefined, true);
    return best >= 0 ? best : null;
  };

  if (placement !== 'front-first') {
    const pick = A.pickInboundLevel;
    A.pickInboundLevel = (load) => {
      placing = load;
      try {
        return pick.call(A, load);
      } finally {
        placing = undefined;
      }
    };
  }

  /** Free places new loads may take: a level's last depth − 1 are kept for moving loads aside. */
  A.storable = () => {
    const f = A.freeUnreserved();
    if (f - A.levels * keep > A.queueCapacity) return f - A.levels * keep;
    let n = 0;
    for (let lv = 0; lv < A.levels; lv++) n += Math.max(0, A.freeOn(lv) - keep);
    return n;
  };

  // Racks more than two deep may set a load moved aside in front of one asked for (it is moved again when that one's
  // turn comes): otherwise two loads asked for, each with the other's lane as the only room, would wait for ever.
  // Double-deep racks never need to (a load asked for with a free place in front of it has nothing in front of it).
  const loose = D > 2;
  /** Places on `level` outside the lane at `skip` the loads moved aside can go to, one after another. */
  const room = (level: number, skip: number): number => {
    let n = 0;
    for (const base of lanes(level)) if (base !== skip) n += Math.max(reach(base, true), loose ? reach(base, false) : -1) + 1;
    return n;
  };
  /** The loads in front of `slot` that must move first: up to the first one that was asked for too (it comes out first). */
  const blockers = (slot: number): { base: number; count: number; asked: Load | null } => {
    const base = slot - (slot % D);
    let count = 0;
    for (let j = base; j < slot; j++) {
      const b = slots[j];
      if (!b) continue;
      if (A.requested.has(b)) return { base, count, asked: b };
      count++;
    }
    return { base, count, asked: null };
  };

  /** True if `load` has loads in front of it that have nowhere to go on its level, so it can't come out yet. */
  A.walledIn = (load, level) => {
    const s = A.spot.get(load);
    if (!s || s.k !== 'slot') return false;
    const b = blockers(s.slot!);
    return b.count > 0 && room(level, b.base) < b.count;
  };

  /**
   * Where the load in `from` goes to make way: the first free place (or the nearest, ties to the lower slot) on its
   * level, not in its lane; in front of a load asked for only when there is no other.
   */
  const dest = (level: number, from: number): number | null => {
    const skip = from - (from % D), x = A.slotLocal(from)[0];
    for (const store of loose ? [true, false] : [true]) {
      let best: number | null = null, d = Infinity;
      for (const base of lanes(level)) {
        if (base === skip) continue;
        const k = reach(base, store);
        if (k < 0) continue;
        if (!nearest) return base + k;
        const e = Math.abs(A.slotLocal(base + k)[0] - x);
        if (e < d - 1e-9 || (Math.abs(e - d) <= 1e-9 && base + k < best!)) (d = e), (best = base + k);
      }
      if (best !== null) return best;
    }
    return null;
  };

  const handle = (slot: number) => A.shuttleSpec.handlingTime + deepTime * (slot % D);

  /** Move the load in `from` to the free slot `to` on the same level, then continue; `reached`: called when the shuttle is at it. */
  const move = (sh: Shuttle, level: number, from: number, to: number, then: () => void, reached?: () => void): void => {
    const blocker = slots[from] as Load;
    reserved[to] = true;
    A.reservedCount++;
    const act = [A.begin(`shuttle/${level}`, 'relocate', blocker)];
    A.moveThen(sh.mover, A.slotLocal(from)[0], () => {
      A.note(act, 'reached');
      reached?.();
      A.transfer(blocker, handle(from), [A.slotLocal(from)[0], A.levelY(level) + A.slotOffset, 0], undefined, level);
      A.after(handle(from), () => {
        A.note(act, 'lifted');
        slots[from] = null;
        A.aloft++;
        A.spot.set(blocker, { k: 'shuttle', level });
        A.moveThen(sh.mover, A.slotLocal(to)[0], () => {
          A.note(act, 'delivered');
          A.transfer(blocker, handle(to), A.slotLocal(to), undefined, level);
          A.after(handle(to), () => {
            A.note(act, 'ended');
            slots[to] = blocker;
            A.aloft--;
            reserved[to] = false;
            A.reservedCount--;
            A.spot.set(blocker, { k: 'slot', slot: to });
            blocker.log(sim.time, id, 'relocated');
            sim.metrics.inc(`${id}.relocations`);
            then();
          });
        });
      });
    });
  };
  A.relocate = (sh, level, from, to, then) => move(sh, level, from, to, then);

  /** Shuttle seconds spent on the loads in front of a retrieval: from reaching the first of them to being back at its lane. */
  const rehandled = (since: number) => since >= 0 && sim.metrics.inc(`${id}.rehandleTime`, sim.time - since);

  /** Retrieve `load` from `slot`; `moved` loads were moved out of its way, the first reached at `since` (−1: none). */
  const retrieve = (sh: Shuttle, level: number, load: Load, slot: number, moved: number, since: number): void => {
    const h = A.shuttleSpec.handlingTime;
    A.outBufReserved[level]!++;
    const act = [A.begin(`shuttle/${level}`, 'retrieve', load)];
    A.moveThen(sh.mover, A.slotLocal(slot)[0], () => {
      A.note(act, 'reached');
      rehandled(since);
      A.transfer(load, handle(slot), [A.slotLocal(slot)[0], A.levelY(level) + A.slotOffset, 0], undefined, level);
      A.after(handle(slot), () => {
        A.note(act, 'lifted');
        slots[slot] = null;
        A.storedCount--;
        A.spot.set(load, { k: 'shuttle', level });
        A.moveThen(sh.mover, A.handoverX, () => {
          A.note(act, 'delivered');
          const buf = A.outBuf[level]!;
          // set down across from the shuttle: on the out-buffer's place (bufferBeside: opposite the shuttle's stop, in
          // the rack line; the buffer carries it on)
          const [x, z] = A.outDrop(buf.length);
          A.transfer(load, h, [x, A.levelY(level) + A.slotOffset, z], undefined, level);
          A.after(h, () => {
            A.note(act, 'ended');
            A.outBufReserved[level]!--;
            A.shifting(buf, () => {
              buf.push(load);
              A.spot.set(load, { k: 'outBuffer', level });
            }, [load]);
            A.readyAt.set(load, A.sim.time);
            A.retrievedBy[level]!++;
            sim.metrics.stat(`${id}.rehandlesPerRetrieval`).add(moved);
            A.shuttleDone(sh);
          });
        });
      });
    });
  };
  A.retrieveFrom = (sh, level, load, slot) => retrieve(sh, level, load, slot, 0, -1);

  /** Push a load deeper into its own lane, into empty positions behind it, so the free places are reachable from the front. */
  // A load asked for is pushed back too, when nothing else can be and a request is walled in (deeper than two, a free
  // place can lie behind one asked for, out of reach until it moves).
  A.compact = (sh, level) => {
    if (D < 2) return;
    const walled = loose && sh.retrieveQueue.some((l) => A.walledIn(l, level));
    if (A.chooseFreeSlot(level) !== null && !walled) return;
    for (const asked of walled ? [false, true] : [false])
      for (const base of lanes(level))
        for (let j = D - 2; j >= 0; j--) {
          const load = slots[base + j];
          if (!load || reserved[base + j] || !free(base + j + 1) || A.requested.has(load) !== asked) continue;
          let k = j + 1;
          while (k + 1 < D && free(base + k + 1)) k++;
          sh.active = true;
          sh.busy.set(sim.time, true);
          sh.split.set(sim.time, 'busy');
          sim.metrics.inc(`${id}.compactions`);
          move(sh, level, base + j, base + k, () => A.shuttleDone(sh));
          return;
        }
  };

  const idle = (sh: Shuttle, state: 'starved' | 'waiting') => {
    sh.active = false;
    sh.busy.set(sim.time, false);
    sh.split.set(sim.time, state);
  };

  // storage.ts's dispatchShuttle, with the loads in front of a deep one moved one by one and deepTime at the slot.
  A.dispatchShuttle = (sh, level) => {
    const inbound = A.inBuf[level]!.find((l) => !A.claimed.has(l));
    const outRoom = A.outBuf[level]!.length + A.outBufReserved[level]! < A.bufferCapacity;
    let stuck = false;
    if (outRoom && D > 1 && sh.retrieveQueue.length) {
      // A deep load whose blockers can't be moved aside waits (it never passes through them); the first request that
      // can be served goes first.
      const q = sh.retrieveQueue;
      const i = q.findIndex((l) => !A.walledIn(l, level));
      for (let k = 0; k < (i < 0 ? q.length : i); k++) {
        const l = q[k]!;
        if (!A.walled.has(l)) {
          A.walled.add(l);
          sim.metrics.inc(`${id}.relocationBlocked`);
        }
      }
      if (i > 0) q.unshift(...q.splice(i, 1));
      stuck = i < 0;
    }
    const canRetrieve = sh.retrieveQueue.length > 0 && outRoom && !stuck;
    const canStore = !!inbound;
    if (!canRetrieve && !canStore) {
      sh.split.set(sim.time, sh.retrieveQueue.length ? 'waiting' : 'starved');
      A.compact(sh, level);
      return;
    }
    let doRetrieve = canRetrieve && (!canStore || sh.preferRetrieve);
    if (A.policy?.shuttle) {
      const pick = A.policy.shuttle(
        { aisle: a, level, canStore, canRetrieve, inbound: inbound ?? null, retrieveQueue: sh.retrieveQueue.slice(), alternate: doRetrieve ? 'retrieve' : 'store' },
        A.context('shuttle'),
      );
      if (pick === null) return sh.split.set(sim.time, 'waiting');
      if (pick !== undefined) {
        if (pick === 'store') {
          if (!canStore) throw new Error(`${id}: shuttle policy chose to store on level ${level}, but nothing is waiting`);
          doRetrieve = false;
        } else {
          if (!canRetrieve || !Number.isInteger(pick) || pick < 0 || pick >= sh.retrieveQueue.length) throw new Error(`${id}: shuttle policy chose retrieval ${String(pick)} on level ${level}, which is not possible now`);
          if (pick > 0) sh.retrieveQueue.unshift(...sh.retrieveQueue.splice(pick, 1));
          doRetrieve = true;
        }
      }
    }
    sh.preferRetrieve = !doRetrieve;
    sh.active = true;
    sh.busy.set(sim.time, true);
    sh.split.set(sim.time, 'busy');
    const h = A.shuttleSpec.handlingTime;

    if (!doRetrieve && inbound) {
      const load = inbound;
      const slot = A.targetSlot.get(load)!;
      A.claimed.add(load);
      const act = [A.begin(`shuttle/${level}`, 'store', load)];
      A.moveThen(sh.mover, A.handoverX, function store(): void {
        // (arms reach to the load's place: a load still moving up to it gets there first, as in storage.ts)
        const w = A.shuttleSpec.armSpeed ? A.left(load) : 0;
        if (w > 0) return A.after(w, store);
        A.note(act, 'reached');
        A.transfer(load, h, [A.handoverX, A.levelY(level) + A.slotOffset, 0], undefined, level);
        A.after(h, () => {
          A.note(act, 'lifted');
          const buf = A.inBuf[level]!;
          A.shifting(buf, () => buf.splice(buf.indexOf(load), 1));
          A.spot.set(load, { k: 'shuttle', level });
          A.moveThen(sh.mover, A.slotLocal(slot)[0], () => {
            A.note(act, 'delivered');
            A.transfer(load, handle(slot), A.slotLocal(slot), undefined, level);
            A.after(handle(slot), () => {
              A.note(act, 'ended');
              slots[slot] = load;
              reserved[slot] = false;
              A.reservedCount--;
              A.storedCount++;
              A.targetSlot.delete(load);
              A.claimed.delete(load);
              A.spot.set(load, { k: 'slot', slot });
              load.log(sim.time, id, 'stored');
              sim.metrics.mark(`${id}.stored`, sim.time);
              A.storedBy[level]!++;
              A.opts.onStored?.(load, sim);
              A.shuttleDone(sh);
            });
          });
        });
      });
      return;
    }

    const load = sh.retrieveQueue.shift()!;
    const s = A.spot.get(load);
    if (!s || s.k !== 'slot') {
      // No longer stored here; drop the request and look again.
      A.requested.delete(load);
      idle(sh, 'starved');
      A.dispatchShuttle(sh, level);
      return;
    }
    const slot = s.slot!;
    const b = blockers(slot);
    if (b.asked) {
      // Take the load in front first; it was asked for too.
      const q = sh.retrieveQueue;
      const bi = q.indexOf(b.asked);
      if (bi >= 0) q.splice(bi, 1);
      q.unshift(b.asked, load);
      idle(sh, 'starved');
      A.dispatchShuttle(sh, level);
      return;
    }
    // The loads in front, front first, one trip each; then the load itself.
    let moved = 0, since = -1;
    const dig = (): void => {
      let from = b.base;
      while (from < slot && !slots[from]) from++;
      if (from >= slot) return retrieve(sh, level, load, slot, moved, since);
      const to = dest(level, from);
      if (to === null) {
        // Nowhere to move it (walledIn rules this out at the start; a load coming in may have taken the place since):
        // wait rather than pass through it.
        rehandled(since);
        sh.retrieveQueue.unshift(load);
        return idle(sh, 'waiting');
      }
      moved++;
      move(sh, level, from, to, dig, () => {
        if (since < 0) since = sim.time;
      });
    };
    dig();
  };
}

aisleExtensions.deep = installDeep;
frontLaneCheck.deep = checkDeep;
