// What a driver gives at a time: a pure function of the time and the signals.
import { add, norm, scale, sub } from './math.js';
import type { RigDriver, RigKeysDriver, RigPathDriver, RigVec3 } from './spec.js';

/** Named numbers from outside: a simulation's state, a timeline's values, a slider. */
export type RigSignals = Readonly<Record<string, number | undefined>> | ReadonlyMap<string, number>;

/** The signal `name`, or undefined when it is not given or is not a finite number. */
export function signalValue(signals: RigSignals | undefined, name: string): number | undefined {
  if (!signals) return undefined;
  const v = signals instanceof Map ? signals.get(name) : Object.hasOwn(signals, name) ? (signals as Record<string, number | undefined>)[name] : undefined;
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/** A keyframed track at `t`: the nearest key's value outside the keys, and a line or a step between two. */
export function keysValue(driver: Pick<RigKeysDriver, 'keys' | 'curve' | 'loop'>, t: number): number {
  const keys = driver.keys;
  const loop = driver.loop;
  const at = loop !== undefined && loop > 0 ? ((t % loop) + loop) % loop : t;
  if (!(at > keys[0]![0])) return keys[0]![1];
  const end = keys[keys.length - 1]!;
  if (at >= end[0]) return end[1];
  // The last key at or before `at`.
  let lo = 0;
  let hi = keys.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (keys[mid]![0] <= at) lo = mid;
    else hi = mid;
  }
  const a = keys[lo]!;
  const b = keys[hi]!;
  if (driver.curve === 'step' || !(b[0] > a[0])) return a[1];
  // As a weighted mean, not a[1] + (b[1] − a[1]) × f: the difference of two very large values is not a finite number.
  const f = (at - a[0]) / (b[0] - a[0]);
  return a[1] * (1 - f) + b[1] * f;
}

/** The length of the polyline through `points`, in metres. */
export function pathLength(points: readonly RigVec3[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += norm(sub(points[i]!, points[i - 1]!));
  return total;
}

/** The point `distance` metres along the polyline through `points`; its ends beyond them. */
export function pathPoint(points: readonly RigVec3[], distance: number): RigVec3 {
  let left = distance;
  if (!(left > 0)) return [...points[0]!];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const d = sub(points[i]!, a);
    const len = norm(d);
    if (left <= len && len > 0) return add(a, scale(d, left / len));
    left -= len;
  }
  return [...points[points.length - 1]!];
}

/**
 * What a driver gives at time `t` with these signals, before the joint's
 * limits. `undefined` when it reads a signal that is not there (`missing`
 * then names it): the joint keeps its rest value. A signal whose scaled
 * value is not a finite number (a scale of 1e308, say) counts as not there.
 * The value given is always a finite number.
 */
export function driverValue(driver: RigDriver, t: number, signals?: RigSignals): { value: number | undefined; missing?: string } {
  switch (driver.type) {
    case 'constant':
      return { value: driver.value };
    case 'keys': {
      const v = keysValue(driver, t);
      // Keys are finite numbers in a valid rig; a time that is not gives none.
      return { value: Number.isFinite(v) ? v : undefined };
    }
    case 'signal': {
      const s = signalValue(signals, driver.signal);
      if (s === undefined) return { value: undefined, missing: driver.signal };
      let v = s * (driver.scale ?? 1) + (driver.offset ?? 0);
      if (!Number.isFinite(v)) return { value: undefined, missing: driver.signal };
      if (driver.min !== undefined && v < driver.min) v = driver.min;
      if (driver.max !== undefined && v > driver.max) v = driver.max;
      return { value: v };
    }
    case 'path':
      return driverValue((driver as RigPathDriver).from, t, signals);
  }
}
