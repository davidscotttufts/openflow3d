import { assertKnownKeys } from '../core/keys.js';
import { type Activity, Simulation } from '../core/simulation.js';
import { checkDuration, checkSeed, checkSeeds } from '../scenario/options.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { type Booked, bookedTrucks, isLate } from './booked.js';
import { type BuiltOperations, buildOperations } from './build.js';
import { type Chance, chance } from './chance.js';
import type { DockDoor } from './dock-door.js';
import { orderKey } from './order-key.js';
import type { OperationsSpec } from './spec.js';
import { type TruckVisit, suits } from './truck.js';
import { type Change, applyChanges } from './try-changes.js';

/** Why a step took longer than it had to. Times and lengths are in seconds. */
export type LateCause =
  /** Another truck stood at a door this one could have had. */
  | { what: 'truck'; truck: string; door: string; seconds: number }
  /** Such a door was closed. */
  | { what: 'closed'; door: string; seconds: number; reason: string }
  /** A door had failed. */
  | { what: 'down'; door: string; seconds: number }
  /** The way out of the door was full, so nothing could be unloaded. */
  | { what: 'full'; place: string; seconds: number }
  /** The last order to be put on the truck, and when it got how far. */
  | { what: 'order'; order: string; placed: number; released?: number; picked?: number; staged?: number; loaded?: number }
  /** The longest that work on its loads or orders waited for a crew or fleet. For a full way out: on any loads from that door. */
  | { what: 'team'; team: string; seconds: number };

/** One part of a truck's visit. */
export interface LateStep {
  /** "arrive" runs from the booked time, and ends before it starts for a truck that is early. */
  step: 'arrive' | 'wait' | 'dock' | 'unload' | 'load';
  from: number;
  to: number;
  /** Seconds it takes with nothing in the way. */
  least: number;
  /** Seconds longer than that; below 0 is time gained. */
  lost: number;
  because: LateCause[];
}

export interface LateTruck {
  id: string;
  /** Its door, once it was sent to one. */
  door?: string;
  booked?: number;
  leaveBy?: number;
  /** When it pulled away; missing if it was still there when the run stopped. */
  left?: number;
  /** Seconds after `leaveBy`, so far if it is still there. Below 0: in time. */
  late?: number;
  /** Seconds to spare in its booking: `leaveBy` less the booked time and the `least` of each step. Below 0 it can't be in time. */
  spare?: number;
  /** For a booked truck, `late` is what the steps lost together, less `spare`. */
  steps: LateStep[];
}

/** A truck that waited for a door because a late one was still at it. */
export interface HeldUp {
  truck: string;
  door: string;
  /** Of its wait, the seconds after the one before should have left. */
  seconds: number;
  /** Seconds it left after its own `leaveBy`; 0 if in time or without one. */
  late: number;
}

/** A change after which the truck left in time in the run that was looked at. */
export interface LateFix {
  change: Change;
  /** How often the truck is late over all the seeds, as it is and with the change. */
  before: Chance;
  after: Chance;
  /** Trucks late a run, this one included, on average. */
  trucksLate: { before: number; after: number };
}

export interface WhyLate {
  seed: number;
  /** The truck, and then the ones that made it wait, each held up by the next: the last is where it began. */
  chain: LateTruck[];
  /** Trucks that waited because of it, in order; each held up the next. */
  heldUp: HeldUp[];
  /** Orders of a shipping plan it left without, and those it took after their promised time. */
  orders?: { behind: number; late: number };
  /**
   * The smallest change of each kind that fixes it, best first: its own
   * booking or that of a truck in the chain earlier, or more people or
   * vehicles. Empty for a truck in time.
   */
  fixes: LateFix[];
  /** Changes tried, fixes included. */
  tried: Change[];
}

export interface WhyLateOptions {
  /** The booked truck. Default: the one that is most late. */
  truck?: string;
  /** The run to look at. Default: the scenario's seed, else 1. */
  seed?: number;
  /** Runs each fix is checked on. Default 1 to 10. */
  seeds?: readonly number[];
  /** Seconds to run. Default: the scenario's duration, else 3600. */
  duration?: number;
  /** False: don't look for a fix. Default true. */
  fixes?: boolean;
}

/** How much earlier a booking is tried, and how many more people or vehicles. */
export const EARLIER = [900, 1800, 3600, 7200];
export const MORE = [1, 2];
/** Added people and vehicles are there from this long before the truck is booked, as its orders are picked before it comes. */
export const AHEAD = 7200;

const start = (scenario: ScenarioSpec, operations: OperationsSpec, seed: number) => {
  const sim = new Simulation({ seed, dt: scenario.dt, streams: 'separate' });
  return { sim, built: buildOperations(sim, scenario, operations) };
};

/** What has to be noted while it runs. */
export class Watch {
  readonly activities: Activity[] = [];
  /** Load id to the truck it came or went on, and to its door. */
  readonly truckOf = new Map<number, { visit: TruckVisit; door: string }>();
  /** Seconds a truck could not be unloaded as the way out was full. */
  readonly full = new Map<TruckVisit, number>();
  readonly downs: { door: string; from: number; to: number }[] = [];
  private readonly last = new Map<TruckVisit, { left: number; t: number }>();
  private readonly down = new Map<string, { door: string; from: number; to: number }>();

  constructor(
    private readonly sim: Simulation,
    private readonly doors: readonly DockDoor[],
    private readonly handling: ReadonlyMap<string, number>,
  ) {
    // People, vehicles and stations: a lift's queue is no team that is short of hands.
    sim.on('activity', (a) => {
      if (a.work === undefined) this.activities.push(a);
    });
    sim.add(this);
  }

  step(): void {
    const t = this.sim.time;
    for (const d of this.doors) {
      if (d.down) {
        const open = this.down.get(d.id);
        if (open) open.to = t;
        else {
          const x = { door: d.id, from: t, to: t };
          this.down.set(d.id, x);
          this.downs.push(x);
        }
      } else this.down.delete(d.id);
      const v = d.visit;
      if (!v) continue;
      for (let i = d.loads.length - 1; i >= 0 && this.truckOf.get(d.loads[i]!.id)?.visit !== v; i--) this.truckOf.set(d.loads[i]!.id, { visit: v, door: d.id });
      if (v.docked === undefined || v.emptied !== undefined || d.mode !== 'inbound') continue;
      const next = d.loads.at(-1);
      const was = this.last.get(v);
      if (!was || was.left !== d.loads.length) this.last.set(v, { left: d.loads.length, t });
      else if (next && !d.down && d.output && t - was.t > this.handling.get(d.id)! + 1e-9 && !d.output.canAccept(next)) this.full.set(v, (this.full.get(v) ?? 0) + this.sim.dt);
    }
  }
}

/** Seconds each dock takes to unload a load. */
export const handlingTimes = (s: ScenarioSpec): Map<string, number> => new Map(s.nodes.flatMap((n) => (n.type === 'dock' ? [[n.id, n.handlingTime ?? 60] as const] : [])));

/** Seconds that two spans share. */
const shared = (a: number, b: number, c: number, d: number) => Math.max(0, Math.min(b, d) - Math.max(a, c));

export class Look {
  readonly end: number;
  /** Waits up to this long are only the steps of the clock. */
  private readonly tick: number;
  readonly trucks: Booked[];

  constructor(
    private readonly built: BuiltOperations,
    private readonly ops: OperationsSpec,
    private readonly watch: Watch,
    private readonly handling: ReadonlyMap<string, number>,
    private readonly maneuver: ReadonlyMap<string, number>,
    end: number,
    dt: number,
  ) {
    this.end = end;
    this.tick = 2 * dt;
    this.trucks = bookedTrucks(built, ops);
  }

  private doorOf(v: TruckVisit): DockDoor | undefined {
    return this.built.doors.find((d) => d.visits.includes(v));
  }

  /** The truck at this one's door just before it, if it kept this one waiting. */
  before(v: TruckVisit): TruckVisit | undefined {
    const d = this.doorOf(v);
    const i = d ? d.visits.indexOf(v) : -1;
    const came = v.arrived ?? Infinity;
    return d?.visits.slice(0, Math.max(0, i)).reverse().find((x) => x.called !== undefined && this.gone(d, x) > came + this.tick);
  }

  /** When the door was clear of a truck. */
  private gone(d: DockDoor, v: TruckVisit): number {
    return v.left === undefined ? this.end : Math.min(this.end, v.left + this.maneuver.get(d.id)!);
  }

  private waitCauses(b: Booked | undefined, v: TruckVisit, from: number, to: number): LateCause[] {
    const at = this.doorOf(v);
    const yard = this.built.yards.find((y) => y.visits.includes(v));
    // The doors it fits don't depend on where its loads go or on their colour.
    const booking = b && { ...b.a, load: b.a.load && { ...b.a.load, dest: undefined, route: undefined, color: undefined } };
    const doors = yard ? yard.doors.filter((d) => suits(d, booking)) : at ? [at] : [];
    const out: LateCause[] = [];
    for (const d of doors) {
      for (const x of d.visits) {
        if (x === v || x.called === undefined) continue;
        const seconds = shared(from, to, x.called, this.gone(d, x));
        if (seconds > this.tick) out.push({ what: 'truck', truck: x.id, door: d.id, seconds });
      }
      for (const c of this.ops.docks?.[d.id]?.closures ?? []) {
        const seconds = shared(from, to, c.from, c.to);
        if (seconds > this.tick) out.push({ what: 'closed', door: d.id, seconds, reason: c.reason ?? 'closed' });
      }
      out.push(...this.failed(d.id, from, to));
    }
    return out;
  }

  private failed(door: string, from: number, to: number): LateCause[] {
    const seconds = this.watch.downs.filter((x) => x.door === door).reduce((n, x) => n + shared(from, to, x.from, x.to), 0);
    return seconds > this.tick ? [{ what: 'down', door, seconds }] : [];
  }

  /** The longest wait for each team in work that this is about. */
  private teams(from: number, to: number, about: (a: Activity) => boolean): LateCause[] {
    const longest = new Map<string, number>();
    for (const a of this.watch.activities) {
      if (a.asked === undefined || a.first || a.asked > to || (a.ended ?? this.end) < from || !about(a)) continue;
      const team = a.actor.split('/')[0]!;
      longest.set(team, Math.max(longest.get(team) ?? 0, a.began - a.asked));
    }
    return [...longest].filter(([, s]) => s > 1).map(([team, seconds]) => ({ what: 'team' as const, team, seconds }));
  }

  explain(v: TruckVisit, b?: Booked): LateTruck {
    const steps: LateStep[] = [];
    const d = this.doorOf(v);
    const step = (name: LateStep['step'], from: number, to: number, least: number, because: LateCause[] = []) => void steps.push({ step: name, from, to, least, lost: to - from - least, because });
    const { end } = this;
    if (v.booked !== undefined) step('arrive', v.booked, v.arrived ?? end, 0);
    if (v.arrived !== undefined) {
      const called = v.called ?? end;
      step('wait', v.arrived, called, 0, this.waitCauses(b, v, v.arrived, called));
    }
    if (d && v.called !== undefined) step('dock', v.called, v.docked ?? end, this.maneuver.get(d.id)!);
    if (d && v.docked !== undefined) {
      const loads = this.watch.truckOf;
      const unloads = v.emptied !== undefined || (d.kind !== 'outbound' && b?.a.direction !== 'outbound');
      if (unloads) {
        const to = v.emptied ?? end;
        const full = this.watch.full.get(v);
        step('unload', v.docked, to, v.unloaded * this.handling.get(d.id)!, [
          ...this.failed(d.id, v.docked, to),
          ...(full ? [{ what: 'full' as const, place: d.output?.id ?? d.id, seconds: full }, ...this.teams(v.docked, to, (a) => a.load !== undefined && loads.get(a.load)?.door === d.id)] : []),
        ]);
      }
      const from = unloads ? v.emptied : v.docked;
      if (from !== undefined && (v.left === undefined || v.left > from || !unloads)) {
        const to = v.left ?? end;
        const records = this.built.shipping.filter((p) => p.hasTruck(v.id, d.id)).flatMap((p) => p.records.filter((r) => r.truck === v.id));
        const keys = new Set(records.map((r) => orderKey(r.order)));
        const last = records.reduce<(typeof records)[number] | undefined>((x, r) => (!x || (r.loaded ?? Infinity) > (x.loaded ?? Infinity) ? r : x), undefined);
        const times = (['released', 'picked', 'staged', 'loaded'] as const).filter((k) => last?.[k] !== undefined).map((k) => [k, last![k]!]);
        step('load', from, to, v.loaded * (d.staging?.loadTime ?? 0), [
          ...this.failed(d.id, from, to),
          ...(last ? [{ what: 'order' as const, order: orderKey(last.order), placed: last.placed, ...(Object.fromEntries(times) as { loaded?: number }) }] : []),
          // Its loads are moved, and its orders picked, long before it comes.
          ...this.teams(0, to, (a) => {
            const about = a.about?.orders ?? [a.about?.order];
            return (a.load !== undefined && loads.get(a.load)?.visit === v) || (Array.isArray(about) && about.some((k) => keys.has(String(k))));
          }),
        ]);
      }
    }
    const { leaveBy, booked, left } = v;
    const late = leaveBy === undefined ? undefined : (left ?? end) - leaveBy;
    return {
      id: v.id,
      ...(d && { door: d.id }),
      ...(booked !== undefined && { booked }),
      ...(leaveBy !== undefined && { leaveBy }),
      ...(left !== undefined && { left }),
      ...(late !== undefined && { late }),
      ...(leaveBy !== undefined && booked !== undefined && { spare: leaveBy - booked - steps.reduce((n, s) => n + s.least, 0) }),
      steps,
    };
  }

  /** The trucks behind it at its door, for as long as each is held up by the one before. */
  heldUp(v: TruckVisit): HeldUp[] {
    const d = this.doorOf(v);
    const out: HeldUp[] = [];
    if (!d || v.leaveBy === undefined || v.docked === undefined) return out;
    /** When the door would have been clear. */
    let should = v.leaveBy + this.maneuver.get(d.id)!;
    for (let x = v; ; ) {
      const next = d.visits.slice(d.visits.indexOf(x) + 1).find((y) => y.arrived !== undefined);
      if (!next) return out;
      const called = next.called ?? this.end;
      const seconds = called - Math.max(next.arrived!, should);
      if (seconds <= this.tick) return out;
      out.push({ truck: next.id, door: d.id, seconds, late: next.leaveBy === undefined ? 0 : Math.max(0, (next.left ?? this.end) - next.leaveBy) });
      // Without the delay the next one would have been gone that much sooner.
      should = this.gone(d, next) - seconds;
      x = next;
    }
  }
}

/**
 * "Why was it late, and what would have helped?" Runs the site once and
 * follows one truck from its booked time to when it pulled away: how much each
 * step took beyond what it had to, and because of what. If it waited for a door,
 * the truck that stood there is followed too, back to where it began. It also
 * gives what waited because of it, and the smallest change of each kind that
 * gets it away in time, checked on other days as well.
 *
 * The runs have separate random streams, as in `tryChanges`. Returns undefined
 * if no truck is named and none is late.
 */
export function whyLate(scenario: unknown, operations: unknown, opts: WhyLateOptions = {}): WhyLate | undefined {
  const who = 'whyLate';
  assertKnownKeys(opts, ['truck', 'seed', 'seeds', 'duration', 'fixes'], who);
  const seeds = [...(opts.seeds ?? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])];
  checkSeeds(seeds, who);
  if (opts.seed !== undefined) checkSeed(opts.seed, who);
  checkDuration(opts.duration, who);
  const base = applyChanges(scenario, operations, []);
  const seed = opts.seed ?? base.scenario.seed ?? 1;
  const duration = opts.duration ?? base.scenario.duration ?? 3600;
  const docks = base.scenario.nodes.filter((n) => n.type === 'dock');
  const handling = handlingTimes(base.scenario);
  const maneuver = new Map(docks.map((n) => [n.id, n.maneuverTime ?? 60]));

  const { sim, built } = start(base.scenario, base.operations, seed);
  const watch = new Watch(sim, built.doors, handling);
  sim.run(duration);
  const look = new Look(built, base.operations, watch, handling, maneuver, sim.time, sim.dt);
  const over = (b: Booked) => (b.visit?.left ?? sim.time) - b.a.leaveBy!;
  let it: Booked | undefined;
  if (opts.truck === undefined) {
    if (!look.trucks.some((b) => b.a.leaveBy !== undefined)) throw new Error(`${who}: no booked truck has a leaveBy, so none can be late`);
    it = look.trucks.filter((b) => isLate(b) && over(b) > 0).sort((a, b) => over(b) - over(a))[0];
    if (!it) return undefined;
  } else {
    const found = look.trucks.filter((b) => b.id === opts.truck);
    if (found.length !== 1) throw new Error(`${who}: ${found.length ? `${found.length} booked trucks are` : 'no booked truck is'} called "${opts.truck}"`);
    it = found[0]!;
  }
  const truck = it;
  if (truck.a.leaveBy === undefined) throw new Error(`${who}: "${truck.id}" has no leaveBy, so it can't be late`);
  if (truck.visit?.noShow) throw new Error(`${who}: "${truck.id}" never came in this run (seed ${seed})`);
  // Nothing is known yet of one that is still to come.
  const visit: TruckVisit = truck.visit ?? { id: truck.id, booked: truck.a.at, leaveBy: truck.a.leaveBy, unloaded: 0, loaded: 0 };

  const chain: LateTruck[] = [];
  for (let v: TruckVisit | undefined = visit; v; v = look.before(v)) chain.push(look.explain(v, look.trucks.find((b) => b.visit === v)));
  const plan = built.shipping.find((p) => p.hasTruck(visit.id, chain[0]!.door ?? truck.at));
  const result: WhyLate = {
    seed,
    chain,
    heldUp: look.heldUp(visit),
    ...(plan && { orders: { behind: plan.leftBehind(visit.id) ?? 0, late: plan.records.filter((r) => r.truck === visit.id && (r.left ?? 0) > r.shipBy + 1e-9).length } }),
    fixes: [],
    tried: [],
  };
  const { leaveBy } = truck.a;
  if (opts.fixes === false || !isLate(truck) || sim.time <= leaveBy) return result;

  /** Is the truck still late with this change, in the run looked at? Undefined if the change can't be made. */
  const helps = (change: Change): boolean | undefined => {
    let changed;
    try {
      changed = applyChanges(base.scenario, base.operations, [change]);
    } catch {
      return undefined;
    }
    let run;
    try {
      run = start(changed.scenario, changed.operations, seed);
    } catch {
      // Such as a fleet with no room for one more vehicle.
      return undefined;
    }
    result.tried.push(change);
    run.sim.run(leaveBy + run.sim.dt);
    const b = bookedTrucks(run.built, changed.operations).find((x) => x.id === truck.id && x.at === truck.at)!;
    return !isLate(b);
  };
  const smallest: Change[] = [];
  const series = (list: Change[]) => {
    const found = list.find((c) => helps(c));
    if (found) smallest.push(found);
  };
  for (const t of chain) {
    const same = look.trucks.filter((b) => b.id === t.id);
    if (same.length === 1) series(EARLIER.filter((s) => s <= same[0]!.a.at).map((s) => ({ truck: t.id, at: same[0]!.a.at - s })));
  }
  const from = Math.max(0, truck.a.at - AHEAD);
  for (const n of base.scenario.nodes) if (n.type === 'crew' || n.type === 'fleet') series(MORE.map((count) => ({ add: n.id, count, from, to: leaveBy })));

  const all = (x: { scenario: ScenarioSpec; operations: OperationsSpec }) => {
    let late = 0;
    let trucks = 0;
    for (const s of seeds) {
      const run = start(x.scenario, x.operations, s);
      run.sim.run(duration);
      const due = bookedTrucks(run.built, x.operations).filter((b) => b.a.leaveBy !== undefined && b.a.leaveBy <= run.sim.time && isLate(b));
      trucks += due.length;
      if (due.some((b) => b.id === truck.id && b.at === truck.at)) late++;
    }
    return { late: chance(late, seeds.length), trucks: trucks / seeds.length };
  };
  if (!smallest.length) return result;
  const before = all(base);
  result.fixes = smallest
    .map((change) => {
      const after = all(applyChanges(base.scenario, base.operations, [change]));
      return { change, before: before.late, after: after.late, trucksLate: { before: before.trucks, after: after.trucks } };
    })
    .sort((a, b) => a.after.share - b.after.share || a.trucksLate.after - b.trucksLate.after);
  return result;
}
