// Values of a timeline at a time. Everything here is a pure function of its
// arguments: no state is kept between calls, no clock is read, and the same
// timeline and time give the same values in any call order, on every machine.
import { curveAt, isStepCurve } from './curve.js';
import { TIMELINE_LIMITS, type Timeline, type TimelineClip, type TimelineKey, type TimelineTrack, type TimelineValue, type TimelineValueKind } from './spec.js';

/** A colour ("#rrggbb", "#rgb" or 0xRRGGBB) as 0xRRGGBB, or null when it is not one. */
export function timelineColor(c: unknown): number | null {
  if (typeof c === 'number') return Number.isInteger(c) && c >= 0 && c <= 0xffffff ? c : null;
  if (typeof c !== 'string') return null;
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c);
  if (!m) return null;
  const h = m[1]!;
  return parseInt(h.length === 3 ? h[0]! + h[0]! + h[1]! + h[1]! + h[2]! + h[2]! : h, 16);
}

const hex = (n: number) => `#${n.toString(16).padStart(6, '0')}`;
const byte = (v: number) => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));

/** A key's value as `evaluateTimeline` gives it: a colour as "#rrggbb", a vector as a fresh array. */
function plain(kind: TimelineValueKind, v: TimelineValue): TimelineValue {
  if (kind === 'color') return hex(timelineColor(v) ?? 0);
  return Array.isArray(v) ? [...v] : v;
}

/** `a` moved the share `w` of the way to `b`. */
function mix(kind: TimelineValueKind, a: TimelineValue, b: TimelineValue, w: number): TimelineValue {
  if (kind === 'number') return (a as number) + ((b as number) - (a as number)) * w;
  if (kind === 'vector') {
    const [va, vb] = [a as number[], b as number[]];
    return va.map((x, i) => x + ((vb[i] ?? x) - x) * w);
  }
  if (kind === 'color') {
    // Channel by channel in sRGB, as written: whole-number arithmetic that every machine rounds alike.
    const [ca, cb] = [timelineColor(a) ?? 0, timelineColor(b) ?? 0];
    const ch = (shift: number) => {
      const [x, y] = [(ca >> shift) & 255, (cb >> shift) & 255];
      return byte(x + (y - x) * w);
    };
    return hex((ch(16) << 16) | (ch(8) << 8) | ch(0));
  }
  return a;
}

/**
 * The value of a clip's keys at clip-local time `local`: the first key's value
 * before it, the last key's after it, and between two keys the earlier key's
 * `curve` (default `linear`; `step` for `boolean` and `string`). At a key's
 * own time the value is that key's, exactly.
 */
export function keysAt(kind: TimelineValueKind, keys: readonly TimelineKey[], local: number): TimelineValue | undefined {
  const n = keys.length;
  if (n === 0) return undefined;
  if (!(local > keys[0]!.t)) return plain(kind, keys[0]!.value);
  if (local >= keys[n - 1]!.t) return plain(kind, keys[n - 1]!.value);
  // The last key at or before `local` (binary search: keys are in time order).
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (keys[mid]!.t <= local) lo = mid;
    else hi = mid;
  }
  const a = keys[lo]!;
  const b = keys[hi]!;
  // Booleans and strings need no check here: `mix` gives them the earlier key's value.
  if (isStepCurve(a.curve) || !(b.t > a.t)) return plain(kind, a.value);
  const w = curveAt(a.curve ?? 'linear', (local - a.t) / (b.t - a.t));
  return w === 0 ? plain(kind, a.value) : mix(kind, a.value, b.value, w);
}

const finiteTime = (fn: string, t: number) => {
  if (typeof t !== 'number' || !Number.isFinite(t)) throw new RangeError(`${fn}: t must be a finite number of seconds, got ${String(t)}`);
};

const endOf = (c: TimelineClip) => c.start + c.duration;

/**
 * The clip-local time of timeline time `t`: `offset + (t - start) × speed`,
 * wrapped into 0..loop when the clip loops. It is computed from `t` alone, and
 * is not limited to the clip's range.
 */
export function clipLocalTime(clip: TimelineClip, t: number): number {
  const local = (clip.offset ?? 0) + (t - clip.start) * (clip.speed ?? 1);
  const loop = clip.loop;
  if (loop === undefined || !(loop > 0)) return local;
  const m = local - Math.floor(local / loop) * loop;
  // Rounding can put a time just below a multiple of the loop on the loop itself.
  return m >= loop ? 0 : m;
}

/** The clip-local time at the clip's end, as its last moment: a loop that has just finished is at its end, not back at its start. */
function localAtEnd(clip: TimelineClip): number {
  const local = clipLocalTime(clip, endOf(clip));
  return clip.loop !== undefined && clip.loop > 0 && local === 0 ? clip.loop : local;
}

/**
 * A track's value at timeline time `t`, or undefined when it has none there
 * (muted, no clips, or outside clips that give `none`). A `t` that is not a
 * finite number throws a RangeError.
 *
 * - Inside clips (`start <= t < start + duration`): where clips overlap, the
 *   later one in the track's list wins.
 * - Between clips: the clip that ended last holds its end value when its
 *   `after` is `hold` (the default); otherwise the next clip to start gives
 *   its starting value when its `before` is `hold` (the default).
 */
export function evaluateTrack(track: TimelineTrack, t: number): TimelineValue | undefined {
  finiteTime('evaluateTrack', t);
  if (track.muted) return undefined;
  const clips = track.clips;
  let active: TimelineClip | undefined;
  let ended: TimelineClip | undefined;
  let coming: TimelineClip | undefined;
  for (const c of clips) {
    const end = endOf(c);
    if (c.start <= t && t < end) active = c;
    else if (end <= t) {
      if (!ended || end >= endOf(ended)) ended = c;
    } else if (!coming || c.start <= coming.start) coming = c;
  }
  if (active) return keysAt(track.kind, active.keys, clipLocalTime(active, t));
  if (ended && (ended.after ?? 'hold') === 'hold') return keysAt(track.kind, ended.keys, localAtEnd(ended));
  if (coming && (coming.before ?? 'hold') === 'hold') return keysAt(track.kind, coming.keys, clipLocalTime(coming, coming.start));
  return undefined;
}

/**
 * Every track's value at timeline time `t` (seconds), as a map from the
 * track's address to its value, in track order. A track with no value at `t`
 * is left out. Numbers and vectors are mixed part by part, colours channel by
 * channel in sRGB and given as "#rrggbb"; booleans and strings step.
 *
 * A pure function of `timeline` and `t`: nothing is remembered between calls,
 * so any order of calls gives the same values. `t` is not limited to
 * 0..duration (clips hold beyond it), but it must be a finite number: NaN or
 * an infinity throws a RangeError. The timeline is not checked here: run
 * `validateTimeline` first on a file you did not write.
 */
export function evaluateTimeline(timeline: Timeline, t: number): Map<string, TimelineValue> {
  finiteTime('evaluateTimeline', t);
  const out = new Map<string, TimelineValue>();
  for (const track of timeline.tracks) {
    const v = evaluateTrack(track, t);
    if (v !== undefined) out.set(track.target, v);
  }
  return out;
}

const fpsOf = (fn: string, timeline: Pick<Timeline, 'fps'>, fps?: number): number => {
  const f = fps ?? timeline.fps;
  if (typeof f !== 'number' || !(f >= TIMELINE_LIMITS.fps[0] && f <= TIMELINE_LIMITS.fps[1])) {
    throw new RangeError(`${fn}: fps must be a number from ${TIMELINE_LIMITS.fps[0]} to ${TIMELINE_LIMITS.fps[1]} (the timeline's "fps", or the argument), got ${JSON.stringify(f)}`);
  }
  return f;
};

/** How many frames a timeline has: `round(duration × fps)`, at least 1. `fps` defaults to the timeline's. */
export function timelineFrameCount(timeline: Pick<Timeline, 'duration' | 'fps'>, fps?: number): number {
  const f = fpsOf('timelineFrameCount', timeline, fps);
  if (typeof timeline.duration !== 'number' || !(timeline.duration > 0) || !Number.isFinite(timeline.duration)) throw new RangeError(`timelineFrameCount: duration must be a number > 0, got ${JSON.stringify(timeline.duration)}`);
  const n = Math.max(1, Math.round(timeline.duration * f));
  if (n > TIMELINE_LIMITS.frames[1]) throw new RangeError(`timelineFrameCount: ${n} frames is more than ${TIMELINE_LIMITS.frames[1]}; shorten the timeline or lower fps`);
  return n;
}

/**
 * The time of every frame: frame k is at exactly `k / fps`, computed from k
 * (never by adding up frame lengths), for k = 0 to `timelineFrameCount - 1`.
 * The end of the timeline is not a frame: it is where the next one would start.
 */
export function timelineFrames(timeline: Pick<Timeline, 'duration' | 'fps'>, fps?: number): number[] {
  const f = fpsOf('timelineFrames', timeline, fps);
  const n = timelineFrameCount(timeline, f);
  const out = new Array<number>(n);
  for (let k = 0; k < n; k++) out[k] = k / f;
  return out;
}

/** The frame nearest to time `t`: `round(t × fps)`. */
export const frameAt = (t: number, fps: number): number => Math.round(t * fps);

/** Time `t` moved to the nearest frame: `round(t × fps) / fps`. */
export const snapToFrame = (t: number, fps: number): number => Math.round(t * fps) / fps;
