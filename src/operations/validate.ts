import { type Dist, checkDist, mean } from '../core/dist.js';
import { ScenarioError, type ScenarioIssue } from '../scenario/error.js';
import { badShifts } from '../core/shifts.js';
import { SCENARIO_LIMITS as L } from '../scenario/limits.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { validateScenario } from '../scenario/validate.js';
import type { OperationsSpec } from './spec.js';

type Obj = Record<string, unknown>;
/** What is wrong with a value, or null. */
type Check = (v: unknown) => string | null;

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** The rule each check stands for, the `rule` of a `bad-value` finding. */
const RULE = new Map<Check, string>();
const named = (c: Check, rule: string): Check => (RULE.set(c, rule), c);
const must = (ok: (v: unknown) => boolean, message: string, rule: string): Check => named((v) => (ok(v) ? null : `must be ${message}`), rule);
const any: Check = () => null;
const text = must((v) => typeof v === 'string', 'a string', 'string');
const id = named((v) => (typeof v !== 'string' || !v ? 'must be a non-empty string' : v.includes('/') ? 'must not contain "/"' : null), 'id');
const number = must(isNum, 'a number', 'number');
const positive = must((v) => isNum(v) && v > 0, 'a number of seconds above 0', 'positive');
const whole = must((x) => Number.isInteger(x) && (x as number) >= 0, 'a whole number, from 0', 'whole');
const seconds = must((v) => isNum(v) && v >= 0, 'a number of seconds, 0 or more', 'seconds');
const metres = must((v) => isNum(v) && v > 0 && v <= L.maxExtent, `a length in metres, above 0 and at most ${L.maxExtent}`, 'metres');
const count = must((v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= L.maxCapacity, `a whole number from 1 to ${L.maxCapacity}`, 'count');
const oneOf = (...names: string[]) => must((v) => names.includes(v as string), names.map((n) => JSON.stringify(n)).join(' or '), 'oneOf');
const duration = named((v) => checkDist(v, { nonNegative: true }), 'duration');
const gap = named((v) => duration(v) ?? (mean(v as Dist) >= 3600 / L.maxRate ? null : `must average at least ${3600 / L.maxRate} s`), 'gap');
const point = must((v) => Array.isArray(v) && v.length === 3 && v.every((x) => isNum(x) && Math.abs(x) <= L.maxExtent), `[x, y, z] in metres, within ±${L.maxExtent}`, 'point');
const perHour = (v: unknown) => isNum(v) && v >= 0 && v <= L.maxRate;
const rate = must(
  (v) => perHour(v) || (Array.isArray(v) && v.length > 0 && v.every((p) => Array.isArray(p) && p.length === 2 && isNum(p[0]) && p[0] >= 0 && p[0] <= 24 && perHour(p[1]))),
  `orders per hour (0 to ${L.maxRate}), or a list of [hour 0-24, orders per hour] points`,
  'rate',
);
/** Lines an order: an object is made for each, so no value may be huge. */
const lines = named((v) => {
  const bad = duration(v);
  if (bad) return bad;
  const o = v as Obj;
  const nums = isObj(v) ? ('choice' in o ? (o.choice as number[][]).map((c) => c[0]) : [Object.values(o)[0]].flat()) : [v];
  return nums.some((x) => (x as number) > L.maxOrderLines) ? `must be at most ${L.maxOrderLines} lines an order` : null;
}, 'lines');

const LOAD: Record<string, Check> = {
  kind: text, length: metres, width: metres, height: metres, dest: any, data: must(isObj, 'an object', 'object'),
  color: must((v) => isNum(v) || (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)), '"#rrggbb" or a number', 'color'),
};
const APPOINTMENT: Record<string, Check> = {
  id: must((v) => typeof v === 'string' && v !== '', 'a non-empty string', 'name'), at: seconds, late: named((v) => checkDist(v), 'dist'),
  noShow: must((v) => isNum(v) && v >= 0 && v <= 1, 'a number from 0 to 1', 'share'), delay: seconds,
  loads: count, takes: count, load: any, leaveBy: seconds, direction: oneOf('inbound', 'outbound', 'both'),
};
const DOOR: Record<string, Check> = { mode: must((v) => v === 'both', '"both" (leave it out for the dock\'s own mode)', 'both'), appointments: any, closures: any, interval: gap, staging: any };
const share = must((v) => isNum(v) && v >= 0 && v <= 1, 'a number from 0 to 1', 'share');
const DRIVERS: Record<string, Check> = { crew: any, crewSkill: text, crewPriority: number, boardTime: seconds };
const BATTERY: Record<string, Check> = { runtime: positive, chargeTime: positive, chargers: any, swap: any, low: share, resume: share, start: named((v) => (Array.isArray(v) ? (v.length && v.every((x) => !share(x)) ? null : 'must be a list of numbers from 0 to 1') : share(v)), 'shares') };
const STAGING: Record<string, Check> = { capacity: count, loadTime: seconds, at: must((v) => Array.isArray(v) && v.length === 2 && v.every(isNum), '[x, z] in metres', 'xz'), columns: count, pitch: metres, pallets: any };
const PALLETS: Record<string, Check> = { orders: count, length: metres, width: metres };
const flag = must((v) => typeof v === 'boolean', 'true or false', 'flag');
const SHIPPING: Record<string, Check> = { id, doors: any, services: any, waves: any, hold: flag };
const SERVICE: Record<string, Check> = { name: must((v) => typeof v === 'string' && v !== '', 'a non-empty string', 'name'), share: must((v) => isNum(v) && v >= 0, '0 or more', 'zeroPlus'), lead: seconds, doors: any };
const YARD: Record<string, Check> = { id, doors: any, appointments: any, interval: gap, firstAt: seconds, serve: oneOf('arrival', 'leaveBy'), doorChoice: oneOf('listed', 'idle') };
const AREA: Record<string, Check> = {
  id, position: point, yaw: number, aisles: count, bays: count, levels: count, bayPitch: metres, aislePitch: metres, crossAisle: metres,
  crew: any, crewPriority: number, crewSkill: text, pickTime: duration, setupTime: seconds, dropTime: seconds,
  desk: must((v) => Array.isArray(v) && v.length === 2 && v.every(isNum) && (v[0] as number) <= 0, '[x, z] in metres, in front of the racks (x at 0 or below)', 'desk'),
  batch: count, batchWait: seconds, route: oneOf('serpentine', 'return', 'short'), slotting: oneOf('spread', 'near'), output: any, load: any,
};
const ORDERS: Record<string, Check> = { id, rate, lines, skus: any, area: any, shipping: any, list: any };
const name = must((v) => typeof v === 'string' && v !== '', 'a non-empty string', 'name');
const HOLD: Record<string, Check> = { reason: name, share, skus: must((v) => Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === 'string' && s !== ''), 'a list of item names', 'skus'), until: positive };
const LISTED: Record<string, Check> = { id: name, at: seconds, truck: name, skus: must((v) => Array.isArray(v) && v.length > 0 && v.length <= L.maxOrderLines && v.every((s) => typeof s === 'string' && s !== ''), `a list of 1 to ${L.maxOrderLines} item names`, 'skus') };
const SKUS: Record<string, Check> = { count: must((v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= L.maxSkus, `a whole number from 1 to ${L.maxSkus}`, 'count'), zipf: must((v) => isNum(v) && v >= 0, '0 or more', 'zeroPlus') };
const KPI: Record<string, Check> = { name, count: text, rate: text, mean: text, utilisation: text };
const TOP: Record<string, Check> = { $schema: text, operations: must((v) => v === 1, '1 (the format version)', 'version'), name: text, description: text, docks: any, fleets: any, crews: any, stock: any, yards: any, pickAreas: any, shipping: any, orders: any, kpis: any };

/** Where a load can be sent: node types of a scenario that take loads, and the parts of nodes that do. */
const TAKES = ['track', 'station', 'aisle', 'sink', 'induct', 'port', 'pickup', 'palletizer', 'depalletizer', 'dock'];

/** Every id of a valid scenario, with its type. */
function idsOf(spec: ScenarioSpec): Map<string, string> {
  const ids = new Map<string, string>();
  for (const n of spec.nodes) {
    ids.set(n.id, n.type);
    if (n.type === 'sorter') for (const x of n.inducts ?? []) ids.set(x.id, 'induct');
    if (n.type === 'fleet') {
      for (const x of n.pickups ?? []) ids.set(x.id, 'pickup');
      for (const x of n.dropoffs ?? []) ids.set(x.id, 'dropoff');
    }
    if (n.type === 'workstation') for (const port of ['source', 'order']) ids.set(`${n.id}.${port}`, 'port');
  }
  return ids;
}

/**
 * Check an operations file against its scenario. Returns every problem found,
 * each with the path to the value; a problem in the scenario itself has a path
 * that starts with "scenario". An empty list means it can be built.
 */
export function validateOperations(input: unknown, scenario: unknown): ScenarioIssue[] {
  const issues: ScenarioIssue[] = [];
  const err = (path: string, message: string, code: string, params?: Record<string, string | number>) => void issues.push({ path, message, code, ...(params && { params }) });
  for (const i of validateScenario(scenario)) err(`scenario.${i.path.replace(/^\$\.?/, '')}`, i.message, 'scenario');
  if (issues.length) return issues;
  const spec = scenario as ScenarioSpec;
  if (!isObj(input)) {
    err('$', 'an operations file must be a JSON object', 'not-object');
    return issues;
  }
  const ids = idsOf(spec);
  const taken = new Set([...ids.keys(), ...(spec.demand ?? []).flatMap((d) => [d.id ?? 'orders', d.id ? `${d.id}.release` : 'release'])]);

  /** Check an object's fields by table; false if it isn't an object. */
  const fields = (v: unknown, table: Record<string, Check>, path: string, required: string[] = []): v is Obj => {
    if (!isObj(v)) {
      err(path, 'must be an object', 'not-object');
      return false;
    }
    const at = (k: string) => (path === '$' ? k : `${path}.${k}`);
    for (const k of Object.keys(v)) {
      if (!Object.hasOwn(table, k)) err(at(k), `unknown field (expected ${Object.keys(table).join(', ')})`, 'unknown-field', { field: k });
      else if (v[k] !== undefined) {
        const bad = table[k]!(v[k]);
        if (bad) err(at(k), bad, 'bad-value', { field: k, rule: RULE.get(table[k]!) ?? k });
      }
    }
    for (const k of required) if (v[k] === undefined) err(at(k), 'is required', 'required', { field: k });
    return true;
  };
  const each = (v: unknown, path: string, fn: (x: unknown, path: string, i: number) => void) => {
    if (v === undefined) return;
    if (!Array.isArray(v)) return err(path, 'must be a list', 'not-list');
    v.forEach((x, i) => fn(x, `${path}[${i}]`, i));
  };
  const ref = (v: unknown, path: string, types?: string[], known = ids) => {
    if (typeof v !== 'string') return err(path, 'must be an id', 'not-id');
    const t = known.get(v);
    if (t === undefined) err(path, `there is no "${v}"${types ? ` (${types[0] === 'aisle' ? 'an' : 'a'} ${types.length > 1 ? 'node that takes loads' : types[0]})` : ''}`, 'no-such-id', { id: v, ...(types && { expected: types.join('|') }) });
    else if (types && !types.includes(t)) err(path, `"${v}" is a ${t}; expected ${types.length > 1 ? 'a node that takes loads' : `${types[0] === 'aisle' ? 'an' : 'a'} ${types[0]}`}`, 'wrong-type', { id: v, type: t, expected: types.join('|') });
  };
  const load = (v: unknown, path: string) => {
    if (v === undefined || !fields(v, LOAD, path) || v.dest === undefined) return;
    if (!Array.isArray(v.dest)) return ref(v.dest, `${path}.dest`);
    if (!v.dest.length) err(`${path}.dest`, 'must list at least one node id', 'empty-list');
    v.dest.forEach((d, i) => ref(d, `${path}.dest[${i}]`));
  };
  /** An id for something new: not one the scenario or this file already has. */
  const fresh = (v: unknown, path: string) => {
    if (typeof v !== 'string') return;
    if (taken.has(v)) err(path, `"${v}" is already an id`, 'id-taken', { id: v });
    taken.add(v);
  };

  fields(input, TOP, '$', ['operations']);

  interface Door {
    id: string;
    mode: 'inbound' | 'outbound' | 'both';
    capacity: number;
  }
  const given = isObj(input.docks) ? input.docks : {};
  const doorOf = (d: string): Door | undefined => {
    const n = spec.nodes.find((x) => x.id === d);
    if (n?.type !== 'dock') return undefined;
    const o = Object.hasOwn(given, d) ? given[d] : undefined;
    return { id: d, mode: isObj(o) && o.mode === 'both' ? 'both' : n.mode, capacity: n.capacity ?? 26 };
  };

  /** Booked trucks of a dock (`doors` is the dock itself) or of a yard. */
  const appointments = (v: unknown, path: string, owner: string, doors: Door[], yard: boolean) => {
    const names = new Set<string>();
    const table = yard ? { ...APPOINTMENT, doors: any } : APPOINTMENT;
    const whose = yard ? "largest door's" : "dock's";
    each(v, path, (a, p, i) => {
      if (!fields(a, table, p, ['at'])) return;
      const name = typeof a.id === 'string' ? a.id : `${owner}/${i + 1}`;
      if (names.has(name)) err(`${p}.id`, `"${name}" is used twice`, 'duplicate', { name });
      names.add(name);
      if (isNum(a.at) && isNum(a.leaveBy) && a.leaveBy <= a.at) err(`${p}.leaveBy`, 'must be after at', 'not-after', { after: 'at' });
      load(a.load, `${p}.load`);
      let able = doors;
      if (yard && a.doors !== undefined) {
        if (!Array.isArray(a.doors) || !a.doors.length) return err(`${p}.doors`, 'must be a non-empty list of dock ids', 'empty-list');
        a.doors.forEach((d, j) => doors.some((x) => x.id === d) || err(`${p}.doors[${j}]`, `"${String(d)}" is not one of the yard's doors`, 'not-own-door', { id: String(d) }));
        able = able.filter((d) => (a.doors as unknown[]).includes(d.id));
      }
      if (a.takes !== undefined && a.direction !== undefined && a.direction !== 'both') return err(`${p}.takes`, 'is for a truck that is unloaded and then loaded (direction "both")', 'takes-needs-both');
      const job = a.direction ?? (a.takes !== undefined ? 'both' : undefined);
      if (!able.length) return;
      if (job === undefined && new Set(able.map((d) => d.mode)).size > 1) return err(`${p}.direction`, 'is required ("inbound", "outbound" or "both"), as the truck could go to doors of different kinds', 'direction-required');
      if (job !== undefined) {
        able = able.filter((d) => d.mode === job || d.mode === 'both');
        if (!able.length) return err(`${p}.${a.direction === undefined ? 'takes' : 'direction'}`, yard ? `none of its doors is "${String(job)}" or "both"` : `doesn't suit a dock whose mode is "${doors[0]!.mode}"`, 'no-door-suits', { direction: String(job), ...(!yard && { mode: doors[0]!.mode }) });
      }
      const most = Math.max(...able.map((d) => d.capacity));
      for (const k of ['loads', 'takes']) if (isNum(a[k]) && a[k] > most) err(`${p}.${k}`, `must be at most the ${whose} capacity, ${most}`, 'over-capacity', { max: most });
      if ((job ?? able[0]!.mode) === 'outbound' && a.load !== undefined) err(`${p}.load`, 'is for trucks that are unloaded', 'load-not-unloaded');
    });
  };

  if (input.docks !== undefined && !isObj(input.docks)) err('docks', 'must be an object, by dock id', 'not-object');
  const palletsAt = new Set<string>();
  for (const [d, o] of Object.entries(given)) {
    const p = `docks.${d}`;
    const door = doorOf(d);
    if (!door) {
      ref(d, p, ['dock']);
      continue;
    }
    if (!fields(o, DOOR, p)) continue;
    if (o.staging !== undefined && fields(o.staging, STAGING, `${p}.staging`, ['capacity']) && door.mode === 'inbound') err(`${p}.staging`, 'is for a dock that loads trucks (mode "outbound" or "both")', 'staging-inbound');
    const pallets = isObj(o.staging) ? o.staging.pallets : undefined;
    if (pallets !== undefined && fields(pallets, PALLETS, `${p}.staging.pallets`, ['orders'])) palletsAt.add(d);
    appointments(o.appointments, `${p}.appointments`, d, [door], false);
    each(o.closures, `${p}.closures`, (c, q) => {
      if (fields(c, { from: seconds, to: seconds, reason: text }, q, ['from', 'to']) && isNum(c.from) && isNum(c.to) && c.to <= c.from) err(`${q}.to`, 'must be after from', 'not-after', { after: 'from' });
    });
  }

  /** A crew of the scenario, and a skill someone in it has. */
  const crewWith = (crew: unknown, skill: unknown, path: string) => {
    if (crew === undefined) return;
    ref(crew, `${path}.crew`, ['crew']);
    const c = spec.nodes.find((x) => x.id === crew);
    // Person i has skills[i % skills.length], so lists beyond the crew's size go unused.
    if (typeof skill === 'string' && c?.type === 'crew' && !(c.skills ?? []).slice(0, c.size ?? 1).some((s) => s.includes(skill))) err(`${path}.crewSkill`, `"${skill}" is a skill nobody in crew "${c.id}" has`, 'no-skill', { skill, crew: c.id });
  };

  /** Times that one of a crew or fleet isn't there. */
  const awayTimes = (v: unknown, path: string, who: 'person' | 'vehicle', size: number) =>
    each(v, path, (a, p) => {
      if (!fields(a, { [who]: whole, from: seconds, to: seconds, reason: text }, p, [who, 'from'])) return;
      if (isNum(a[who]) && a[who] >= size) err(`${p}.${who}`, `must be at most ${size - 1}: there are ${size}, counted from 0`, 'too-many', { max: size - 1 });
      if (isNum(a.from) && isNum(a.to) && a.to <= a.from) err(`${p}.to`, 'must be after from', 'not-after', { after: 'from' });
    });

  if (input.crews !== undefined && !isObj(input.crews)) err('crews', 'must be an object, by crew id', 'not-object');
  for (const [c, o] of Object.entries(isObj(input.crews) ? input.crews : {})) {
    const n = spec.nodes.find((x) => x.id === c);
    if (n?.type !== 'crew') ref(c, `crews.${c}`, ['crew']);
    else if (fields(o, { hours: any, away: any }, `crews.${c}`)) {
      awayTimes(o.away, `crews.${c}.away`, 'person', n.size ?? 1);
      const had = new Set<unknown>();
      each(o.hours, `crews.${c}.hours`, (h, p) => {
        if (!fields(h, { person: whole, shifts: named(badShifts, 'shifts') }, p, ['person', 'shifts'])) return;
        if (isNum(h.person) && h.person >= (n.size ?? 1)) err(`${p}.person`, `must be at most ${(n.size ?? 1) - 1}: there are ${n.size ?? 1}, counted from 0`, 'too-many', { max: (n.size ?? 1) - 1 });
        if (had.has(h.person)) err(`${p}.person`, `person ${String(h.person)} is listed twice`, 'duplicate', { name: String(h.person) });
        had.add(h.person);
      });
    }
  }

  if (input.stock !== undefined && !isObj(input.stock)) err('stock', 'must be an object, by the id of a storage aisle', 'not-object');
  for (const [a, o] of Object.entries(isObj(input.stock) ? input.stock : {})) {
    const n = spec.nodes.find((x) => x.id === a);
    if (n?.type !== 'aisle') ref(a, `stock.${a}`, ['aisle']);
    else if (fields(o, { hold: any }, `stock.${a}`, ['hold']))
      each(o.hold, `stock.${a}.hold`, (h, p) => {
        if (!fields(h, HOLD, p, ['reason'])) return;
        if ((h.share === undefined) === (h.skus === undefined)) err(p, 'needs either share or skus', 'share-or-skus');
        if (!n.fill) err(p, `holds nothing: the aisle "${a}" has no stock at the start (fill)`, 'no-stock', { aisle: a });
      });
  }

  if (input.fleets !== undefined && !isObj(input.fleets)) err('fleets', 'must be an object, by fleet id', 'not-object');
  for (const [f, o] of Object.entries(isObj(input.fleets) ? input.fleets : {})) {
    const p = `fleets.${f}`;
    const n = spec.nodes.find((x) => x.id === f);
    if (n?.type !== 'fleet') {
      ref(f, p, ['fleet']);
      continue;
    }
    if (!fields(o, { drivers: any, battery: any, away: any }, p)) continue;
    awayTimes(o.away, `${p}.away`, 'vehicle', n.vehicles);
    if (o.drivers !== undefined && fields(o.drivers, DRIVERS, `${p}.drivers`, ['crew'])) crewWith(o.drivers.crew, o.drivers.crewSkill, `${p}.drivers`);
    const b = o.battery;
    const q = `${p}.battery`;
    if (b === undefined || !fields(b, BATTERY, q, ['runtime', 'chargeTime', 'chargers'])) continue;
    if ((isNum(b.low) ? b.low : 0.2) >= (isNum(b.resume) ? b.resume : 0.8)) err(`${q}.${b.low === undefined ? 'resume' : 'low'}`, 'low must be below resume (defaults 0.2 and 0.8)', 'low-not-below-resume');
    if (b.swap !== undefined) fields(b.swap, { time: positive, spares: count }, `${q}.swap`, ['time']);
    const busy = new Set([...n.pickups, ...n.dropoffs].map((x) => x.at));
    if (Array.isArray(b.chargers) && !b.chargers.length) err(`${q}.chargers`, 'must list at least one waypoint', 'empty-list');
    each(b.chargers, `${q}.chargers`, (w, r) => {
      if (typeof w !== 'string' || !Object.hasOwn(n.waypoints, w)) err(r, `"${String(w)}" is not a waypoint of "${f}"`, 'no-waypoint', { id: String(w), fleet: f });
      else if (busy.has(w)) err(r, `"${w}" is a pickup or drop-off; a vehicle charging there would be in the way`, 'charger-in-the-way', { id: w });
    });
  }

  const yardOf = new Map<string, string>();
  each(input.yards, 'yards', (y, p) => {
    if (!fields(y, YARD, p, ['id', 'doors'])) return;
    fresh(y.id, `${p}.id`);
    const doors: Door[] = [];
    if (Array.isArray(y.doors) && !y.doors.length) err(`${p}.doors`, 'must list at least one dock', 'empty-list');
    each(y.doors, `${p}.doors`, (d, q) => {
      ref(d, q, ['dock']);
      const door = typeof d === 'string' ? doorOf(d) : undefined;
      if (!door) return;
      if (yardOf.has(door.id)) return err(q, `"${door.id}" already belongs to the yard "${yardOf.get(door.id)}"`, 'door-taken', { id: door.id, by: yardOf.get(door.id)! });
      yardOf.set(door.id, String(y.id));
      doors.push(door);
    });
    if (y.interval === undefined && y.appointments === undefined) err(`${p}.appointments`, 'is required (trucks booked to come), or interval', 'required', { field: 'appointments' });
    if (y.interval !== undefined && new Set(doors.map((d) => d.mode)).size > 1) err(`${p}.interval`, 'needs doors of one kind (mode); use appointments with a direction, or a yard for each', 'mixed-doors');
    appointments(y.appointments, `${p}.appointments`, String(y.id), doors, true);
  });

  const plans = new Map<string, string>();
  const planOf = new Map<string, string>();
  const trucksOf = new Map<unknown, Set<string>>();
  each(input.shipping, 'shipping', (s, p) => {
    if (!fields(s, SHIPPING, p, ['id', 'doors', 'services'])) return;
    fresh(s.id, `${p}.id`);
    if (typeof s.id === 'string') plans.set(s.id, 'shipping plan');
    if (s.waves !== undefined) fields(s.waves, { every: positive, ahead: positive }, `${p}.waves`, ['every', 'ahead']);
    const trucks = new Set<string>();
    trucksOf.set(s.id, trucks);
    if (Array.isArray(s.doors) && !s.doors.length) err(`${p}.doors`, 'must list at least one dock', 'empty-list');
    each(s.doors, `${p}.doors`, (d, q) => {
      ref(d, q, ['dock']);
      const door = typeof d === 'string' ? doorOf(d) : undefined;
      if (!door) return;
      if (planOf.has(door.id)) return err(q, `"${door.id}" already belongs to the shipping plan "${planOf.get(door.id)}"`, 'door-taken', { id: door.id, by: planOf.get(door.id)! });
      planOf.set(door.id, String(s.id));
      const o = Object.hasOwn(given, door.id) ? given[door.id] : undefined;
      if (!isObj(o) || o.staging === undefined) err(q, `"${door.id}" needs a staging area (docks.${door.id}.staging)`, 'staging-needed', { id: door.id });
      const list = isObj(o) && Array.isArray(o.appointments) ? (o.appointments as unknown[]) : [];
      const out = list.map((a, i) => ({ a, name: isObj(a) && typeof a.id === 'string' ? a.id : `${door.id}/${i + 1}` })).filter(({ a }) => isObj(a) && a.leaveBy !== undefined && (a.direction ?? door.mode) !== 'inbound');
      if (!out.length) err(q, `"${door.id}" has no booked truck to load that has a leaveBy (docks.${door.id}.appointments)`, 'no-truck-to-load', { id: door.id });
      for (const { name } of out) {
        if (trucks.has(name)) err(q, `two trucks of this plan are called "${name}"`, 'duplicate', { name });
        trucks.add(name);
      }
    });
    const names = new Set<string>();
    let share = 0;
    if (Array.isArray(s.services) && !s.services.length) err(`${p}.services`, 'must list at least one service', 'empty-list');
    each(s.services, `${p}.services`, (v, q) => {
      if (!fields(v, SERVICE, q, ['name', 'lead'])) return;
      if (typeof v.name === 'string' && names.has(v.name)) err(`${q}.name`, `"${v.name}" is used twice`, 'duplicate', { name: v.name });
      names.add(String(v.name));
      share += isNum(v.share) ? v.share : 1;
      if (Array.isArray(v.doors) && !v.doors.length) err(`${q}.doors`, 'must list at least one dock', 'empty-list');
      each(v.doors, `${q}.doors`, (d, r) => Array.isArray(s.doors) && !s.doors.includes(d) && err(r, `"${String(d)}" is not one of the plan's doors`, 'not-own-door', { id: String(d) }));
    });
    if (names.size && !(share > 0)) err(`${p}.services`, 'need at least one share above 0', 'no-share');
  });

  for (const d of palletsAt) if (!planOf.has(d)) err(`docks.${d}.staging.pallets`, `needs a shipping plan that has "${d}" among its doors: it says which orders go on the same truck`, 'plan-needed', { id: d });

  const areas = new Map<string, string>();
  const feeds = new Set<unknown>();
  each(input.pickAreas, 'pickAreas', (a, p) => {
    if (!fields(a, AREA, p, ['id', 'position', 'aisles', 'bays', 'crew'])) return;
    fresh(a.id, `${p}.id`);
    if (typeof a.id === 'string') areas.set(a.id, 'pick area');
    const n = (k: string, d: number) => (isNum(a[k]) ? a[k] : d);
    if (2 * n('aisles', 1) * n('bays', 1) * n('levels', 1) > L.maxCapacity) err(p, `has more than ${L.maxCapacity} places`, 'too-big', { max: L.maxCapacity });
    if (n('aisles', 1) * n('aislePitch', 4) > L.maxExtent) err(`${p}.aisles`, `makes it more than ${L.maxExtent} m wide`, 'too-big', { max: L.maxExtent });
    if (n('bays', 1) * n('bayPitch', 1.4) > L.maxExtent) err(`${p}.bays`, `makes it more than ${L.maxExtent} m long`, 'too-big', { max: L.maxExtent });
    crewWith(a.crew, a.crewSkill, p);
    if (a.output !== undefined) feeds.add(a.id);
    if (a.output !== undefined) ref(a.output, `${p}.output`, TAKES);
    load(a.load, `${p}.load`);
  });

  each(input.orders, 'orders', (o, p) => {
    if (!fields(o, ORDERS, p, isObj(o) && o.list !== undefined ? ['area'] : ['rate', 'skus', 'area'])) return;
    if (o.list !== undefined) {
      for (const k of ['rate', 'skus', 'lines']) if (o[k] !== undefined) err(`${p}.${k}`, 'is for orders drawn at random; leave it out with a list', 'not-with-list');
      const numbers = new Set<string>();
      each(o.list, `${p}.list`, (l, q, n) => {
        if (!fields(l, LISTED, q, ['at', 'skus'])) return;
        const own = String(l.id ?? n + 1);
        if (numbers.has(own)) err(`${q}.id`, `"${own}" is used twice`, 'duplicate', { name: own });
        numbers.add(own);
        if (l.truck === undefined) return;
        if (o.shipping === undefined) err(`${q}.truck`, 'needs the orders to have a shipping plan (shipping)', 'shipping-needed');
        else if (trucksOf.has(o.shipping) && !trucksOf.get(o.shipping)!.has(l.truck as string)) err(`${q}.truck`, `no truck "${String(l.truck)}" is booked at the doors of "${String(o.shipping)}" with a leaveBy`, 'no-truck', { truck: String(l.truck), plan: String(o.shipping) });
      });
    }
    if (o.id === undefined) {
      if (taken.has('orders')) err(`${p}.id`, 'is required: "orders", the default, is already an id', 'id-taken', { id: 'orders' });
      taken.add('orders');
    } else fresh(o.id, `${p}.id`);
    if (o.skus !== undefined) fields(o.skus, SKUS, `${p}.skus`, ['count']);
    if (o.area !== undefined) ref(o.area, `${p}.area`, ['pick area'], areas);
    if (o.shipping === undefined) return;
    ref(o.shipping, `${p}.shipping`, ['shipping plan'], plans);
    if (areas.has(o.area as string) && !feeds.has(o.area)) err(`${p}.shipping`, `needs an output on the pick area "${String(o.area)}" that leads to the doors`, 'output-needed', { area: String(o.area) });
  });

  const kpiNames = new Set((spec.kpis ?? []).map((k) => k.name));
  each(input.kpis, 'kpis', (k, p) => {
    if (!fields(k, KPI, p, ['name'])) return;
    if (['count', 'rate', 'mean', 'utilisation'].filter((x) => k[x] !== undefined).length !== 1) err(p, 'needs exactly one of count, rate, mean or utilisation', 'one-measure');
    if (typeof k.utilisation === 'string' && !ids.has(k.utilisation.split('/')[0]!)) err(`${p}.utilisation`, `there is no node "${k.utilisation.split('/')[0]}" in the scenario`, 'no-such-id', { id: k.utilisation.split('/')[0]! });
    if (typeof k.name !== 'string') return;
    if (kpiNames.has(k.name)) err(`${p}.name`, `there is already a KPI "${k.name}"`, 'duplicate', { name: k.name });
    kpiNames.add(k.name);
  });
  return issues;
}

/** `validateOperations`, but throws a ScenarioError with every problem. Returns the file, typed. */
export function assertOperations(input: unknown, scenario: unknown): OperationsSpec {
  const issues = validateOperations(input, scenario);
  if (issues.length) throw new ScenarioError(issues);
  return input as OperationsSpec;
}
