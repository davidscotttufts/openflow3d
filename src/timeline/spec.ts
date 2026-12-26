// The timeline file: keyframed values on tracks, as plain JSON
// (schema/timeline-v1.json). The format does not know what a track's address
// means: `evaluateTimeline` gives the values, and the consumer applies them.
// No three.js, no DOM. Times are seconds.
import type { Ease } from '../cinema/math.js';

/** What a track's values are. A `vector` is 2, 3 or 4 numbers; a `color` is "#rrggbb", "#rgb" or 0xRRGGBB. */
export type TimelineValueKind = 'number' | 'vector' | 'color' | 'boolean' | 'string';

/** Every value kind, for validation and menus. */
export const TIMELINE_VALUE_KINDS: readonly TimelineValueKind[] = ['number', 'vector', 'color', 'boolean', 'string'];

/** A value in a timeline file, or one `evaluateTimeline` gives (a colour is then always "#rrggbb"). */
export type TimelineValue = number | number[] | boolean | string;

/** Cubic Bézier handles `[x1, y1, x2, y2]` of a curve from (0, 0) to (1, 1), as in CSS `cubic-bezier()`: x1 and x2 lie in 0..1, y1 and y2 may leave it (overshoot). */
export type TimelineBezier = readonly [number, number, number, number];

/**
 * How a value moves from one key to the next: `step` (stays, then jumps at the
 * next key), `linear`, an ease by name (the cinema's `EASES`: `in`, `out`,
 * `in-out`, `smooth`, `smoother`; `hold` is `step`), or `{ bezier: [x1, y1, x2, y2] }`.
 */
export type TimelineCurve = 'step' | Ease | { bezier: TimelineBezier };

/** Every curve name (`step` and the cinema's ease names), for validation and menus. */
export const TIMELINE_CURVES: readonly ('step' | Ease)[] = ['step', 'linear', 'in', 'out', 'in-out', 'smooth', 'smoother', 'hold'];

/** A keyframe: a value at a clip-local time. */
export interface TimelineKey {
  /** Clip-local time, seconds. Keys are in time order, no two at the same time. */
  t: number;
  value: TimelineValue;
  /** How the value moves from this key to the next. Default `linear`; `step` for `boolean` and `string` tracks, which take nothing else. */
  curve?: TimelineCurve;
}

/** What a clip gives outside its range: its nearest end's value (`hold`), or nothing (`none`). */
export type TimelineOutside = 'hold' | 'none';

/** A stretch of keys placed on a track. */
export interface TimelineClip {
  name?: string;
  /** Timeline time the clip starts, seconds. */
  start: number;
  /** How long the clip lasts on the timeline, seconds (> 0). */
  duration: number;
  /** The clip-local time at the clip's start. Default 0. */
  offset?: number;
  /** Clip-local seconds per timeline second (> 0). Default 1. */
  speed?: number;
  /** Repeat the keys every `loop` clip-local seconds (> 0): local time wraps into 0..loop. */
  loop?: number;
  /** Before the clip starts, when no earlier clip holds: `hold` (default) gives its starting value, `none` nothing. */
  before?: TimelineOutside;
  /** After the clip ends, until another clip starts: `hold` (default) keeps its end value, `none` gives nothing. */
  after?: TimelineOutside;
  keys: TimelineKey[];
}

/** One animated property: an address the consumer understands, and the clips that key it. */
export interface TimelineTrack {
  /** The property's address, for example `camera.position`, `node:lift-1.visible`, `rig:arm.elbow` or `look.exposure`. The format does not read it. One track per address. */
  target: string;
  kind: TimelineValueKind;
  name?: string;
  /** A muted track gives no value. */
  muted?: boolean;
  /** Where two clips overlap, the later one in this list wins. */
  clips: TimelineClip[];
}

/** A named point (or, with `duration`, stretch) of the timeline. */
export interface TimelineMarker {
  /** Timeline time, seconds (0 to the timeline's duration). */
  t: number;
  name: string;
  duration?: number;
  /** "#rrggbb", "#rgb" or 0xRRGGBB. */
  color?: string | number;
  note?: string;
}

/** A timeline file (version 1). */
export interface Timeline {
  timeline: 1;
  $schema?: string;
  title?: string;
  /** Length, seconds (> 0). */
  duration: number;
  /** Frames per second, for snapping and `timelineFrames`. Times need not lie on frames. */
  fps?: number;
  tracks: TimelineTrack[];
  markers?: TimelineMarker[];
}

/** Fields each part of a timeline may have (also what the JSON Schema lists). */
export const TIMELINE_FIELDS = {
  timeline: ['timeline', '$schema', 'title', 'duration', 'fps', 'tracks', 'markers'],
  track: ['target', 'kind', 'name', 'muted', 'clips'],
  clip: ['name', 'start', 'duration', 'offset', 'speed', 'loop', 'before', 'after', 'keys'],
  key: ['t', 'value', 'curve'],
  marker: ['t', 'name', 'duration', 'color', 'note'],
} as const;

/**
 * The most a timeline may hold, so a mistake or a hostile file is an issue
 * rather than a run out of memory: frames per second and how many frames
 * `timelineFrames` lists (each `[least, most]`), tracks, clips in one track,
 * keys in one clip, markers, and the characters of any text (an address, a
 * name, a title, a note, a string value). The JSON Schema has the same caps.
 */
export const TIMELINE_LIMITS = {
  fps: [1e-3, 1000],
  frames: [1, 1_000_000],
  maxTracks: 10_000,
  maxClips: 10_000,
  maxKeys: 100_000,
  maxMarkers: 10_000,
  maxText: 10_000,
} as const;
