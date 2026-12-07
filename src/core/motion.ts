/**
 * Point-to-point motion with a trapezoidal velocity profile: accelerate at `accel`
 * up to `speed`, cruise, then decelerate. Short moves never reach full speed.
 */
export interface MotionLimits {
  /** Maximum speed in m/s. */
  speed: number;
  /** Acceleration and deceleration in m/s². */
  accel: number;
}

/** Time in seconds to travel `distance` metres from rest to rest. */
export function travelTime(distance: number, { speed, accel }: MotionLimits): number {
  const d = Math.abs(distance);
  if (d === 0) return 0;
  const accelDist = (speed * speed) / accel; // distance to accelerate and decelerate fully
  if (d <= accelDist) return 2 * Math.sqrt(d / accel);
  return d / speed + speed / accel;
}

/** Distance covered `t` seconds into a rest-to-rest move of `distance` metres. */
export function travelledAt(distance: number, t: number, limits: MotionLimits): number {
  const d = Math.abs(distance);
  const total = travelTime(d, limits);
  if (t <= 0 || d === 0) return 0;
  if (t >= total) return d;
  const { speed, accel } = limits;
  const accelDist = (speed * speed) / accel;
  if (d <= accelDist) {
    // Triangular profile.
    const half = total / 2;
    if (t <= half) return 0.5 * accel * t * t;
    const r = total - t;
    return d - 0.5 * accel * r * r;
  }
  const ta = speed / accel;
  if (t <= ta) return 0.5 * accel * t * t;
  const cruiseEnd = total - ta;
  if (t <= cruiseEnd) return 0.5 * speed * ta + speed * (t - ta);
  const r = total - t;
  return d - 0.5 * accel * r * r;
}

/**
 * A one-axis mover (a shuttle along its rail, a lift on its mast). It is always
 * either at rest or executing one move; its position at any time can be queried
 * for rendering.
 */
export class Mover {
  private from: number;
  private to: number;
  private t0 = 0;
  private duration = 0;

  constructor(
    position: number,
    readonly limits: MotionLimits,
  ) {
    this.from = position;
    this.to = position;
  }

  /** Start a move at time `now`; returns the move's duration in seconds. */
  start(now: number, target: number): number {
    this.from = this.positionAt(now);
    this.to = target;
    this.t0 = now;
    this.duration = travelTime(target - this.from, this.limits);
    return this.duration;
  }

  /** The target of the current (or last) move. */
  get target(): number {
    return this.to;
  }

  isMoving(now: number): boolean {
    return now < this.t0 + this.duration;
  }

  positionAt(now: number): number {
    const dist = this.to - this.from;
    if (dist === 0) return this.to;
    const covered = travelledAt(dist, now - this.t0, this.limits);
    return this.from + Math.sign(dist) * covered;
  }
}
