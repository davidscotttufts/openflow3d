// Front lanes at several heights for a StorageAisle (`StorageAisleOptions.front`; docs/equipment.md, "Front lanes
// at several heights"). Kept out of storage.ts so the scripts that never need lanes (live-worker.js, the pages)
// stay as small as they were: importing this module registers it with `aisleExtensions` (and its checks with the
// scenario validator), and an aisle built with `front` hands its feeds, outfeeds and lift trips over to it. An aisle
// without `front` never reaches this code.
import type { DecisionContext } from '../policy.js';
import type { FlowNode, Load, LoadSize } from '../load.js';
import type { Pose } from '../math.js';
import type { Mover } from '../motion.js';
import type { Activity, ActivityWork, Simulation } from '../simulation.js';
import { assertNode } from './check.js';
import { SCENARIO_LIMITS } from '../../scenario/limits.js';
import { frontLaneCheck } from '../../scenario/aisle-checks.js';
import { type AisleLimits, TimeSplit, aisleLimits } from './storage-limits.js';
import { type AisleFrontLane, type AisleSpot, type FrontLaneOptions, type HandlerSpec, type StoragePolicy, StorageAisle, aisleExtensions } from './storage.js';

const PITCH = 0.7;

type V3 = [number, number, number];
interface Lift { readonly mover: Mover; readonly role: 'both' | 'in' | 'out'; readonly z: number; readonly busy: { set(t: number, b: boolean): void }; readonly split: TimeSplit; active: boolean; preferOut: boolean; down: boolean }
type Spot = { k: string; lane?: number; out?: boolean; level?: number; lift?: number; i?: number };
type Acts = (Activity | undefined)[];

/** The aisle's own members this module works with (private in storage.ts; read through this view only). */
interface Inner {
  sim: Simulation;
  id: string;
  opts: { onRetrieved?: (load: Load, sim: Simulation) => void; feedX?: number };
  levels: number;
  levelHeight: number;
  firstLevel: number;
  slotOffset: number;
  handoverX: number;
  inDrop(len: number, n: number, j: number): [number, number];
  entry(level: number, go: () => void): void;
  liftX: number;
  feedX: number;
  inZ: number;
  liftLoads: number;
  queueCapacity: number;
  liftSpec: HandlerSpec;
  output: FlowNode | undefined;
  policy: StoragePolicy | null;
  down: boolean;
  liftList: Lift[];
  liftsBoth: boolean;
  shuttleList: { split: TimeSplit }[];
  spot: Map<Load, Spot>;
  xfer: Map<Load, unknown>;
  claimed: Set<Load>;
  requested: Set<Load>;
  reserved: boolean[];
  reservedCount: number;
  targetSlot: Map<Load, number>;
  inBuf: Load[][];
  outBuf: Load[][];
  inBufReserved: number[];
  startedAt: number;
  storedBy: number[];
  retrievedBy: number[];
  levelY(level: number): number;
  roleOf(lift: Lift): Lift['role'];
  headAge(level: number): number;
  pickInboundLevel(load?: Load): { level: number; slot: number } | null;
  storable(): number;
  sizeFits(load: LoadSize, field: string): boolean;
  begin(part: string, work: ActivityWork, load: Load): Activity | undefined;
  note(acts: Acts, at: 'reached' | 'lifted' | 'delivered' | 'ended'): void;
  after(delay: number, fn: () => void): void;
  moveThen(m: Mover, target: number, fn: () => void, z?: number, loads?: readonly Load[]): void;
  transfer(load: Load, h: number, to: V3): void;
  shifting(list: Load[], change: () => void, joining?: Load[]): void;
  seenLocal(load: Load, t: number): V3;
  lifted: Set<Load>;
  clearOf(at: V3, load: LoadSize): boolean;
  comeDown(lift: Lift, y: number, loads: readonly Load[], go: (release: () => void) => void): void;
  inQueues: () => readonly Load[];
  liftPlace(lift: Lift, i: number, y: number): V3;
  liftDone(lift: Lift): void;
  context(point: string): DecisionContext;
  dispatch(): void;
  // replaced below
  canAccept(load: LoadSize): boolean;
  accept(load: Load): void;
  releaseOutfeed(): void;
  dispatchLift(lift: Lift): void;
  inHead(): number[];
  trackFront(): void;
  localPose(load: Load, t: number): V3;
  locate(load: Load): AisleSpot | null;
  laneOf(load: Load): string | null;
  limits(opts?: { margin?: number }): AisleLimits;
  outlets(): readonly FlowNode[];
  front: Lane[];
}

interface Lane extends AisleFrontLane {
  k: number;
  takes: boolean;
  gives: boolean;
  x: number;
  inZ: number;
  outZ: number;
  cap: number;
  inQ: Load[];
  outQ: Load[];
  /** Out-feed places claimed by a lift on its way. */
  outRes: number;
  clearAt: number;
  inSplit: TimeSplit;
  outSplit: TimeSplit;
  passedTo: Record<string, number>;
  port: FlowNode | null;
}

/** What the lane checks need to know of the aisle. */
interface LaneGeometry {
  levels: number;
  levelHeight: number;
  firstLevel: number;
  lifts: number;
  /** The aisle's `inSide`. */
  inSide: number;
  /** `liftRoles: "both"`: every lift serves both directions. */
  both?: boolean;
}

/** The sides (local z sign) a lane has places on: its lift's by default, the in side for in and both lanes, the other for out lanes. */
const sidesOf = (x: Record<string, unknown>, g: LaneGeometry): number[] => {
  const s = x.inSide === 1 || x.inSide === -1 ? x.inSide : x.role === 'out' ? -g.inSide : g.inSide;
  return x.role === 'both' ? [s, -s] : [s];
};

/**
 * @internal The checks of an aisle's `front`, shared by the aisle and the scenario validator: `err` gets a path
 * after "front" ("[1].lift") and a message.
 */
export function checkLanes(front: unknown, g: LaneGeometry, err: (at: string, m: string) => void): void {
  if (!Array.isArray(front) || !front.length || front.length > SCENARIO_LIMITS.maxLevels) return err('', `must be a list of 1 to ${SCENARIO_LIMITS.maxLevels} lanes { height, role, lift?, inSide?, distance?, queueCapacity?, output? }`);
  const top = g.firstLevel + g.levels * g.levelHeight, two = g.lifts === 2 && !g.both;
  const keys = ['height', 'role', 'lift', 'inSide', 'distance', 'queueCapacity', 'output'];
  front.forEach((x: Record<string, unknown>, j) => {
    const at = `[${j}]`, F = `F${j + 1}`;
    if (!x || typeof x !== 'object') return err(at, 'must be an object');
    const { height: h, role, lift, queueCapacity: q } = x;
    for (const k of Object.keys(x)) if (!keys.includes(k)) err(`${at}.${k}`, `unknown field (expected ${keys.join(', ')})`);
    if (typeof h !== 'number' || !(h >= 0 && h <= top)) err(`${at}.height`, h === undefined ? 'is required (metres, as transferHeight)' : `is ${String(h)}: it must be a height within the rack, 0 to ${+top.toFixed(3)} m, where the aisle's lifts reach`);
    if (role !== 'in' && role !== 'out' && role !== 'both') err(`${at}.role`, 'must be "in", "out" or "both"');
    if (lift !== undefined) {
      if (!(Number.isInteger(lift) && (lift as number) >= 0 && (lift as number) < g.lifts)) err(`${at}.lift`, `${F} can't be reached: the aisle has ${two ? 'lifts 0 (in) and 1 (out)' : g.lifts === 2 ? 'lifts 0 and 1' : 'lift 0 only'}, not ${JSON.stringify(lift)}`);
      else if (two && role !== 'both' && (lift ? 'out' : 'in') !== role) err(`${at}.lift`, `lift ${lift} is the ${lift ? 'out' : 'in'} lift and ${F} is an ${String(role)} lane; name lift ${lift ? 0 : 1} or leave lift out`);
      else if (two && role === 'both') err(`${at}.lift`, `lift ${lift} is the ${lift ? 'out' : 'in'} lift and can't ${lift ? 'bring loads in' : 'take loads out'} at ${F}, a both lane; leave lift out`);
    }
    if (x.inSide !== undefined && x.inSide !== 1 && x.inSide !== -1) err(`${at}.inSide`, 'must be 1 or -1');
    if (x.distance !== undefined && !(typeof x.distance === 'number' && Math.abs(x.distance) <= SCENARIO_LIMITS.maxExtent)) err(`${at}.distance`, `must be metres from the lift, within ±${SCENARIO_LIMITS.maxExtent}`);
    if (q !== undefined && !(Number.isInteger(q) && (q as number) >= 1 && (q as number) <= SCENARIO_LIMITS.maxCapacity)) err(`${at}.queueCapacity`, `must be a whole number from 1 to ${SCENARIO_LIMITS.maxCapacity}`);
    if (x.output !== undefined && role === 'in') err(`${at}.output`, `${F} is an in lane: loads leave at out and both lanes, so give the output there`);
    const mine = sidesOf(x, g);
    front.forEach((y: Record<string, unknown>, i) => {
      if (i < j && typeof y?.height === 'number' && typeof h === 'number' && Math.abs(y.height - h) < 0.3 && sidesOf(y, g).some((v) => mine.includes(v)))
        err(`${at}.height`, `is ${h} m, within 0.3 m of F${i + 1} (${y.height} m) on the same side; lanes on one side need a tote's height between them`);
    });
  });
}

/** Give `a` the front lanes in `specs`: its feeds, outfeed and lift trips go through them from now on. */
function installFront(a: StorageAisle, specs: readonly FrontLaneOptions[]): void {
  const A = a as unknown as Inner;
  const sim = A.sim, id = A.id, t0 = sim.time, h = A.liftSpec.handlingTime;
  const g = { levels: A.levels, levelHeight: A.levelHeight, firstLevel: A.firstLevel, lifts: A.liftList.length, inSide: Math.sign(A.inZ), both: A.liftsBoth };
  checkLanes(specs, g, (at, m) => {
    throw new Error(`"${id}": front${at} ${m}`);
  });
  const lanes: Lane[] = specs.map((f, k) => {
    assertNode(id, `front[${k}].output`, f.output, false);
    const z = sidesOf(f as unknown as Record<string, unknown>, g)[0]! * 0.4;
    return {
      name: `F${k + 1}`, k, height: f.height, role: f.role, lift: f.lift, takes: f.role !== 'out', gives: f.role !== 'in',
      x: A.liftX - (f.distance ?? A.liftX - (A.opts.feedX ?? A.feedX)), inZ: z, outZ: f.role === 'both' ? -z : z, cap: f.queueCapacity ?? A.queueCapacity,
      inQ: [], outQ: [], outRes: 0, clearAt: -Infinity, inSplit: new TimeSplit(t0), outSplit: new TimeSplit(t0), passedTo: {}, port: null, output: f.output,
      get waiting() {
        return { in: this.inQ.length, out: this.outQ.length };
      },
    };
  });
  A.front = lanes;
  const arrived = new Map<Load, number>();
  /** Loads passing through, with the lane they leave at. */
  const passTo = new Map<Load, Lane>();
  const proto = StorageAisle.prototype as unknown as Inner;

  const room = (L: Lane) => L.cap - L.outQ.length - L.outRes;
  const outputOf = (L: Lane) => L.output ?? A.output;
  const outs = lanes.filter((L) => L.gives);
  // Retrieved loads leave at an out or both lane: an aisle with an output, or asked for a load, needs one.
  const noOut = () => {
    throw new Error(`"${id}": front has no out or both lane for retrieved loads`);
  };
  if (!outs.length) {
    if (A.output) noOut();
    a.retrieve = noOut;
  }
  /** Of `list`, the lane whose output is fewest hops from `dest` (ties: the lower lane), or undefined when none leads there. */
  const nearest = (list: Lane[], dest: string): Lane | undefined => {
    let best: Lane | undefined, bh = Infinity;
    for (const L of list) {
      const o = outputOf(L), n = !o ? Infinity : o.id === dest ? 0 : (sim.distancesTo(dest).get(o) ?? Infinity);
      if (n < bh) (best = L), (bh = n);
    }
    return best;
  };
  /** The lane a load whose `dest` another lane leads to leaves at (undefined: it is stored, as is a load sent to this aisle). */
  const passLane = (load: Partial<Load>, from: Lane): Lane | undefined => {
    const d = load.dest;
    if (typeof d === 'string' && d !== id && !lanes.some((L) => L.port?.id === d)) return nearest(outs.filter((L) => L !== from), d);
  };
  /** The lane a retrieved load leaves at: the one leading to its dest, else the first with an output, else the first out lane. */
  const outLane = (load: Load): Lane => (typeof load.dest === 'string' && nearest(outs, load.dest)) || outs.find(outputOf) || outs[0] || noOut();
  /** True if `lift` serves lane L in direction `dir` now (a named lift that is down hands its lanes to the others). */
  const serves = (lift: Lift, L: Lane, dir: 'in' | 'out') => {
    const r = A.roleOf(lift), named = A.liftList[L.lift ?? -1];
    return (r === 'both' || r === dir) && (dir === 'in' ? L.takes : L.gives) && (!named || named.down || named === lift);
  };
  const place = (L: Lane, i: number, out?: boolean): V3 => [L.x - i * PITCH, L.height, out ? L.outZ : L.inZ];
  const unclaimed = (q: Load[]) => q.filter((l) => !A.claimed.has(l));
  A.inQueues = () => lanes.flatMap((L) => L.inQ);

  // ---------------------------------------------------------- loads coming in
  const canIn = (L: Lane, load: LoadSize): boolean => {
    const last = L.inQ.at(-1);
    return (
      L.takes &&
      !A.down &&
      // (the aisle's own check warns once about a load too big for its slots)
      (A.sizeFits(load, 'canAccept: load') || proto.canAccept.call(A, load)) &&
      !A.liftList.every((l) => l.down) &&
      !(last && A.seenLocal(last, sim.time)[0] < place(L, L.inQ.length - 1)[0] - 0.02) &&
      // a load a lift has just taken off the lane must be clear of the new one's place
      A.clearOf(place(L, L.inQ.length), load) &&
      L.inQ.length < L.cap &&
      (A.storable() > lanes.reduce((s, m) => s + m.inQ.filter((l) => !passTo.has(l)).length, 0) || !!passLane(load as Partial<Load>, L))
    );
  };
  const acceptIn = (L: Lane, load: Load): void => {
    load.holder = a;
    L.inQ.push(load);
    A.spot.set(load, { k: 'lane', lane: L.k });
    arrived.set(load, sim.time);
    load.log(sim.time, id, 'enter');
    const to = passLane(load, L);
    if (to && A.policy?.passThrough?.({ aisle: a, load, from: L.name, to: to.name }, A.context('passThrough')) !== false) passTo.set(load, to);
    A.dispatch();
  };
  for (const L of lanes)
    if (L.takes)
      L.port = sim.add({
        id: `${id}.${L.name}.in`,
        get down() {
          return A.down;
        },
        canAccept: (load: LoadSize) => canIn(L, load),
        accept: (load: Load) => acceptIn(L, load),
        poseOf: (load: Load, out: Pose) => a.poseOf(load, out),
        outlets: () => [a],
      });
  // The aisle's own id is lane F1's in end.
  A.canAccept = (load) => canIn(lanes[0]!, load);
  A.accept = (load) => acceptIn(lanes[0]!, load);
  A.outlets = () => outs.map(outputOf).filter((o): o is FlowNode => !!o);

  // ---------------------------------------------------------- loads leaving
  A.releaseOutfeed = () => {
    for (const L of outs) {
      const out = outputOf(L);
      for (let load: Load | undefined; out && (load = L.outQ[0]) && out.canAccept(load); ) {
        A.shifting(L.outQ, () => L.outQ.shift());
        A.spot.delete(load);
        A.xfer.delete(load);
        A.requested.delete(load);
        if (passTo.delete(load)) load.log(sim.time, id, 'passed');
        else {
          load.log(sim.time, id, 'retrieved');
          sim.metrics.mark(`${id}.retrieved`, sim.time);
          A.opts.onRetrieved?.(load, sim);
        }
        out.accept(load);
        const speed = (out as { speed?: unknown }).speed;
        if (typeof speed === 'number' && speed > 0) L.clearAt = Math.max(L.clearAt, sim.time + (Math.max(load.length, load.width ?? 0) + 0.05) / speed);
      }
    }
  };
  A.trackFront = () => {
    const t = sim.time;
    for (const L of lanes) {
      L.inSplit.set(t, L.inQ.length ? 'waiting' : 'starved');
      if (L.outQ.length) L.outSplit.set(t, 'blocked');
      else if (t < L.clearAt) L.outSplit.set(t, 'busy', L.clearAt);
      else L.outSplit.set(t, 'starved');
    }
  };

  // ---------------------------------------------------------- where loads are
  const laneOf = (load: Load) => {
    const s = A.spot.get(load);
    if (s?.k === 'lane') {
      const L = lanes[s.lane!]!;
      return { L, out: s.out, i: (s.out ? L.outQ : L.inQ).indexOf(load) };
    }
  };
  A.localPose = (load, t) => {
    const w = laneOf(load);
    return w ? place(w.L, w.i, w.out) : proto.localPose.call(A, load, t);
  };
  A.locate = (load) => {
    const w = laneOf(load);
    return w ? { at: w.out ? 'outfeed' : 'infeed', index: w.i } : proto.locate.call(A, load);
  };
  A.laneOf = (load) => laneOf(load)?.L.name ?? null;
  A.limits = (opts = {}) => {
    const t = sim.time;
    const passThrough: Record<string, number> = {};
    for (const L of lanes) for (const [to, c] of Object.entries(L.passedTo)) passThrough[`${L.name}-${to}`] = c;
    const front = lanes.flatMap((L) => [...(L.takes ? [{ id: `${L.name}.in`, split: L.inSplit.read(t) }] : []), ...(L.gives ? [{ id: `${L.name}.out`, split: L.outSplit.read(t) }] : [])]);
    return aisleLimits({
      aisle: id, elapsed: t - A.startedAt, margin: opts.margin, shuttles: A.shuttleList.map((s) => s.split.read(t)), lifts: A.liftList.map((l) => l.split.read(t)),
      infeed: front[0]!.split, outfeed: front[0]!.split, front, passThrough, stored: A.storedBy.slice(), retrieved: A.retrievedBy.slice(),
    });
  };

  // ---------------------------------------------------------- lift trips
  /** Move the lift to `y`, then move `loads` to their places `to(j)` over the handling time; then `then`. */
  const hand = (lift: Lift, y: number, loads: Load[], acts: Acts, at: 'reached' | 'delivered', to: (j: number) => V3, then: () => void) =>
    A.moveThen(lift.mover, y, () => {
      A.note(acts, at);
      loads.forEach((load, j) => A.transfer(load, h, to(j)));
      A.after(h, () => {
        A.note(acts, at === 'reached' ? 'lifted' : 'ended');
        then();
      });
    }, at < 'r' ? to(0)[2] : A.localPose(loads[0]!, sim.time)[2], loads);
  /** A trip's levels in one sweep, from the end nearer to `y`. */
  const sweep = (levels: number[], y: number) => {
    const s = [...new Set(levels)].sort((p, q) => A.levelY(p) - A.levelY(q));
    if (s.length > 1 && Math.abs(A.levelY(s.at(-1)!) - y) < Math.abs(A.levelY(s[0]!) - y)) s.reverse();
    return s;
  };
  /** Set `loads` down on lane L's out-feed, then hand on what can go. */
  const drop = (lift: Lift, L: Lane, loads: Load[], acts: Acts, done?: () => void) =>
    A.comeDown(lift, L.height, loads, (release) => hand(lift, L.height, loads, acts, 'delivered', (j) => place(L, L.outQ.length + j, true), () => {
      release();
      A.shifting(L.outQ, () => {
        for (const load of loads) L.outRes--, L.outQ.push(load), A.spot.set(load, { k: 'lane', lane: L.k, out: true }), A.claimed.delete(load);
      }, loads);
      done?.();
      A.liftDone(lift);
      A.releaseOutfeed();
      A.trackFront();
    }));

  // the oldest store waiting (ties: the lower lane), and its lane's height
  A.inHead = () => {
    let r = [Infinity];
    for (const L of lanes) {
      const l = unclaimed(L.inQ)[0];
      if (l && arrived.get(l)! < r[0]!) r = [arrived.get(l)!, L.height];
    }
    return r;
  };

  A.dispatchLift = (lift) => {
    const t = sim.time, idx = A.liftList.indexOf(lift), role = A.roleOf(lift), cap = A.liftLoads, y = lift.mover.positionAt(t), part = `lift/${idx}`;
    // Inbound: the lane with the oldest waiting load (ties: the lower lane) that can go now: into the rack, or
    // through to the lane its dest is reached from.
    const heads = lanes
      // (not while the other lift still takes a lane's first load, or a level's: the next would pass through it)
      .filter((L) => serves(lift, L, 'in') && L.inQ.some((l, i) => !i && !A.claimed.has(l)))
      .map((L) => [L, unclaimed(L.inQ)[0]!] as const)
      .sort((p, q) => arrived.get(p[1])! - arrived.get(q[1])! || p[0].k - q[0].k);
    const go = heads.find(([, l]) => (passTo.has(l) ? room(passTo.get(l)!) > 0 : A.pickInboundLevel(l)));
    // Outbound: the nearest levels with loads waiting, for the first load whose lane this lift serves and has room.
    const outLevels = role === 'in' ? [] : [...Array(A.levels).keys()].filter((lv) => A.outBuf[lv]!.some((l, i) => !i && !A.claimed.has(l))).sort((p, q) => Math.abs(A.levelY(p) - y) - Math.abs(A.levelY(q) - y));
    // both ways: the level whose load has waited longest first (ties: the nearer)
    if (A.liftsBoth) outLevels.sort((p, q) => A.headAge(p) - A.headAge(q));
    const outTo = outLevels.map((lv) => outLane(unclaimed(A.outBuf[lv]!)[0]!)), oi = outTo.findIndex((M) => serves(lift, M, 'out') && room(M) > 0);
    const OUT = outTo[oi];
    const canIn = !!go, canOut = !!OUT;
    if (!canIn && !canOut) return lift.split.set(t, heads.length || outLevels.length ? 'waiting' : 'starved');
    let doOut = canOut && (!canIn || lift.preferOut);
    // both ways: the oldest job (ties: the retrieval)
    if (A.liftsBoth && canIn && canOut) doOut = A.headAge(outLevels[oi]!) <= arrived.get(go![1])!;
    const pick = A.policy?.lift?.({ aisle: a, lift: idx, role, height: y, canIn, canOut, infeedWaiting: lanes.reduce((s, M) => s + unclaimed(M.inQ).length, 0), outLevels: outLevels.slice(), alternate: doOut ? 'out' : 'in' }, A.context('lift'));
    if (pick === null) return lift.split.set(t, 'waiting');
    if (pick !== undefined) {
      if ((pick === 'out' && !canOut) || (pick === 'in' && !canIn) || (pick !== 'in' && pick !== 'out')) throw new Error(`${id}: lift policy chose "${String(pick)}", which is not possible now`);
      doOut = pick === 'out';
    }
    lift.preferOut = !doOut;
    lift.active = true;
    lift.busy.set(t, true);
    lift.split.set(t, 'busy');
    const take: Load[] = [], levels: number[] = [];

    if (!doOut) {
      const IN = go![0], through = passTo.get(go![1]);
      // the loads at the head of the lane that go the same way: all into the rack, or all through to one lane
      for (const l of unclaimed(IN.inQ)) {
        if (take.length >= (through ? Math.min(cap, room(through)) : cap) || passTo.get(l) !== through) break;
        if (!through) {
          const target = A.pickInboundLevel(l);
          if (!target) break;
          A.reserved[target.slot] = true;
          A.reservedCount++;
          A.targetSlot.set(l, target.slot);
          A.inBufReserved[target.level]!++;
          levels.push(target.level);
        }
        A.claimed.add(l);
        take.push(l);
      }
      if (through) through.outRes += take.length;
      const acts = take.map((l) => A.begin(part, through ? 'ride' : 'store', l));
      return hand(lift, IN.height, take, acts, 'reached', (i) => A.liftPlace(lift, i, IN.height), () => {
        A.shifting(IN.inQ, () => take.forEach((load, i) => (IN.inQ.splice(IN.inQ.indexOf(load), 1), arrived.delete(load), A.spot.set(load, { k: 'lift', lift: idx, i }), A.lifted.add(load))));
        if (through)
          // ride on to the other lane and leave without being stored
          return drop(lift, through, take, acts, () => {
            const n = take.length;
            IN.passedTo[through.name] = (IN.passedTo[through.name] ?? 0) + n;
            sim.metrics.inc(`${id}.passThrough`, n);
            sim.metrics.inc(`${id}.passThrough.${IN.name}-${through.name}`, n);
          });
        // set them down level by level in one sweep from the lane's height
        const stops = sweep(levels, IN.height);
        const next = (k: number): void => {
          if (k >= stops.length) return A.liftDone(lift);
          const level = stops[k]!, ly = A.levelY(level) + A.slotOffset, buf = A.inBuf[level]!;
          const here = take.filter((_, i) => levels[i] === level);
          const aboard = take.filter((_, i) => stops.indexOf(levels[i]!) >= k);
          A.comeDown(lift, ly, aboard, (release) => A.entry(level, () => hand(lift, ly, here, acts.filter((_, i) => levels[i] === level), 'delivered', (j) => { const [x, z] = A.inDrop(buf.length, here.length, j); return [x, ly, z]; }, () => {
            A.shifting(buf, () => {
              for (const load of here) A.inBufReserved[level]!--, buf.push(load), A.spot.set(load, { k: 'inBuffer', level }), A.claimed.delete(load);
            }, here);
            release();
            next(k + 1);
          })));
        };
        next(0);
      });
    }

    // Outbound to one lane: loads for it, nearest level first, up to the lift's capacity and the lane's room.
    for (const level of outLevels)
      for (const l of unclaimed(A.outBuf[level]!))
        if (take.length < Math.min(cap, room(OUT!)) && outLane(l) === OUT) A.claimed.add(l), take.push(l), levels.push(level);
    OUT!.outRes += take.length;
    const stops = sweep(levels, y);
    let carried = 0;
    const acts = take.map((l) => A.begin(part, 'retrieve', l));
    const next = (k: number): void => {
      if (k >= stops.length) return drop(lift, OUT!, take, acts);
      const level = stops[k]!, ly = A.levelY(level) + A.slotOffset, buf = A.outBuf[level]!;
      const here = take.filter((_, i) => levels[i] === level);
      const aboard = take.filter((_, i) => stops.indexOf(levels[i]!) <= k);
      A.comeDown(lift, ly, aboard, (release) => hand(lift, ly, here, acts.filter((_, i) => levels[i] === level), 'reached', (j) => A.liftPlace(lift, carried + j, ly), () => {
        A.shifting(buf, () => {
          for (const load of here) buf.splice(buf.indexOf(load), 1), A.spot.set(load, { k: 'lift', lift: idx, i: carried++ }), A.lifted.add(load);
        });
        release();
        next(k + 1);
      }));
    };
    next(0);
  };
}

aisleExtensions.front = installFront;
frontLaneCheck.fn = checkLanes;
