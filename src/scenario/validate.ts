import { checkDist } from '../core/dist.js';
import type { ScenarioSpec } from './spec.js';

export interface ScenarioIssue {
  /** Where the problem is, like "nodes[3].exits[1]". */
  path: string;
  message: string;
}

export class ScenarioError extends Error {
  constructor(readonly issues: ScenarioIssue[]) {
    super(`Invalid scenario:\n${issues.map((i) => `  ${i.path}: ${i.message}`).join('\n')}`);
    this.name = 'ScenarioError';
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPoint = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every(isNum);

const KNOWN: Record<string, string[]> = {
  scenario: ['version', 'name', 'description', 'seed', 'dt', 'duration', 'nodes', 'demand', 'failures', 'kpis', '$schema'],
  track: ['type', 'id', 'path', 'speed', 'spacing', 'width', 'policy', 'exits'],
  station: ['type', 'id', 'position', 'yaw', 'capacity', 'processTime', 'output'],
  aisle: ['type', 'id', 'position', 'yaw', 'levels', 'bays', 'depth', 'lifts', 'bayPitch', 'levelHeight', 'firstLevel', 'transferHeight', 'shuttle', 'lift', 'output', 'fill'],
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
 */
export function validateScenario(input: unknown): ScenarioIssue[] {
  const issues: ScenarioIssue[] = [];
  const err = (path: string, message: string) => issues.push({ path, message });
  const unknownKeys = (o: Obj, kind: string, path: string) => {
    for (const k of Object.keys(o)) if (!KNOWN[kind]!.includes(k)) err(`${path}.${k}`, `unknown field for ${kind}${suggest(k, KNOWN[kind]!)}`);
  };
  const positive = (o: Obj, key: string, path: string, opts: { int?: boolean; min?: number } = {}) => {
    if (o[key] === undefined) return;
    const v = o[key];
    const min = opts.min ?? 0;
    if (!isNum(v) || v < min || (min === 0 && v === 0 && !('min' in opts)) || (opts.int && !Number.isInteger(v)))
      err(`${path}.${key}`, `must be ${opts.int ? 'a whole number' : 'a number'} ${'min' in opts ? `≥ ${min}` : '> 0'}`);
  };
  const dist = (v: unknown, path: string) => {
    const m = checkDist(v);
    if (m) err(path, m);
  };
  const rate = (v: unknown, path: string) => {
    if (isNum(v) && v >= 0) return;
    if (Array.isArray(v) && v.length && v.every((p) => Array.isArray(p) && p.length === 2 && isNum(p[0]) && isNum(p[1]) && p[0] >= 0 && p[0] < 24 && p[1] >= 0)) return;
    err(path, 'must be orders per hour, or a list of [hour 0–23.99, per hour]');
  };
  const load = (v: unknown, path: string) => {
    if (v === undefined) return;
    if (!isObj(v)) return err(path, 'must be an object');
    unknownKeys(v, 'load', path);
    for (const k of ['length', 'width', 'height']) positive(v, k, path);
    if (v.color !== undefined && !(isNum(v.color) || (typeof v.color === 'string' && /^#[0-9a-f]{6}$/i.test(v.color))))
      err(`${path}.color`, 'must be "#rrggbb" or a number');
  };

  if (!isObj(input)) {
    err('$', 'a scenario must be a JSON object');
    return issues;
  }
  const s = input;
  unknownKeys(s, 'scenario', '$');
  if (s.version !== 1) err('$.version', 'must be 1');
  if (s.seed !== undefined && !(isNum(s.seed) && Number.isInteger(s.seed))) err('$.seed', 'must be a whole number');
  positive(s, 'dt', '$');
  positive(s, 'duration', '$');
  if (!Array.isArray(s.nodes) || !s.nodes.length) {
    err('$.nodes', 'must be a non-empty list of nodes');
    return issues;
  }

  // Ids first, so references can be checked in any order.
  const ids = new Map<string, string>(); // id -> type
  const levelsOf = new Map<string, number>();
  const liftsOf = new Map<string, number>();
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
  });
  const ref = (v: unknown, path: string, types?: string[]) => {
    if (typeof v !== 'string') return err(path, 'must be a node id');
    const t = ids.get(v);
    if (!t) return err(path, `unknown node "${v}"${suggest(v, [...ids.keys()])}`);
    if (types && !types.includes(t)) err(path, `"${v}" is a ${t}; expected ${types.join(' or ')}`);
  };
  const flowTargets = ['track', 'station', 'aisle', 'sink'];

  s.nodes.forEach((n, i) => {
    const p = `nodes[${i}]`;
    if (!isObj(n)) return;
    switch (n.type) {
      case 'track': {
        unknownKeys(n, 'track', p);
        const path = n.path;
        if (!isObj(path)) err(`${p}.path`, 'must be { start, heading?, segments }');
        else {
          if (!isPoint(path.start)) err(`${p}.path.start`, 'must be [x, y, z]');
          if (path.heading !== undefined && !isNum(path.heading)) err(`${p}.path.heading`, 'must be degrees');
          if (!Array.isArray(path.segments) || !path.segments.length) err(`${p}.path.segments`, 'must be a non-empty list');
          else
            path.segments.forEach((seg, j) => {
              const sp = `${p}.path.segments[${j}]`;
              if (!isObj(seg) || Object.keys(seg).length !== 1) return err(sp, 'must be one of { straight }, { arc: [r, deg] }, { climb: [len, rise] }, { to: [x, y, z] }');
              if ('straight' in seg) {
                if (!isNum(seg.straight) || seg.straight <= 0) err(`${sp}.straight`, 'must be a length > 0');
              } else if ('arc' in seg) {
                const a = seg.arc;
                if (!(Array.isArray(a) && a.length === 2 && isNum(a[0]) && a[0] > 0 && isNum(a[1]) && a[1] !== 0)) err(`${sp}.arc`, 'must be [radius > 0, degrees ≠ 0]');
              } else if ('climb' in seg) {
                const c = seg.climb;
                if (!(Array.isArray(c) && c.length === 2 && isNum(c[0]) && c[0] > 0 && isNum(c[1]))) err(`${sp}.climb`, 'must be [length > 0, rise]');
              } else if ('to' in seg) {
                if (!isPoint(seg.to)) err(`${sp}.to`, 'must be [x, y, z]');
              } else err(sp, `unknown segment "${Object.keys(seg)[0]}"`);
            });
        }
        positive(n, 'speed', p);
        positive(n, 'spacing', p, { min: 0 });
        positive(n, 'width', p);
        if (n.policy !== undefined && n.policy !== 'wait' && n.policy !== 'recirculate') err(`${p}.policy`, 'must be "wait" or "recirculate"');
        if (n.exits !== undefined) {
          if (!Array.isArray(n.exits)) err(`${p}.exits`, 'must be a list of node ids');
          else n.exits.forEach((e, j) => ref(e, `${p}.exits[${j}]`, flowTargets));
        }
        break;
      }
      case 'station':
        unknownKeys(n, 'station', p);
        if (!isPoint(n.position)) err(`${p}.position`, 'must be [x, y, z]');
        positive(n, 'capacity', p, { int: true, min: 1 });
        if (n.processTime === undefined) err(`${p}.processTime`, 'is required (seconds per load)');
        else dist(n.processTime, `${p}.processTime`);
        if (n.output !== undefined) ref(n.output, `${p}.output`, flowTargets);
        break;
      case 'aisle': {
        unknownKeys(n, 'aisle', p);
        if (!isPoint(n.position)) err(`${p}.position`, 'must be [x, y, z]');
        positive(n, 'levels', p, { int: true, min: 1 });
        positive(n, 'bays', p, { int: true, min: 1 });
        if (n.depth !== undefined && n.depth !== 1 && n.depth !== 2) err(`${p}.depth`, 'must be 1 or 2');
        if (n.lifts !== undefined && n.lifts !== 1 && n.lifts !== 2) err(`${p}.lifts`, 'must be 1 or 2');
        for (const k of ['bayPitch', 'levelHeight', 'firstLevel', 'transferHeight']) positive(n, k, p);
        for (const h of ['shuttle', 'lift']) {
          const v = n[h];
          if (v === undefined) continue;
          if (!isObj(v)) err(`${p}.${h}`, 'must be { speed?, accel?, handlingTime? }');
          else for (const k of ['speed', 'accel', 'handlingTime']) positive(v, k, `${p}.${h}`);
        }
        if (n.output !== undefined) ref(n.output, `${p}.output`, flowTargets);
        if (n.fill !== undefined) {
          if (!isObj(n.fill)) err(`${p}.fill`, 'must be { count | share, skus?, load? }');
          else {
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
        if (n.interval !== undefined) dist(n.interval, `${p}.interval`);
        if (n.rate !== undefined) rate(n.rate, `${p}.rate`);
        positive(n, 'limit', p, { int: true, min: 1 });
        load(n.load, `${p}.load`);
        break;
      case 'sink':
        unknownKeys(n, 'sink', p);
        if (n.position !== undefined && !isPoint(n.position)) err(`${p}.position`, 'must be [x, y, z]');
        break;
      default:
        err(`${p}.type`, `must be one of track, station, aisle, source, sink${typeof n.type === 'string' ? suggest(n.type, ['track', 'station', 'aisle', 'source', 'sink']) : ''}`);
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
        rate(d.rate, `${p}.rate`);
        if (d.lines !== undefined) dist(d.lines, `${p}.lines`);
        if (!isObj(d.skus) || !isNum(d.skus.count) || d.skus.count < 1) err(`${p}.skus`, 'must be { count ≥ 1, zipf? }');
        else if (d.skus.zipf !== undefined && !(isNum(d.skus.zipf) && d.skus.zipf >= 0)) err(`${p}.skus.zipf`, 'must be ≥ 0');
        const r = d.release;
        if (!isObj(r)) err(`${p}.release`, 'must be { from: [aisle ids], to: [station ids], wip? }');
        else {
          if (!Array.isArray(r.from) || !r.from.length) err(`${p}.release.from`, 'must list at least one aisle');
          else r.from.forEach((a, j) => ref(a, `${p}.release.from[${j}]`, ['aisle']));
          if (!Array.isArray(r.to) || !r.to.length) err(`${p}.release.to`, 'must list at least one station');
          else r.to.forEach((a, j) => ref(a, `${p}.release.to[${j}]`, ['station']));
          positive(r, 'wip', `${p}.release`, { int: true, min: 1 });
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
          if (part !== undefined) {
            const n = Number(idx);
            if (ids.get(id ?? '') !== 'aisle') err(`${p}.target`, `"${id}" is not an aisle, so it has no ${part}`);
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
          else dist(f.mtbf, `${p}.mtbf`);
          if (f.mttr === undefined) err(`${p}.mttr`, 'is required with mtbf');
          else dist(f.mttr, `${p}.mttr`);
        }
      });
  }

  if (s.kpis !== undefined) {
    if (!Array.isArray(s.kpis)) err('$.kpis', 'must be a list');
    else
      s.kpis.forEach((k, i) => {
        const p = `kpis[${i}]`;
        if (!isObj(k)) return err(p, 'must be an object');
        unknownKeys(k, 'kpi', p);
        if (typeof k.name !== 'string' || !k.name) err(`${p}.name`, 'must be a non-empty string');
        const kinds = ['count', 'rate', 'mean', 'utilisation'].filter((x) => k[x] !== undefined);
        if (kinds.length !== 1) err(p, 'give exactly one of count, rate, mean, utilisation');
        else if (typeof k[kinds[0]!] !== 'string') err(`${p}.${kinds[0]}`, 'must be a string');
        else if (kinds[0] === 'utilisation') {
          const [id] = String(k.utilisation).split('/');
          ref(id, `${p}.utilisation`, ['station', 'aisle']);
        }
      });
  }
  return issues;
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
    const d = lev(word.toLowerCase(), o.toLowerCase());
    if (d < bestD) {
      bestD = d;
      best = o;
    }
  }
  return best && bestD <= Math.max(1, Math.floor(word.length / 3)) ? ` (did you mean "${best}"?)` : '';
}

/** Edit distance where swapping two neighbouring letters counts as one edit. */
function lev(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  }
  return d[a.length]![b.length]!;
}
