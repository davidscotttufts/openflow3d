/** Height fit: track heights along a path from the model's surface, with as few points as the tolerance allows. */
import { polyline } from './polyline.js';
import { type RestAlongOptions, type RestSample, restSamples } from './rest.js';
import { type FitVec3, numberOption } from './spec.js';
import type { SurfaceIndex } from './surface.js';

/** A height at a distance along a path. */
export interface HeightPoint {
  /** Distance along the path, metres. */
  s: number;
  y: number;
}

/**
 * The fewest of the given heights that still describe all of them: between
 * the points kept, a straight line is nowhere further than `tolerance` (in
 * height) from a height left out. The first and last are always kept.
 * Douglas and Peucker's method, measured in height. `samples` must be in
 * order of `s`.
 */
export function simplifyHeights(samples: readonly HeightPoint[], tolerance: number): HeightPoint[] {
  if (!Array.isArray(samples)) throw new TypeError('simplifyHeights: samples must be a list of { s, y }');
  if (typeof tolerance !== 'number' || !(tolerance >= 0)) throw new RangeError('simplifyHeights: tolerance must be a number, 0 or more');
  samples.forEach((p, i) => {
    if (!p || !Number.isFinite(p.s) || !Number.isFinite(p.y)) throw new RangeError(`simplifyHeights: samples[${i}] must be { s, y } of finite numbers`);
    if (i && p.s < samples[i - 1]!.s) throw new RangeError(`simplifyHeights: samples[${i}].s is before the one in front of it; give them in order`);
  });
  if (samples.length <= 2) return samples.map((p) => ({ s: p.s, y: p.y }));
  const keep = new Uint8Array(samples.length);
  keep[0] = keep[samples.length - 1] = 1;
  const stack: [number, number][] = [[0, samples.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const pa = samples[a]!;
    const pb = samples[b]!;
    const ds = pb.s - pa.s;
    let worst = -1;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const p = samples[i]!;
      const e = Math.abs(p.y - (ds === 0 ? pa.y : pa.y + ((pb.y - pa.y) * (p.s - pa.s)) / ds));
      if (e > worst) {
        worst = e;
        at = i;
      }
    }
    if (worst > tolerance) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  const out: HeightPoint[] = [];
  samples.forEach((p, i) => {
    if (keep[i]) out.push({ s: p.s, y: p.y });
  });
  return out;
}

/** The height at `s` on a line through height points (flat beyond its ends). */
export function heightAt(points: readonly HeightPoint[], s: number): number {
  if (!points.length) throw new RangeError('heightAt: points must not be empty');
  if (s <= points[0]!.s) return points[0]!.y;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (s <= b.s) return b.s === a.s ? b.y : a.y + ((b.y - a.y) * (s - a.s)) / (b.s - a.s);
  }
  return points[points.length - 1]!.y;
}

/** Options for `fitHeights`. */
export interface FitHeightsOptions extends RestAlongOptions {
  /** How far, in height, the proposed line may be from a sampled surface height, metres. Default 0.01. */
  tolerance?: number;
  /** Added to the surface height, metres: the distance from the model's surface up to where the track runs. Default 0. */
  lift?: number;
}

/** A proposed point of a track. */
export interface FittedPoint extends HeightPoint {
  /** The point in space: the path's own x and z there, with the proposed height. */
  point: FitVec3;
}

/** What `fitHeights` proposes. Nothing is changed; apply it yourself. */
export interface FitHeightsResult {
  /** The proposed points, in order along the path. Empty when the model has nothing under the path. */
  points: FittedPoint[];
  /** The largest distance in height from the proposed line to a sampled surface height, metres. At most the tolerance. */
  maxError: number;
  /** Samples taken along the path, and how many of them found a surface. */
  samples: number;
  found: number;
  /** The largest change in height from the path as given, metres. */
  maxChange: number;
}

/** @internal */
export function fitFromSamples(samples: readonly RestSample[], tolerance: number, lift: number): FitHeightsResult {
  const heights: HeightPoint[] = [];
  const src: RestSample[] = [];
  for (const m of samples) {
    if (m.y === null) continue;
    heights.push({ s: m.s, y: m.y + lift });
    src.push(m);
  }
  const kept = simplifyHeights(heights, tolerance);
  let maxError = 0;
  let maxChange = 0;
  let k = 0;
  heights.forEach((h, i) => {
    while (k < kept.length - 2 && kept[k + 1]!.s < h.s) k++;
    maxError = Math.max(maxError, Math.abs(heightAt(kept.slice(k, k + 2), h.s) - h.y));
    maxChange = Math.max(maxChange, Math.abs(h.y - src[i]!.point[1]));
  });
  let j = 0;
  const points = kept.map((p) => {
    while (heights[j]!.s !== p.s || heights[j]!.y !== p.y) j++;
    const at = src[j]!.point;
    return { s: p.s, y: p.y, point: [at[0], p.y, at[2]] as FitVec3 };
  });
  return { points, maxError, samples: samples.length, found: heights.length, maxChange };
}

/**
 * Propose heights for a track from the model's surface under its path: the
 * surface is sampled along the path (see `restAlong`), and the fewest points
 * are kept that follow it within `tolerance`. Stretches with no model under
 * them are bridged by a straight line. The proposal is data; nothing is
 * applied.
 */
export function fitHeights(index: SurfaceIndex, points: readonly FitVec3[], opts: FitHeightsOptions = {}): FitHeightsResult {
  if (!opts || typeof opts !== 'object') throw new TypeError('fitHeights: options must be an object');
  const { tolerance: _t, lift: _l, ...rest } = opts;
  const tolerance = numberOption('fitHeights', 'tolerance', opts.tolerance, 0.01, 0, 1e6);
  const lift = numberOption('fitHeights', 'lift', opts.lift, 0, -1e6, 1e6);
  const line = polyline('fitHeights', points);
  if (line.points.length < 2) throw new RangeError('fitHeights: a path needs two different points');
  return fitFromSamples(restSamples('fitHeights', index, line, rest), tolerance, lift);
}

