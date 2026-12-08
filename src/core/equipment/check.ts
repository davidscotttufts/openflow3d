/**
 * Checks for equipment constructor options: each throws an error naming the
 * node and the field, so a bad number fails at build time rather than as a
 * stalled or NaN-filled run. Undefined (an option left out) always passes.
 */

const fail = (id: string, field: string, value: unknown, want: string): never => {
  throw new Error(`"${id}": ${field} must be ${want} (got ${String(value)})`);
};

/** A finite number. */
export function assertFinite(id: string, field: string, value: number | undefined): void {
  if (value !== undefined && !(typeof value === 'number' && Number.isFinite(value))) fail(id, field, value, 'a finite number');
}

/** A finite number above zero. */
export function assertPositive(id: string, field: string, value: number | undefined): void {
  if (value !== undefined && !(typeof value === 'number' && Number.isFinite(value) && value > 0)) fail(id, field, value, 'a finite number above 0');
}

/** A finite number, zero or more. */
export function assertNonNegative(id: string, field: string, value: number | undefined): void {
  if (value !== undefined && !(typeof value === 'number' && Number.isFinite(value) && value >= 0)) fail(id, field, value, 'a finite number, 0 or more');
}

/** A positive number or Infinity (a count or capacity that may be unlimited). */
export function assertCapacity(id: string, field: string, value: number | undefined): void {
  if (value !== undefined && !(typeof value === 'number' && value > 0)) fail(id, field, value, 'above 0');
}

/** A Vec3 with finite coordinates. With `required`, leaving it out throws too. */
export function assertPoint(id: string, field: string, p: { x: number; y: number; z: number } | undefined, required = false): void {
  if (p === undefined && required) fail(id, field, 'nothing', 'a point with finite x, y and z (it is required)');
  if (p !== undefined && !(p !== null && typeof p === 'object' && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z))) fail(id, field, p && `${p.x}, ${p.y}, ${p.z}`, 'a point with finite x, y and z');
}

/** A whole number, `min` or more (default 1). Non-integers throw rather than being rounded. */
export function assertInteger(id: string, field: string, value: number | undefined, min = 1): void {
  if (value !== undefined && !(typeof value === 'number' && Number.isInteger(value) && value >= min)) fail(id, field, value, `a whole number, ${min} or more`);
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
