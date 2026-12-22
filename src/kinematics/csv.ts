// A motion as CSV, one row per sample, for robot programming and offline tools.
import type { KinematicArm } from './arm.js';
import { KinematicsError } from './arm.js';
import { quaternionOf, rpyOf } from './math.js';
import type { Motion } from './motion.js';

/** Options of `trajectoryCsv`. */
export interface TrajectoryCsvOptions {
  /** Joint and roll-pitch-yaw angles in `deg` (default) or `rad`. */
  angles?: 'deg' | 'rad';
  /** Decimal places. Default 6. */
  digits?: number;
}

/**
 * A motion as CSV: one row per sample with the time, the six joint angles,
 * the tool position (metres, arm base frame), its direction as a unit
 * quaternion (w, x, y, z) and as roll, pitch and yaw (fixed X, Y, Z axes),
 * and the phase the sample is in. Columns:
 * `t_s,q1_deg,…,q6_deg,x_m,y_m,z_m,qw,qx,qy,qz,roll_deg,pitch_deg,yaw_deg,phase`
 * (`_rad` with `angles: "rad"`). Lines end with `\n`.
 */
export function trajectoryCsv(arm: KinematicArm, motion: Motion, opts: TrajectoryCsvOptions = {}): string {
  const unit = opts.angles ?? 'deg';
  if (unit !== 'deg' && unit !== 'rad') throw new KinematicsError(`trajectoryCsv: angles must be "deg" or "rad", got ${JSON.stringify(unit)}`, 'invalid');
  const digits = opts.digits ?? 6;
  if (!(Number.isInteger(digits) && digits >= 0 && digits <= 12)) throw new KinematicsError(`trajectoryCsv: digits must be a whole number from 0 to 12, got ${digits}`, 'invalid');
  if (!motion || !Array.isArray(motion.samples)) throw new KinematicsError('trajectoryCsv: motion must have samples (from moveJoints, moveLinear or pickAndPlace)', 'invalid');
  const k = unit === 'deg' ? 180 / Math.PI : 1;
  const f = (x: number) => {
    const s = x.toFixed(digits);
    return /^-0\.?0*$/.test(s) ? s.slice(1) : s;
  };
  const phaseAt = (t: number) => {
    let name = '';
    for (const p of motion.phases) if (t >= p.start - 1e-12) name = p.name;
    return name;
  };
  const head = ['t_s', ...[1, 2, 3, 4, 5, 6].map((i) => `q${i}_${unit}`), 'x_m', 'y_m', 'z_m', 'qw', 'qx', 'qy', 'qz', `roll_${unit}`, `pitch_${unit}`, `yaw_${unit}`, 'phase'];
  const rows = [head.join(',')];
  for (const s of motion.samples) {
    const pose = arm.forward(s.q);
    const quat = quaternionOf(pose.rotation);
    const rpy = rpyOf(pose.rotation);
    const phase = phaseAt(s.t);
    rows.push([f(s.t), ...s.q.map((x) => f(x * k)), ...pose.position.map(f), ...quat.map(f), ...rpy.map((x) => f(x * k)), /[",\n]/.test(phase) ? `"${phase.replace(/"/g, '""')}"` : phase].join(','));
  }
  return `${rows.join('\n')}\n`;
}
