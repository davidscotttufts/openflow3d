// The timing and cost of a delivery round: when the truck reaches each stop
// against its time windows, waits, breaks under duty-hour limits you give,
// and a cost estimate from your own rates. Travel times are inputs (a matrix
// or one time per leg); nothing here calls a map, routing or traffic service.
// Service time at a stop is the unload's own time (`timing`) plus a fixed time.
import { type Dist, checkDist, mean as distMean, sample } from '../core/dist.js';
import { Rng, streamSeed } from '../core/rng.js';
import type { LoadPlan } from './plan.js';

/** A time of day: seconds after midnight, or "HH:MM" / "HH:MM:SS" ("25:30" is 01:30 the next day). Either form at most seven days: 604800 s, "168:00". */
export type ClockTime = number | string;

/** One stop's settings on the round. Stops not listed have no window and no extra time. */
export interface RoundStop {
  /** The stop's id (one of the plan's `stops`). */
  stop: string;
  /** Time windows `[open, close]`, earliest first, not overlapping. Without any, the stop can be served at any time. */
  windows?: [ClockTime, ClockTime][];
  /** Arriving before a window opens: `'wait'` (default) waits until it opens; `'serve'` starts at once. */
  early?: 'wait' | 'serve';
  /**
   * Minutes after the last window closes that the stop still accepts the
   * delivery, late. Arriving later than that, the window is missed: no
   * service, the truck moves on and the stop counts as a redelivery. Left
   * out, a late stop is always served late, never missed.
   */
  lateGraceMinutes?: number;
  /** Fixed time at this stop, seconds (parking, paperwork), added to the unload time. Default the round's `fixedSeconds`. */
  fixedSeconds?: Dist;
  /** A fixed cost at this stop, such as parking, in your currency. Added to `cost.perStop`. */
  fixedCost?: number;
  /** Keep this stop at its place in the sequence when `suggestRoundOrder` tries other orders. */
  fixedPosition?: boolean;
}

/** One leg of the round, for `travel.legs`. */
export interface RoundLeg {
  /** Driving time at a time-of-day factor of 1, seconds. */
  seconds: number;
  /** Distance, km (for `cost.perKm`). */
  km?: number;
  /** Tolls on the leg, in your currency. */
  toll?: number;
}

/**
 * Travel times between stops, as inputs. Either a matrix over `ids` (the
 * depot and every stop), or `legs`: depot → first stop, each stop → the
 * next, last stop → depot, in the plan's order. Only a matrix lets
 * `suggestRoundOrder` try other orders.
 */
export interface RoundTravel {
  /** Matrix row and column ids: the depot (`depot`, default "depot") and every stop. */
  ids?: string[];
  /** Driving seconds from `ids[i]` to `ids[j]` at a factor of 1. */
  seconds?: number[][];
  /** Kilometres from `ids[i]` to `ids[j]`. */
  km?: number[][];
  /** Tolls from `ids[i]` to `ids[j]`, in your currency. */
  tolls?: number[][];
  /** One leg after another, in the plan's stop order, ending back at the depot: `stops.length + 1` legs. */
  legs?: RoundLeg[];
  /**
   * Time-of-day factors: 24 numbers, one per clock hour (index 0 is
   * 00:00–01:00), each from 0.1 to 10. Driving in an hour with factor f
   * takes f times as long; a leg crossing an hour boundary goes at each
   * hour's factor in turn. Default 1 for every hour.
   */
  byHour?: number[];
}

/** Duty-hour limits: every figure is yours; the library has none built in. */
export interface DutyLimits {
  /** Most driving on the round, hours. */
  maxDrivingHours?: number;
  /** Most time from leaving the depot to coming back, breaks included, hours. */
  maxOnDutyHours?: number;
  /** A break is required once driving since the last break would pass this many hours (with `breakMinutes`). */
  breakAfterDrivingHours?: number;
  /** Length of that break, minutes. */
  breakMinutes?: number;
}

/** Your rates, in your currency. Everything left out costs nothing. */
export interface RoundCost {
  /** Label for the currency, shown only. */
  currency?: string;
  /** Driver pay per hour, for the time from leaving the depot to coming back (breaks included). */
  driverPerHour?: number;
  /** Hours after which `overtimePerHour` applies instead. */
  overtimeAfterHours?: number;
  /** Pay per overtime hour. Default `driverPerHour`. */
  overtimePerHour?: number;
  /** Distance or fuel cost per km (needs `km` in the travel). */
  perKm?: number;
  /** A fixed cost at every stop visited (a stop's own `fixedCost` is added). */
  perStop?: number;
  /** Penalty per minute late at a stop served late. */
  perLateMinute?: number;
  /** Penalty per window missed. */
  perMissedWindow?: number;
  /** Cost of delivering a missed stop again another time. */
  redelivery?: number;
}

/** Spread in travel and service times, and how many seeded runs to make. */
export interface RoundVariability {
  /** Seeded runs, 1 to 10000. */
  replications: number;
  /** Seed; the same seed gives the same runs. Default 1. */
  seed?: number;
  /** Each leg's driving time is multiplied by a draw of this, e.g. `{ triangular: [0.9, 1, 1.5] }`. */
  travelFactor?: Dist;
  /** Each stop's service time (unload and fixed time) is multiplied by a draw of this. */
  serviceFactor?: Dist;
}

/** A delivery round: when it leaves, each stop's windows, the travel times, limits and rates. */
export interface DeliveryRound {
  version?: 1;
  name?: string;
  /** Leaving the depot. */
  depart: ClockTime;
  /** The depot's id in a travel matrix. Default "depot". */
  depot?: string;
  /** Fixed time at every stop, seconds (a stop's own `fixedSeconds` replaces it). A distribution counts at its mean in the timeline and is drawn in each seeded run. */
  fixedSeconds?: Dist;
  stops?: RoundStop[];
  travel: RoundTravel;
  duty?: DutyLimits;
  cost?: RoundCost;
  variability?: RoundVariability;
  /** `suggestRoundOrder` keeps the plan's order (it only reports the round as it is). */
  fixedOrder?: boolean;
}

/** What a round's timeline found. */
export type RoundCode = 'late' | 'missed' | 'early-wait' | 'driving-over' | 'on-duty-over' | 'leg-over-break-limit';

export interface RoundFinding {
  code: RoundCode;
  /** The stop, or "return" for the leg back to the depot. */
  stop?: string;
  /** Minutes (late, early-wait) or hours (driving-over, on-duty-over, leg-over-break-limit). */
  value: number;
  limit?: number;
  message: string;
}

/** A break taken on the round. */
export interface RoundBreak {
  /** Clock seconds. */
  start: number;
  end: number;
  /** `'before-leg'`: inserted before driving on; `'wait'`: a wait for a window long enough to count. */
  kind: 'before-leg' | 'wait';
  /** The stop the break is at ("depot" before the first leg). */
  at: string;
}

/** One stop on the timeline. Times are clock seconds (seconds after midnight of the day the round leaves). */
export interface RoundStopTime {
  stop: string;
  index: number;
  /** Driving time of the leg into this stop, s, and its km and tolls when given. */
  legSeconds: number;
  legKm?: number;
  legToll?: number;
  arrival: number;
  /** The window that applied, or null without windows. */
  window: [number, number] | null;
  waitSeconds: number;
  serviceStart: number;
  serviceEnd: number;
  departure: number;
  /** Service seconds: the unload's time, the fixed time, and their sum (after any variability factor). */
  service: { unload: number; fixed: number; total: number };
  /** Minutes after the window closed (0 if not late). */
  lateMinutes: number;
  status: 'on-time' | 'waited' | 'late' | 'missed' | 'no-window';
}

/** The cost of one round, by part, in your currency. */
export interface RoundCostBreakdown {
  driver: number;
  overtime: number;
  distance: number;
  tolls: number;
  stops: number;
  latePenalty: number;
  missedPenalty: number;
  redelivery: number;
  total: number;
  /** Paid hours (leaving to coming back), of them overtime hours, km driven, late minutes charged, windows missed. */
  paidHours: number;
  overtimeHours: number;
  km: number;
  lateMinutes: number;
  missed: number;
}

/** A round worked out once. */
export interface RoundTimeline {
  order: string[];
  depart: number;
  stops: RoundStopTime[];
  /** The leg back to the depot. */
  return: { legSeconds: number; legKm?: number; legToll?: number; arrival: number };
  breaks: RoundBreak[];
  totals: { drivingSeconds: number; waitingSeconds: number; serviceSeconds: number; breakSeconds: number; dutySeconds: number; km: number; tolls: number };
  findings: RoundFinding[];
  /** No late or missed stop and no duty-hour finding (`early-wait` does not count). */
  ok: boolean;
  cost?: RoundCostBreakdown;
}

/** Per-stop and round figures over the seeded runs. */
export interface RoundVariabilityReport {
  replications: number;
  seed: number;
  /** Per stop: share of runs on time (neither late nor missed), late, missed; late minutes' mean and 95th percentile (nearest rank; 0 for a run on time). */
  stops: { stop: string; onTimeRate: number; lateRate: number; missedRate: number; meanLateMinutes: number; p95LateMinutes: number }[];
  /** Back at the depot, clock seconds: mean and 95th percentile. */
  returnTime: { mean: number; p95: number };
  dutyHours: { mean: number; p95: number };
  /** Share of runs with a duty-hour finding. */
  dutyFindingRate: number;
  /** Mean of each cost part over the runs (with `cost`). */
  cost?: RoundCostBreakdown;
}

/** `simulateDelivery`'s `round` result: the timeline, and the runs with variability. */
export interface RoundReport extends RoundTimeline {
  name?: string;
  currency?: string;
  variability?: RoundVariabilityReport;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const q = (s: string) => JSON.stringify(s);
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
const r3 = (v: number) => Math.round(v * 1e3) / 1e3;
/** Seven days, the latest clock time accepted, as seconds or as "168:00". */
const MAX_CLOCK = 7 * 86400;
// Linear: anchored, no nested or overlapping repeats.
const CLOCK = /^(\d{1,3}):(\d{2})(?::(\d{2}))?$/;
/** A value for an error message: NaN and ±Infinity as themselves (JSON shows them as null). */
const show = (v: unknown): string => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : JSON.stringify(v));

/** Seconds after midnight of a `ClockTime`; throws a RangeError on anything else. */
export function clockSeconds(t: ClockTime): number {
  const s = clockOrNull(t);
  if (s === null) throw new RangeError(`not a time of day: ${show(t)} (give seconds after midnight or "HH:MM")`);
  return s;
}

function clockOrNull(t: unknown): number | null {
  if (isNum(t)) return t >= 0 && t <= MAX_CLOCK ? t : null;
  if (typeof t !== 'string' || t.length > 9) return null;
  const m = CLOCK.exec(t);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const sec = m[3] === undefined ? 0 : Number(m[3]);
  if (min > 59 || sec > 59) return null;
  const v = h * 3600 + min * 60 + sec;
  return v <= MAX_CLOCK ? v : null;
}

/** "HH:MM" (or "HH:MM:SS" when the seconds are not whole minutes) of clock seconds; past midnight counts on (25:30). */
export function formatClock(s: number): string {
  const t = Math.round(s);
  const p = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = t % 60;
  return sec ? `${p(h)}:${p(m)}:${p(sec)}` : `${p(h)}:${p(m)}`;
}

const ROUND_FIELDS = ['version', 'name', 'depart', 'depot', 'fixedSeconds', 'stops', 'travel', 'duty', 'cost', 'variability', 'fixedOrder'];
const STOP_FIELDS = ['stop', 'windows', 'early', 'lateGraceMinutes', 'fixedSeconds', 'fixedCost', 'fixedPosition'];
const TRAVEL_FIELDS = ['ids', 'seconds', 'km', 'tolls', 'legs', 'byHour'];
const DUTY_FIELDS = ['maxDrivingHours', 'maxOnDutyHours', 'breakAfterDrivingHours', 'breakMinutes'];
const COST_FIELDS = ['currency', 'driverPerHour', 'overtimeAfterHours', 'overtimePerHour', 'perKm', 'perStop', 'perLateMinute', 'perMissedWindow', 'redelivery'];
const VAR_FIELDS = ['replications', 'seed', 'travelFactor', 'serviceFactor'];

/**
 * Every problem in a round, as "path: message" (paths from the round, like
 * "stops[2].windows[0]"; "round" for the whole). With the plan, also checks
 * the stops against it and the travel's size. An empty list means it is valid.
 */
export function roundIssues(round: unknown, plan?: Pick<LoadPlan, 'stops'>): string[] {
  const out: string[] = [];
  const add = (path: string, msg: string) => out.push(`${path}: ${msg}`);
  if (!isObj(round)) return ['round: must be an object { depart, travel, stops?, duty?, cost?, variability? }'];
  const fields = (o: Obj, path: string, known: readonly string[]) => {
    for (const k of Object.keys(o)) if (!known.includes(k)) add(`${path}${k}`, `unknown field (the fields are ${known.join(', ')})`);
  };
  const nonNeg = (v: unknown, path: string, what = 'a number ≥ 0', max = Infinity) => {
    if (v !== undefined && !(isNum(v) && v >= 0 && v <= max)) add(path, `must be ${what}, got ${show(v)}`);
  };
  const dist = (v: unknown, path: string) => {
    if (v === undefined) return;
    const err = checkDist(v, { nonNegative: true });
    if (err) add(path, `${err} (a number of seconds or a distribution such as { "triangular": [60, 90, 180] })`);
  };
  fields(round, '', ROUND_FIELDS);
  if (round.version !== undefined && round.version !== 1) add('version', `must be 1, got ${show(round.version)}`);
  if (round.name !== undefined && typeof round.name !== 'string') add('name', 'must be a string');
  if (clockOrNull(round.depart) === null) add('depart', `must be a time of day: seconds after midnight (0 to ${MAX_CLOCK}) or "HH:MM", got ${show(round.depart)}`);
  if (round.depot !== undefined && !(typeof round.depot === 'string' && round.depot)) add('depot', 'must be a non-empty string');
  dist(round.fixedSeconds, 'fixedSeconds');
  if (round.fixedOrder !== undefined && typeof round.fixedOrder !== 'boolean') add('fixedOrder', 'must be true or false');
  const planStops = plan ? new Set(plan.stops) : null;

  // Stops.
  if (round.stops !== undefined) {
    if (!Array.isArray(round.stops)) add('stops', 'must be a list of { stop, windows?, early?, lateGraceMinutes?, fixedSeconds?, fixedCost?, fixedPosition? }');
    else {
      const seen = new Map<string, number>();
      round.stops.forEach((s, i) => {
        const p = `stops[${i}]`;
        if (!isObj(s)) return add(p, 'must be an object { stop, windows?, … }');
        fields(s, `${p}.`, STOP_FIELDS);
        if (!(typeof s.stop === 'string' && s.stop)) add(`${p}.stop`, 'must be a stop id');
        else if (seen.has(s.stop)) add(`${p}.stop`, `${q(s.stop)} is listed twice (also stops[${seen.get(s.stop)}])`);
        else if (planStops && !planStops.has(s.stop)) add(`${p}.stop`, `no stop ${q(s.stop)} in the plan (its stops are ${[...planStops].slice(0, 8).join(', ')}${planStops.size > 8 ? ', …' : ''})`);
        else seen.set(s.stop, i);
        if (s.windows !== undefined) {
          if (!Array.isArray(s.windows)) add(`${p}.windows`, 'must be a list of [open, close] windows');
          else {
            let last = -Infinity;
            s.windows.forEach((w, j) => {
              const wp = `${p}.windows[${j}]`;
              if (!Array.isArray(w) || w.length !== 2) return add(wp, 'must be [open, close], each seconds after midnight or "HH:MM"');
              const a = clockOrNull(w[0]);
              const b = clockOrNull(w[1]);
              if (a === null) add(`${wp}[0]`, `not a time of day: ${show(w[0])}`);
              if (b === null) add(`${wp}[1]`, `not a time of day: ${show(w[1])}`);
              if (a === null || b === null) return;
              // Report a bad window and keep going: later windows are checked against it as given.
              if (b < a) add(wp, `closes (${formatClock(b)}) before it opens (${formatClock(a)})`);
              if (a < last) add(wp, `opens (${formatClock(a)}) before the window before it closes (${formatClock(last)}): give windows earliest first, not overlapping`);
              last = Math.max(last, b);
            });
          }
        }
        if (s.early !== undefined && s.early !== 'wait' && s.early !== 'serve') add(`${p}.early`, `must be "wait" or "serve", got ${show(s.early)}`);
        nonNeg(s.lateGraceMinutes, `${p}.lateGraceMinutes`, 'minutes ≥ 0');
        dist(s.fixedSeconds, `${p}.fixedSeconds`);
        nonNeg(s.fixedCost, `${p}.fixedCost`, 'an amount ≥ 0');
        if (s.fixedPosition !== undefined && typeof s.fixedPosition !== 'boolean') add(`${p}.fixedPosition`, 'must be true or false');
      });
    }
  }

  // Travel.
  const t = round.travel;
  let hasKm = false;
  if (!isObj(t)) add('travel', 'must be an object: a matrix { ids, seconds, km?, tolls? } or { legs: [{ seconds, km?, toll? }] }, with byHour? factors');
  else {
    fields(t, 'travel.', TRAVEL_FIELDS);
    const isMatrix = t.seconds !== undefined || t.ids !== undefined;
    if (isMatrix && t.legs !== undefined) add('travel', 'give a matrix (ids, seconds) or legs, not both');
    else if (isMatrix) {
      const ids = t.ids;
      let n = -1;
      if (!Array.isArray(ids) || !ids.length || !ids.every((x) => typeof x === 'string' && x)) add('travel.ids', 'must be a non-empty list of ids: the depot and every stop');
      else {
        n = ids.length;
        const dup = ids.find((x, i) => ids.indexOf(x) !== i);
        if (dup !== undefined) add('travel.ids', `${q(dup as string)} is listed twice`);
        const depot = typeof round.depot === 'string' ? round.depot : 'depot';
        if (!ids.includes(depot)) add('travel.ids', `has no depot ${q(depot)} (set "depot" to the depot's id)`);
        if (plan) for (const s of plan.stops) if (!ids.includes(s)) add('travel.ids', `has no stop ${q(s)}`);
      }
      const matrix = (m: unknown, name: string, required: boolean) => {
        if (m === undefined) return required ? add(`travel.${name}`, `must be a ${n > 0 ? `${n} × ${n} ` : ''}matrix of numbers ≥ 0`) : undefined;
        if (!Array.isArray(m)) return add(`travel.${name}`, 'must be a list of rows');
        if (n > 0 && m.length !== n) return add(`travel.${name}`, `must have ${n} rows (one per id), got ${m.length}`);
        m.forEach((row, i) => {
          if (!Array.isArray(row) || (n > 0 && row.length !== n)) return add(`travel.${name}[${i}]`, `must be a row of ${n > 0 ? n : 'the ids’'} numbers`);
          row.forEach((v, j) => {
            if (!(isNum(v) && v >= 0 && v <= 1e7)) add(`travel.${name}[${i}][${j}]`, `must be a number ≥ 0, got ${show(v)}`);
          });
        });
      };
      matrix(t.seconds, 'seconds', true);
      matrix(t.km, 'km', false);
      matrix(t.tolls, 'tolls', false);
      hasKm = t.km !== undefined;
    } else if (t.legs !== undefined) {
      if (!Array.isArray(t.legs)) add('travel.legs', 'must be a list of legs { seconds, km?, toll? }');
      else {
        if (plan && t.legs.length !== plan.stops.length + 1) add('travel.legs', `must have ${plan.stops.length + 1} legs (depot → first stop, one per stop after it, last stop → depot), got ${t.legs.length}`);
        const kms = t.legs.map((l) => isObj(l) && l.km !== undefined);
        if (kms.some((x) => x) && !kms.every((x) => x)) add('travel.legs', 'give km on every leg or on none');
        hasKm = kms.length > 0 && kms.every((x) => x);
        t.legs.forEach((l, i) => {
          const p = `travel.legs[${i}]`;
          if (!isObj(l)) return add(p, 'must be an object { seconds, km?, toll? }');
          fields(l, `${p}.`, ['seconds', 'km', 'toll']);
          if (!(isNum(l.seconds) && l.seconds >= 0 && l.seconds <= 1e7)) add(`${p}.seconds`, `must be a number of seconds ≥ 0, got ${show(l.seconds)}`);
          nonNeg(l.km, `${p}.km`, 'km ≥ 0');
          nonNeg(l.toll, `${p}.toll`, 'an amount ≥ 0');
        });
      }
    } else add('travel', 'give a matrix { ids, seconds } or legs [{ seconds }]');
    if (t.byHour !== undefined && !(Array.isArray(t.byHour) && t.byHour.length === 24 && t.byHour.every((f) => isNum(f) && f >= 0.1 && f <= 10)))
      add('travel.byHour', 'must be 24 factors, one per clock hour from 00:00, each from 0.1 to 10');
  }

  // Duty hours.
  const d = round.duty;
  if (d !== undefined) {
    if (!isObj(d)) add('duty', `must be an object { ${DUTY_FIELDS.join(', ')} }`);
    else {
      fields(d, 'duty.', DUTY_FIELDS);
      for (const k of ['maxDrivingHours', 'maxOnDutyHours', 'breakAfterDrivingHours']) if (d[k] !== undefined && !(isNum(d[k]) && (d[k] as number) > 0 && (d[k] as number) <= 168)) add(`duty.${k}`, `must be hours > 0 (at most 168), got ${show(d[k])}`);
      nonNeg(d.breakMinutes, 'duty.breakMinutes', 'minutes > 0', 24 * 60);
      if (d.breakMinutes === 0) add('duty.breakMinutes', 'must be minutes > 0');
      if ((d.breakAfterDrivingHours === undefined) !== (d.breakMinutes === undefined)) add('duty', 'give breakAfterDrivingHours and breakMinutes together');
    }
  }

  // Cost.
  const c = round.cost;
  if (c !== undefined) {
    if (!isObj(c)) add('cost', 'must be an object of your rates');
    else {
      fields(c, 'cost.', COST_FIELDS);
      if (c.currency !== undefined && typeof c.currency !== 'string') add('cost.currency', 'must be a string');
      for (const k of COST_FIELDS.slice(1)) nonNeg(c[k], `cost.${k}`, k === 'overtimeAfterHours' ? 'hours ≥ 0' : 'an amount ≥ 0');
      if (c.perKm !== undefined && isObj(t) && !hasKm) add('cost.perKm', 'needs km in the travel (travel.km, or km on every leg)');
      if (c.overtimePerHour !== undefined && c.overtimeAfterHours === undefined) add('cost.overtimePerHour', 'needs overtimeAfterHours');
    }
  }

  // Variability.
  const v = round.variability;
  if (v !== undefined) {
    if (!isObj(v)) add('variability', 'must be an object { replications, seed?, travelFactor?, serviceFactor? }');
    else {
      fields(v, 'variability.', VAR_FIELDS);
      if (!(Number.isInteger(v.replications) && (v.replications as number) >= 1 && (v.replications as number) <= 10_000)) add('variability.replications', `must be a whole number from 1 to 10000, got ${show(v.replications)}`);
      if (v.seed !== undefined && !Number.isSafeInteger(v.seed)) add('variability.seed', `must be a whole number, got ${show(v.seed)}`);
      dist(v.travelFactor, 'variability.travelFactor');
      dist(v.serviceFactor, 'variability.serviceFactor');
    }
  }
  return out;
}

/** The round, checked: throws a RangeError listing every problem. */
export function assertRound(round: unknown, plan?: Pick<LoadPlan, 'stops'>): DeliveryRound {
  const issues = roundIssues(round, plan);
  if (issues.length) throw new RangeError(`Invalid delivery round:\n${issues.map((i) => `  ${i}`).join('\n')}`);
  return round as DeliveryRound;
}

/** Driving time of a leg leaving at clock `t`, with base time `base` at factor 1 and hourly factors. */
export function legDuration(base: number, t: number, byHour?: readonly number[]): number {
  if (!byHour || base <= 0) return Math.max(0, base);
  let left = base;
  let now = t;
  // Each step reaches the end of an hour or finishes; factors are at most 10, so this ends.
  for (;;) {
    const hour = Math.floor(now / 3600);
    const f = byHour[((hour % 24) + 24) % 24]!;
    const end = (hour + 1) * 3600;
    const room = (end - now) / f;
    if (left <= room) return now + left * f - t;
    left -= room;
    now = end;
  }
}

/** One round's inputs once the variable parts are drawn: what `roundTimeline` works from. */
export interface RoundDraw {
  /** Stop order. */
  order: string[];
  /** Unload seconds per stop id (from the unload's `timing`; 0 without it). */
  unload: Map<string, number>;
  /** Factors on each leg (order.length + 1) and each stop's service; default 1. */
  travelFactors?: number[];
  serviceFactors?: number[];
  /** Fixed seconds per stop id, drawn. */
  fixed: Map<string, number>;
}

interface Leg {
  seconds: number;
  km?: number;
  toll?: number;
}

/** The legs of a round for a stop order: from the matrix, or the given legs (plan order only). */
function legsOf(round: DeliveryRound, order: readonly string[]): Leg[] {
  const t = round.travel;
  if (t.legs) return t.legs;
  const ids = t.ids!;
  const at = new Map(ids.map((id, i) => [id, i]));
  const depot = at.get(round.depot ?? 'depot')!;
  const path = [depot, ...order.map((s) => at.get(s)!), depot];
  const legs: Leg[] = [];
  for (let i = 0; i + 1 < path.length; i++) {
    const [a, b] = [path[i]!, path[i + 1]!];
    const leg: Leg = { seconds: t.seconds![a]![b]! };
    if (t.km) leg.km = t.km[a]![b]!;
    if (t.tolls) leg.toll = t.tolls[a]![b]!;
    legs.push(leg);
  }
  return legs;
}

/**
 * Work out a round once: leave the depot, drive each leg (time-of-day
 * factors applied), wait for the window or start at once, serve, go on,
 * come back; breaks as the duty limits require; findings and the cost.
 *
 * The break rule: driving since the last break is counted. A wait for a
 * window at least `breakMinutes` long counts as the break (the count starts
 * again). Otherwise, before each leg, if that leg would take the driving
 * since the last break past `breakAfterDrivingHours`, the break is taken
 * first, at the stop just served (or the depot), and the leg starts after
 * it. A single leg longer than the limit on its own is driven after the
 * break and reported (`leg-over-break-limit`); no break is taken at the
 * roadside.
 */
export function roundTimeline(round: DeliveryRound, draw: RoundDraw): RoundTimeline {
  const order = draw.order;
  const legs = legsOf(round, order);
  const byHour = round.travel.byHour;
  const cfg = new Map((round.stops ?? []).map((s) => [s.stop, s]));
  const duty = round.duty ?? {};
  const breakAfter = duty.breakAfterDrivingHours !== undefined ? duty.breakAfterDrivingHours * 3600 : Infinity;
  const breakLen = (duty.breakMinutes ?? 0) * 60;
  const depart = clockSeconds(round.depart);
  const findings: RoundFinding[] = [];
  const breaks: RoundBreak[] = [];
  let t = depart;
  let sinceBreak = 0;
  let driving = 0;
  let waiting = 0;
  let serving = 0;
  let km = 0;
  let tolls = 0;
  const legFactor = (i: number) => draw.travelFactors?.[i] ?? 1;
  const drive = (i: number, at: string, to: string) => {
    const base = legs[i]!.seconds * legFactor(i);
    let dur = legDuration(base, t, byHour);
    if (Number.isFinite(breakAfter) && sinceBreak > 0 && sinceBreak + dur > breakAfter + 1e-9) {
      breaks.push({ start: r3(t), end: r3(t + breakLen), kind: 'before-leg', at });
      t += breakLen;
      sinceBreak = 0;
      dur = legDuration(base, t, byHour);
    }
    if (dur > breakAfter + 1e-9) findings.push({ code: 'leg-over-break-limit', stop: to, value: r3(dur / 3600), limit: duty.breakAfterDrivingHours, message: `the leg to ${to === 'return' ? 'the depot' : q(to)} takes ${(dur / 3600).toFixed(2)} h of driving on its own, more than the ${duty.breakAfterDrivingHours} h allowed before a break` });
    t += dur;
    sinceBreak += dur;
    driving += dur;
    if (legs[i]!.km !== undefined) km += legs[i]!.km!;
    if (legs[i]!.toll !== undefined) tolls += legs[i]!.toll!;
    return dur;
  };
  const stops: RoundStopTime[] = order.map((stop, k) => {
    const legSeconds = drive(k, k ? order[k - 1]! : round.depot ?? 'depot', stop);
    const arrival = t;
    const c = cfg.get(stop);
    const windows = (c?.windows ?? []).map(([a, b]) => [clockSeconds(a), clockSeconds(b)] as [number, number]);
    let window: [number, number] | null = null;
    let start = arrival;
    let late = 0;
    let status: RoundStopTime['status'] = 'no-window';
    if (windows.length) {
      window = windows.find((w) => w[1] >= arrival) ?? windows[windows.length - 1]!;
      if (arrival > window[1]) {
        late = (arrival - window[1]) / 60;
        status = c?.lateGraceMinutes !== undefined && late > c.lateGraceMinutes + 1e-9 ? 'missed' : 'late';
      } else if (arrival < window[0] && (c?.early ?? 'wait') === 'wait') {
        start = window[0];
        status = 'waited';
      } else status = 'on-time';
    }
    const wait = start - arrival;
    if (wait > 0 && breakLen > 0 && wait >= breakLen - 1e-9 && sinceBreak > 0) {
      breaks.push({ start: r3(arrival), end: r3(start), kind: 'wait', at: stop });
      sinceBreak = 0;
    }
    const f = draw.serviceFactors?.[k] ?? 1;
    const unload = status === 'missed' ? 0 : (draw.unload.get(stop) ?? 0) * f;
    const fixed = status === 'missed' ? 0 : (draw.fixed.get(stop) ?? 0) * f;
    const end = start + unload + fixed;
    t = end;
    waiting += wait;
    serving += unload + fixed;
    const row: RoundStopTime = {
      stop,
      index: k,
      legSeconds: r3(legSeconds),
      arrival: r3(arrival),
      window,
      waitSeconds: r3(wait),
      serviceStart: r3(start),
      serviceEnd: r3(end),
      departure: r3(end),
      service: { unload: r3(unload), fixed: r3(fixed), total: r3(unload + fixed) },
      lateMinutes: r3(late),
      status,
    };
    if (legs[k]!.km !== undefined) row.legKm = legs[k]!.km;
    if (legs[k]!.toll !== undefined) row.legToll = legs[k]!.toll;
    if (status === 'late') findings.push({ code: 'late', stop, value: r3(late), limit: 0, message: `arrives at ${formatClock(arrival)}, ${late.toFixed(1)} min after its window ${formatClock(window![0])}–${formatClock(window![1])} closed` });
    if (status === 'missed') findings.push({ code: 'missed', stop, value: r3(late), limit: c!.lateGraceMinutes, message: `arrives at ${formatClock(arrival)}, ${late.toFixed(1)} min after its last window closed at ${formatClock(window![1])}, more than the ${c!.lateGraceMinutes} min grace: the window is missed, not served` });
    if (status === 'waited') findings.push({ code: 'early-wait', stop, value: r3(wait / 60), message: `arrives at ${formatClock(arrival)}, ${(wait / 60).toFixed(1)} min before its window opens at ${formatClock(window![0])}; waits` });
    return row;
  });
  const back = drive(order.length, order[order.length - 1] ?? 'depot', 'return');
  const ret: RoundTimeline['return'] = { legSeconds: r3(back), arrival: r3(t) };
  const lastLeg = legs[order.length]!;
  if (lastLeg.km !== undefined) ret.legKm = lastLeg.km;
  if (lastLeg.toll !== undefined) ret.legToll = lastLeg.toll;
  const span = t - depart;
  if (duty.maxDrivingHours !== undefined && driving > duty.maxDrivingHours * 3600 + 1e-6) {
    // The first leg during which the driving total passes the limit.
    let sum = 0;
    let at = 'return';
    for (const s of stops) {
      sum += s.legSeconds;
      if (sum > duty.maxDrivingHours * 3600 + 1e-6) {
        at = s.stop;
        break;
      }
    }
    findings.push({ code: 'driving-over', stop: at, value: r3(driving / 3600), limit: duty.maxDrivingHours, message: `${(driving / 3600).toFixed(2)} h of driving, more than the ${duty.maxDrivingHours} h limit; it is passed on the leg to ${at === 'return' ? 'the depot' : q(at)}` });
  }
  if (duty.maxOnDutyHours !== undefined && span > duty.maxOnDutyHours * 3600 + 1e-6) {
    const limitAt = depart + duty.maxOnDutyHours * 3600;
    const at = stops.find((s) => s.departure > limitAt + 1e-6)?.stop ?? 'return';
    findings.push({ code: 'on-duty-over', stop: at, value: r3(span / 3600), limit: duty.maxOnDutyHours, message: `the round can't finish within the on-duty limit: back at ${formatClock(t)}, ${(span / 3600).toFixed(2)} h after leaving, more than ${duty.maxOnDutyHours} h; the limit (${formatClock(limitAt)}) is passed ${at === 'return' ? 'on the way back' : `at ${q(at)}`}` });
  }
  const breakSeconds = breaks.filter((b) => b.kind === 'before-leg').reduce((s, b) => s + (b.end - b.start), 0);
  const timeline: RoundTimeline = {
    order: [...order],
    depart,
    stops,
    return: ret,
    breaks,
    totals: { drivingSeconds: r3(driving), waitingSeconds: r3(waiting), serviceSeconds: r3(serving), breakSeconds: r3(breakSeconds), dutySeconds: r3(span), km: r6(km), tolls: r6(tolls) },
    findings,
    ok: !findings.some((f) => f.code !== 'early-wait'),
  };
  if (round.cost) timeline.cost = roundCost(round, timeline);
  return timeline;
}

/**
 * The cost of a worked-out round, by part, with your rates: driver pay for
 * the hours from leaving to coming back (overtime after `overtimeAfterHours`),
 * km × `perKm`, the legs' tolls, `perStop` and each stop's `fixedCost` for
 * every stop visited, `perLateMinute` for each minute late at a stop served
 * late, and `perMissedWindow` and `redelivery` for each missed stop.
 */
export function roundCost(round: Pick<DeliveryRound, 'cost' | 'stops'>, timeline: Pick<RoundTimeline, 'stops' | 'totals'>): RoundCostBreakdown {
  const c = round.cost ?? {};
  const cfg = new Map((round.stops ?? []).map((s) => [s.stop, s]));
  const paidHours = timeline.totals.dutySeconds / 3600;
  const after = c.overtimeAfterHours ?? Infinity;
  const regular = Math.min(paidHours, after);
  const overtimeHours = Math.max(0, paidHours - after);
  const missed = timeline.stops.filter((s) => s.status === 'missed').length;
  const lateMinutes = timeline.stops.filter((s) => s.status === 'late').reduce((a, s) => a + s.lateMinutes, 0);
  const parts = {
    driver: regular * (c.driverPerHour ?? 0),
    overtime: overtimeHours * (c.overtimePerHour ?? c.driverPerHour ?? 0),
    distance: timeline.totals.km * (c.perKm ?? 0),
    tolls: timeline.totals.tolls,
    stops: timeline.stops.reduce((a, s) => a + (c.perStop ?? 0) + (cfg.get(s.stop)?.fixedCost ?? 0), 0),
    latePenalty: lateMinutes * (c.perLateMinute ?? 0),
    missedPenalty: missed * (c.perMissedWindow ?? 0),
    redelivery: missed * (c.redelivery ?? 0),
  };
  const total = Object.values(parts).reduce((a, b) => a + b, 0);
  const out = {} as RoundCostBreakdown;
  for (const [k, v] of Object.entries(parts)) (out as unknown as Record<string, number>)[k] = r6(v);
  out.total = r6(total);
  out.paidHours = r6(paidHours);
  out.overtimeHours = r6(overtimeHours);
  out.km = r6(timeline.totals.km);
  out.lateMinutes = r6(lateMinutes);
  out.missed = missed;
  return out;
}

/** Fixed seconds per stop, drawn from the round's settings with `rng` (in stop order), or each distribution's mean without one. */
function drawFixed(round: DeliveryRound, order: readonly string[], rng: Rng | null): Map<string, number> {
  const cfg = new Map((round.stops ?? []).map((s) => [s.stop, s]));
  const m = new Map<string, number>();
  for (const s of order) {
    const d = cfg.get(s)?.fixedSeconds ?? round.fixedSeconds;
    m.set(s, d === undefined ? 0 : rng ? sample(d, rng) : Math.max(0, distMean(d)));
  }
  return m;
}

/** A dist that is not a plain number: its draws vary. */
const varies = (d: unknown): boolean => d !== undefined && typeof d !== 'number';

/** Whether an unload `timing` has any distribution in it (so each run must unload again). */
export function timingVaries(timing: Record<string, unknown> | undefined): boolean {
  if (!timing) return false;
  return Object.entries(timing).some(([k, v]) => (k === 'trips' ? varies((v as Obj | undefined)?.drop) : k !== 'seed' && varies(v)));
}

const quantile = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.max(0, Math.ceil(p * s.length) - 1)]!;
};
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);

/**
 * A round's report from an unload: the timeline with the unload's stop times
 * as service, and with `variability`, the seeded runs. `unloadAgain(seed)`
 * gives each stop's unload seconds for a run with that timing seed (only
 * called when the timing has distributions). Used by `simulateDelivery`.
 */
export function roundReport(round: DeliveryRound, order: readonly string[], unload: Map<string, number>, unloadAgain?: (seed: number) => Map<string, number>): RoundReport {
  const seed = round.variability?.seed ?? 1;
  // The base timeline: every factor at 1 and each fixed time at its mean (no draw).
  const base = roundTimeline(round, { order: [...order], unload, fixed: drawFixed(round, order, null) });
  const report: RoundReport = { ...base };
  if (round.name !== undefined) report.name = round.name;
  if (round.cost?.currency !== undefined) report.currency = round.cost.currency;
  const v = round.variability;
  if (!v) return report;
  const runs: RoundTimeline[] = [];
  for (let r = 0; r < v.replications; r++) {
    const rng = Rng.derive(seed, `round:run:${r}`);
    const travelFactors = Array.from({ length: order.length + 1 }, () => (v.travelFactor === undefined ? 1 : sample(v.travelFactor, rng)));
    const serviceFactors = order.map(() => (v.serviceFactor === undefined ? 1 : sample(v.serviceFactor, rng)));
    const fixed = drawFixed(round, order, rng);
    const u = unloadAgain ? unloadAgain(streamSeed(seed, `round:unload:${r}`)) : unload;
    runs.push(roundTimeline(round, { order: [...order], unload: u, fixed, travelFactors, serviceFactors }));
  }
  const n = runs.length;
  const vr: RoundVariabilityReport = {
    replications: n,
    seed,
    stops: order.map((stop, k) => {
      const rows = runs.map((x) => x.stops[k]!);
      const late = rows.map((s) => s.lateMinutes);
      return {
        stop,
        onTimeRate: r6(rows.filter((s) => s.status !== 'late' && s.status !== 'missed').length / n),
        lateRate: r6(rows.filter((s) => s.status === 'late').length / n),
        missedRate: r6(rows.filter((s) => s.status === 'missed').length / n),
        meanLateMinutes: r3(mean(late)),
        p95LateMinutes: r3(quantile(late, 0.95)),
      };
    }),
    returnTime: { mean: r3(mean(runs.map((x) => x.return.arrival))), p95: r3(quantile(runs.map((x) => x.return.arrival), 0.95)) },
    dutyHours: { mean: r6(mean(runs.map((x) => x.totals.dutySeconds / 3600))), p95: r6(quantile(runs.map((x) => x.totals.dutySeconds / 3600), 0.95)) },
    dutyFindingRate: r6(runs.filter((x) => x.findings.some((f) => f.code === 'driving-over' || f.code === 'on-duty-over' || f.code === 'leg-over-break-limit')).length / n),
  };
  if (round.cost) {
    const keys = Object.keys(runs[0]!.cost!) as (keyof RoundCostBreakdown)[];
    const m = {} as RoundCostBreakdown;
    for (const k of keys) m[k] = r6(mean(runs.map((x) => x.cost![k])));
    vr.cost = m;
  }
  report.variability = vr;
  return report;
}
