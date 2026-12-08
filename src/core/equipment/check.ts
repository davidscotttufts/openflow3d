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

/** A Vec3 with finite coordinates. */
export function assertPoint(id: string, field: string, p: { x: number; y: number; z: number } | undefined): void {
  if (p !== undefined && !(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z))) fail(id, field, p && `${p.x}, ${p.y}, ${p.z}`, 'a point with finite x, y and z');
}
