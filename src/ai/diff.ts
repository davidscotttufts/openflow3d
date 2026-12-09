/** One difference between two scenarios. */
export interface ScenarioChange {
  /** JSON path, with `[id=x]` for nodes, demand and failures that have ids. */
  path: string;
  kind: 'added' | 'removed' | 'changed';
  before?: unknown;
  after?: unknown;
  /**
   * True when the change is the order of a list matched by id (nodes, demand,
   * failures): `before` and `after` are the ids in order. Order matters to the
   * engine (equipment steps in list order), so a reordered list can change results.
   */
  order?: true;
}

/** Deeper than this is refused (a scenario is about 10 deep); a stack overflow otherwise. */
const MAX_DEPTH = 1000;

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const hasIds = (a: unknown[]) => a.every((x) => isObj(x) && typeof x.id === 'string') && new Set(a.map((x) => (x as { id: string }).id)).size === a.length;

/** Keys written bare in a path; any other key (with a dot, bracket, space…) is quoted: `a["b.c"]`. */
const SIMPLE = /^[A-Za-z_$][\w$-]*$/;
/** An id in a path: bare when it can't be misread, else quoted: `[id="a]b"]`. */
const idRef = (id: string) => (/^[^\]"]+$/.test(id) ? `[id=${id}]` : `[id=${JSON.stringify(id)}]`);

function walk(a: unknown, b: unknown, path: string, out: ScenarioChange[], depth = 0): void {
  if (depth > MAX_DEPTH) throw new Error(`diffScenarios: nested more than ${MAX_DEPTH} levels deep at ${path || 'the top'}; a scenario is about 10 deep`);
  // Lists of items with unique ids are matched by id; an empty list matches
  // either way (so [] → [{ id }] is "added [id=…]", not a whole-list change).
  if (Array.isArray(a) && Array.isArray(b) && (a.length || b.length) && hasIds(a) && hasIds(b)) {
    const ma = new Map(a.map((x) => [(x as { id: string }).id, x]));
    const mb = new Map(b.map((x) => [(x as { id: string }).id, x]));
    // The items in both, in each list's order: a different sequence is a change of order.
    const ia = [...ma.keys()].filter((id) => mb.has(id));
    const ib = [...mb.keys()].filter((id) => ma.has(id));
    if (ia.some((id, i) => ib[i] !== id)) out.push({ path: path || '(top)', kind: 'changed', before: [...ma.keys()], after: [...mb.keys()], order: true });
    for (const [id, x] of ma) {
      if (!mb.has(id)) out.push({ path: `${path}${idRef(id)}`, kind: 'removed', before: x });
      else walk(x, mb.get(id), `${path}${idRef(id)}`, out, depth + 1);
    }
    for (const [id, y] of mb) if (!ma.has(id)) out.push({ path: `${path}${idRef(id)}`, kind: 'added', after: y });
    return;
  }
  if (Array.isArray(a) && Array.isArray(b) && a.every((x) => isObj(x)) && b.every((x) => isObj(x)) && a.length && b.length) {
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) {
      if (i >= a.length) out.push({ path: `${path}[${i}]`, kind: 'added', after: b[i] });
      else if (i >= b.length) out.push({ path: `${path}[${i}]`, kind: 'removed', before: a[i] });
      else walk(a[i], b[i], `${path}[${i}]`, out, depth + 1);
    }
    return;
  }
  if (isObj(a) && isObj(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
    for (const k of keys) {
      const p = SIMPLE.test(k) ? (path ? `${path}.${k}` : k) : `${path}[${JSON.stringify(k)}]`;
      if (!Object.hasOwn(b, k)) out.push({ path: p, kind: 'removed', before: a[k] });
      else if (!Object.hasOwn(a, k)) out.push({ path: p, kind: 'added', after: b[k] });
      else walk(a[k], b[k], p, out, depth + 1);
    }
    return;
  }
  if (!same(a, b, depth)) out.push({ path, kind: 'changed', before: a, after: b });
}

/** Equal as JSON (NaN equals NaN, as JSON writes both as null), without JSON.stringify's unbounded recursion. */
function same(a: unknown, b: unknown, depth: number): boolean {
  if (depth > MAX_DEPTH) throw new Error(`diffScenarios: nested more than ${MAX_DEPTH} levels deep; a scenario is about 10 deep`);
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i], depth + 1));
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a).filter((k) => a[k] !== undefined);
    const kb = Object.keys(b).filter((k) => b[k] !== undefined);
    return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && same(a[k], b[k], depth + 1));
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * What changed between two scenarios, as paths that `applyVariables` and
 * `validateScenario` understand. Lists with ids (nodes, demand, failures) are
 * compared by id; if the items both have are in a different order, that is one
 * change at the list's path with `order: true` and the ids in order (the engine
 * steps equipment in list order, so reordering can change results). A key that is not a plain name (it
 * holds a dot, bracket or space) is quoted, `counters["a.b"]`, so a path never
 * reads as a different nesting. Both must be objects; a duplicate id in
 * `nodes`, `demand` or `failures` is an error (it can't be matched).
 */
export function diffScenarios(before: unknown, after: unknown): ScenarioChange[] {
  for (const [name, s] of [['before', before], ['after', after]] as const) {
    if (!isObj(s)) throw new Error(`diffScenarios: ${name} must be a scenario object, got ${s === null ? 'null' : Array.isArray(s) ? 'a list' : typeof s}`);
    for (const list of ['nodes', 'demand', 'failures'] as const) {
      const a = s[list];
      if (!Array.isArray(a)) continue;
      const seen = new Map<string, number>();
      a.forEach((x, i) => {
        const id = isObj(x) && typeof x.id === 'string' ? x.id : undefined;
        if (id === undefined) return;
        if (seen.has(id)) throw new Error(`diffScenarios: ${name}.${list}[${i}] has the id "${id}", already used by ${list}[${seen.get(id)}]; ids must be unique to match items`);
        seen.set(id, i);
      });
    }
  }
  const out: ScenarioChange[] = [];
  walk(before, after, '', out);
  return out;
}
