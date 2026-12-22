// mergeScenarios: a three-way merge of scenario JSON, by id and field by field.
import { validateScenario, type ScenarioIssue } from '../scenario/validate.js';
import type { ScenarioSpec } from '../scenario/spec.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** Deeper than this is refused (a scenario is about 10 deep). */
const MAX_DEPTH = 1000;

/** Two people changed the same thing in different ways. */
export interface MergeConflict {
  /** JSON path, as `diffScenarios` writes it: `nodes[id=belt].speed`; KPIs by name, `kpis[name=Throughput]`. */
  path: string;
  /**
   * "both-changed": a value changed on both sides to different values;
   * "delete-edit": one side removed what the other changed;
   * "both-added": both sides added an item with the same id (or key) but different contents;
   * "order": both sides reordered a list of items with ids, differently.
   */
  kind: 'both-changed' | 'delete-edit' | 'both-added' | 'order';
  /** The value in the common ancestor; undefined when it wasn't there. */
  base?: unknown;
  /** Our value; undefined when we removed it. */
  ours?: unknown;
  /** Their value; undefined when they removed it. */
  theirs?: unknown;
  /** With `prefer`, the side whose value the merge took. */
  resolved?: 'ours' | 'theirs';
}

export interface MergeOptions {
  /**
   * Take this side's value where the two conflict. The conflicts are still
   * listed, each with `resolved`. Default: none, so a merge with conflicts
   * has no `merged` scenario.
   */
  prefer?: 'ours' | 'theirs';
  /** Check the merged scenario with the validator. Default true. */
  validate?: boolean;
}

export interface MergeResult {
  /** The merged scenario; null when there are conflicts and no `prefer`. */
  merged: ScenarioSpec | null;
  /** Every conflict, in the order of the scenario. */
  conflicts: MergeConflict[];
  /** True when nothing conflicted. */
  clean: boolean;
  /**
   * What the validator finds in the merged scenario: two clean edits can still
   * make a broken one (one side removes a node the other leads a track into).
   */
  issues: ScenarioIssue[];
}

/** Keys written bare in a path; any other is quoted. */
const SIMPLE = /^[A-Za-z_$][\w$-]*$/;
const keyRef = (path: string, k: string) => (SIMPLE.test(k) ? (path ? `${path}.${k}` : k) : `${path}[${JSON.stringify(k)}]`);
const itemRef = (key: string, v: string) => (/^[^\]"]+$/.test(v) ? `[${key}=${v}]` : `[${key}=${JSON.stringify(v)}]`);

/** Equal as JSON. */
function same(a: unknown, b: unknown, depth = 0): boolean {
  if (depth > MAX_DEPTH) throw new Error(`mergeScenarios: nested more than ${MAX_DEPTH} levels deep; a scenario is about 10 deep`);
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i], depth + 1));
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a).filter((k) => a[k] !== undefined);
    const kb = Object.keys(b).filter((k) => b[k] !== undefined);
    return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && same(a[k], b[k], depth + 1));
  }
  return Number.isNaN(a) && Number.isNaN(b);
}

/** The key items of a list are matched by: "id", or "name" (KPIs), when every item has a different one; else none. */
function listKey(...lists: (unknown[] | undefined)[]): 'id' | 'name' | null {
  const present = lists.filter((l): l is unknown[] => Array.isArray(l));
  if (!present.some((l) => l.length)) return null;
  for (const key of ['id', 'name'] as const) {
    const ok = present.every((l) => l.every((x) => isObj(x) && typeof x[key] === 'string') && new Set(l.map((x) => (x as Obj)[key])).size === l.length);
    if (ok) return key;
  }
  return null;
}

/**
 * Merge two people's edits of one scenario: `ours` and `theirs` both started
 * from `base`. Lists of items with ids (nodes, demand, and the inducts,
 * pickups and drop-offs inside nodes) are matched by id, and KPIs by name;
 * objects are merged key by key, so one person changing a track's speed and
 * the other its exits merge cleanly. Other lists (points, segments, exits) and
 * plain values are taken whole.
 *
 * Where both changed the same thing differently, removed what the other
 * changed, added the same id with different contents, or reordered a list
 * differently, that is a conflict with its path and all three values. A
 * conflict is never settled quietly: without `prefer` the result has no
 * merged scenario; with it, the merge takes that side and still lists each
 * conflict. A merged list keeps the order of the side that reordered it, and
 * an item added on one side goes after the item it follows there.
 */
export function mergeScenarios(base: unknown, ours: unknown, theirs: unknown, options: MergeOptions = {}): MergeResult {
  for (const [name, s] of [['base', base], ['ours', ours], ['theirs', theirs]] as const) {
    if (!isObj(s)) throw new Error(`mergeScenarios: ${name} must be a scenario object, got ${s === null ? 'null' : Array.isArray(s) ? 'a list' : typeof s}`);
    for (const list of ['nodes', 'demand'] as const) {
      const a = s[list];
      if (!Array.isArray(a)) continue;
      const seen = new Map<string, number>();
      a.forEach((x, i) => {
        const id = isObj(x) && typeof x.id === 'string' ? x.id : undefined;
        if (id === undefined) return;
        if (seen.has(id)) throw new Error(`mergeScenarios: ${name}.${list}[${i}] has the id "${id}", already used by ${list}[${seen.get(id)}]; ids must be unique to match items`);
        seen.set(id, i);
      });
    }
  }
  if (options.prefer !== undefined && options.prefer !== 'ours' && options.prefer !== 'theirs') throw new Error(`mergeScenarios: prefer must be "ours" or "theirs", not ${JSON.stringify(options.prefer)}`);
  const conflicts: MergeConflict[] = [];
  const prefer = options.prefer;

  const conflict = (path: string, kind: MergeConflict['kind'], b: unknown, o: unknown, t: unknown): unknown => {
    const c: MergeConflict = { path: path || '(top)', kind };
    if (b !== undefined) c.base = b;
    if (o !== undefined) c.ours = o;
    if (t !== undefined) c.theirs = t;
    if (prefer) c.resolved = prefer;
    conflicts.push(c);
    return prefer === 'theirs' ? t : o;
  };

  const merge = (b: unknown, o: unknown, t: unknown, path: string, depth: number): unknown => {
    if (depth > MAX_DEPTH) throw new Error(`mergeScenarios: nested more than ${MAX_DEPTH} levels deep at ${path || 'the top'}; a scenario is about 10 deep`);
    if (same(o, t, depth)) return o;
    if (same(b, o, depth)) return t;
    if (same(b, t, depth)) return o;
    // Both changed, differently.
    if (o === undefined || t === undefined) return conflict(path, b === undefined ? 'both-added' : 'delete-edit', b, o, t);
    if (b === undefined && !(isObj(o) && isObj(t))) return conflict(path, 'both-added', b, o, t);
    // An object added on both sides is merged key by key (a key both added differently is a conflict).
    if (isObj(o) && isObj(t) && (b === undefined || isObj(b))) return mergeObj(b ?? {}, o, t, path, depth);
    if (Array.isArray(o) && Array.isArray(t) && (b === undefined || Array.isArray(b))) {
      const key = listKey(b as unknown[] | undefined, o, t);
      if (key) return mergeList((b as unknown[] | undefined) ?? [], o, t, key, path, depth);
    }
    return conflict(path, 'both-changed', b, o, t);
  };

  const mergeObj = (b: Obj, o: Obj, t: Obj, path: string, depth: number): Obj => {
    const out: Obj = {};
    const keys = [...new Set([...Object.keys(b), ...Object.keys(o), ...Object.keys(t)])];
    for (const k of keys) {
      const v = merge(b[k], o[k], t[k], keyRef(path, k), depth + 1);
      if (v !== undefined) out[k] = v;
    }
    return out;
  };

  const mergeList = (b: unknown[], o: unknown[], t: unknown[], key: 'id' | 'name', path: string, depth: number): unknown[] => {
    const idOf = (x: unknown) => (x as Obj)[key] as string;
    const mb = new Map(b.map((x) => [idOf(x), x]));
    const mo = new Map(o.map((x) => [idOf(x), x]));
    const mt = new Map(t.map((x) => [idOf(x), x]));
    const merged = new Map<string, unknown>();
    for (const id of new Set([...mb.keys(), ...mo.keys(), ...mt.keys()])) {
      const at = `${path}${itemRef(key, id)}`;
      const bi = mb.get(id);
      const oi = mo.get(id);
      const ti = mt.get(id);
      let v: unknown;
      if (bi === undefined && oi !== undefined && ti !== undefined && !same(oi, ti, depth)) v = conflict(at, 'both-added', undefined, oi, ti);
      else v = merge(bi, oi, ti, at, depth + 1);
      if (v !== undefined) merged.set(id, v);
    }
    // Order: the items all three kept, in the order of the side that changed it.
    const kept = (l: unknown[]) => l.map(idOf).filter((id) => mb.has(id) && mo.has(id) && mt.has(id));
    const [kb, ko, kt] = [kept(b), kept(o), kept(t)];
    const eq = (x: string[], y: string[]) => x.length === y.length && x.every((id, i) => y[i] === id);
    let order = kb;
    if (!eq(ko, kb) && !eq(kt, kb) && !eq(ko, kt)) {
      const pick = conflict(path, 'order', kb, ko, kt) as string[] | undefined;
      order = pick ?? ko;
    } else if (!eq(ko, kb)) order = ko;
    else if (!eq(kt, kb)) order = kt;
    const seq = order.filter((id) => merged.has(id));
    const inSeq = new Set(seq);
    // Items only one side has (added there, or removed by the other and kept here): after the item they follow on that side.
    for (const side of [o, t]) {
      let prev: string | null = null;
      for (const x of side) {
        const id = idOf(x);
        if (merged.has(id) && !inSeq.has(id)) {
          seq.splice(prev === null ? 0 : seq.indexOf(prev) + 1, 0, id);
          inSeq.add(id);
        }
        if (inSeq.has(id)) prev = id;
      }
    }
    for (const id of merged.keys()) if (!inSeq.has(id)) seq.push(id);
    return seq.map((id) => merged.get(id));
  };

  const result = merge(base, ours, theirs, '', 0) as Obj | undefined;
  const clean = conflicts.length === 0;
  const merged = clean || prefer ? ((result ?? {}) as unknown as ScenarioSpec) : null;
  const issues = merged && options.validate !== false ? validateScenario(merged) : [];
  return { merged, conflicts, clean, issues };
}
