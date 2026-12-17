import { Crew } from '../core/equipment/crew.js';
import { Fleet, type FleetPickup } from '../core/equipment/fleet.js';
import { Station } from '../core/equipment/station.js';
import { assertKnownKeys } from '../core/keys.js';
import type { Vec3 } from '../core/math.js';
import { Simulation } from '../core/simulation.js';
import { recordStates } from '../core/state-recorder.js';
import { checkDuration, checkSeed, checkStreams } from '../scenario/options.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { bookedTrucks, isLate } from './booked.js';
import { type BuiltOperations, buildOperations } from './build.js';
import { assertOperations } from './validate.js';
import { Watch, handlingTimes } from './why-late.js';
import { watchWork } from './work-by-hour.js';

/**
 * - `late`: a truck left after its `leaveBy`, or is still there.
 * - `left behind`: a truck left without orders that were planned on it.
 * - `short-handed`: more work for a crew or fleet than it could do.
 * - `blocked`: a station that was done but couldn't hand its load on, or a truck that couldn't be unloaded as the way out was full.
 * - `congested`: vehicles of a fleet waiting for each other.
 * - `idle`: a crew or fleet with nothing to do for most of its time.
 */
export type ProblemKind = 'late' | 'left behind' | 'short-handed' | 'blocked' | 'congested' | 'idle';

/** One problem in a run. Times are seconds of simulated time. */
export interface Problem {
  kind: ProblemKind;
  /** 1: a customer notices. 2: work is held up. 3: something isn't used. */
  level: 1 | 2 | 3;
  /** The truck, crew, fleet, station or door. */
  what: string;
  /**
   * How much, in seconds. `late`: after its `leaveBy`. `left behind`: the
   * longest that one of the orders ships after its promised time, so far if it hasn't yet. Level 2 and 3:
   * of one person, vehicle, station or door, added up over the run.
   */
  seconds: number;
  /** When it was at its worst. */
  from: number;
  to: number;
  /** Where to look: the door, station or waypoint. */
  place?: string;
  position?: [x: number, y: number, z: number];
  /** The figures it rests on; which ones depends on the kind (docs/operations.md). */
  evidence: Record<string, number>;
}

export interface Problems {
  seed: number;
  duration: number;
  /** Level 1 first, and in a level the one with the most seconds first; but trucks with orders that haven't shipped at all before others. */
  problems: Problem[];
}

export interface FindProblemsOptions {
  /** The run to look at. Default: the scenario's seed, else 1. */
  seed?: number;
  /** Seconds to run. Default: the scenario's duration, else 3600. */
  duration?: number;
  /** Random streams. Default: the scenario's. `whyLate` and `tryChanges` use "separate", so with that it is the same run as theirs. */
  streams?: 'shared' | 'separate';
}

/** Length of the stretches that crews and fleets are looked at in. */
const EVERY = 900;
/** Blocked or congested for less than this share of the time isn't worth a line. */
const HELD = 0.05;
/** Idle for less than this share of the time neither. */
const IDLE = 0.5;

/** Of the runs of neighbouring stretches that pass, the one that weighs most, as first and last index. */
function heaviest(n: number, ok: (i: number) => boolean, weight: (i: number) => number): [number, number] | undefined {
  let best: [number, number] | undefined;
  let most = 0;
  for (let i = 0; i < n; i++) {
    const start = i;
    let sum = 0;
    for (; i < n && ok(i); i++) sum += weight(i);
    if (sum > most) {
      most = sum;
      best = [start, i - 1];
    }
  }
  return best;
}

/** Where a crew's or a fleet's work, or a piece of equipment, is. */
function whereIs(built: BuiltOperations, id: string): Vec3 | undefined {
  const n = built.nodes.get(id) ?? built.pickAreas.find((a) => a.id === id);
  if (n instanceof Crew) return n.home;
  if (n instanceof Fleet) return n.waypoints[0];
  const frame = (n as { frame?: { origin: Vec3 } } | undefined)?.frame;
  if (frame) return frame.origin;
  for (const f of built.nodes.values()) {
    const p = f instanceof Fleet && (f.pickups as readonly FleetPickup[]).find((x) => x.id === id);
    if (p) return (f as Fleet).waypoints[p.waypoint];
  }
  return undefined;
}

/**
 * "What went wrong today?" Runs the site once and lists its problems, worst
 * first, each with its size, when and where it was at its worst, and the
 * figures it rests on. `showProblem` in `openflow3d/operations/three` takes the
 * 3D view there; `whyLate` and `tryChanges` look further.
 *
 * It is one run, so one day's luck: look at a few seeds before you act on it.
 */
export function findProblems(scenario: unknown, operations?: unknown, opts: FindProblemsOptions = {}): Problems {
  const who = 'findProblems';
  assertKnownKeys(opts, ['seed', 'duration', 'streams'], who);
  checkStreams(opts.streams, who);
  if (opts.seed !== undefined) checkSeed(opts.seed, who);
  checkDuration(opts.duration, who);
  const ops = assertOperations(operations ?? { operations: 1 }, scenario);
  const spec = scenario as ScenarioSpec;
  const seed = opts.seed ?? spec.seed ?? 1;
  const duration = opts.duration ?? spec.duration ?? 3600;
  const sim = new Simulation({ seed, dt: spec.dt, streams: opts.streams ?? spec.streams });
  const built = buildOperations(sim, spec, ops);

  const all = [...built.nodes.values()];
  const teams = all.filter((n): n is Crew | Fleet => n instanceof Crew || n instanceof Fleet);
  const stations = all.filter((n) => n instanceof Station).map((n) => (n as Station).id);
  const sums = watchWork(sim, teams, EVERY, duration);
  const watch = new Watch(sim, built.doors, handlingTimes(spec));
  const states = stations.length ? recordStates(sim, { nodes: stations }) : undefined;
  const periods = Math.ceil(duration / EVERY - 1e-9);
  const traffic = teams
    .filter((t): t is Fleet => t instanceof Fleet)
    .map((fleet) => ({ fleet, when: Array.from({ length: periods }, () => 0), where: new Map<number, number>() }));
  sim.add({
    step() {
      const i = Math.min(periods - 1, Math.floor((sim.time - sim.dt / 2) / EVERY));
      for (const t of traffic)
        for (const v of t.fleet.vehicles) {
          if (v.down || (v as typeof v & { waitingSince: number | null }).waitingSince === null || v.state === 'idle' || v.state === 'loading' || v.state === 'unloading') continue;
          t.when[i]! += sim.dt;
          t.where.set(v.node, (t.where.get(v.node) ?? 0) + sim.dt);
        }
    },
  });
  sim.run(duration);
  const end = sim.time;

  const problems: Problem[] = [];
  const add = (p: Omit<Problem, 'position'>, at: Vec3 | undefined = p.place === undefined ? undefined : whereIs(built, p.place)) => void problems.push({ ...p, ...(at && { position: [at.x, at.y, at.z] }) });
  const span = ([a, b]: [number, number]) => ({ from: a * EVERY, to: Math.min(duration, (b + 1) * EVERY) });

  for (const b of bookedTrucks(built, ops)) {
    const v = b.visit;
    const door = v?.door ?? (built.doors.some((d) => d.id === b.at) ? b.at : undefined);
    const place = door !== undefined ? { place: door } : {};
    const { leaveBy } = b.a;
    if (isLate(b) && end > leaveBy!) {
      const left = v?.left ?? end;
      add({ kind: 'late', level: 1, what: b.id, seconds: left - leaveBy!, from: leaveBy!, to: left, ...place, evidence: { leaveBy: leaveBy!, ...(v?.arrived !== undefined && { cameAfterBooked: v.arrived - b.a.at }), ...(v?.called !== undefined && { waitedForDoor: v.called - v.arrived! }), ...(v?.left !== undefined && { left: v.left }) } });
    }
    const plan = built.shipping.find((p) => p.hasTruck(b.id, door ?? b.at));
    const behind = plan?.leftBehind(b.id);
    if (!plan || !behind) continue;
    // Those promised on this truck that went, or will go, on another.
    const orders = plan.records.filter((r) => r.promised === b.id && r.truck !== b.id);
    const gone = v?.left ?? b.a.at;
    const to = Math.max(gone, ...orders.map((r) => r.left ?? end));
    add({ kind: 'left behind', level: 1, what: b.id, seconds: to - leaveBy!, from: gone, to, ...place, evidence: { orders: behind, stillHere: orders.filter((r) => r.left === undefined).length, noTruckLeft: orders.filter((r) => r.truck === undefined).length } });
  }

  const work = sums();
  teams.forEach((t, i) => {
    const { needed, possible, done } = work[i]!;
    const total = (x: readonly number[], [a, b]: [number, number] = [0, x.length - 1]) => x.slice(a, b + 1).reduce((n, y) => n + y, 0);
    const over = needed.map((n, h) => Math.max(0, n - possible[h]!));
    const size = t instanceof Crew ? t.members.length : t.vehicles.length;
    let open = 0;
    const carried = needed.map((n, h) => (open = Math.max(0, open + n - done[h]!)));
    // Until it has caught up. A minute each is rounding to steps and work in hand, not a shortage.
    const worst = over.some((x) => x > 60) ? heaviest(over.length, (h) => over[h]! > 60 || carried[h]! > 60 * size, (h) => over[h]!) : undefined;
    if (worst) {
      const { from, to } = span(worst);
      /** Waiting, by who asked for it. */
      const waits = new Map<string, number>();
      let longestWait = 0;
      for (const a of watch.activities) {
        if (a.asked === undefined || a.first || a.asked < from || a.asked >= to || a.actor.split('/')[0] !== t.id) continue;
        waits.set(a.place ?? '', (waits.get(a.place ?? '') ?? 0) + a.began - a.asked);
        longestWait = Math.max(longestWait, a.began - a.asked);
      }
      const place = [...waits].sort((x, y) => y[1] - x[1])[0]?.[0] || t.id;
      add({ kind: 'short-handed', level: 2, what: t.id, seconds: total(over), from, to, place, evidence: { needed: total(needed, worst), possible: total(possible, worst), more: Math.max(1, Math.ceil((total(needed, worst) - total(possible, worst)) / (to - from))), longestWait } });
    }
    const spare = total(possible) - total(done);
    const share = total(possible) > 0 ? spare / total(possible) : 0;
    if (share < IDLE) return;
    const quiet = heaviest(done.length, (h) => possible[h]! > 0 && 1 - done[h]! / possible[h]! >= IDLE, (h) => possible[h]! - done[h]!);
    if (quiet) add({ kind: 'idle', level: 3, what: t.id, seconds: spare, ...span(quiet), place: t.id, evidence: { share, size } });
  });

  for (const { fleet, when, where } of traffic) {
    const seconds = when.reduce((a, b) => a + b, 0);
    const used = work[teams.indexOf(fleet)]!.done.reduce((a, b) => a + b, 0);
    if (!(seconds >= HELD * used && seconds > 60)) continue;
    const i = when.indexOf(Math.max(...when));
    const [node, here] = [...where].sort((a, b) => b[1] - a[1])[0]!;
    add({ kind: 'congested', level: 2, what: fleet.id, seconds, ...span([i, i]), place: fleet.waypointIds[node]!, evidence: { share: seconds / Math.max(used, seconds), here } }, fleet.waypoints[node]);
  }

  const log = states?.log();
  for (const s of log?.summary ?? []) {
    if (s.share.blocked < HELD || s.time.blocked <= 60) continue;
    const held = log!.segments.filter((x) => x.resource === s.resource && x.state === 'blocked');
    const worst = held.reduce((a, b) => (b.to - b.from > a.to - a.from ? b : a));
    add({ kind: 'blocked', level: 2, what: s.resource, seconds: s.time.blocked, from: worst.from, to: worst.to, place: s.resource, evidence: { share: s.share.blocked, times: held.length } });
  }
  for (const d of built.doors) {
    const held = d.visits.flatMap((v) => (watch.full.get(v) ? [{ v, s: watch.full.get(v)! }] : []));
    const seconds = held.reduce((n, x) => n + x.s, 0);
    const unloading = d.visits.reduce((n, v) => n + (v.docked === undefined || d.kind === 'outbound' ? 0 : (v.emptied ?? end) - v.docked), 0);
    if (seconds <= 60 || seconds < HELD * unloading) continue;
    const worst = held.reduce((a, b) => (b.s > a.s ? b : a)).v;
    add({ kind: 'blocked', level: 2, what: d.id, seconds, from: worst.docked!, to: worst.emptied ?? end, place: d.id, evidence: { share: seconds / unloading, times: held.length } });
  }

  // Orders that haven't shipped at all come before those that shipped late.
  const stuck = (p: Problem) => (p.evidence.stillHere ? 1 : 0);
  problems.sort((a, b) => a.level - b.level || stuck(b) - stuck(a) || b.seconds - a.seconds);
  return { seed, duration, problems };
}
