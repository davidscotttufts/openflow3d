// Curves between two keys: each maps 0..1 (how far along in time) to how far
// along in value. Plain arithmetic only, so every machine gives the same bits.
import { EASES, type Ease, ease } from '../cinema/math.js';
import type { TimelineBezier, TimelineCurve } from './spec.js';

/**
 * y at `x` (clamped to 0..1) on the cubic Bézier from (0, 0) to (1, 1) with
 * handles (x1, y1) and (x2, y2), as CSS `cubic-bezier()`. With x1 and x2 in
 * 0..1 the curve's x never goes backwards, so there is one answer: the
 * parameter is found by Newton's method, kept inside a bracket that bisection
 * narrows, to about 1e-12 in x.
 */
export function bezierEase(handles: TimelineBezier, x: number): number {
  const [x1, y1, x2, y2] = handles;
  if (!(x > 0)) return 0;
  if (x >= 1) return 1;
  // B(s) = 3(1-s)²s·p1 + 3(1-s)s²·p2 + s³ = ((a·s + b)·s + c)·s
  const ax = 1 + 3 * (x1 - x2);
  const bx = 3 * (x2 - 2 * x1);
  const cx = 3 * x1;
  let lo = 0;
  let hi = 1;
  let s = x;
  for (let i = 0; i < 64; i++) {
    const f = ((ax * s + bx) * s + cx) * s - x;
    if (Math.abs(f) < 1e-13) break;
    if (f > 0) hi = s;
    else lo = s;
    const d = (3 * ax * s + 2 * bx) * s + cx;
    const next = d > 1e-9 ? s - f / d : NaN;
    // A Newton step that leaves the bracket (or a flat slope) falls back to its middle.
    s = next > lo && next < hi ? next : (lo + hi) / 2;
  }
  const ay = 1 + 3 * (y1 - y2);
  const by = 3 * (y2 - 2 * y1);
  const cy = 3 * y1;
  return ((ay * s + by) * s + cy) * s;
}

/** Whether `c` is a curve a key may have: `step`, an ease name, or `{ bezier: [x1, y1, x2, y2] }` with x1 and x2 in 0..1. */
export function isTimelineCurve(c: unknown): c is TimelineCurve {
  if (typeof c === 'string') return c === 'step' || (EASES as readonly string[]).includes(c);
  if (!c || typeof c !== 'object' || Array.isArray(c)) return false;
  const keys = Object.keys(c);
  const b = (c as { bezier?: unknown }).bezier;
  if (keys.length !== 1 || !Array.isArray(b) || b.length !== 4) return false;
  if (!b.every((v) => typeof v === 'number' && Number.isFinite(v))) return false;
  return b[0] >= 0 && b[0] <= 1 && b[2] >= 0 && b[2] <= 1;
}

/** Whether a curve jumps instead of moving (`step`, or the cinema's `hold`). */
export const isStepCurve = (c: TimelineCurve | undefined): boolean => c === 'step' || c === 'hold';

/**
 * How far along in value a curve is at `u` (0..1 between two keys, clamped).
 * 0 at u = 0 and 1 at u = 1 for every curve; `step` stays 0 until u = 1. A
 * Bézier with y handles outside 0..1 may pass 1 or go below 0 on the way.
 */
export function curveAt(curve: TimelineCurve, u: number): number {
  if (typeof curve === 'string') return ease(curve === 'step' ? 'hold' : (curve as Ease), u);
  return bezierEase(curve.bezier, u);
}
