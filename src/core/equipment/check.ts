import { editDistance } from '../keys.js';

/**
 * Checks for equipment constructor options: each throws an error naming the
 * node and the field, so a bad number fails at build time rather than as a
 * stalled or NaN-filled run. Undefined (an option left out) always passes.
 */

const fail = (id: string, field: string, value: unknown, want: string): never => {
  throw new Error(`"${id}": ${field} must be ${want} (got ${String(value)})`);
};

/** A value as shown in a message: strings quoted, so `"2"` doesn't read as the number 2. */
const shown = (v: unknown): unknown => (typeof v === 'string' ? JSON.stringify(v) : v);

/** A finite number. */
export function assertFinite(id: string, field: string, value: number | undefined): void {
  if (value !== undefined && !(typeof value === 'number' && Number.isFinite(value))) fail(id, field, shown(value), 'a finite number');
}

/** A finite number above zero. */
export function assertPositive(id: string, field: string, value: number | undefined): void {
  if (value !== undefined && !(typeof value === 'number' && Number.isFinite(value) && value > 0)) fail(id, field, shown(value), 'a finite number above 0');
}

/** A finite number, zero or more. */
export function assertNonNegative(id: string, field: string, value: number | undefined): void {
  if (value !== undefined && !(typeof value === 'number' && Number.isFinite(value) && value >= 0)) fail(id, field, shown(value), 'a finite number, 0 or more');
}

/** A positive number or Infinity (a count or capacity that may be unlimited). */
export function assertCapacity(id: string, field: string, value: number | undefined): void {
  if (value !== undefined && !(typeof value === 'number' && value > 0)) fail(id, field, shown(value), 'above 0');
}

/** A Vec3 with finite coordinates. With `required`, leaving it out throws too. */
export function assertPoint(id: string, field: string, p: { x: number; y: number; z: number } | undefined, required = false): void {
  if (p === undefined && required) fail(id, field, 'nothing', 'a point with finite x, y and z (it is required)');
  if (p !== undefined && !(p !== null && typeof p === 'object' && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z))) fail(id, field, p && `${p.x}, ${p.y}, ${p.z}`, 'a point with finite x, y and z');
}

/** A whole number, `min` or more (default 1). Non-integers throw rather than being rounded. */
export function assertInteger(id: string, field: string, value: number | undefined, min = 1): void {
  if (value !== undefined && !(typeof value === 'number' && Number.isInteger(value) && value >= min)) fail(id, field, shown(value), `a whole number, ${min} or more`);
}

/** A whole number from `min` to `max` (a size with a bound, so a typo is an error rather than an out-of-memory crash). */
export function assertBounded(id: string, field: string, value: number | undefined, min: number, max: number): void {
  assertInteger(id, field, value, min);
  if (value !== undefined && value > max) fail(id, field, value, `at most ${max.toLocaleString('en-US')}; is there a typo?`);
}

/** The keys of a load description (`LoadInit`), for warning about misspelt ones in nested options. */
export const LOAD_KEYS: readonly string[] = ['kind', 'length', 'width', 'height', 'dest', 'color', 'data'];

/** A value of this type, when given: a callback that is a function, or a flag that is a boolean (a string such as "no" would otherwise count as true). */
export function assertType(id: string, field: string, value: unknown, type: 'function' | 'boolean'): void {
  if (value !== undefined && typeof value !== type) fail(id, field, shown(value), `a ${type}`);
}

/** One of a fixed set of strings (catches typos such as "recirc" for "recirculate"). */
export function assertOneOf<T extends string>(id: string, field: string, value: T | undefined, allowed: readonly T[]): void {
  if (value !== undefined && !allowed.includes(value)) fail(id, field, JSON.stringify(value), `one of ${allowed.map((a) => JSON.stringify(a)).join(', ')}`);
}

/** A flow node (something with `canAccept` and `accept`), e.g. an `output` that is required. */
export function assertNode(id: string, field: string, value: unknown, required = true): void {
  if (value === undefined && !required) return;
  const n = value as { canAccept?: unknown; accept?: unknown } | null | undefined;
  if (!n || typeof n.canAccept !== 'function' || typeof n.accept !== 'function') fail(id, field, value === undefined ? 'nothing' : value, required ? 'a node (it is required)' : 'a node');
}

/**
 * The options object and its required `id`: a non-empty string. Every piece of
 * equipment registers under its id (metrics, failures, routing), so a missing
 * one would leave it out of `sim.nodes` without a word. Returns the id.
 */
export function assertId(kind: string, opts: unknown): string {
  if (opts === null || typeof opts !== 'object') throw new TypeError(`${kind}: options must be an object with an id (got ${opts === null ? 'null' : typeof opts})`);
  const id = (opts as { id?: unknown }).id;
  if (typeof id !== 'string' || !id) throw new TypeError(`${kind}: id must be a non-empty string (got ${id === undefined ? 'nothing' : JSON.stringify(id)})`);
  return id;
}

/** A load description's sizes (`length`, `width`, `height`, metres): each left out or a finite number above 0. */
export function assertSizes(id: string, field: string, init: { length?: number; width?: number; height?: number } | undefined): void {
  if (init === undefined) return;
  if (init === null || typeof init !== 'object') fail(id, field, init, 'a load description (an object)');
  for (const k of ['length', 'width', 'height'] as const) assertPositive(id, `${field}.${k}`, init[k]);
}

/** A number the user's own function returned (a process or pick time): finite and 0 or more. */
export function checkTime(id: string, field: string, value: unknown, detail = ''): number {
  if (!(typeof value === 'number' && Number.isFinite(value) && value >= 0)) fail(id, field, `${String(value)}${detail}`, 'a finite number of seconds, 0 or more');
  return value as number;
}

/** An [x, z] pair of finite numbers (an offset in a node's own frame), e.g. `operatorAt`. */
export function assertPair(id: string, field: string, value: unknown, names = 'x, z'): void {
  if (value !== undefined && !(Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === 'number' && Number.isFinite(v)))) fail(id, field, JSON.stringify(value), `[${names}] with finite numbers`);
}

/**
 * A policy object (docs/policies.md): an object whose known decisions, where
 * given, are functions. A function under a key close to a decision's name
 * (a misspelt decision, such as `asign`) warns, as it would otherwise be
 * ignored; other keys are the policy's own (helpers, state).
 * Returns the policy, or null when it is left out.
 */
export function checkPolicy<T extends object>(warn: (message: string) => void, owner: string, id: string, policy: T | undefined, decisions: readonly string[]): T | null {
  if (policy === undefined || policy === null) return null;
  if (typeof policy !== 'object') fail(id, 'policy', JSON.stringify(policy), `an object of ${decisions.join(', ')}`);
  const p = policy as Record<string, unknown>;
  for (const d of decisions) if (p[d] !== undefined && typeof p[d] !== 'function') fail(id, `policy.${d}`, typeof p[d], 'a function');
  for (const k of Object.keys(p)) {
    const near = typeof p[k] === 'function' && !decisions.includes(k) && closest(k, decisions);
    if (near) warn(`${owner} policy: unknown decision "${k}" is ignored (did you mean "${near}"?)`);
  }
  return policy;
}

/**
 * Warn (through `warn`, normally `sim.warn`) about keys of an options object
 * that the constructor doesn't know, with a suggestion when one is close
 * (`laod` → `load`). A misspelt option is otherwise silently ignored and its
 * default used. Not an error, so options added in later versions still build
 * with older ones. Keys whose value is undefined are skipped.
 */
export function warnUnknownKeys(warn: (message: string) => void, owner: string, opts: unknown, known: readonly string[]): void {
  if (!opts || typeof opts !== 'object') return;
  for (const k of Object.keys(opts)) {
    if (known.includes(k) || (opts as Record<string, unknown>)[k] === undefined) continue;
    const near = closest(k, known);
    warn(`${owner}: unknown option "${k}" is ignored${near ? ` (did you mean "${near}"?)` : ''}`);
  }
}

/** The known word nearest to `word`, if it is a likely typo of it (edit distance at most a third of its length, and at least `least`). */
function closest(word: string, known: readonly string[], least = 1): string | undefined {
  let best: string | undefined;
  let bestD = Math.max(least, Math.floor(word.length / 3)) + 1;
  for (const k of known) {
    const d = editDistance(word.toLowerCase(), k.toLowerCase());
    if (d < bestD) {
      best = k;
      bestD = d;
    }
  }
  return best;
}
