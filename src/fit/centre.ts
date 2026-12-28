/** Centre in guides: where the middle between a conveyor's two sides is, beside a point or along a path. */
import { polyline, polylineAt, stations } from './polyline.js';
import { type FitVec3, finite, numberOption, pointOf } from './spec.js';
import type { SurfaceIndex } from './surface.js';

/** Options for `guideCentre`. */
export interface CentreOptions {
  /** Heights above the point at which to look for the sides, metres, lowest and highest. Default [0.02, 0.1]: over the rollers, under the top of a low guide. */
  heights?: [number, number];
  /** How far to each side to look, metres. Default 1.5. */
  reach?: number;
  /** Rays to each side, spread over the heights and a little along the path. Default 5. */
  rays?: number;
  /** Length along the path over which the rays are spread, metres. Default 0.2. */
  span?: number;
  /**
   * The widest a conveyor here can be, metres. Sides further apart than this
   * are not its own guides (a wall, the next line beside a lane without
   * guides): `width` still says how far apart they are, `offset` and `move`
   * are null. Default: no limit.
   */
  maxWidth?: number;
}

/** What `guideCentre` found. */
export interface CentreResult {
  /** Distance from the point to the side on the left of travel, metres; null when none was found within reach. */
  left: number | null;
  /** The same on the right. */
  right: number | null;
  /** The clear width between the sides, or null when one is missing. */
  width: number | null;
  /**
   * How far the point is from the middle, metres: move it this far to its
   * right to centre it (negative: to its left). Null when a side is missing or
   * they are further apart than `maxWidth`.
   */
  offset: number | null;
  /** The move that centres the point, in the plan: [x, 0, z]. Null when `offset` is. */
  move: FitVec3 | null;
}

interface Centre {
  lo: number;
  hi: number;
  reach: number;
  rays: number;
  span: number;
  maxWidth: number;
}

/** @internal */
export function centreOptions(where: string, o: CentreOptions): Centre {
  if (!o || typeof o !== 'object') throw new TypeError(`${where}: options must be an object`);
  let lo = 0.02;
  let hi = 0.1;
  if (o.heights !== undefined) {
    if (!Array.isArray(o.heights) || o.heights.length !== 2) throw new TypeError(`${where}: heights must be [lowest, highest]`);
    lo = numberOption(where, 'heights[0]', o.heights[0], lo, -1e3, 1e3);
    hi = numberOption(where, 'heights[1]', o.heights[1], hi, lo, 1e3);
  }
  return { lo, hi, reach: numberOption(where, 'reach', o.reach, 1.5, 1e-3, 1e4), rays: Math.round(numberOption(where, 'rays', o.rays, 5, 1, 1000)), span: numberOption(where, 'span', o.span, 0.2, 0, 100), maxWidth: numberOption(where, 'maxWidth', o.maxWidth, Infinity, 1e-3, 1e4) };
}

const median = (v: number[]): number => {
  v.sort((a, b) => a - b);
  return v.length % 2 ? v[(v.length - 1) / 2]! : (v[v.length / 2 - 1]! + v[v.length / 2]!) / 2;
};

/** @internal */
export function centreAt(index: SurfaceIndex, point: FitVec3, tangent: readonly [number, number], o: Centre): CentreResult {
  // Right of travel with +Y up: tangent × up.
  const rx = -tangent[1];
  const rz = tangent[0];
  const sides: (number | null)[] = [];
  for (const sign of [-1, 1]) {
    const found: number[] = [];
    for (let i = 0; i < o.rays; i++) {
      const f = o.rays === 1 ? 0.5 : i / (o.rays - 1);
      const along = (f - 0.5) * o.span;
      const hit = index.ray([point[0] + tangent[0] * along, point[1] + o.lo + (o.hi - o.lo) * f, point[2] + tangent[1] * along], [rx * sign, 0, rz * sign], o.reach);
      if (hit) found.push(hit.distance);
    }
    // A side is there when most rays met it: one ray that slips through a slot does not move it.
    sides.push(found.length * 2 > o.rays ? median(found) : null);
  }
  const [left, right] = sides as [number | null, number | null];
  if (left === null || right === null) return { left, right, width: null, offset: null, move: null };
  if (left + right > o.maxWidth) return { left, right, width: left + right, offset: null, move: null };
  const offset = (right - left) / 2;
  return { left, right, width: left + right, offset, move: [rx * offset, 0, rz * offset] };
}

/**
 * The middle between the two sides of a conveyor at a point: rays go out
 * level to the left and to the right of travel, a little above the point, and
 * the nearest side each way is measured. `point` should lie on the conveying
 * surface and between the sides; `direction` is the direction of travel in
 * the plan, [x, z].
 */
export function guideCentre(index: SurfaceIndex, point: FitVec3, direction: [number, number], opts: CentreOptions = {}): CentreResult {
  const p = pointOf('guideCentre', 'point', point);
  if (!Array.isArray(direction) || direction.length !== 2) throw new TypeError('guideCentre: direction must be [x, z]');
  const dx = finite('guideCentre', 'direction', direction[0]);
  const dz = finite('guideCentre', 'direction', direction[1]);
  const h = Math.hypot(dx, dz);
  if (h === 0) throw new RangeError('guideCentre: direction must not be [0, 0]');
  return centreAt(index, p, [dx / h, dz / h], centreOptions('guideCentre', opts));
}

/** Options for `centreAlong`. */
export interface CentreAlongOptions extends CentreOptions {
  /** Distance between samples along the path, metres. Default 0.25. */
  step?: number;
}

/** One sample of `centreAlong`. */
export interface CentreSample extends CentreResult {
  /** Distance along the path, metres. */
  s: number;
  /** The path's own point there. */
  point: FitVec3;
  /** The centred point: the path's point moved to the middle. Null when `offset` is. */
  centre: FitVec3 | null;
}

/**
 * The middle between the sides along a path, sampled every `step` metres.
 * The path's heights should be the conveying surface (use `fitHeights` or
 * `restAlong` first when they are not).
 */
export function centreAlong(index: SurfaceIndex, points: readonly FitVec3[], opts: CentreAlongOptions = {}): CentreSample[] {
  if (!opts || typeof opts !== 'object') throw new TypeError('centreAlong: options must be an object');
  const { step: _s, ...rest } = opts;
  const step = numberOption('centreAlong', 'step', opts.step, 0.25, 1e-4, 1e6);
  const o = centreOptions('centreAlong', rest);
  const line = polyline('centreAlong', points);
  if (line.points.length < 2) throw new RangeError('centreAlong: a path needs two different points');
  const out: CentreSample[] = [];
  let seg = 0;
  for (const s of stations('centreAlong', line.length, step)) {
    const at = polylineAt(line, s, seg);
    seg = at.segment;
    const c = centreAt(index, at.point, at.tangent, o);
    out.push({ s, point: at.point, ...c, centre: c.move ? [at.point[0] + c.move[0], at.point[1], at.point[2] + c.move[2]] : null });
  }
  return out;
}
