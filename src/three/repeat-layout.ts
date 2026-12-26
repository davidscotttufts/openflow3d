// Where the copies of a model go when it is repeated along a path: plain
// numbers, no three.js. `repeat.ts` draws them.

/** A point: x, y, z in metres. */
export type RepeatPoint = [number, number, number];

/**
 * What to do with the stretch of path that is left when the path is not a
 * whole number of modules long:
 * - "stretch": use the nearest whole number of modules and make each a little
 *   longer or shorter, so they end exactly where the path ends;
 * - "stop": place the whole modules that fit and leave the rest of the path bare;
 * - "cut": place one more module and cut it off where the path ends.
 */
export type RepeatRemainder = 'stretch' | 'stop' | 'cut';

/** The remainder choices, in the order of the docs. */
export const REPEAT_REMAINDERS = ['stretch', 'stop', 'cut'] as const;

/** Sizes a repeat refuses to go past. */
export const REPEAT_LIMITS = {
  /** Copies along one path. */
  maxModules: 100_000,
  /** Points of one path. */
  maxPoints: 100_000,
} as const;

/** Options for `repeatAlong`. */
export interface RepeatOptions {
  /** Distance along the path from one copy to the next, metres. */
  every: number;
  /**
   * The length of one copy along the path, metres. Default: `every`, so the
   * copies join end to end (conveyor modules). Shorter than `every`, the copies
   * stand apart (legs, lamps) and keep their size.
   */
  length?: number;
  /** What to do with what is left at the end. Default "stretch". */
  remainder?: RepeatRemainder;
  /**
   * The most a copy may be stretched or squeezed, as a share of its length.
   * Default 0.1 (10%). When "stretch" would need more, the layout uses "cut"
   * instead and says so in `remainder`.
   */
  maxStretch?: number;
  /** Start and end of the stretch to fill, metres along the path. Default: the whole path. */
  from?: number;
  to?: number;
}

/** One copy. */
export interface RepeatPlacement {
  /** 0, 1, 2, … along the path. */
  index: number;
  /** Where the copy starts, metres along the path. */
  s: number;
  /** The start point of the copy: the model's start goes here. */
  position: RepeatPoint;
  /** Heading in radians about +Y, as three.js turns: 0 is along +X, a quarter turn is along −Z. */
  yaw: number;
  /** Climb in radians: positive goes up along the direction of travel. */
  pitch: number;
  /** The copy's scale along its length (1: as the model is). */
  scale: number;
  /** The share of the copy that is kept, from its start: 1, or less for a last copy that is cut off. */
  cut: number;
}

/** What `repeatAlong` worked out. */
export interface RepeatLayout {
  placements: RepeatPlacement[];
  /** Distance along the path from one copy to the next as used, metres (`every`, or a little more or less with "stretch"). */
  pitch: number;
  /** The remainder rule that was used: "cut" when "stretch" was asked for but would pass `maxStretch`. */
  remainder: RepeatRemainder;
  /** Metres of the stretch left without a copy at its end ("stop" only; else 0). */
  bare: number;
  /** The length of the stretch that was filled, metres. */
  span: number;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function measure(points: readonly RepeatPoint[]): { pts: RepeatPoint[]; at: number[]; length: number } {
  if (!Array.isArray(points) || points.length < 2) throw new TypeError('repeatAlong: points must be a list of at least two [x, y, z]');
  if (points.length > REPEAT_LIMITS.maxPoints) throw new RangeError(`repeatAlong: ${points.length} points; at most ${REPEAT_LIMITS.maxPoints}`);
  const pts: RepeatPoint[] = [];
  const at: number[] = [];
  let length = 0;
  points.forEach((p, i) => {
    if (!Array.isArray(p) || p.length !== 3 || !p.every(isNum)) throw new TypeError(`repeatAlong: points[${i}] must be [x, y, z] of finite numbers`);
    const [x, y, z] = p as RepeatPoint;
    const last = pts[pts.length - 1];
    if (last) {
      const d = Math.hypot(x - last[0], y - last[1], z - last[2]);
      if (d === 0) return;
      length += d;
    }
    pts.push([x, y, z]);
    at.push(length);
  });
  if (pts.length < 2 || !Number.isFinite(length)) throw new RangeError('repeatAlong: the path needs two different points and a finite length');
  return { pts, at, length };
}

function pointAt(m: { pts: RepeatPoint[]; at: number[] }, s: number, hint: { i: number }): RepeatPoint {
  const { pts, at } = m;
  let i = hint.i;
  while (i > 0 && at[i]! > s) i--;
  while (i < pts.length - 2 && at[i + 1]! < s) i++;
  hint.i = i;
  const a = pts[i]!;
  const b = pts[i + 1]!;
  const f = Math.min(1, Math.max(0, (s - at[i]!) / (at[i + 1]! - at[i]!)));
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

/**
 * Where to put copies of a module along a path, every `every` metres,
 * following its bends and slopes. Each copy runs straight from its own start
 * point on the path to the next copy's: on a bend it is a chord, and when the
 * copies join end to end it is scaled to that chord so no gap opens. Copies
 * stay upright (they turn and climb with the path, and do not bank).
 *
 * A pure function of its arguments: the same path and options give the same
 * placements.
 */
export function repeatAlong(points: readonly RepeatPoint[], opts: RepeatOptions): RepeatLayout {
  if (!opts || typeof opts !== 'object') throw new TypeError('repeatAlong: options must be an object with `every`');
  const { every } = opts;
  if (!isNum(every) || !(every > 0)) throw new RangeError('repeatAlong: every must be a number of metres over 0');
  const length = opts.length ?? every;
  if (!isNum(length) || !(length > 0)) throw new RangeError('repeatAlong: length must be a number of metres over 0');
  const asked = opts.remainder ?? 'stretch';
  if (!(REPEAT_REMAINDERS as readonly string[]).includes(asked)) throw new RangeError(`repeatAlong: remainder must be one of ${REPEAT_REMAINDERS.join(', ')}`);
  const maxStretch = opts.maxStretch ?? 0.1;
  if (!isNum(maxStretch) || maxStretch < 0 || maxStretch > 1) throw new RangeError('repeatAlong: maxStretch must be from 0 to 1');
  const m = measure(points);
  const from = opts.from ?? 0;
  const to = opts.to ?? m.length;
  if (!isNum(from) || !isNum(to) || from < 0 || to > m.length + 1e-9 || !(to > from)) throw new RangeError(`repeatAlong: from and to must be distances along the path (0 to ${+m.length.toPrecision(6)} m), from before to`);
  const span = Math.min(to, m.length) - from;
  const joined = Math.abs(length - every) <= 1e-9 * every;

  let remainder = asked;
  let pitch = every;
  let count: number;
  const whole = Math.floor(span / every + 1e-9);
  if (remainder === 'stretch') {
    const n = Math.max(1, Math.round(span / every));
    if (Math.abs(span / (n * every) - 1) <= maxStretch + 1e-12) {
      count = n;
      pitch = span / n;
    } else remainder = 'cut';
  }
  if (remainder === 'stop') count = whole;
  else if (remainder === 'cut') count = span - whole * every > 1e-9 * every ? whole + 1 : whole;
  count = count!;
  if (count > REPEAT_LIMITS.maxModules) throw new RangeError(`repeatAlong: ${count} copies; at most ${REPEAT_LIMITS.maxModules}. Use a larger \`every\``);

  const placements: RepeatPlacement[] = [];
  const hint = { i: 0 };
  const end = from + span;
  for (let i = 0; i < count; i++) {
    const s = from + i * pitch;
    const a = pointAt(m, s, hint);
    // The copy points at where the next one starts; the last one at the end of the stretch.
    const next = Math.min(end, s + pitch);
    const b = pointAt(m, next > s ? next : end, hint);
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const dz = b[2] - a[2];
    const chord = Math.hypot(dx, dy, dz);
    if (chord < 1e-12) {
      // No room to take a direction from (a path that turns back on itself): keep the one before.
      const before = placements[placements.length - 1];
      placements.push({ index: i, s, position: a, yaw: before?.yaw ?? 0, pitch: before?.pitch ?? 0, scale: 1, cut: 1 });
      continue;
    }
    const reach = next - s;
    const full = s + pitch <= end + 1e-9 * pitch;
    // A whole copy that joins the next spans its chord. A copy that stands apart, or is cut, keeps its size.
    const scale = joined && full ? chord / length : 1;
    // Only a last copy that pokes past the end is cut: to what is left of the stretch.
    const cut = full || reach >= length ? 1 : reach / length;
    placements.push({ index: i, s, position: a, yaw: Math.atan2(-dz, dx), pitch: Math.asin(Math.max(-1, Math.min(1, dy / chord))), scale, cut });
  }
  return { placements, pitch, remainder, bare: remainder === 'stop' ? span - count * every : 0, span };
}
