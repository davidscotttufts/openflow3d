import { DEG, type Pose, type Vec3, vec3 } from './math.js';

/**
 * A 3D polyline with a precomputed length table. Arcs are sampled every 3° or less,
 * so `pointAt` is off the true arc by at most r·(1 − cos 1.5°): 0.34 mm per
 * metre of radius (1.7 mm on a 5 m sorter bend).
 */
export class Path {
  readonly points: readonly Vec3[];
  /** Cumulative distance at each point; cum[0] = 0. */
  private readonly cum: Float64Array;
  readonly length: number;

  constructor(points: Vec3[]) {
    if (!Array.isArray(points) || points.length < 2) throw new Error('Path needs at least two points');
    points.forEach((p, i) => {
      if (!(p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z))) throw new Error(`Path point ${i} must have finite x, y, z, got ${JSON.stringify(p)}`);
    });
    this.points = points;
    this.cum = new Float64Array(points.length);
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1] as Vec3;
      const b = points[i] as Vec3;
      this.cum[i] = (this.cum[i - 1] as number) + Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    }
    this.length = this.cum[points.length - 1] as number;
    if (!(this.length > 0)) throw new Error('Path has zero length');
  }

  /** Start building a path at `start`, heading `headingDeg` degrees from +x toward +z. */
  static from(start: Vec3, headingDeg = 0): PathBuilder {
    finite('Path.from: heading', headingDeg);
    if (!start || typeof start !== 'object') throw new TypeError(`Path.from: start must be a point { x, y, z }, got ${start}`);
    return new PathBuilder(start, headingDeg * DEG);
  }

  /** A straight path between two points. */
  static line(a: Vec3, b: Vec3): Path {
    return new Path([{ ...a }, { ...b }]);
  }

  get start(): Vec3 {
    return this.points[0] as Vec3;
  }

  get end(): Vec3 {
    return this.points[this.points.length - 1] as Vec3;
  }

  /** Unit direction of travel at distance `s` along the path. */
  tangentAt(s: number, out: Vec3 = vec3()): Vec3 {
    const p = this.pointAt(s, { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 });
    const c = Math.cos(p.pitch);
    out.x = Math.cos(p.yaw) * c;
    out.y = Math.sin(p.pitch);
    out.z = Math.sin(p.yaw) * c;
    return out;
  }

  /**
   * Position and heading at distance `s` along the path (clamped to [0, length]), written into `out` if given.
   * The heading is the direction of the polyline segment at `s`, so on an arc it is
   * the chord's: up to 1.5° off the true tangent (a 90° arc ends at 88.5°). The
   * builder's `headingDeg` is exact.
   */
  pointAt(s: number, out: Pose = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 }): Pose {
    if (s !== s) throw new RangeError('Path.pointAt: distance is NaN');
    const cum = this.cum;
    const n = this.points.length;
    const d = s <= 0 ? 0 : s >= this.length ? this.length : s;
    // Binary search for the segment containing d.
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if ((cum[mid] as number) <= d) lo = mid;
      else hi = mid;
    }
    const a = this.points[lo] as Vec3;
    const b = this.points[hi] as Vec3;
    const segLen = (cum[hi] as number) - (cum[lo] as number);
    const f = segLen > 0 ? (d - (cum[lo] as number)) / segLen : 0;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    out.x = a.x + dx * f;
    out.y = a.y + dy * f;
    out.z = a.z + dz * f;
    if (segLen > 0) {
      out.yaw = Math.atan2(dz, dx);
      out.pitch = Math.atan2(dy, Math.hypot(dx, dz));
      return out;
    }
    // A zero-length segment (a path ending in straight(0)): head the way the last real segment goes.
    let k = lo;
    while (k > 0 && (cum[k] as number) === (cum[k - 1] as number)) k--;
    const p = this.points[Math.max(0, k - 1)] as Vec3;
    const q = this.points[Math.max(1, k)] as Vec3;
    out.yaw = Math.atan2(q.z - p.z, q.x - p.x);
    out.pitch = Math.atan2(q.y - p.y, Math.hypot(q.x - p.x, q.z - p.z));
    return out;
  }
}

/** Fluent builder: chain straights, arcs and climbs, then `build()`. */
/** Largest turn one `arc` may make, in degrees (ten full turns; the scenario validator uses the same limit). */
const MAX_ARC_DEGREES = 3600;

export class PathBuilder {
  private readonly pts: Vec3[];
  private heading: number;
  private cur: Vec3;

  constructor(start: Vec3, heading: number) {
    finite('Path.from: start.x', start.x);
    finite('Path.from: start.y', start.y);
    finite('Path.from: start.z', start.z);
    finite('Path.from: heading', heading);
    this.cur = { ...start };
    this.pts = [{ ...start }];
    this.heading = heading;
  }

  /** Current end point of the path being built. */
  get position(): Vec3 {
    return { ...this.cur };
  }

  /** Current heading in degrees. */
  get headingDeg(): number {
    return this.heading / DEG;
  }

  /** Go straight for `length` metres. */
  straight(length: number): this {
    return this.climb(length, 0);
  }

  /** Go straight for `length` metres (measured horizontally) while rising `rise` metres. */
  climb(length: number, rise: number): this {
    finite('straight/climb: length', length);
    finite('climb: rise', rise);
    if (length < 0) throw new Error(`straight/climb: length must be ≥ 0 (turn with arc to go the other way), got ${length}`);
    const c = this.cur;
    this.cur = vec3(c.x + Math.cos(this.heading) * length, c.y + rise, c.z + Math.sin(this.heading) * length);
    this.pts.push({ ...this.cur });
    return this;
  }

  /**
   * Turn along a circular arc of `radius` metres through `angleDeg` degrees.
   * Positive angles turn from +x toward +z; negative angles turn the other way.
   * With `rise`, the arc climbs (or falls) that many metres on the way: a
   * spiral conveyor is one arc of several turns, e.g. `arc(1.2, 3 * 360, 6)`.
   */
  arc(radius: number, angleDeg: number, rise = 0): this {
    if (!(Number.isFinite(radius) && radius > 0)) throw new Error(`arc: radius must be a positive finite number, got ${radius}`);
    finite('arc: angle', angleDeg);
    finite('arc: rise', rise);
    if (Math.abs(angleDeg) > MAX_ARC_DEGREES)
      throw new RangeError(`arc: angle must be at most ${MAX_ARC_DEGREES}° (${MAX_ARC_DEGREES / 360} full turns) either way, got ${angleDeg}; split a longer spiral into several arcs`);
    const theta = angleDeg * DEG;
    const sign = Math.sign(theta) || 1;
    const h = this.heading;
    const p = this.cur;
    // Centre of the turn, perpendicular to the heading on the turning side.
    const cx = p.x - sign * radius * Math.sin(h);
    const cz = p.z + sign * radius * Math.cos(h);
    const steps = Math.max(2, Math.ceil(Math.abs(angleDeg) / 3));
    for (let i = 1; i <= steps; i++) {
      const phi = (theta * i) / steps;
      const a = h + phi;
      this.cur = vec3(cx + sign * radius * Math.sin(a), p.y + (rise * i) / steps, cz - sign * radius * Math.cos(a));
      this.pts.push({ ...this.cur });
    }
    this.heading = h + theta;
    return this;
  }

  /** Go straight to an absolute point (the heading becomes the direction of travel). */
  to(point: Vec3): this {
    finite('to: x', point.x);
    finite('to: y', point.y);
    finite('to: z', point.z);
    const c = this.cur;
    const dx = point.x - c.x;
    const dz = point.z - c.z;
    if (dx !== 0 || dz !== 0) this.heading = Math.atan2(dz, dx);
    this.cur = { ...point };
    this.pts.push({ ...point });
    return this;
  }

  build(): Path {
    return new Path(this.pts);
  }
}

function finite(what: string, v: number): void {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${what} must be a finite number, got ${v}`);
}
