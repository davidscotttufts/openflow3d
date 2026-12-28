/** Rest on a surface: the height a load would rest at, under a point or along a path. */
import { type Polyline, polyline, polylineAt, stations } from './polyline.js';
import { type FitVec3, finite, numberOption } from './spec.js';
import type { SurfaceIndex } from './surface.js';

/** Options for `restHeight`. */
export interface RestOptions {
  /**
   * About where the surface is expected, metres. With it, only surfaces from
   * `near − below` to `near + above` count, so a roof, a mezzanine or the floor
   * under a conveyor is not taken for it. Without it, the highest surface counts.
   */
  near?: number;
  /** How far above `near` a surface may be. Default 0.5 m. */
  above?: number;
  /** How far below `near` a surface may be. Default 0.5 m. */
  below?: number;
  /**
   * The length of the footprint that is cast, metres: a load spans several
   * rollers, so several casts are made along it and the gaps between rollers
   * do not count. Default 0.4. With 0, one cast straight down.
   */
  span?: number;
  /** Casts along the footprint (along each of its two lines when no direction is given). Default 33. */
  casts?: number;
  /**
   * The direction of travel in the plan, [x, z]. With it the footprint is a
   * line along it (it stays between side guides). Without it, a cross: one
   * line along x and one along z.
   */
  direction?: [number, number];
  /**
   * By default the answer is where a flat-bottomed load would rest: on the
   * highest points under it (the upper hull of the heights found along the
   * footprint), which is right on rollers and on a slope. With `quantile`
   * the answer is that quantile of the heights instead (0.5 is the median):
   * use it for a flat, level belt from a noisy scan, where resting on the
   * highest points reads a little high.
   */
  quantile?: number;
}

/** What `restHeight` found. */
export interface RestResult {
  /**
   * The resting height, or null where nothing would carry a load: no surface
   * (in the window given), or one that ends more than a quarter of the
   * footprint away from the point.
   */
  y: number | null;
  /** The share of casts that met a surface, 0 to 1: under 1 over gaps, holes and edges. */
  coverage: number;
  /** Highest minus lowest height found, metres (0 with one or no hit): large over rollers, steps and edges. */
  spread: number;
  /**
   * The share of casts that met only a surface facing down, 0 to 1. Above 0
   * with `y: null`, the model has something here, but only its underside (or
   * triangles wound the wrong way round), and no load rests on that.
   */
  undersides: number;
  /**
   * True when the height found is within 50 mm of the end of the height
   * window (`above`, `below`). It may then belong to something else, such as
   * the level above: look at it, or search a smaller range. Always false
   * without `near`.
   */
  atEdge: boolean;
}

/** How near the end of its height range a height is doubtful, metres. */
const EDGE_BAND = 0.05;

interface Rest {
  near: number | undefined;
  above: number;
  below: number;
  span: number;
  casts: number;
  quantile: number | undefined;
}

/** @internal */
export function restOptions(where: string, o: RestOptions): Rest {
  if (!o || typeof o !== 'object') throw new TypeError(`${where}: options must be an object`);
  const span = numberOption(where, 'span', o.span, 0.4, 0, 100);
  return {
    near: o.near === undefined ? undefined : finite(where, 'near', o.near),
    above: numberOption(where, 'above', o.above, 0.5, 0, 1e6),
    below: numberOption(where, 'below', o.below, 0.5, 0, 1e6),
    span,
    casts: span === 0 ? 1 : Math.round(numberOption(where, 'casts', o.casts, 33, 1, 10_000)),
    quantile: o.quantile === undefined ? undefined : numberOption(where, 'quantile', o.quantile, 0.5, 0, 1),
  };
}

/** The upper hull of the points (f, y), given in order of f, as indices into them. */
function upperHull(f: readonly number[], y: readonly number[], hull: number[]): void {
  hull.length = 0;
  for (let i = 0; i < f.length; i++) {
    while (hull.length >= 2) {
      const a = hull[hull.length - 2]!;
      const b = hull[hull.length - 1]!;
      // Drop b when it lies on or under the line from a to the new point (within 10 µm: heights are single precision).
      if ((f[b]! - f[a]!) * (y[i]! - y[a]!) - (y[b]! - y[a]!) * (f[i]! - f[a]!) >= -1e-5 * (f[i]! - f[a]!)) hull.pop();
      else break;
    }
    hull.push(i);
  }
}

/** A load does not rest on anything steeper than this (about 35°): the flank of a roller is not a support. */
const MAX_SLOPE = 0.7;

/**
 * Drop the ends of a hull that are reached only over a steep edge. The first
 * and last point of a footprint are on the hull whatever their height (the
 * flank of a roller, say); what is left are the points a load can rest on.
 */
function supports(f: readonly number[], y: readonly number[], hull: number[]): void {
  while (hull.length >= 2 && y[hull[1]!]! - y[hull[0]!]! > MAX_SLOPE * (f[hull[1]!]! - f[hull[0]!]!)) hull.shift();
  while (hull.length >= 2 && y[hull[hull.length - 2]!]! - y[hull[hull.length - 1]!]! > MAX_SLOPE * (f[hull[hull.length - 1]!]! - f[hull[hull.length - 2]!]!)) hull.pop();
}

/**
 * The height at f = 0 of a straight edge laid on the supports: where a
 * flat-bottomed load rests. When every support is to one side of the middle
 * (the end of a conveyor, the edge of a hole), the edge is carried on at the
 * slope of the last two, but no further than `reach`: beyond that nothing
 * carries the load, and the answer is null.
 */
function hullAtCentre(f: readonly number[], y: readonly number[], hull: readonly number[], reach: number): number | null {
  const m = hull.length - 1;
  const at = (a: number, b: number): number => (f[b] === f[a] ? Math.max(y[a]!, y[b]!) : y[a]! + ((y[b]! - y[a]!) * (0 - f[a]!)) / (f[b]! - f[a]!));
  // Carried on from the support `v` at the slope of the edge from `w`, when that edge is long enough to have a slope.
  const beyond = (v: number, w: number | undefined): number | null => {
    if (Math.abs(f[v]!) > reach) return null;
    return w !== undefined && Math.abs(f[v]! - f[w]!) >= 0.05 ? at(w, v) : y[v]!;
  };
  if (f[hull[m]!]! < 0) return beyond(hull[m]!, hull[m - 1]);
  if (f[hull[0]!]! > 0) return beyond(hull[0]!, hull[1]);
  let k = 1;
  while (k < m && f[hull[k]!]! < 0) k++;
  return m === 0 ? y[hull[0]!]! : at(hull[k - 1]!, hull[k]!);
}

/** @internal Reused between calls. */
export interface RestScratch {
  f: number[];
  y: number[];
  hull: number[];
}
/** @internal */
export const restScratch = (): RestScratch => ({ f: [], y: [], hull: [] });

const X_AXIS = [1, 0] as const;
const Z_AXIS = [0, 1] as const;

/** @internal The resting height with options already checked. */
export function restAt(index: SurfaceIndex, x: number, z: number, dir: readonly [number, number] | undefined, near: number | undefined, o: Rest, scratch: RestScratch): RestResult {
  const hi = near === undefined ? Infinity : near + o.above;
  const lo = near === undefined ? -Infinity : near - o.below;
  const { f, y, hull } = scratch;
  let best: number | null = null;
  let hits = 0;
  let casts = 0;
  let under = 0;
  let low = Infinity;
  let high = -Infinity;
  const all: number[] = [];
  const spacing = o.casts > 1 ? o.span / (o.casts - 1) : 0;
  for (const d of dir ? [dir] : o.casts > 1 ? [X_AXIS, Z_AXIS] : [X_AXIS]) {
    f.length = 0;
    y.length = 0;
    for (let i = 0; i < o.casts; i++) {
      const at = o.casts > 1 ? (i / (o.casts - 1) - 0.5) * o.span : 0;
      const h = index.down(x + d[0] * at, z + d[1] * at, hi, lo);
      casts++;
      if (h === null) {
        if (index.underside(x + d[0] * at, z + d[1] * at, hi, lo) !== null) under++;
        continue;
      }
      f.push(at);
      y.push(h);
      if (h < low) low = h;
      if (h > high) high = h;
      if (o.quantile !== undefined) all.push(h);
    }
    hits += f.length;
    if (!f.length || o.quantile !== undefined) continue;
    upperHull(f, y, hull);
    supports(f, y, hull);
    if (spacing > 0) {
      // The casts seldom land on the very top of a roller. Climb to it from each support (from those nearest the middle when there are many).
      let from = 0;
      let to = hull.length;
      if (hull.length > 8) {
        let k = 0;
        while (k < hull.length - 1 && f[hull[k]!]! < 0) k++;
        from = Math.max(0, k - 4);
        to = Math.min(hull.length, k + 4);
      }
      for (let n = from; n < to; n++) {
        const v = hull[n]!;
        for (let step = spacing / 4, tries = 0; tries < 5; tries++, step /= 2) {
          for (const sign of [-1, 1]) {
            const at = f[v]! + sign * step;
            const h = index.down(x + d[0] * at, z + d[1] * at, hi, lo);
            if (h !== null && h > y[v]!) {
              f[v] = at;
              y[v] = h;
              if (h > high) high = h;
              break;
            }
          }
        }
      }
      upperHull(f, y, hull);
      supports(f, y, hull);
    }
    const here = hullAtCentre(f, y, hull, o.span / 4);
    if (here !== null && (best === null || here > best)) best = here;
  }
  if (!hits) return { y: null, coverage: 0, spread: 0, undersides: under / casts, atEdge: false };
  if (o.quantile !== undefined) {
    all.sort((a, b) => a - b);
    best = all[Math.min(all.length - 1, Math.round(o.quantile * (all.length - 1)))]!;
  }
  return { y: best, coverage: hits / casts, spread: high - low, undersides: under / casts, atEdge: best !== null && (hi - best <= EDGE_BAND || best - lo <= EDGE_BAND) };
}

function unit(where: string, d: unknown): [number, number] | undefined {
  if (d === undefined) return undefined;
  if (!Array.isArray(d) || d.length !== 2) throw new TypeError(`${where}: direction must be [x, z]`);
  const x = finite(where, 'direction', d[0]);
  const z = finite(where, 'direction', d[1]);
  const h = Math.hypot(x, z);
  if (h === 0) throw new RangeError(`${where}: direction must not be [0, 0]`);
  return [x / h, z / h];
}

/**
 * The height a load would rest at on the model at x, z: the surface straight
 * down, taken over a short footprint so the gaps between rollers do not
 * count. Returns `y: null` where the model has nothing (in the window given).
 */
export function restHeight(index: SurfaceIndex, x: number, z: number, opts: RestOptions = {}): RestResult {
  finite('restHeight', 'x', x);
  finite('restHeight', 'z', z);
  const o = restOptions('restHeight', opts);
  return restAt(index, x, z, unit('restHeight', opts.direction), o.near, o, restScratch());
}

/** Options for `restAlong`. */
export interface RestAlongOptions extends Omit<RestOptions, 'near' | 'direction'> {
  /** Distance between samples along the path, metres. Default 0.25. */
  step?: number;
  /**
   * Where the surface is expected: "path" takes each point's own height (the
   * default), "any" takes the highest surface, a number that height everywhere.
   */
  near?: 'path' | 'any' | number;
}

/** One sample of `restAlong`. */
export interface RestSample extends RestResult {
  /** Distance along the path, metres. */
  s: number;
  /** The path's own point there. */
  point: FitVec3;
  /** The direction of travel in the plan there, [x, z]. */
  tangent: [number, number];
}

/** @internal */
export function restSamples(where: string, index: SurfaceIndex, line: Polyline, opts: RestAlongOptions): RestSample[] {
  const { step: _s, near: nearOpt = 'path', ...rest } = opts;
  const step = numberOption(where, 'step', opts.step, 0.25, 1e-4, 1e6);
  if (nearOpt !== 'path' && nearOpt !== 'any') finite(where, 'near', nearOpt);
  const o = restOptions(where, rest);
  const out: RestSample[] = [];
  const scratch = restScratch();
  let seg = 0;
  for (const s of stations(where, line.length, step)) {
    const at = polylineAt(line, s, seg);
    seg = at.segment;
    const near = nearOpt === 'path' ? at.point[1] : nearOpt === 'any' ? undefined : nearOpt;
    out.push({ s, point: at.point, tangent: at.tangent, ...restAt(index, at.point[0], at.point[2], line.points.length > 1 ? at.tangent : undefined, near, o, scratch) });
  }
  return out;
}

/**
 * The resting height along a path, sampled every `step` metres: for each
 * sample the path's own point, and the model's surface under it (`y`, null
 * where the model has nothing there). The footprint lies along the path.
 */
export function restAlong(index: SurfaceIndex, points: readonly FitVec3[], opts: RestAlongOptions = {}): RestSample[] {
  if (!opts || typeof opts !== 'object') throw new TypeError('restAlong: options must be an object');
  return restSamples('restAlong', index, polyline('restAlong', points), opts);
}
