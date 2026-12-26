/** A path as points: lengths, the point and the direction at a distance along it. */
import { FIT_LIMITS, type FitVec3, pointOf } from './spec.js';

/** A path with the distance of each point from the start, measured in the plan and in height together. */
export interface Polyline {
  points: FitVec3[];
  /** Distance along the path at each point; `at[0]` is 0. */
  at: number[];
  length: number;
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
  return { points: out, at, length };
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
  let tangent: [number, number] = [1, 0];
  for (let k = 0; k < points.length - 1; k++) {
    for (const j of k === 0 ? [i] : [i - k, i + k]) {
      if (j < 0 || j > points.length - 2) continue;
      const h = Math.hypot(points[j + 1]![0] - points[j]![0], points[j + 1]![2] - points[j]![2]);
      if (h > 1e-9) {
        tangent = [(points[j + 1]![0] - points[j]![0]) / h, (points[j + 1]![2] - points[j]![2]) / h];
        k = points.length;
        break;
      }
    }
  }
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
