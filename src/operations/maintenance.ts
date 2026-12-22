import { assertKnownKeys } from '../core/keys.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { driveShare } from './managed-fleet.js';
import { assertOperations } from './validate.js';
import { type Change, applyChanges } from './try-changes.js';
import { workByHour } from './work-by-hour.js';

const DAY = 86400;

/** Work that takes equipment out of use, once or again and again. */
export interface MaintenanceJob {
  /**
   * What is out of use: a vehicle ("forklifts/vehicle/0"), all of a fleet one
   * after another ("forklifts/vehicle/*"), a dock, or other equipment, named as
   * in a scenario's `failures`. A list is done one after another too.
   */
  what: string | string[];
  /** Seconds after the start of the day's run. */
  at: number;
  /** Seconds it takes for each. It may go on into the next days. */
  takes: number;
  /** The first day, from 0. Default 0. */
  first?: number;
  /** Days from one time to the next. Default: only once. */
  every?: number;
  /** With several: the next one follows at once ("after", the default), or on the next day ("days"). */
  turn?: 'after' | 'days';
  /** Such as "daily check". */
  reason?: string;
}

/** Equipment out of use on one day. Times are seconds after the start of the day. */
export interface MaintenanceOut {
  what: string;
  from: number;
  to: number;
  reason?: string;
}

/** An hour in which a crew or fleet has little or nothing to spare. */
export interface MaintenanceHour {
  team: string;
  from: number;
  to: number;
  /** Hours of work there is for it, the mean of the runs, and what is left to do it with (for vehicles with a battery, less the time they have to charge). */
  needed: number;
  left: number;
  /** "short": more is needed than is left. "tight": more than 85% of it, which leaves too little for a peak. */
  level: 'short' | 'tight';
}

export interface MaintenanceDay {
  /** From 0. */
  day: number;
  out: MaintenanceOut[];
  /** Hours that are short or tight because of what is out that day. Those that always are, aren't here. */
  hours: MaintenanceHour[];
  /**
   * Trucks booked at a dock while it is out of use, and trucks booked at a yard while every door they may
   * go to is (`door` then lists those doors, and `yard` names the yard).
   */
  trucks: { truck: string; door: string; at: number; yard?: string }[];
  /** True if an hour is short or a truck is booked at a dock out of use. */
  tooFew: boolean;
  /** The same as changes for `tryChanges`, to see what the day would be like. */
  changes: Change[];
}

export interface MaintenanceCalendar {
  days: MaintenanceDay[];
}

export interface MaintenanceCalendarOptions {
  /** Days to plan. Default 28. */
  days?: number;
  /** Runs that the work in an hour is taken from. Default 1 to 8. */
  seeds?: readonly number[];
}

const TIGHT = 0.85;

/**
 * Plan maintenance and checks over the coming days, and find the days that
 * leave too little to do the work with.
 *
 * Every day is taken to have the same work: that of the scenario, whose run is
 * one day. What each hour needs comes from `workByHour`; what is out of use
 * is taken off what is possible. That is quick, and says nothing about what
 * happens then: give a day's `changes` to `tryChanges` for that.
 */
export function maintenanceCalendar(scenario: unknown, operations: unknown, jobs: readonly MaintenanceJob[], opts: MaintenanceCalendarOptions = {}): MaintenanceCalendar {
  const who = 'maintenanceCalendar';
  assertKnownKeys(opts, ['days', 'seeds'], who);
  const ops = assertOperations(operations ?? { operations: 1 }, scenario);
  const spec = scenario as ScenarioSpec;
  const count = opts.days ?? 28;
  if (!(Number.isInteger(count) && count >= 1 && count <= 366)) throw new Error(`${who}: days must be a whole number from 1 to 366, not ${String(count)}`);
  if ((spec.duration ?? 3600) > DAY) throw new Error(`${who}: the scenario runs for more than a day (${spec.duration} s); its run is taken as one day`);
  if (!Array.isArray(jobs) || !jobs.length) throw new Error(`${who}: give at least one job, { what, at, takes }`);

  /** In seconds from the start of day 0. */
  const all: MaintenanceOut[] = [];
  (jobs as readonly MaintenanceJob[]).forEach((j, i) => {
    const at = `${who}: jobs[${i}]`;
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error(`${at} must be an object, { what, at, takes }`);
    assertKnownKeys(j, ['what', 'at', 'takes', 'first', 'every', 'turn', 'reason'], at, 'key');
    const num = (k: 'at' | 'takes', ok: (v: number) => boolean, must: string) => {
      if (!(typeof j[k] === 'number' && Number.isFinite(j[k]) && ok(j[k]))) throw new Error(`${at}.${k} must be ${must}`);
    };
    num('at', (v) => v >= 0 && v < DAY, 'a number of seconds from 0 to below 86400');
    num('takes', (v) => v > 0, 'a number of seconds above 0');
    for (const [k, min] of [['first', 0], ['every', 1]] as const) if (j[k] !== undefined && !(Number.isInteger(j[k]) && j[k]! >= min)) throw new Error(`${at}.${k} must be a whole number of days, ${min} or more`);
    if (j.turn !== undefined && j.turn !== 'after' && j.turn !== 'days') throw new Error(`${at}.turn must be "after" or "days"`);
    if (j.reason !== undefined && typeof j.reason !== 'string') throw new Error(`${at}.reason must be a string`);
    const named = [j.what].flat();
    if (!named.length || !named.every((w) => typeof w === 'string' && w)) throw new Error(`${at}.what must name equipment, or be a list of names`);
    const each = named.flatMap((w) => {
      const all = /^([^/]+)\/vehicle\/\*$/.exec(w);
      if (!all) return [w];
      const n = spec.nodes.find((x) => x.id === all[1]);
      if (n?.type !== 'fleet') throw new Error(`${at}.what: there is no fleet "${all[1]}"`);
      return Array.from({ length: n.vehicles }, (_, v) => `${n.id}/vehicle/${v}`);
    });
    for (const w of each)
      try {
        applyChanges(spec, ops, [{ out: w, from: 0, to: 1 }]);
      } catch (e) {
        throw new Error(`${at}.what: "${w}" can't be taken out of use: ${(e as Error).message}`);
      }
    for (let day = j.first ?? 0; day < count; day += j.every ?? count)
      each.forEach((what, k) => {
        const from = day * DAY + j.at + k * (j.turn === 'days' ? DAY : j.takes);
        all.push({ what, from, to: from + j.takes, ...(j.reason !== undefined && { reason: j.reason }) });
      });
  });

  const work = spec.nodes.some((n) => n.type === 'crew' || n.type === 'fleet') ? workByHour(scenario, ops, { seeds: opts.seeds }) : undefined;
  const days = Array.from({ length: count }, (_, day): MaintenanceDay => {
    const out = all
      .map((o) => ({ ...o, from: Math.max(0, o.from - day * DAY), to: Math.min(DAY, o.to - day * DAY) }))
      .filter((o) => o.to > o.from)
      .sort((a, b) => a.from - b.from)
      // A job on equipment that is out for another the whole time (a daily check on a vehicle in the workshop all day) is not done.
      .filter((o, i, list) => !list.some((x, k) => k !== i && x.what === o.what && x.from <= o.from && x.to >= o.to && (x.to - x.from > o.to - o.from || k < i)));
    const hours: MaintenanceHour[] = [];
    for (const t of work?.teams ?? []) {
      // With fewer vehicles each works more, so none can charge in quiet moments: count the time that takes.
      const battery = ops.fleets && Object.hasOwn(ops.fleets, t.id) ? ops.fleets[t.id]!.battery : undefined;
      const run = battery ? driveShare(battery, t.size) : 1;
      // Each person or vehicle by itself, so that two jobs on one at the same time count once.
      const spans = Array.from({ length: t.size }, (_, i) => out.filter((o) => o.what === t.id || o.what === `${t.id}/${t.kind === 'crew' ? 'person' : 'vehicle'}/${i}`));
      for (const h of t.hours) {
        let gone = 0;
        for (const list of spans) {
          let to = h.from;
          // In order of time.
          for (const o of list) {
            const a = Math.max(o.from, to);
            const b = Math.min(o.to, h.to);
            if (b > a) {
              gone += b - a;
              to = b;
            }
          }
        }
        if (!gone) continue;
        const left = h.possible * run * (1 - gone / (t.size * (h.to - h.from)));
        const level = (x: number) => (h.needed > x + 1e-9 ? 'short' : h.needed > TIGHT * x ? 'tight' : undefined);
        const now = level(left);
        if (now && now !== level(h.possible * run)) hours.push({ team: t.id, from: h.from, to: h.to, needed: h.needed, left, level: now });
      }
    }
    const shut = (door: string, at: number) => out.some((o) => o.what === door && at >= o.from && at < o.to);
    const trucks: MaintenanceDay['trucks'] = Object.entries(ops.docks ?? {}).flatMap(([door, d]) => (d.appointments ?? []).flatMap((a, i) => (shut(door, a.at) ? [{ truck: a.id ?? `${door}/${i + 1}`, door, at: a.at }] : [])));
    for (const y of ops.yards ?? [])
      (y.appointments ?? []).forEach((a, i) => {
        const doors = a.doors ?? y.doors;
        if (doors.length && doors.every((d) => shut(d, a.at))) trucks.push({ truck: a.id ?? `${y.id}/${i + 1}`, door: doors.join(', '), at: a.at, yard: y.id });
      });
    return { day, out, hours, trucks, tooFew: trucks.length > 0 || hours.some((h) => h.level === 'short'), changes: out.map((o) => ({ out: o.what, from: o.from, to: o.to, ...(o.reason !== undefined && { reason: o.reason }) })) };
  });
  return { days };
}
