// Rest-to-rest motion profiles along one axis: trapezoidal (velocity and
// acceleration limited) and S-curve (jerk limited too), as their shortest
// time or stretched to a longer one.

/** The shape of a move: `trapezoid` (speed and acceleration limits) or `s-curve` (jerk limited too). */
export type ProfileKind = 'trapezoid' | 's-curve';

/** Limits of a profile: speed, acceleration and (for an S-curve) jerk, all above 0. */
export interface ProfileLimits {
  velocity: number;
  acceleration: number;
  jerk?: number;
}

/** Position, speed and acceleration at a moment of a profile. */
export interface ProfileState {
  p: number;
  v: number;
  a: number;
}

interface Segment {
  t0: number;
  dt: number;
  p0: number;
  v0: number;
  a0: number;
  j: number;
}

/** A rest-to-rest move of `distance` (0 or more) that takes `duration` seconds. */
export class Profile {
  private constructor(
    readonly kind: ProfileKind,
    readonly distance: number,
    readonly duration: number,
    /** The highest speed reached. */
    readonly peakVelocity: number,
    private readonly segments: Segment[],
  ) {}

  /** Position, speed and acceleration at time `t` (clamped to [0, duration]). */
  at(t: number): ProfileState {
    if (!(t > 0) || this.duration === 0) return { p: 0, v: 0, a: 0 };
    if (t >= this.duration) return { p: this.distance, v: 0, a: 0 };
    let s = this.segments[0]!;
    for (const x of this.segments) {
      if (x.t0 > t) break;
      s = x;
    }
    const u = t - s.t0;
    return { p: s.p0 + s.v0 * u + (s.a0 * u * u) / 2 + (s.j * u * u * u) / 6, v: s.v0 + s.a0 * u + (s.j * u * u) / 2, a: s.a0 + s.j * u };
  }

  /**
   * The shortest move of `distance` within `limits`, or, with `duration`
   * (no shorter than the shortest), the same kind of move stretched to take
   * exactly that long by lowering its top speed.
   */
  static make(kind: ProfileKind, distance: number, limits: ProfileLimits, duration?: number): Profile {
    checkMove('Profile', kind, distance, limits);
    const { velocity: V, acceleration: A } = limits;
    const min = Profile.minTime(kind, distance, limits);
    if (duration !== undefined && !(Number.isFinite(duration) && duration >= min - 1e-12)) throw new RangeError(`Profile: duration ${duration} s is shorter than the shortest move (${min} s)`);
    const T = duration === undefined ? min : Math.max(min, duration);
    if (distance === 0) return new Profile(kind, 0, T, 0, [{ t0: 0, dt: T, p0: 0, v0: 0, a0: 0, j: 0 }]);
    const parts: { dt: number; a: number; j: number }[] = [];
    let peak: number;
    if (kind === 'trapezoid') {
      // Top speed v with v·T − v²/A = D.
      peak = T === min ? Math.min(V, Math.sqrt(distance * A)) : (A * T - Math.sqrt(Math.max(0, A * A * T * T - 4 * A * distance))) / 2;
      const ta = peak / A;
      const cruise = Math.max(0, T - 2 * ta);
      parts.push({ dt: ta, a: A, j: 0 }, { dt: cruise, a: 0, j: 0 }, { dt: ta, a: -A, j: 0 });
    } else {
      const J = limits.jerk!;
      const vNoCruise = peakWithoutCruise(distance, A, J);
      const vTop = Math.min(V, vNoCruise);
      if (T === min) peak = vTop;
      else {
        // ta(v) + D/v falls as v rises: find the v that gives T.
        let lo = 0;
        let hi = vTop;
        for (let i = 0; i < 200; i++) {
          const mid = (lo + hi) / 2;
          if (accelTime(mid, A, J) + distance / mid > T) lo = mid;
          else hi = mid;
        }
        peak = hi;
      }
      const up = accelParts(peak, A, J);
      const ta = accelTime(peak, A, J);
      const cruise = Math.max(0, T - 2 * ta);
      parts.push(...up, { dt: cruise, a: 0, j: 0 }, ...up.map((p) => ({ dt: p.dt, a: -p.a, j: -p.j })));
    }
    // Integrate the parts into segments with their starting state.
    const segs: Segment[] = [];
    let t = 0;
    let p = 0;
    let v = 0;
    let lastA = 0;
    let lastJ = 0;
    let lastDt = 0;
    for (const part of parts) {
      if (part.dt <= 0) continue;
      // Trapezoid parts set the acceleration; S-curve parts carry it on from the end of the last part.
      const a0 = kind === 'trapezoid' ? part.a : segs.length ? lastA + lastJ * lastDt : 0;
      segs.push({ t0: t, dt: part.dt, p0: p, v0: v, a0, j: part.j });
      const u = part.dt;
      p += v * u + (a0 * u * u) / 2 + (part.j * u * u * u) / 6;
      v += a0 * u + (part.j * u * u) / 2;
      t += u;
      lastA = a0;
      lastJ = part.j;
      lastDt = u;
    }
    return new Profile(kind, distance, T, peak, segs);
  }

  /** The shortest time for a rest-to-rest move of `distance` within `limits`. */
  static minTime(kind: ProfileKind, distance: number, limits: ProfileLimits): number {
    checkMove('Profile.minTime', kind, distance, limits);
    const { velocity: V, acceleration: A } = limits;
    if (distance <= 0) return 0;
    if (kind === 'trapezoid') return distance >= (V * V) / A ? distance / V + V / A : 2 * Math.sqrt(distance / A);
    const J = limits.jerk!;
    const v = Math.min(V, peakWithoutCruise(distance, A, J));
    return accelTime(v, A, J) + distance / v;
  }
}

/** A move's kind, distance and limits, or an error naming the bad one (`where` is the method). */
function checkMove(where: string, kind: ProfileKind, distance: number, limits: ProfileLimits): void {
  if (!(Number.isFinite(distance) && distance >= 0)) throw new RangeError(`${where}: distance must be a finite number, 0 or more, got ${distance}`);
  if (!limits || typeof limits !== 'object') throw new RangeError(`${where}: limits must be an object { velocity, acceleration, jerk? }, got ${limits === null ? 'null' : typeof limits}`);
  const { velocity: V, acceleration: A } = limits;
  if (!(V > 0 && Number.isFinite(V))) throw new RangeError(`${where}: velocity limit must be a number above 0, got ${V}`);
  if (!(A > 0 && Number.isFinite(A))) throw new RangeError(`${where}: acceleration limit must be a number above 0, got ${A}`);
  if (kind === 's-curve' && !(limits.jerk !== undefined && limits.jerk > 0 && Number.isFinite(limits.jerk))) throw new RangeError(`${where}: an S-curve needs a jerk limit above 0, got ${limits.jerk}`);
  if (kind !== 'trapezoid' && kind !== 's-curve') throw new RangeError(`${where}: kind must be "trapezoid" or "s-curve", got ${JSON.stringify(kind)}`);
}

/** Time to speed up from 0 to `v` with a jerk-limited profile. */
function accelTime(v: number, A: number, J: number): number {
  return v >= (A * A) / J ? v / A + A / J : 2 * Math.sqrt(v / J);
}

/** The constant-jerk parts that take speed from 0 to `v`. */
function accelParts(v: number, A: number, J: number): { dt: number; a: number; j: number }[] {
  if (v >= (A * A) / J) {
    const tj = A / J;
    return [{ dt: tj, a: 0, j: J }, { dt: v / A - A / J, a: A, j: 0 }, { dt: tj, a: A, j: -J }];
  }
  const tj = Math.sqrt(v / J);
  return [{ dt: tj, a: 0, j: J }, { dt: tj, a: J * tj, j: -J }];
}

/** The top speed of a jerk-limited move of `D` that speeds up and slows straight down (no cruise). */
function peakWithoutCruise(D: number, A: number, J: number): number {
  // D = v · ta(v). With the full acceleration reached: v² / A + v A / J = D.
  const v = (-(A * A) / J + Math.sqrt((A * A * A * A) / (J * J) + 4 * A * D)) / 2;
  if (v >= (A * A) / J) return v;
  // Otherwise D = 2 v^1.5 / √J.
  return Math.cbrt(((D * D) * J) / 4);
}
