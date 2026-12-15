// Small, pure helpers for the cinema toolkit: points, easing curves, splines,
// keyframed values and a seeded hash. No three.js, no DOM: every function here
// gives the same answer for the same input, on every machine.

/** A point or direction in world metres (+Y up), as plain numbers. */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Easing curves: each maps 0..1 to 0..1, with ease(0) = 0 and ease(1) = 1. */
export type Ease = 'linear' | 'in' | 'out' | 'in-out' | 'smooth' | 'smoother' | 'hold';

/** Every easing curve name, for validation and menus. */
export const EASES: readonly Ease[] = ['linear', 'in', 'out', 'in-out', 'smooth', 'smoother', 'hold'];

const clamp01 = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : u);

/**
 * Apply an easing curve to `u` (clamped to 0..1). `in` and `out` are cubic,
 * `in-out` is a cubic S, `smooth` is smoothstep (zero speed at both ends),
 * `smoother` is smootherstep (zero speed and acceleration at both ends), and
 * `hold` stays at 0 until the very end (a cut).
 */
export function ease(curve: Ease, u: number): number {
  u = clamp01(u);
  switch (curve) {
    case 'linear':
      return u;
    case 'in':
      return u * u * u;
    case 'out':
      return 1 - (1 - u) ** 3;
    case 'in-out':
      return u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;
    case 'smoother':
      return u * u * u * (u * (u * 6 - 15) + 10);
    case 'hold':
      return u >= 1 ? 1 : 0;
    default:
      return u * u * (3 - 2 * u);
  }
}

export const v3 = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
export const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
export const lerp3 = (a: Vec3, b: Vec3, u: number): Vec3 => ({ x: lerp(a.x, b.x, u), y: lerp(a.y, b.y, u), z: lerp(a.z, b.z, u) });
export const dist3 = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** An angle wrapped to (−π, π]. */
export function wrapAngle(a: number): number {
  a = a % (2 * Math.PI);
  if (a > Math.PI) a -= 2 * Math.PI;
  else if (a <= -Math.PI) a += 2 * Math.PI;
  return a;
}

/**
 * A point on a centripetal Catmull–Rom spline through `pts` at `u` (0..1 over
 * the whole curve, spaced by chord length so the speed is even). Centripetal
 * parameterisation never loops or overshoots between close points. Two points
 * give a straight line; one gives that point.
 */
export function splinePoint(pts: readonly Vec3[], u: number): Vec3 {
  const n = pts.length;
  if (n === 0) throw new RangeError('splinePoint: no points');
  if (n === 1) return { ...pts[0]! };
  // Cumulative chord lengths, so u is about distance along the curve.
  const cum = [0];
  for (let i = 1; i < n; i++) cum.push(cum[i - 1]! + Math.max(1e-9, dist3(pts[i - 1]!, pts[i]!)));
  const total = cum[n - 1]!;
  const s = clamp01(u) * total;
  let i = 0;
  while (i < n - 2 && cum[i + 1]! < s) i++;
  return splineSegment(pts, i, (s - cum[i]!) / (cum[i + 1]! - cum[i]!));
}

/**
 * A point on segment `k` (from pts[k] at f = 0 to pts[k + 1] at f = 1) of the
 * centripetal Catmull–Rom spline through `pts`. The ends are mirrored, so the
 * curve starts and ends on the first and last point.
 */
export function splineSegment(pts: readonly Vec3[], k: number, f: number): Vec3 {
  const n = pts.length;
  if (n < 2) return { ...pts[0]! };
  k = Math.min(n - 2, Math.max(0, k));
  const p1 = pts[k]!;
  const p2 = pts[k + 1]!;
  const p0 = k > 0 ? pts[k - 1]! : { x: 2 * p1.x - p2.x, y: 2 * p1.y - p2.y, z: 2 * p1.z - p2.z };
  const p3 = k + 2 < n ? pts[k + 2]! : { x: 2 * p2.x - p1.x, y: 2 * p2.y - p1.y, z: 2 * p2.z - p1.z };
  return catmullRom(p0, p1, p2, p3, clamp01(f));
}

/** One centripetal Catmull–Rom segment from p1 (f = 0) to p2 (f = 1). */
function catmullRom(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, f: number): Vec3 {
  const k = (a: Vec3, b: Vec3) => Math.max(1e-6, Math.sqrt(dist3(a, b)));
  const t0 = 0;
  const t1 = t0 + k(p0, p1);
  const t2 = t1 + k(p1, p2);
  const t3 = t2 + k(p2, p3);
  const t = t1 + (t2 - t1) * f;
  const mix = (a: Vec3, b: Vec3, ta: number, tb: number): Vec3 => {
    const w = (tb - t) / (tb - ta);
    return { x: a.x * w + b.x * (1 - w), y: a.y * w + b.y * (1 - w), z: a.z * w + b.z * (1 - w) };
  };
  const a1 = mix(p0, p1, t0, t1);
  const a2 = mix(p1, p2, t1, t2);
  const a3 = mix(p2, p3, t2, t3);
  const b1 = mix(a1, a2, t0, t2);
  const b2 = mix(a2, a3, t1, t3);
  return mix(b1, b2, t1, t2);
}

/**
 * A value keyed in time: a constant, or `[time, value]` pairs in time order.
 * Between keys it moves linearly (or by `ease`); before the first key and after
 * the last it holds.
 */
export type Keyed = number | readonly (readonly [number, number])[];

/** The value of a keyed number at time `t`. */
export function keyedAt(k: Keyed, t: number, curve: Ease = 'smooth'): number {
  if (typeof k === 'number') return k;
  const n = k.length;
  if (n === 0) return 0;
  if (t <= k[0]![0]) return k[0]![1];
  if (t >= k[n - 1]![0]) return k[n - 1]![1];
  let i = 0;
  while (i < n - 2 && k[i + 1]![0] <= t) i++;
  const [ta, va] = k[i]!;
  const [tb, vb] = k[i + 1]!;
  return tb > ta ? lerp(va, vb, ease(curve, (t - ta) / (tb - ta))) : vb;
}

/** A 32-bit hash of whole numbers (seed, index...), for deterministic noise. */
export function hash32(...parts: number[]): number {
  let h = 0x811c9dc5;
  for (const p of parts) {
    h = Math.imul(h ^ (p | 0), 0x01000193);
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
    h ^= h >>> 13;
  }
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  return (h ^ (h >>> 15)) >>> 0;
}

/** A deterministic number in [0, 1) for (seed, ...parts). */
export const hash01 = (seed: number, ...parts: number[]) => hash32(seed, ...parts) / 4294967296;

/**
 * Smooth 1D value noise in [0, 1] at `x`, from `seed`: the same seed and x
 * always give the same value, and it changes smoothly with x (one feature per
 * unit of x).
 */
export function noise1(seed: number, x: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return lerp(hash01(seed, i), hash01(seed, i + 1), u);
}
