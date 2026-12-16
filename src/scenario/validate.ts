import { type Dist, checkDist, mean as distMean } from '../core/dist.js';
import { editDistance } from '../core/keys.js';
import { samePlace, openLoop } from '../core/equipment/layout.js';
import { overlappingShifts } from '../core/shifts.js';
import { type PolicyKind, hasPolicy, makePolicy, policyNames } from '../core/policy.js';
import '../core/policies.js';
import { SCENARIO_LIMITS } from './limits.js';
import type { PathSpec, ScenarioSpec } from './spec.js';
import { ScenarioError, type ScenarioIssue } from './error.js';
import { buildPath } from './build-path.js';

export { ScenarioError, type ScenarioIssue };

export { SCENARIO_LIMITS } from './limits.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const L_EXTENT = SCENARIO_LIMITS.maxExtent;
const isPoint = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every((x) => isNum(x) && Math.abs(x) <= L_EXTENT);
/** Why `v` is not a point: its shape, or a coordinate too far out (a drawing in millimetres read as metres). */
const FAR = `(SCENARIO_LIMITS.maxExtent); a typo, or a drawing in mm?`;
const pointMsg = (v: unknown) => (Array.isArray(v) && v.length === 3 && v.every(isNum) ? `must be within ±${L_EXTENT} m ${FAR}` : 'must be [x, y, z]');
const isXZ = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every(isNum);

const SEGMENTS = ['straight', 'arc', 'climb', 'to'];
const NODE_TYPES = ['track', 'station', 'crew', 'aisle', 'source', 'sink', 'sorter', 'workstation', 'fleet', 'palletizer', 'depalletizer', 'dock', 'yard'];

const KNOWN: Record<string, string[]> = {
  scenario: ['version', 'name', 'description', 'seed', 'dt', 'duration', 'warmup', 'streams', 'nodes', 'demand', 'failures', 'kpis', 'equipment', '$schema'],
  track: ['type', 'id', 'path', 'speed', 'spacing', 'curveSpacing', 'width', 'policy', 'exits', 'style', 'supports', 'mergePolicy', 'mergeWeight', 'mergePriority'],
  sorter: ['type', 'id', 'path', 'carriers', 'pitch', 'speed', 'style', 'maxLaps', 'inducts', 'chutes', 'policy'],
  workstation: ['type', 'id', 'position', 'yaw', 'orderPorts', 'sourcePorts', 'holdSource', 'maxHold', 'pickTime', 'sourceOutput', 'orderOutput', 'operator', 'operatorAt'],
  fleet: ['type', 'id', 'kind', 'vehicles', 'speed', 'handlingTime', 'patience', 'traffic', 'waypoints', 'lanes', 'homes', 'pickups', 'dropoffs', 'policy', 'carry'],
  palletizer: ['type', 'id', 'position', 'yaw', 'perLayer', 'layers', 'cycleTime', 'output', 'pallet', 'overhang'],
  depalletizer: ['type', 'id', 'position', 'yaw', 'cycleTime', 'cases', 'case', 'output', 'palletOutput'],
  yard: ['type', 'id', 'doors', 'appointments', 'interval', 'firstAt', 'serve', 'doorChoice'],
  dock: ['type', 'id', 'position', 'yaw', 'mode', 'interval', 'appointments', 'closures', 'firstAt', 'capacity', 'handlingTime', 'load', 'output', 'maxDwell', 'maneuverTime', 'unloadTo', 'trailer'],
  station: ['type', 'id', 'position', 'yaw', 'capacity', 'processTime', 'output', 'slotPitch', 'columns', 'operator', 'operatorAt', 'crew', 'crewPriority', 'crewSkill'],
  crew: ['type', 'id', 'home', 'size', 'speed', 'route', 'returnHome', 'policy', 'shifts', 'breaks', 'fatigue', 'learning', 'skills', 'walkGraph'],
  aisle: ['type', 'id', 'position', 'yaw', 'levels', 'bays', 'depth', 'lifts', 'liftLoads', 'bayPitch', 'levelHeight', 'firstLevel', 'transferHeight', 'slotDepth', 'frontLength', 'bufferCapacity', 'queueCapacity', 'shuttle', 'lift', 'output', 'fill', 'policy'],
  source: ['type', 'id', 'output', 'interval', 'rate', 'limit', 'load'],
  sink: ['type', 'id', 'position'],
  orders: ['type', 'id', 'rate', 'lines', 'skus', 'release'],
  failure: ['target', 'at', 'duration', 'mtbf', 'mttr'],
  kpi: ['name', 'count', 'rate', 'mean', 'utilisation'],
  load: ['kind', 'length', 'width', 'height', 'dest', 'color', 'data'],
};

/**
 * Check a scenario. Returns every problem found, each with the path to the
 * offending value, so a person (or an editor) can go straight to it.
 *
 * KPI names are checked for shape here, not for whether anything records
 * them: a counter can be recorded by code a host adds, so a KPI on a typo
 * ("snk.in") passes and reads 0. To catch those, call `validateKpis` after
 * building (or after a run), or use `openflow3d check` or `validate --strict`.
 *
 * A few layout problems only show when the equipment is built: `buildScenario`
 * reports those as a ScenarioError with the path to the node.
 */
export function validateScenario(input: unknown): ScenarioIssue[] {
  const issues: ScenarioIssue[] = [];
  const err = (path: string, message: string) => issues.push({ path, message });
  const unknownKeys = (o: Obj, kind: string, path: string) => {
    for (const k of Object.keys(o)) if (k !== '__proto__' && !KNOWN[kind]!.includes(k)) err(`${path}.${k}`, `unknown field for ${kind}${suggest(k, KNOWN[kind]!)}`);
  };
  /** A misspelt key in a sub-object the JSON Schema closes (a chute, a pickup, a path). */
  const closed = (o: Obj, keys: string[], path: string) => {
    for (const k of Object.keys(o)) if (k !== '__proto__' && !keys.includes(k)) err(`${path}.${k}`, `unknown field${suggest(k, keys)} (expected ${keys.join(', ')})`);
  };
  /** An offset [dx, dz] in metres, as `place` takes. */
  const xz = (o: Obj, key: string, path: string) => {
    if (o[key] !== undefined && !isXZ(o[key])) err(`${path}.${key}`, 'must be [dx, dz] in metres');
  };
  const positive = (o: Obj, key: string, path: string, opts: { int?: boolean; min?: number; max?: number } = {}) => {
    if (o[key] === undefined) return;
    const v = o[key];
    const min = opts.min ?? 0;
    if (!isNum(v) || v < min || (min === 0 && v === 0 && !('min' in opts)) || (opts.int && !Number.isInteger(v)))
      err(`${path}.${key}`, `must be ${opts.int ? 'a whole number' : 'a number'} ${'min' in opts ? `≥ ${min}` : '> 0'}${opts.max !== undefined ? ` and ≤ ${opts.max.toLocaleString('en-US')}` : ''}`);
    else if (opts.max !== undefined && v > opts.max) err(`${path}.${key}`, `must be ≤ ${opts.max.toLocaleString('en-US')} (got ${v.toLocaleString('en-US')}); is there a typo?`);
  };
  const L = SCENARIO_LIMITS;
  /** A length made from layout values must fit in the plant, like a coordinate. */
  const long = (m: number, at: string) => m > L.maxExtent && err(at, `makes it ${m} m long; at most ${L.maxExtent} m ${FAR}`);
  const cap = { int: true, min: 1, max: L.maxCapacity };
  const dist = (v: unknown, path: string) => {
    const m = checkDist(v, { nonNegative: true });
    if (m) err(path, m);
  };
  /** A time between events (interval, mtbf): a valid distribution whose mean is at least 3600 / maxRate seconds. */
  const gap = (v: unknown, path: string) => {
    const m = checkDist(v, { nonNegative: true });
    if (m) return err(path, m);
    const avg = sampledMean(v as Dist);
    const least = 3600 / L.maxRate;
    if (!(avg >= least)) err(path, `must average at least ${least} s (mean ${avg} s), or the clock never moves`);
  };
  /** A rate: `what` per hour, or a daily profile of [hour 0–24, per hour] points; an error names the bad point. */
  const rate = (v: unknown, path: string, what: string) => {
    const high = (r: number, at: string) => r > L.maxRate && err(at, `must be at most ${L.maxRate} per hour; is there a typo?`);
    if (isNum(v) && v >= 0) return high(v, path);
    const must = `must be ${what} per hour (a number ≥ 0), or a daily profile: a list of [hour 0–24, ${what} per hour] points`;
    if (!Array.isArray(v) || !v.length) return err(path, `${must}, not ${JSON.stringify(v) ?? typeof v}`);
    v.forEach((p, j) => {
      const at = `${path}[${j}]`;
      if (!(Array.isArray(p) && p.length === 2)) err(at, `must be a point [hour 0–24, ${what} per hour], not ${JSON.stringify(p) ?? typeof p}`);
      else if (!(isNum(p[0]) && p[0] >= 0 && p[0] <= 24)) err(`${at}[0]`, `must be an hour of the day, hour 0–24, not ${JSON.stringify(p[0])}`);
      else if (!(isNum(p[1]) && p[1] >= 0)) err(`${at}[1]`, `must be ${what} per hour (a number ≥ 0), not ${JSON.stringify(p[1])}`);
      else high(p[1], `${at}[1]`);
    });
  };
  const load = (v: unknown, path: string) => {
    if (v === undefined) return;
    if (!isObj(v)) return err(path, 'must be an object');
    unknownKeys(v, 'load', path);
    for (const k of ['length', 'width', 'height']) positive(v, k, path);
    if (v.kind !== undefined && typeof v.kind !== 'string') err(`${path}.kind`, 'must be a string');
    if (v.data !== undefined && !isObj(v.data)) err(`${path}.data`, 'must be an object');
    if (v.dest !== undefined) {
      if (Array.isArray(v.dest)) {
        if (!v.dest.length) err(`${path}.dest`, 'must list at least one node id');
        v.dest.forEach((d, j) => ref(d, `${path}.dest[${j}]`));
      } else ref(v.dest, `${path}.dest`);
    }
    if (v.color !== undefined && !(isNum(v.color) || (typeof v.color === 'string' && /^#[0-9a-f]{6}$/i.test(v.color))))
      err(`${path}.color`, 'must be "#rrggbb" or a number');
  };

  const pathSpec = (path: unknown, pp: string) => {
        const before = issues.length;
        if (!isObj(path)) err(pp, 'must be { start, heading?, segments }');
        else {
          closed(path, ['start', 'heading', 'segments'], pp);
          if (!isPoint(path.start)) err(`${pp}.start`, pointMsg(path.start));
          if (path.heading !== undefined && !isNum(path.heading)) err(`${pp}.heading`, 'must be degrees');
          if (!Array.isArray(path.segments) || !path.segments.length) err(`${pp}.segments`, 'must be a non-empty list');
          else
            path.segments.forEach((seg, j) => {
              const sp = `${pp}.segments[${j}]`;
              const kinds = isObj(seg) ? Object.keys(seg).filter((k) => SEGMENTS.includes(k)) : [];
              if (!isObj(seg) || kinds.length !== 1) return err(sp, 'must be one of { straight }, { arc: [r, deg] }, { climb: [len, rise] }, { to: [x, y, z] }');
              closed(seg, kinds, sp);
              if ('straight' in seg) {
                if (!isNum(seg.straight) || seg.straight <= 0) err(`${sp}.straight`, 'must be a length > 0');
                else if (seg.straight > L.maxExtent) err(`${sp}.straight`, `must be at most ${L.maxExtent} m ${FAR}`);
              } else if ('arc' in seg) {
                const a = seg.arc;
                if (!(Array.isArray(a) && (a.length === 2 || (a.length === 3 && isNum(a[2]))) && isNum(a[0]) && a[0] > 0 && isNum(a[1]) && a[1] !== 0)) err(`${sp}.arc`, 'must be [radius > 0, degrees ≠ 0] or [radius, degrees, rise] (a spiral)');
                else if (Math.abs(a[1] as number) > L.maxArcDegrees) err(`${sp}.arc`, `may turn at most ${L.maxArcDegrees}° (10 turns); is there a typo?`);
                else if ((a[0] as number) > L.maxExtent || Math.abs((a[2] as number | undefined) ?? 0) > L.maxExtent) err(`${sp}.arc`, `radius and rise must be at most ${L.maxExtent} m ${FAR}`);
              } else if ('climb' in seg) {
                const c = seg.climb;
                if (!(Array.isArray(c) && c.length === 2 && isNum(c[0]) && c[0] > 0 && isNum(c[1]))) err(`${sp}.climb`, 'must be [length > 0, rise]');
                else if ((c[0] as number) > L.maxExtent || Math.abs(c[1] as number) > L.maxExtent) err(`${sp}.climb`, `length and rise must be at most ${L.maxExtent} m ${FAR}`);
              } else if ('to' in seg) {
                if (!isPoint(seg.to)) err(`${sp}.to`, pointMsg(seg.to));
              } else err(sp, `unknown segment "${Object.keys(seg)[0]}"`);
            });
          if (before === issues.length) {
            // Well formed: it must also have a length (a `to` back to the start, or a line from a point to itself, has none).
            let length = 0;
            try {
              length = buildPath(path as unknown as PathSpec).length;
            } catch {
              length = 0;
            }
            if (!(length > 1e-6)) err(pp, 'has zero length: its segments end where it starts; a conveyor needs a length > 0');
          }
        }
  };

  if (!isObj(input)) {
    err('$', 'a scenario must be a JSON object');
    return issues;
  }
  // JSON.parse keeps "__proto__" as a plain key; refuse it anywhere, so no
  // later copy or merge of the scenario can turn it into a prototype change.
  const protoKeys = (v: unknown, path: string, depth: number): void => {
    if (!v || typeof v !== 'object' || depth > 64) return;
    if (Array.isArray(v)) return v.forEach((x, i) => protoKeys(x, `${path}[${i}]`, depth + 1));
    for (const k of Object.keys(v)) {
      // Paths as elsewhere here: "$.x" at the top, "nodes[0].x" below it.
      const at = path === '$' ? (k === '__proto__' ? '$.__proto__' : k) : `${path}.${k}`;
      if (k === '__proto__') err(at, 'the key "__proto__" is not allowed');
      else protoKeys((v as Obj)[k], at, depth + 1);
    }
  };
  protoKeys(input, '$', 0);
  const s = input;
  unknownKeys(s, 'scenario', '$');
  if (s.version !== 1) err('$.version', 'must be 1');
  for (const k of ['name', 'description'] as const) if (s[k] !== undefined && typeof s[k] !== 'string') err(`$.${k}`, 'must be a string');
  if (s.seed !== undefined && !(isNum(s.seed) && Number.isInteger(s.seed) && s.seed >= 0 && s.seed <= L.maxSeed)) err('$.seed', `must be a whole number from 0 to ${L.maxSeed} (2^32 − 1)`);
  if (s.dt !== undefined && !(isNum(s.dt) && s.dt >= L.minDt && s.dt <= L.maxDt)) err('$.dt', `must be a time step in seconds from ${L.minDt} to ${L.maxDt} (default 0.02)`);
  positive(s, 'duration', '$', { max: L.maxDuration });
  if (s.warmup !== undefined && !(isNum(s.warmup) && s.warmup >= 0)) err('$.warmup', 'must be a number of seconds, 0 or more');
  else if (isNum(s.warmup) && isNum(s.duration) && s.warmup > 0 && s.warmup >= s.duration) err('$.warmup', `must be less than the duration (${s.duration} s)`);
  if (s.streams !== undefined && s.streams !== 'shared' && s.streams !== 'separate') err('$.streams', 'must be "shared" or "separate"');
  if (!Array.isArray(s.nodes) || !s.nodes.length) {
    err('$.nodes', 'must be a non-empty list of nodes');
    return issues;
  }

  // Ids first, so references can be checked in any order.
  const ids = new Map<string, string>(); // id -> type
  const levelsOf = new Map<string, number>();
  const liftsOf = new Map<string, number>();
  const partsOf = new Map<string, [string, number]>();
  const crewSize = new Map<string, number>();
  s.nodes.forEach((n, i) => {
    const p = `nodes[${i}]`;
    if (!isObj(n)) return err(p, 'must be an object');
    if (typeof n.id !== 'string' || !n.id) return err(`${p}.id`, 'must be a non-empty string');
    if (n.id.includes('/')) err(`${p}.id`, 'must not contain "/"');
    if (ids.has(n.id)) err(`${p}.id`, `duplicate id "${n.id}"`);
    ids.set(n.id, String(n.type));
    if (n.type === 'aisle') {
      levelsOf.set(n.id, isNum(n.levels) ? n.levels : 8);
      liftsOf.set(n.id, isNum(n.lifts) ? n.lifts : 1);
    }
    const sub = (list: unknown, key: string, type: string) => {
      if (!Array.isArray(list)) return;
      list.forEach((x, j) => {
        if (!isObj(x) || typeof x.id !== 'string' || !x.id) return err(`${p}.${key}[${j}].id`, 'must be a non-empty string');
        if (x.id.includes('/')) err(`${p}.${key}[${j}].id`, 'must not contain "/"');
        if (ids.has(x.id)) err(`${p}.${key}[${j}].id`, `duplicate id "${x.id}"`);
        ids.set(x.id, type);
      });
    };
    if (n.type === 'sorter') {
      sub(n.inducts, 'inducts', 'induct');
      partsOf.set(n.id, ['chute', Array.isArray(n.chutes) ? n.chutes.length : 0]);
    }
    if (n.type === 'fleet') {
      sub(n.pickups, 'pickups', 'pickup');
      sub(n.dropoffs, 'dropoffs', 'dropoff');
      partsOf.set(n.id, ['vehicle', isNum(n.vehicles) ? n.vehicles : 0]);
    }
    if (n.type === 'crew') crewSize.set(n.id, isNum(n.size) ? n.size : 1);
    if (n.type === 'workstation') {
      for (const port of ['source', 'order']) {
        const pid = `${n.id}.${port}`;
        if (ids.has(pid)) err(`${p}.id`, `"${pid}" (its ${port} port) is already an id`);
        ids.set(pid, 'port');
      }
    }
  });
  const ref = (v: unknown, path: string, types?: string[]) => {
    if (typeof v !== 'string') return err(path, 'must be a node id');
    const t = ids.get(v);
    if (!t) return err(path, `unknown node "${v}"${suggest(v, [...ids.keys()])}`);
    if (types && !types.includes(t)) err(path, `"${v}" is a ${t}; expected ${types.join(' or ')}`);
  };
  const flowTargets = ['track', 'station', 'aisle', 'sink', 'induct', 'port', 'pickup', 'palletizer', 'depalletizer', 'dock'];
  const out = (o: Obj, key: string, path: string) => {
    if (o[key] !== undefined) ref(o[key], `${path}.${key}`, flowTargets);
  };
  const placed = (n: Obj, p: string) => {
    if (!isPoint(n.position)) err(`${p}.position`, pointMsg(n.position));
    if (n.yaw !== undefined && !isNum(n.yaw)) err(`${p}.yaw`, 'must be degrees');
  };
  const list = (v: unknown, path: string, what: string): Obj[] => {
    if (!Array.isArray(v) || !v.length) {
      err(path, `must be a non-empty list of ${what}`);
      return [];
    }
    return v.filter((x, j) => (isObj(x) ? true : (err(`${path}[${j}]`, 'must be an object'), false))) as Obj[];
  };

  const nodes = s.nodes as unknown[];
  /** Which yard each dock belongs to. */
  const yardOf = new Map<string, string>();
  /** Booked trucks of a dock (`doors` is the dock itself) or of a yard. */
  const appointments = (n: Obj, p: string, doors: Obj[]) => {
    if (n.appointments === undefined) return;
    if (!Array.isArray(n.appointments)) return err(`${p}.appointments`, 'must be a list of { at, ... }');
    const yard = n.type === 'yard';
    const room = (d: Obj) => (isNum(d.capacity) ? d.capacity : 26);
    const names = new Map<string, number>();
    n.appointments.forEach((a: unknown, j: number) => {
      const q = `${p}.appointments[${j}]`;
      if (!isObj(a)) return err(q, 'must be { at, ... }');
      closed(a, ['id', 'at', 'late', 'noShow', 'loads', 'load', 'leaveBy', 'takes', 'direction', ...(yard ? ['doors'] : [])], q);
      if (a.id !== undefined && (typeof a.id !== 'string' || a.id === '')) err(`${q}.id`, 'must be a non-empty string');
      else {
        const name = (a.id as string | undefined) ?? `${String(n.id)}/${j + 1}`;
        if (names.has(name)) err(`${q}.id`, `"${name}" is already the truck at appointments[${names.get(name)}]`);
        else names.set(name, j);
      }
      if (a.at === undefined) err(`${q}.at`, 'is required (the booked time in seconds)');
      positive(a, 'at', q, { min: 0 });
      positive(a, 'leaveBy', q, { min: 0 });
      if (isNum(a.at) && isNum(a.leaveBy) && a.leaveBy <= a.at) err(`${q}.leaveBy`, 'must be after at');
      if (a.late !== undefined) {
        const m = checkDist(a.late);
        if (m) err(`${q}.late`, m);
      }
      if (a.noShow !== undefined && !(isNum(a.noShow) && a.noShow >= 0 && a.noShow <= 1)) err(`${q}.noShow`, 'must be a number from 0 to 1');
      positive(a, 'loads', q, { int: true, min: 1 });
      load(a.load, `${q}.load`);
      positive(a, 'takes', q, { int: true, min: 1 });
      let able = doors;
      if (a.direction !== undefined && a.direction !== 'inbound' && a.direction !== 'outbound' && a.direction !== 'both') return err(`${q}.direction`, 'must be "inbound", "outbound" or "both"');
      if (a.takes !== undefined && a.direction !== undefined && a.direction !== 'both') return err(`${q}.takes`, 'is for a truck that is unloaded and then loaded (direction "both")');
      const job = a.direction ?? (a.takes !== undefined ? 'both' : undefined);
      if (yard) {
        if (a.doors !== undefined) {
          if (!Array.isArray(a.doors) || !a.doors.length) return err(`${q}.doors`, 'must be a non-empty list of dock ids');
          const mine = Array.isArray(n.doors) ? n.doors : [];
          a.doors.forEach((d, k) => mine.includes(d) || err(`${q}.doors[${k}]`, `"${String(d)}" is not one of the yard's doors`));
          able = able.filter((d) => (a.doors as unknown[]).includes(d.id));
        }
        if (job === undefined && new Set(able.map((d) => d.mode)).size > 1) return err(`${q}.direction`, 'is required ("inbound", "outbound" or "both"), as the truck could go to doors of different kinds');
      }
      if (job !== undefined && able.length) {
        able = able.filter((d) => d.mode === job || d.mode === 'both');
        if (!able.length) return err(`${q}.${a.direction === undefined ? 'takes' : 'direction'}`, yard ? `none of its doors is "${String(job)}" or "both"` : `doesn't suit a dock whose mode is ${JSON.stringify(n.mode)}`);
      }
      if (!able.length) return;
      const most = Math.max(...able.map(room));
      if (isNum(a.loads) && a.loads > most) err(`${q}.loads`, `must be at most the ${yard ? "largest door's" : "dock's"} capacity, ${most}`);
      if (isNum(a.takes) && a.takes > most) err(`${q}.takes`, `must be at most the ${yard ? "largest door's" : "dock's"} capacity, ${most}`);
      if ((job ?? able[0]!.mode) === 'outbound' && a.load !== undefined) err(`${q}.load`, 'is for inbound docks');
    });
  };

  const checkPolicy = (v: unknown, kind: PolicyKind, path: string) => {
    if (v === undefined) return;
    const name = typeof v === 'string' ? v : isObj(v) && typeof v.name === 'string' ? v.name : null;
    if (name === null) return err(path, 'must be a policy name, or { name, params? }');
    if (isObj(v)) {
      for (const k of Object.keys(v)) if (k !== 'name' && k !== 'params') err(`${path}.${k}`, 'unknown field (expected name, params)');
      if (v.params !== undefined && !isObj(v.params)) err(`${path}.params`, 'must be an object');
    }
    const known = policyNames(kind).map((x) => x.name);
    if (!hasPolicy(name)) err(path, `unknown policy "${name}"${suggest(name, known)}`);
    else if (!known.includes(name)) err(path, `"${name}" is not a ${kind} policy`);
    else if (!isObj(v) || v.params === undefined || isObj(v.params)) {
      // Build it once, so wrong parameters (a weight too few, a network of the wrong shape) show here.
      try {
        makePolicy(kind, v as string | { name: string; params?: Record<string, unknown> });
      } catch (e) {
        err(isObj(v) ? `${path}.params` : path, e instanceof Error ? e.message : String(e));
      }
    }
  };
  const POLICY_KIND: Record<string, PolicyKind> = { fleet: 'fleet', crew: 'crew', aisle: 'storage', sorter: 'sorter' };

  s.nodes.forEach((n, i) => {
    const p = `nodes[${i}]`;
    if (!isObj(n)) return;
    const pk = POLICY_KIND[String(n.type)];
    if (pk) checkPolicy(n.policy, pk, `${p}.policy`);
    switch (n.type) {
      case 'track': {
        unknownKeys(n, 'track', p);
        pathSpec(n.path, `${p}.path`);
        positive(n, 'speed', p);
        positive(n, 'spacing', p, { min: 0, max: L.maxSpacing });
        if (n.curveSpacing !== undefined && typeof n.curveSpacing !== 'boolean') err(`${p}.curveSpacing`, 'must be true or false');
        positive(n, 'width', p);
        if (n.policy !== undefined && n.policy !== 'wait' && n.policy !== 'recirculate') err(`${p}.policy`, 'must be "wait" or "recirculate"');
        if (n.style !== undefined && n.style !== 'roller' && n.style !== 'belt') err(`${p}.style`, 'must be "roller" or "belt"');
        if (n.supports !== undefined && !['legs', 'hangers', 'none'].includes(n.supports as string)) err(`${p}.supports`, 'must be "legs", "hangers" or "none"');
        if (n.mergePolicy !== undefined && !['first-come', 'alternate', 'priority'].includes(n.mergePolicy as string)) err(`${p}.mergePolicy`, 'must be "first-come", "alternate" or "priority"');
        positive(n, 'mergeWeight', p);
        if (n.mergePriority !== undefined && !isNum(n.mergePriority)) err(`${p}.mergePriority`, 'must be a number (higher goes first)');
        if (n.exits !== undefined) {
          if (!Array.isArray(n.exits)) err(`${p}.exits`, 'must be a list of node ids');
          else n.exits.forEach((e, j) => ref(e, `${p}.exits[${j}]`, flowTargets));
        }
        break;
      }
      case 'station':
        unknownKeys(n, 'station', p);
        placed(n, p);
        positive(n, 'capacity', p, cap);
        positive(n, 'slotPitch', p);
        positive(n, 'columns', p, { int: true, min: 1 });
        if (isNum(n.slotPitch)) long(n.slotPitch * Math.ceil((isNum(n.capacity) ? n.capacity : 1) / (isNum(n.columns) ? n.columns : 1)), `${p}.slotPitch`);
        if (n.crewPriority !== undefined && !isNum(n.crewPriority)) err(`${p}.crewPriority`, 'must be a number (higher first)');
        if (n.processTime === undefined) err(`${p}.processTime`, 'is required (seconds per load)');
        else dist(n.processTime, `${p}.processTime`);
        if (n.output !== undefined) ref(n.output, `${p}.output`, flowTargets);
        if (n.crew !== undefined) ref(n.crew, `${p}.crew`, ['crew']);
        if (n.crewSkill !== undefined) {
          if (typeof n.crewSkill !== 'string') err(`${p}.crewSkill`, 'must be a skill name');
          else if (n.crew !== undefined) {
            // The build refuses a skill nobody in the crew has: person i gets skills[i % skills.length].
            const c = (s.nodes as unknown[]).find((m): m is Obj => isObj(m) && m.type === 'crew' && m.id === n.crew) as Obj | undefined;
            if (c && Array.isArray(c.skills) && c.skills.every((l) => Array.isArray(l))) {
              const size = Number.isInteger(c.size) ? (c.size as number) : 1;
              const sk = c.skills as unknown[][];
              let has = false;
              for (let i = 0; i < Math.min(size, sk.length); i++) if (sk[i]!.includes(n.crewSkill)) has = true;
              if (!has) err(`${p}.crewSkill`, `"${n.crewSkill}" is a skill nobody in crew "${n.crew}" has (see its skills)`);
            } else if (c && c.skills === undefined) err(`${p}.crewSkill`, `crew "${n.crew}" lists no skills, so nobody has "${n.crewSkill}"`);
          }
        }
        if (n.operator !== undefined && n.operator !== 'human' && n.operator !== 'none') err(`${p}.operator`, 'must be "human" or "none"');
        if (n.operatorAt !== undefined && !isXZ(n.operatorAt)) err(`${p}.operatorAt`, 'must be [x, z] in the station frame');
        break;
      case 'crew':
        unknownKeys(n, 'crew', p);
        if (!isPoint(n.home)) err(`${p}.home`, pointMsg(n.home));
        positive(n, 'size', p, { int: true, min: 1, max: L.maxCrew });
        positive(n, 'speed', p);
        if (n.route !== undefined && n.route !== 'manhattan' && n.route !== 'straight') err(`${p}.route`, 'must be "manhattan" or "straight"');
        if (n.returnHome !== undefined && typeof n.returnHome !== 'boolean') err(`${p}.returnHome`, 'must be true or false');
        if (n.shifts !== undefined && !(Array.isArray(n.shifts) && n.shifts.every((x) => Array.isArray(x) && x.length === 2 && x.every((v) => isNum(v) && v >= 0 && v <= 86400))))
          err(`${p}.shifts`, 'must be a list of [start, end] seconds of the day (0–86400)');
        else if (Array.isArray(n.shifts)) {
          if (!n.shifts.length) err(`${p}.shifts`, 'is an empty list; leave out shifts for round-the-clock work, or list at least one [start, end]');
          let ok = true;
          n.shifts.forEach((x, j) => {
            const [a, b] = x as [number, number];
            if (a === b) {
              ok = false;
              err(`${p}.shifts[${j}]`, `start and end are the same time of day (${a} s), so the shift has no length; for round-the-clock work leave out shifts or use [0, 86400]`);
            }
          });
          const ov = ok ? overlappingShifts(n.shifts as [number, number][]) : null;
          if (ov) err(`${p}.shifts[${ov[1]}]`, `overlaps shifts[${ov[0]}] (${JSON.stringify(n.shifts[ov[0]])} and ${JSON.stringify(n.shifts[ov[1]])}); shifts must not cover the same time of day (one may end as the next starts)`);
        }
        // A misspelt key ("afer") is named, not hidden behind the generic shape message.
        if (isObj(n.breaks)) for (const k of Object.keys(n.breaks)) if (k !== 'after' && k !== 'length') err(`${p}.breaks.${k}`, `unknown key${suggest(k, ['after', 'length'])}; breaks is { after, length }`);
        if (isObj(n.learning)) for (const k of Object.keys(n.learning)) if (k !== 'first' && k !== 'halfLife') err(`${p}.learning.${k}`, `unknown key${suggest(k, ['first', 'halfLife'])}; learning is { first, halfLife }`);
        if (n.breaks !== undefined && !(isObj(n.breaks) && isNum(n.breaks.after) && n.breaks.after > 0 && isNum(n.breaks.length) && n.breaks.length >= 0)) err(`${p}.breaks`, 'must be { after > 0, length ≥ 0 } in seconds');
        if (n.fatigue !== undefined && !(isNum(n.fatigue) && n.fatigue >= 0 && n.fatigue <= 1)) err(`${p}.fatigue`, 'must be 0 to 1 (the share work slows per hour; 0.05 is 5%)');
        if (n.learning !== undefined && !(isObj(n.learning) && isNum(n.learning.first) && n.learning.first >= 1 && n.learning.first <= 10 && isNum(n.learning.halfLife) && n.learning.halfLife > 0)) err(`${p}.learning`, 'must be { first 1–10 (how many times slower at first), halfLife > 0 }');
        if (n.skills !== undefined && !(Array.isArray(n.skills) && n.skills.every((x) => Array.isArray(x) && x.every((v) => typeof v === 'string')))) err(`${p}.skills`, 'must be a list of skill lists, one per person');
        if (n.walkGraph !== undefined) {
          const g = n.walkGraph;
          if (!isObj(g) || !isObj(g.waypoints) || !Array.isArray(g.lanes)) err(`${p}.walkGraph`, 'must be { waypoints: { id: [x, y, z] }, lanes: [[id, id]] }');
          else {
            closed(g, ['waypoints', 'lanes'], `${p}.walkGraph`);
            if (!Object.keys(g.waypoints).length) err(`${p}.walkGraph.waypoints`, 'needs at least one waypoint');
            for (const [k, v] of Object.entries(g.waypoints)) if (!isPoint(v)) err(`${p}.walkGraph.waypoints.${k}`, pointMsg(v));
            g.lanes.forEach((l, j) => {
              if (!Array.isArray(l) || l.length !== 2 || !l.every((x) => typeof x === 'string' && Object.hasOwn(g.waypoints as Obj, x))) err(`${p}.walkGraph.lanes[${j}]`, 'must be two waypoint ids');
            });
          }
        }
        break;
      case 'aisle': {
        unknownKeys(n, 'aisle', p);
        placed(n, p);
        positive(n, 'levels', p, { int: true, min: 1, max: L.maxLevels });
        positive(n, 'bays', p, { int: true, min: 1, max: L.maxBays });
        if (n.depth !== undefined && n.depth !== 1 && n.depth !== 2) err(`${p}.depth`, 'must be 1 or 2');
        if (n.lifts !== undefined && n.lifts !== 1 && n.lifts !== 2) err(`${p}.lifts`, 'must be 1 or 2');
        positive(n, 'liftLoads', p, cap);
        for (const k of ['bayPitch', 'levelHeight', 'firstLevel', 'transferHeight', 'slotDepth']) positive(n, k, p);
        positive(n, 'frontLength', p, { min: 0 });
        const num = (k: string, d: number) => (isNum(n[k]) ? (n[k] as number) : d);
        long(num('bays', 20) * num('bayPitch', 0.75), `${p}.bayPitch`);
        long(num('firstLevel', 0.6) + num('levels', 8) * num('levelHeight', 0.5), `${p}.levelHeight`);
        for (const k of ['slotDepth', 'transferHeight', 'frontLength']) long(num(k, 0), `${p}.${k}`);
        positive(n, 'bufferCapacity', p, cap);
        positive(n, 'queueCapacity', p, cap);
        for (const h of ['shuttle', 'lift']) {
          const v = n[h];
          if (v === undefined) continue;
          if (!isObj(v)) err(`${p}.${h}`, 'must be { speed?, accel?, handlingTime? }');
          else {
            closed(v, ['speed', 'accel', 'handlingTime'], `${p}.${h}`);
            for (const k of ['speed', 'accel', 'handlingTime']) positive(v, k, `${p}.${h}`);
          }
        }
        if (n.output !== undefined) ref(n.output, `${p}.output`, flowTargets);
        if (n.fill !== undefined) {
          if (!isObj(n.fill)) err(`${p}.fill`, 'must be { count | share, skus?, load? }');
          else {
            closed(n.fill, ['count', 'share', 'skus', 'load'], `${p}.fill`);
            positive(n.fill, 'count', `${p}.fill`, { int: true, min: 0 });
            if (n.fill.share !== undefined && !(isNum(n.fill.share) && n.fill.share >= 0 && n.fill.share <= 1)) err(`${p}.fill.share`, 'must be between 0 and 1');
            positive(n.fill, 'skus', `${p}.fill`, { int: true, min: 1 });
            load(n.fill.load, `${p}.fill.load`);
          }
        }
        break;
      }
      case 'source':
        unknownKeys(n, 'source', p);
        ref(n.output, `${p}.output`, flowTargets);
        if ((n.interval === undefined) === (n.rate === undefined)) err(p, 'give exactly one of interval or rate');
        if (n.interval !== undefined) gap(n.interval, `${p}.interval`);
        if (n.rate !== undefined) rate(n.rate, `${p}.rate`, 'loads');
        positive(n, 'limit', p, { int: true, min: 1 });
        load(n.load, `${p}.load`);
        break;
      case 'sink':
        unknownKeys(n, 'sink', p);
        if (n.position !== undefined && !isPoint(n.position)) err(`${p}.position`, pointMsg(n.position));
        break;
      case 'sorter': {
        unknownKeys(n, 'sorter', p);
        const before = issues.length;
        pathSpec(n.path, `${p}.path`);
        positive(n, 'carriers', p, { int: true, min: 1, max: L.maxCarriers });
        for (const k of ['pitch', 'speed']) positive(n, k, p);
        positive(n, 'maxLaps', p, { int: true, min: 1 });
        if (n.style !== undefined && n.style !== 'tilt-tray' && n.style !== 'cross-belt') err(`${p}.style`, 'must be "tilt-tray" or "cross-belt"');
        // Positions along the loop must be on it (the build refuses one beyond its length).
        let loop = Infinity;
        if (isObj(n.path) && issues.length === before) {
          try {
            const path = buildPath(n.path as unknown as PathSpec);
            loop = path.length;
            const open = openLoop(path);
            if (open) err(`${p}.path`, `must be a closed loop, but it ${open}`);
          } catch {
            loop = Infinity;
          }
        }
        const onLoop = (x: Obj, at: string) => {
          if (isNum(x.at) && !(x.at < loop)) err(`${at}.at`, `must be on the loop: at least 0 and less than its length, ${+loop.toFixed(3)} m (got ${x.at})`);
        };
        list(n.inducts, `${p}.inducts`, 'inducts { id, at, capacity?, place? }').forEach((x, j) => {
          const at = `${p}.inducts[${j}]`;
          closed(x, ['id', 'at', 'capacity', 'place'], at);
          positive(x, 'at', at, { min: 0 });
          if (x.at === undefined) err(`${at}.at`, 'is required (metres along the loop)');
          onLoop(x, at);
          positive(x, 'capacity', at, cap);
          xz(x, 'place', at);
        });
        list(n.chutes, `${p}.chutes`, 'chutes { at, to, reject? }').forEach((x, j) => {
          const at = `${p}.chutes[${j}]`;
          closed(x, ['at', 'to', 'reject'], at);
          positive(x, 'at', at, { min: 0 });
          if (x.at === undefined) err(`${at}.at`, 'is required (metres along the loop)');
          onLoop(x, at);
          ref(x.to, `${at}.to`, flowTargets);
          if (x.reject !== undefined && typeof x.reject !== 'boolean') err(`${at}.reject`, 'must be true or false');
        });
        break;
      }
      case 'workstation':
        unknownKeys(n, 'workstation', p);
        placed(n, p);
        positive(n, 'orderPorts', p, { int: true, min: 1, max: 1000 });
        positive(n, 'sourcePorts', p, { int: true, min: 1, max: 1000 });
        positive(n, 'maxHold', p);
        if (n.holdSource !== undefined && typeof n.holdSource !== 'boolean') err(`${p}.holdSource`, 'must be true or false');
        if (n.pickTime !== undefined) dist(n.pickTime, `${p}.pickTime`);
        out(n, 'sourceOutput', p);
        out(n, 'orderOutput', p);
        if (n.operator !== undefined && n.operator !== 'human' && n.operator !== 'robot') err(`${p}.operator`, 'must be "human" or "robot"');
        if (n.operatorAt !== undefined && !isXZ(n.operatorAt)) err(`${p}.operatorAt`, 'must be [x, z] in the workstation frame');
        break;
      case 'fleet': {
        unknownKeys(n, 'fleet', p);
        if (n.kind !== undefined && !['amr', 'agv', 'forklift'].includes(String(n.kind))) err(`${p}.kind`, 'must be "amr", "agv" or "forklift"');
        if (n.vehicles === undefined) err(`${p}.vehicles`, 'is required');
        positive(n, 'vehicles', p, { int: true, min: 1, max: L.maxVehicles });
        for (const k of ['speed', 'handlingTime', 'patience']) positive(n, k, p, k === 'speed' ? {} : { min: 0 });
        if (n.carry !== undefined) {
          if (!isObj(n.carry)) err(`${p}.carry`, 'must be { ahead?, height? } in metres');
          else
            for (const k of Object.keys(n.carry)) {
              if (k !== 'ahead' && k !== 'height') err(`${p}.carry.${k}`, 'unknown field (expected ahead, height)');
              else if (!isNum(n.carry[k])) err(`${p}.carry.${k}`, 'must be a number of metres');
            }
        }
        if (n.traffic !== undefined && n.traffic !== 'reserve' && n.traffic !== 'pibt') err(`${p}.traffic`, `traffic must be "reserve" or "pibt", not ${JSON.stringify(n.traffic)}`);
        const wp = isObj(n.waypoints) ? n.waypoints : null;
        if (!wp || !Object.keys(wp).length) err(`${p}.waypoints`, 'must map waypoint names to [x, y, z]');
        else for (const [k, v] of Object.entries(wp)) if (!isPoint(v)) err(`${p}.waypoints.${k}`, pointMsg(v));
        const names = wp ? Object.keys(wp) : [];
        const way = (v: unknown, path: string) => {
          if (typeof v !== 'string' || !names.includes(v)) err(path, `must be a waypoint name${typeof v === 'string' ? suggest(v, names) : ''}`);
        };
        if (!Array.isArray(n.lanes) || !n.lanes.length) err(`${p}.lanes`, 'must be a non-empty list of [from, to] or [from, to, "one-way"]');
        else
          n.lanes.forEach((l, j) => {
            if (!Array.isArray(l) || l.length < 2 || l.length > 3 || (l.length === 3 && l[2] !== 'one-way')) return err(`${p}.lanes[${j}]`, 'must be [from, to] or [from, to, "one-way"]');
            way(l[0], `${p}.lanes[${j}][0]`);
            way(l[1], `${p}.lanes[${j}][1]`);
            if (typeof l[0] === 'string' && l[0] === l[1]) err(`${p}.lanes[${j}]`, `goes from waypoint "${l[0]}" to itself`);
          });
        const twin = wp && samePlace(Object.entries(wp).flatMap(([k, v]) => (isPoint(v) ? [[k, { x: (v as number[])[0]!, y: (v as number[])[1]!, z: (v as number[])[2]! }] as [string, { x: number; y: number; z: number }]] : [])));
        if (twin) err(`${p}.waypoints.${twin[1]}`, `is in the same place as waypoint "${twin[0]}"; merge them or move one`);
        if (isNum(n.vehicles) && n.vehicles > names.length) err(`${p}.vehicles`, `${n.vehicles} vehicles need at least as many waypoints (there are ${names.length})`);
        if (n.homes !== undefined) {
          if (!Array.isArray(n.homes)) err(`${p}.homes`, 'must be a list of waypoint names');
          else n.homes.forEach((h, j) => way(h, `${p}.homes[${j}]`));
        }
        list(n.pickups, `${p}.pickups`, 'pickups { id, at, capacity?, place?, queueHeading? }').forEach((x, j) => {
          const at = `${p}.pickups[${j}]`;
          closed(x, ['id', 'at', 'capacity', 'place', 'queueHeading'], at);
          way(x.at, `${at}.at`);
          positive(x, 'capacity', at, cap);
          xz(x, 'place', at);
          if (x.queueHeading !== undefined && !isNum(x.queueHeading)) err(`${at}.queueHeading`, 'must be degrees');
        });
        list(n.dropoffs, `${p}.dropoffs`, 'drop-offs { id, at, output, place? }').forEach((x, j) => {
          const at = `${p}.dropoffs[${j}]`;
          closed(x, ['id', 'at', 'output', 'place'], at);
          way(x.at, `${at}.at`);
          ref(x.output, `${at}.output`, flowTargets);
          xz(x, 'place', at);
        });
        break;
      }
      case 'palletizer':
        unknownKeys(n, 'palletizer', p);
        placed(n, p);
        positive(n, 'perLayer', p, { int: true, min: 1 });
        positive(n, 'layers', p, { int: true, min: 1 });
        positive(n, 'cycleTime', p, { min: 0 });
        out(n, 'output', p);
        load(n.pallet, `${p}.pallet`);
        if (n.overhang !== undefined && n.overhang !== 'warn' && n.overhang !== 'refuse') err(`${p}.overhang`, 'must be "warn" or "refuse"');
        break;
      case 'depalletizer':
        unknownKeys(n, 'depalletizer', p);
        placed(n, p);
        positive(n, 'cycleTime', p, { min: 0 });
        positive(n, 'cases', p, { int: true, min: 1 });
        load(n.case, `${p}.case`);
        out(n, 'output', p);
        out(n, 'palletOutput', p);
        break;
      case 'dock':
        unknownKeys(n, 'dock', p);
        placed(n, p);
        if (n.mode !== 'inbound' && n.mode !== 'outbound' && n.mode !== 'both') err(`${p}.mode`, 'must be "inbound", "outbound" or "both"');
        if (n.interval !== undefined) gap(n.interval, `${p}.interval`);
        else if (n.appointments === undefined) err(`${p}.interval`, 'is required (seconds between trucks), or appointments');
        appointments(n, p, [n]);
        if (n.closures !== undefined) {
          if (!Array.isArray(n.closures)) err(`${p}.closures`, 'must be a list of { from, to, reason? }');
          else
            n.closures.forEach((c: unknown, j: number) => {
              const q = `${p}.closures[${j}]`;
              if (!isObj(c)) return err(q, 'must be { from, to, reason? }');
              closed(c, ['from', 'to', 'reason'], q);
              for (const k of ['from', 'to']) {
                if (c[k] === undefined) err(`${q}.${k}`, 'is required (seconds)');
                positive(c, k, q, { min: 0 });
              }
              if (isNum(c.from) && isNum(c.to) && c.to <= c.from) err(`${q}.to`, 'must be after from');
              if (c.reason !== undefined && typeof c.reason !== 'string') err(`${q}.reason`, 'must be a string');
            });
        }
        positive(n, 'firstAt', p, { min: 0 });
        positive(n, 'capacity', p, cap);
        for (const k of ['handlingTime', 'maxDwell', 'maneuverTime']) positive(n, k, p, { min: 0 });
        load(n.load, `${p}.load`);
        out(n, 'output', p);
        if (n.unloadTo !== undefined && !isXZ(n.unloadTo)) err(`${p}.unloadTo`, 'must be [x, z] in the dock frame');
        if (n.trailer !== undefined) {
          if (!isObj(n.trailer)) err(`${p}.trailer`, 'must be { length?, width?, height? } in metres');
          else {
            for (const k of Object.keys(n.trailer)) if (!['length', 'width', 'height'].includes(k)) err(`${p}.trailer.${k}`, 'unknown field (expected length, width, height)');
            for (const k of ['length', 'width', 'height']) positive(n.trailer, k, `${p}.trailer`);
          }
        }
        if (n.mode === 'outbound' && (n.output !== undefined || n.load !== undefined)) err(p, 'an outbound dock takes loads; output and load are for inbound docks');
        break;
      case 'yard': {
        unknownKeys(n, 'yard', p);
        const doors: Obj[] = [];
        if (!Array.isArray(n.doors) || !n.doors.length) err(`${p}.doors`, 'must be a non-empty list of dock ids');
        else
          n.doors.forEach((d: unknown, j: number) => {
            const q = `${p}.doors[${j}]`;
            ref(d, q, ['dock']);
            if ((n.doors as unknown[]).indexOf(d) !== j) err(q, `"${String(d)}" is listed twice`);
            else if (typeof d === 'string') {
              const other = yardOf.get(d);
              if (other !== undefined) err(q, `"${d}" already belongs to the yard "${other}"`);
              else yardOf.set(d, String(n.id));
              const door = nodes.find((x) => isObj(x) && x.id === d && x.type === 'dock');
              if (door) doors.push(door as Obj);
            }
          });
        if (n.interval !== undefined) {
          gap(n.interval, `${p}.interval`);
          if (new Set(doors.map((d) => d.mode)).size > 1) err(`${p}.interval`, 'needs doors of one kind (mode); use appointments with a direction, or a yard for each');
        } else if (n.appointments === undefined) err(`${p}.appointments`, 'is required (trucks booked to come), or interval');
        positive(n, 'firstAt', p, { min: 0 });
        if (n.serve !== undefined && n.serve !== 'arrival' && n.serve !== 'leaveBy') err(`${p}.serve`, 'must be "arrival" or "leaveBy"');
        if (n.doorChoice !== undefined && n.doorChoice !== 'listed' && n.doorChoice !== 'idle') err(`${p}.doorChoice`, 'must be "listed" or "idle"');
        appointments(n, p, doors);
        break;
      }
      default:
        err(`${p}.type`, `must be one of ${NODE_TYPES.join(', ')}${typeof n.type === 'string' ? suggest(n.type, NODE_TYPES) : ''}`);
    }
  });

  if (s.demand !== undefined) {
    if (!Array.isArray(s.demand)) err('$.demand', 'must be a list');
    else
      s.demand.forEach((d, i) => {
        const p = `demand[${i}]`;
        if (!isObj(d)) return err(p, 'must be an object');
        if (d.type !== 'orders') return err(`${p}.type`, 'must be "orders"');
        unknownKeys(d, 'orders', p);
        rate(d.rate, `${p}.rate`, 'orders');
        if (d.lines !== undefined) {
          const before = issues.length;
          dist(d.lines, `${p}.lines`);
          // One object is made per line: no number in `lines` (a choice's weights aside) may be above the limit.
          const v = d.lines as Obj;
          const nums = isObj(v) ? ('choice' in v ? (v.choice as number[][]).map((c) => c[0]) : [Object.values(v)[0]].flat()) : [v];
          if (issues.length === before && nums.some((x) => (x as number) > L.maxOrderLines)) err(`${p}.lines`, `must be at most ${L.maxOrderLines} lines an order (SCENARIO_LIMITS.maxOrderLines)`);
        }
        if (!isObj(d.skus) || !isNum(d.skus.count) || d.skus.count < 1) err(`${p}.skus`, 'must be { count ≥ 1, zipf? }');
        else if (!Number.isInteger(d.skus.count)) err(`${p}.skus.count`, 'must be a whole number, 1 or more');
        else if (d.skus.count > L.maxSkus) positive(d.skus, 'count', `${p}.skus`, { max: L.maxSkus });
        else if (d.skus.zipf !== undefined && !(isNum(d.skus.zipf) && d.skus.zipf >= 0)) err(`${p}.skus.zipf`, 'must be ≥ 0');
        if (isObj(d.skus)) closed(d.skus, ['count', 'zipf'], `${p}.skus`);
        const r = d.release;
        if (!isObj(r)) err(`${p}.release`, 'must be { from: [aisle ids], to: [station ids], wip?, returnTo?, aisleChoice? }');
        else {
          closed(r, ['from', 'to', 'wip', 'returnTo', 'aisleChoice', 'policy'], `${p}.release`);
          if (!Array.isArray(r.from) || !r.from.length) err(`${p}.release.from`, 'must list at least one aisle');
          else r.from.forEach((a, j) => ref(a, `${p}.release.from[${j}]`, ['aisle']));
          if (!Array.isArray(r.to) || !r.to.length) err(`${p}.release.to`, 'must list at least one station');
          else r.to.forEach((a, j) => ref(a, `${p}.release.to[${j}]`, ['station']));
          positive(r, 'wip', `${p}.release`, { int: true, min: 1 });
          if (r.returnTo !== undefined && r.returnTo !== 'any' && r.returnTo !== 'origin') err(`${p}.release.returnTo`, 'must be "any" or "origin"');
          if (r.aisleChoice !== undefined && r.aisleChoice !== 'first' && r.aisleChoice !== 'rotate') err(`${p}.release.aisleChoice`, 'must be "first" (aisles in "from" order) or "rotate" (spread over every aisle)');
          checkPolicy(r.policy, 'release', `${p}.release.policy`);
        }
      });
  }

  if (s.failures !== undefined) {
    if (!Array.isArray(s.failures)) err('$.failures', 'must be a list');
    else
      s.failures.forEach((f, i) => {
        const p = `failures[${i}]`;
        if (!isObj(f)) return err(p, 'must be an object');
        unknownKeys(f, 'failure', p);
        if (typeof f.target !== 'string') err(`${p}.target`, 'must be a target string');
        else {
          const [id, part, idx] = f.target.split('/');
          ref(id, `${p}.target`);
          if (ids.get(id ?? '') === 'source') err(`${p}.target`, `"${id}" is a source, which can't fail; to stop arrivals for a while, fail the track it feeds`);
          const parts = partsOf.get(id ?? '');
          if (part !== undefined && (f.target.split('/').length > 3 || !/^(0|[1-9]\d*)$/.test(idx ?? '')))
            err(`${p}.target`, 'expected "<id>" or "<id>/<part>/<index>", the index a whole number written plainly (0, 1, 2…)');
          else if (part !== undefined && parts) {
            const n = Number(idx);
            if (part !== parts[0]) err(`${p}.target`, `expected "${id}/${parts[0]}/<index>"`);
            else if (!Number.isInteger(n) || n < 0 || n >= parts[1]) err(`${p}.target`, `"${id}" has ${parts[0]}s 0–${parts[1] - 1}`);
          } else if (part !== undefined) {
            const n = Number(idx);
            if (ids.get(id ?? '') !== 'aisle') err(`${p}.target`, `"${id}" has no part "${part}" that can fail`);
            else if (part === 'shuttle') {
              if (!Number.isInteger(n) || n < 0 || n >= (levelsOf.get(id!) ?? 0)) err(`${p}.target`, `"${id}" has levels 0–${(levelsOf.get(id!) ?? 1) - 1}`);
            } else if (part === 'lift') {
              if (!Number.isInteger(n) || n < 0 || n >= (liftsOf.get(id!) ?? 0)) err(`${p}.target`, `"${id}" has lifts 0–${(liftsOf.get(id!) ?? 1) - 1}`);
            } else err(`${p}.target`, 'expected "<aisle>/shuttle/<level>" or "<aisle>/lift/<i>"');
          }
        }
        const planned = f.at !== undefined;
        const random = f.mtbf !== undefined || f.mttr !== undefined;
        if (planned === random) err(p, 'give either at (+ duration) for a planned failure, or mtbf and mttr for random failures');
        if (planned) {
          positive(f, 'at', p, { min: 0 });
          positive(f, 'duration', p);
        }
        if (random) {
          if (f.mtbf === undefined) err(`${p}.mtbf`, 'is required with mttr');
          else gap(f.mtbf, `${p}.mtbf`);
          if (f.mttr === undefined) err(`${p}.mttr`, 'is required with mtbf');
          else dist(f.mttr, `${p}.mttr`);
        }
      });
  }

  // Equipment records the node values were taken from (see applyEquipment): a note the build does not read.
  if (s.equipment !== undefined) {
    if (!Array.isArray(s.equipment)) err('$.equipment', 'must be a list of { node, id, version, digest }');
    else
      s.equipment.forEach((u, i) => {
        const p = `equipment[${i}]`;
        if (!isObj(u)) return err(p, 'must be an object { node, id, version, digest }');
        for (const k of Object.keys(u)) if (!['node', 'id', 'version', 'digest'].includes(k)) err(`${p}.${k}`, 'unknown field (expected node, id, version, digest)');
        for (const k of ['node', 'id', 'version', 'digest']) if (typeof u[k] !== 'string' || !u[k]) err(`${p}.${k}`, 'must be a non-empty string');
        if (typeof u.node === 'string' && u.node && !ids.has(u.node)) err(`${p}.node`, `unknown node "${u.node}"${suggest(u.node, [...ids.keys()])}`);
      });
  }

  if (s.kpis !== undefined) {
    const kpiNames = new Map<string, number>();
    if (!Array.isArray(s.kpis)) err('$.kpis', 'must be a list');
    else
      s.kpis.forEach((k, i) => {
        const p = `kpis[${i}]`;
        if (!isObj(k)) return err(p, 'must be an object');
        unknownKeys(k, 'kpi', p);
        if (typeof k.name !== 'string' || !k.name) err(`${p}.name`, 'must be a non-empty string');
        else if (kpiNames.has(k.name)) err(`${p}.name`, `duplicate KPI name "${k.name}" (also kpis[${kpiNames.get(k.name)}])`);
        else kpiNames.set(k.name, i);
        const kinds = ['count', 'rate', 'mean', 'utilisation'].filter((x) => k[x] !== undefined);
        if (kinds.length !== 1) err(p, 'give exactly one of count, rate, mean, utilisation');
        else if (typeof k[kinds[0]!] !== 'string') err(`${p}.${kinds[0]}`, 'must be a string');
        else if (kinds[0] === 'utilisation') {
          const at = `${p}.utilisation`;
          const [id = '', part, idx, ...rest] = String(k.utilisation).split('/');
          const before = issues.length;
          ref(id, at, ['station', 'aisle', 'workstation', 'sorter', 'fleet', 'palletizer', 'depalletizer', 'dock', 'crew']);
          if (part !== undefined && issues.length === before) {
            // Only aisles, fleets and crews have parts; one that doesn't exist would read 0.
            const t = ids.get(id);
            const n = t === 'aisle' ? (part === 'shuttle' ? levelsOf : part === 'lift' ? liftsOf : null)?.get(id) : `${t}/${part}` === 'fleet/vehicle' ? partsOf.get(id)![1] : `${t}/${part}` === 'crew/person' ? crewSize.get(id) : undefined;
            if (n === undefined || rest.length) err(at, `${t} "${id}" has no part "${String(k.utilisation).slice(id.length + 1)}"`);
            else if (!/^\d+$/.test(idx ?? '') || +idx! >= n) err(at, `"${id}" has ${part}s 0–${n - 1}`);
          }
        }
      });
  }
  return issues;
}

/**
 * About the mean of what `sample` draws: as `mean`, but a normal is clamped at
 * 0, so `{ normal: [0, 1] }` counts as about 0.4, not 0 (an over-estimate,
 * max(m, 0) + sd·φ(m/sd), which is enough to catch a normal that is all but always 0).
 */
function sampledMean(d: Dist): number {
  if (typeof d !== 'object' || !('normal' in d)) return distMean(d);
  const [m, sd] = d.normal;
  return Math.max(m, 0) + (sd > 0 ? (sd * Math.exp(-((m / sd) ** 2) / 2)) / 2.5066 : 0);
}

/** Validate and return the scenario, or throw a ScenarioError listing every problem. */
export function assertScenario(input: unknown): ScenarioSpec {
  const issues = validateScenario(input);
  if (issues.length) throw new ScenarioError(issues);
  return input as ScenarioSpec;
}

/** " (did you mean "x"?)" for a close match, else "". */
function suggest(word: string, options: string[]): string {
  let best = '';
  let bestD = Infinity;
  for (const o of options) {
    const d = editDistance(word.toLowerCase(), o.toLowerCase());
    if (d < bestD) {
      bestD = d;
      best = o;
    }
  }
  return best && bestD <= Math.max(1, Math.floor(word.length / 3)) ? ` (did you mean "${best}"?)` : '';
}
