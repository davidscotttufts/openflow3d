import { type Dist, checkDist, sample } from '../core/dist.js';
import type { LoadInit, LoadSize } from '../core/load.js';
import { Rng } from '../core/rng.js';
import type { Simulation } from '../core/simulation.js';
import { assertInteger, assertNonNegative, assertSizes, warnUnknownKeys } from '../core/equipment/check.js';

/** A truck booked to come to a dock door, or to a yard with several. Times are seconds of simulated time. */
export interface TruckAppointment {
  /** Name of the truck, unique at its dock. Default `<dock id>/<n>`, n counting the list from 1. */
  id?: string;
  /** When it is booked to arrive. */
  at: number;
  /**
   * Seconds it arrives after `at`; below 0 is early, e.g. `{ uniform: [-600, 1800] }`.
   * A plain number, `const`, `exp`, `normal` and `lognormal` are never below 0. Default 0.
   */
  late?: Dist;
  /** Chance that it never comes, 0 to 1. Default 0. */
  noShow?: number;
  /**
   * Seconds it comes after it would have, on top of `late`: a hold-up on the
   * road that is known of. Its booking and `leaveBy` stay, so it counts as late
   * if it leaves after them. Its luck is the same: a truck that would not have
   * come still doesn't. Default 0.
   */
  delay?: number;
  /** Inbound: loads it brings. Outbound: loads it leaves with. Default and most: the dock's `capacity`. */
  loads?: number;
  /** At a "both" door: loads it leaves with once it is unloaded. Default and most: the dock's `capacity`. */
  takes?: number;
  /** Inbound: what it brings, in place of the dock's `load` and `make`. */
  load?: LoadInit;
  /** Inbound: describe each load it brings (overrides `load`, which then only says what size to expect). */
  make?: (sim: Simulation) => LoadInit;
  /**
   * When it has to have left. A truck that leaves later counts in
   * `<dock id>.leftLate`; it isn't sent off part-full (that is `maxDwell`).
   */
  leaveBy?: number;
  /** In a `TruckYard`: the doors it may go to, by id. Default any that fits. */
  doors?: readonly string[];
  /**
   * What is to be done with it, where a door or a yard could do more than one
   * thing: "inbound" only unloads it, "outbound" only loads it, "both" unloads
   * and then loads it (needs a "both" door). Required in a `TruckYard` whose
   * doors differ; at a "both" door the default is "both".
   */
  direction?: 'inbound' | 'outbound' | 'both';
  /** @internal */
  news?: TruckNews;
}

/**
 * What is really known of a booked truck, in place of its luck: when it came,
 * since when it is known not to come, or that it hasn't come by some moment.
 * Set by `buildOperations` from `TruckArrival`s.
 * @internal
 */
export type TruckNews = { came: number } | { missing: number } | { notBy: number; seed: number };

/** What happened to one truck, in `dock.visits`. A time is missing until it happens. */
export interface TruckVisit {
  readonly id: string;
  /** Booked time; missing for a truck that came by `interval`. */
  readonly booked?: number;
  readonly leaveBy?: number;
  /** Loads it was booked with; missing when the booking doesn't say. */
  readonly planned?: number;
  /** Loads it was booked to take after being unloaded. */
  readonly takes?: number;
  /** True for a booked truck that never came (known from its booked time on). */
  noShow?: boolean;
  /** The door it was sent to by a `TruckYard`. */
  door?: string;
  /** Reached the yard. */
  arrived?: number;
  /** Its door was free and it began to back up to it. */
  called?: number;
  /** Stood at the door, ready to be unloaded or loaded. */
  docked?: number;
  /** The last load came off it. */
  emptied?: number;
  /** Finished, and began to pull away from the door. */
  left?: number;
  /** Loads taken off it so far. */
  unloaded: number;
  /** Loads put on it so far. */
  loaded: number;
}

/** A time a dock door takes no new truck. Seconds of simulated time. */
export interface DoorClosure {
  from: number;
  to: number;
  /** Why, for people to read. */
  reason?: string;
}

/** A truck in a yard or at a door, with its booking if it has one. */
export interface Truck {
  visit: TruckVisit;
  booking?: TruckAppointment;
  /** Called when it pulls away from the door. */
  onLeft?: (visit: TruckVisit) => void;
}

export const PALLET = { kind: 'pallet', length: 1.2, width: 0.8, height: 1.2 };

/** What an appointment needs to know of a door. */
interface Door {
  readonly id: string;
  readonly kind: 'inbound' | 'outbound' | 'both';
  readonly capacity: number;
  fits(load: LoadSize): number;
}

/** True if this door could ever take this booked truck. */
export function suits(door: Door, a: TruckAppointment | undefined): boolean {
  if (!a) return true;
  if (a.doors && !a.doors.includes(door.id)) return false;
  const job = a.direction ?? (a.takes !== undefined ? 'both' : door.kind);
  if (door.kind !== 'both' && job !== door.kind) return false;
  if (Math.max(a.loads ?? 0, a.takes ?? 0) > door.capacity) return false;
  return !(job !== 'outbound' && a.load && door.fits({ ...PALLET, ...a.load }) === 0);
}

/** Throws, naming the field, for a booking that makes no sense at these doors. */
export function checkAppointments(sim: Simulation, owner: string, id: string, list: readonly TruckAppointment[] | undefined, doors: readonly Door[], yard = false): readonly TruckAppointment[] {
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new TypeError(`"${id}": appointments must be a list of { at, ... } (got ${JSON.stringify(list)})`);
  const most = Math.max(...doors.map((d) => d.capacity));
  const names = new Set<string>();
  (list as readonly TruckAppointment[]).forEach((a, i) => {
    const f = `appointments[${i}]`;
    if (a === null || typeof a !== 'object' || Array.isArray(a)) throw new TypeError(`"${id}": ${f} must be { at, ... } (got ${JSON.stringify(a)})`);
    warnUnknownKeys((m) => sim.warn(m), `${owner} ${f}`, a, ['id', 'at', 'late', 'noShow', 'delay', 'loads', 'load', 'make', 'leaveBy', 'takes', 'direction', 'news', ...(yard ? ['doors'] : [])]);
    if (a.at === undefined) throw new TypeError(`"${id}": ${f}.at is required (the booked time in seconds)`);
    assertNonNegative(id, `${f}.at`, a.at);
    assertNonNegative(id, `${f}.leaveBy`, a.leaveBy);
    assertNonNegative(id, `${f}.delay`, a.delay);
    if (a.leaveBy !== undefined && a.leaveBy <= a.at) throw new RangeError(`"${id}": ${f}.leaveBy must be after at (got ${a.leaveBy} for ${a.at})`);
    if (a.noShow !== undefined && !(a.noShow >= 0 && a.noShow <= 1)) throw new RangeError(`"${id}": ${f}.noShow must be a number from 0 to 1 (got ${a.noShow})`);
    assertInteger(id, `${f}.loads`, a.loads);
    if (a.loads !== undefined && a.loads > most) throw new RangeError(`"${id}": ${f}.loads must be at most the ${yard ? "largest door's" : "dock's"} capacity, ${most} (got ${a.loads})`);
    assertInteger(id, `${f}.takes`, a.takes);
    if (a.takes !== undefined && a.takes > most) throw new RangeError(`"${id}": ${f}.takes must be at most the ${yard ? "largest door's" : "dock's"} capacity, ${most} (got ${a.takes})`);
    if (a.late !== undefined) {
      const err = checkDist(a.late);
      if (err) throw new Error(`"${id}": ${f}.late ${err} (got ${JSON.stringify(a.late)})`);
    }
    if (a.make !== undefined && typeof a.make !== 'function') throw new TypeError(`"${id}": ${f}.make must be a function`);
    assertSizes(id, `${f}.load`, a.load);
    if (a.direction !== undefined && a.direction !== 'inbound' && a.direction !== 'outbound' && a.direction !== 'both') throw new Error(`"${id}": ${f}.direction must be "inbound", "outbound" or "both" (got ${String(a.direction)})`);
    if (a.doors !== undefined) {
      if (!Array.isArray(a.doors) || !a.doors.length) throw new TypeError(`"${id}": ${f}.doors must be a list of door ids`);
      for (const d of a.doors) if (!doors.some((x) => x.id === d)) throw new Error(`"${id}": ${f}.doors: "${String(d)}" is not one of its doors (${doors.map((x) => x.id).join(', ')})`);
    }
    if (a.takes !== undefined && a.direction !== undefined && a.direction !== 'both') throw new Error(`"${id}": ${f}.takes is for a truck that is unloaded and then loaded (direction "both")`);
    const kinds = new Set(doors.filter((d) => !a.doors || a.doors.includes(d.id)).map((d) => d.kind));
    const job = a.direction ?? (a.takes !== undefined ? 'both' : undefined);
    if (job === undefined && kinds.size > 1) throw new Error(`"${id}": ${f}.direction is required ("inbound", "outbound" or "both"), as the truck could go to doors of different kinds`);
    if ((job ?? [...kinds][0]) === 'outbound' && (a.load !== undefined || a.make !== undefined)) throw new Error(`"${id}": ${f}: load and make are for inbound docks`);
    if (!doors.some((d) => suits(d, a))) {
      if (yard) throw new RangeError(`"${id}": ${f}: no door can take this truck (check its direction, doors, loads, takes and load)`);
      if (job !== undefined && doors[0]!.kind !== 'both' && job !== doors[0]!.kind) throw new Error(`"${id}": ${f}: ${a.direction === undefined ? 'takes' : `direction "${job}"`} doesn't suit this dock, whose mode is "${doors[0]!.kind}"`);
      throw new RangeError(`"${id}": ${f}.load doesn't fit the trailer`);
    }
    if (a.id !== undefined && (typeof a.id !== 'string' || a.id === '')) throw new TypeError(`"${id}": ${f}.id must be a non-empty string`);
    const name = a.id ?? `${id}/${i + 1}`;
    if (names.has(name)) throw new Error(`"${id}": ${f}.id "${name}" is used twice`);
    names.add(name);
  });
  return list;
}

export function checkClosures(sim: Simulation, owner: string, id: string, list: readonly DoorClosure[] | undefined): readonly DoorClosure[] {
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new TypeError(`"${id}": closures must be a list of { from, to, reason? } (got ${JSON.stringify(list)})`);
  (list as readonly DoorClosure[]).forEach((c, i) => {
    const f = `closures[${i}]`;
    if (c === null || typeof c !== 'object' || c.from === undefined || c.to === undefined) throw new TypeError(`"${id}": ${f} must be { from, to, reason? } (got ${JSON.stringify(c)})`);
    warnUnknownKeys((m) => sim.warn(m), `${owner} ${f}`, c, ['from', 'to', 'reason']);
    assertNonNegative(id, `${f}.from`, c.from);
    assertNonNegative(id, `${f}.to`, c.to);
    if (c.to <= c.from) throw new RangeError(`"${id}": ${f}.to must be after from (got ${c.to} for ${c.from})`);
    if (c.reason !== undefined && typeof c.reason !== 'string') throw new TypeError(`"${id}": ${f}.reason must be a string`);
  });
  return list;
}

/** Draw each booked truck's luck and schedule its arrival, or its no-show at the booked time. */
export function bookTrucks(sim: Simulation, rng: Rng, id: string, list: readonly TruckAppointment[], on: { arrive: (t: Truck) => void; missing: (v: TruckVisit) => void }): void {
  list.forEach((a, i) => {
    const visit: TruckVisit = {
      id: a.id ?? `${id}/${i + 1}`,
      booked: a.at,
      ...(a.leaveBy !== undefined && { leaveBy: a.leaveBy }),
      ...(a.loads !== undefined && { planned: a.loads }),
      ...(a.takes !== undefined && { takes: a.takes }),
      unloaded: 0,
      loaded: 0,
    };
    const missing = () => {
      visit.noShow = true;
      on.missing(visit);
    };
    const arrive = () => on.arrive({ visit, booking: a });
    // With separate streams each truck has its own, so that taking one out or adding one leaves the others' luck alone.
    const luck = sim.streamMode === 'separate' ? sim.stream(`demand:${id}/${visit.id}`) : rng;
    const news = a.news;
    if (news && 'came' in news) return void sim.at(news.came, arrive);
    if (news && 'missing' in news) return void sim.at(Math.min(a.at, news.missing - sim.dt), missing);
    const draw = (): readonly [number, () => void] => {
      // Both drawn for every truck that has them, so one truck's luck doesn't move the next one's.
      const never = a.noShow !== undefined && luck.next() < a.noShow;
      const late = a.late === undefined ? 0 : sample(a.late, luck);
      return never ? [a.at, missing] : [a.at + late + (a.delay ?? 0), arrive];
    };
    if (!news) return void sim.atDrawn(draw);
    // Not here by `notBy`: its luck is drawn then, given that. That it never comes shows only later.
    const soon = news.notBy + sim.dt;
    const own = new Rng(news.seed);
    // A known delay counts as well as the luck: a truck 50 min late on purpose can still come.
    const due = a.at + (a.delay ?? 0);
    let canStillCome = due > soon;
    for (let n = 0; n < 1000 && !canStillCome && a.late !== undefined; n++) canStillCome = due + sample(a.late, own) > soon;
    sim.at(news.notBy, () => {
      sim.atDrawn(() => {
        // Later than its booking allows for: it isn't coming, if that can be; else it comes any moment now.
        if (!canStillCome && a.late !== undefined) return [soon, a.noShow ? missing : arrive];
        for (let n = 0; n < 1000; n++) {
          const [t, run] = draw();
          if (run === missing || t > soon || !canStillCome) return [Math.max(t, soon), run];
        }
        return [Math.max(a.at, soon), arrive];
      });
    });
  });
}
