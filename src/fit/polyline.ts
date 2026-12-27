/** A path as points: lengths, the point and the direction at a distance along it. */
import { FIT_LIMITS, type FitVec3, pointOf } from './spec.js';

/** A path with the distance of each point from the start, measured in the plan and in height together. */
export interface Polyline {
  points: FitVec3[];
  /** Distance along the path at each point; `at[0]` is 0. */
  at: number[];
  length: number;
  /** For each stretch, the nearest one with a direction in the plan (itself, or the earlier of two as near); -1 when none has one. */
  heading: Int32Array;
}

/** Whether a stretch goes anywhere in the plan, and how far. */
const planLength = (points: readonly FitVec3[], j: number): number => Math.hypot(points[j + 1]![0] - points[j]![0], points[j + 1]![2] - points[j]![2]);

/** The nearest stretch with a direction, for every stretch: one pass each way, so a long vertical path costs no more than another. */
function headings(points: readonly FitVec3[]): Int32Array {
  const n = Math.max(0, points.length - 1);
  const out = new Int32Array(n).fill(-1);
  for (let i = 0, last = -1; i < n; i++) {
    if (planLength(points, i) > 1e-9) last = i;
    out[i] = last;
  }
  for (let i = n - 1, next = -1; i >= 0; i--) {
    if (out[i] === i) next = i;
    if (next !== -1 && (out[i] === -1 || next - i < i - out[i]!)) out[i] = next;
  }
  return out;
}

/** Check a path's points and measure it. Points that repeat the one before are dropped. */
export function polyline(where: string, points: unknown): Polyline {
  if (!Array.isArray(points) || points.length < 1) throw new TypeError(`${where}: points must be a list of [x, y, z]`);
  if (points.length > FIT_LIMITS.maxPoints) throw new RangeError(`${where}: ${points.length} points; at most ${FIT_LIMITS.maxPoints}`);
  const out: FitVec3[] = [];
  const at: number[] = [];
  let length = 0;
  points.forEach((raw, i) => {
    const p = pointOf(where, `points[${i}]`, raw);
    const last = out[out.length - 1];
    if (last) {
      const d = Math.hypot(p[0] - last[0], p[1] - last[1], p[2] - last[2]);
      if (d === 0) return;
      length += d;
    }
    out.push([p[0], p[1], p[2]]);
    at.push(length);
  });
  return { points: out, at, length, heading: headings(out) };
}

/** A place on a path. */
export interface PolylinePoint {
  point: FitVec3;
  /** The direction of travel in the plan (x, z), a unit vector; [1, 0] where the path has no direction (one point, or straight up). */
  tangent: [number, number];
}

/** The point and direction at distance `s` along a path (clamped to its ends). `from` speeds up calls with rising `s`. */
export function polylineAt(line: Polyline, s: number, from = 0): PolylinePoint & { segment: number } {
  const { points, at } = line;
  if (points.length === 1) return { point: [...points[0]!], tangent: [1, 0], segment: 0 };
  let i = Math.min(Math.max(from, 0), points.length - 2);
  while (i > 0 && at[i]! > s) i--;
  while (i < points.length - 2 && at[i + 1]! < s) i++;
  const a = points[i]!;
  const b = points[i + 1]!;
  const f = Math.min(1, Math.max(0, (s - at[i]!) / (at[i + 1]! - at[i]!)));
  const point: FitVec3 = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
  // The direction in the plan; where this stretch goes straight up, the nearest stretch that does not.
  const j = line.heading[i]!;
  const h = j < 0 ? 1 : planLength(points, j);
  const tangent: [number, number] = j < 0 ? [1, 0] : [(points[j + 1]![0] - points[j]![0]) / h, (points[j + 1]![2] - points[j]![2]) / h];
  return { point, tangent, segment: i };
}

/** Distances along a path every `step` metres, with both ends. */
export function stations(where: string, length: number, step: number): number[] {
  const n = Math.max(1, Math.ceil(length / step - 1e-9));
  if (n + 1 > FIT_LIMITS.maxSamples) throw new RangeError(`${where}: step ${step} m gives ${n + 1} samples along ${Math.round(length)} m; at most ${FIT_LIMITS.maxSamples}`);
  if (length === 0) return [0];
  const out: number[] = [];
  for (let i = 0; i <= n; i++) out.push((length * i) / n);
  return out;
}

/** The shortest distance in the plan from a point to a path. */
export function planDistance(line: Polyline, x: number, z: number): number {
  const { points } = line;
  if (points.length === 1) return Math.hypot(x - points[0]![0], z - points[0]![2]);
  let best = Infinity;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const ex = b[0] - a[0];
    const ez = b[2] - a[2];
    const l2 = ex * ex + ez * ez;
    const f = l2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - a[0]) * ex + (z - a[2]) * ez) / l2));
    const d = Math.hypot(x - a[0] - ex * f, z - a[2] - ez * f);
    if (d < best) best = d;
  }
  return best;
}
