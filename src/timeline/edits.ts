// Edits of a timeline. Each one returns a new timeline and leaves the one it
// was given untouched (the parts that did not change are shared, not copied),
// so an editor can keep the old value for undo. They throw a RangeError that
// names the path when a track, clip or key is not there.
import type { Timeline, TimelineClip, TimelineKey, TimelineTrack } from './spec.js';

/** Which clip: indexes into `tracks` and that track's `clips`. */
export interface ClipRef {
  track: number;
  clip: number;
}

/** Which key: a clip, and an index into its `keys`. */
export interface KeyRef extends ClipRef {
  key: number;
}

const has = (list: readonly unknown[] | undefined, i: number) => Number.isInteger(i) && i >= 0 && !!list && i < list.length;
const finite = (fn: string, name: string, v: number) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new RangeError(`${fn}: ${name} must be a finite number, got ${JSON.stringify(v)}`);
};

function trackOf(fn: string, timeline: Timeline, track: number): TimelineTrack {
  if (!has(timeline.tracks, track)) throw new RangeError(`${fn}: tracks[${track}]: no such track`);
  return timeline.tracks[track]!;
}

function clipOf(fn: string, timeline: Timeline, ref: ClipRef): TimelineClip {
  const track = trackOf(fn, timeline, ref.track);
  if (!has(track.clips, ref.clip)) throw new RangeError(`${fn}: tracks[${ref.track}].clips[${ref.clip}]: no such clip`);
  return track.clips[ref.clip]!;
}

function keyOf(fn: string, timeline: Timeline, ref: KeyRef): TimelineKey {
  const clip = clipOf(fn, timeline, ref);
  if (!has(clip.keys, ref.key)) throw new RangeError(`${fn}: tracks[${ref.track}].clips[${ref.clip}].keys[${ref.key}]: no such key`);
  return clip.keys[ref.key]!;
}

const withTrack = (timeline: Timeline, i: number, track: TimelineTrack): Timeline => ({ ...timeline, tracks: timeline.tracks.map((x, k) => (k === i ? track : x)) });
const withClip = (timeline: Timeline, ref: ClipRef, clip: TimelineClip): Timeline => {
  const track = timeline.tracks[ref.track]!;
  return withTrack(timeline, ref.track, { ...track, clips: track.clips.map((x, k) => (k === ref.clip ? clip : x)) });
};

/** `key` put into `keys` in time order, in place of a key at the same time. */
function insertKey(keys: readonly TimelineKey[], key: TimelineKey): TimelineKey[] {
  const out = keys.filter((k) => k.t !== key.t);
  let i = 0;
  while (i < out.length && out[i]!.t < key.t) i++;
  out.splice(i, 0, key);
  return out;
}

/** The index of the key at clip-local time `t` in a clip, or -1. */
export const keyIndexAt = (clip: Pick<TimelineClip, 'keys'>, t: number): number => clip.keys.findIndex((k) => k.t === t);

/** A timeline with `key` added to a clip, in time order. A key already at that time is replaced. */
export function addKey(timeline: Timeline, ref: ClipRef, key: TimelineKey): Timeline {
  const clip = clipOf('addKey', timeline, ref);
  finite('addKey', 'key.t', key?.t);
  return withClip(timeline, ref, { ...clip, keys: insertKey(clip.keys, { ...key }) });
}

/** A timeline with one key moved to clip-local time `t` (its value and curve kept), in time order. A key already at that time is replaced. Find it afterwards with `keyIndexAt`. */
export function moveKey(timeline: Timeline, ref: KeyRef, t: number): Timeline {
  const key = keyOf('moveKey', timeline, ref);
  finite('moveKey', 't', t);
  const clip = timeline.tracks[ref.track]!.clips[ref.clip]!;
  return withClip(timeline, ref, { ...clip, keys: insertKey(clip.keys.filter((_, k) => k !== ref.key), { ...key, t }) });
}

/** A timeline with one key's `value` or `curve` changed (`curve: undefined` puts the default back). To change its time use `moveKey`. */
export function setKey(timeline: Timeline, ref: KeyRef, change: Partial<Pick<TimelineKey, 'value' | 'curve'>>): Timeline {
  const key = keyOf('setKey', timeline, ref);
  const next: TimelineKey = { ...key };
  if ('value' in change && change.value !== undefined) next.value = change.value;
  if ('curve' in change) {
    if (change.curve === undefined) delete next.curve;
    else next.curve = change.curve;
  }
  const clip = timeline.tracks[ref.track]!.clips[ref.clip]!;
  return withClip(timeline, ref, { ...clip, keys: clip.keys.map((k, i) => (i === ref.key ? next : k)) });
}

/** A timeline without one key. A clip keeps at least one key: removing its last one throws (remove the clip instead). */
export function removeKey(timeline: Timeline, ref: KeyRef): Timeline {
  keyOf('removeKey', timeline, ref);
  const clip = timeline.tracks[ref.track]!.clips[ref.clip]!;
  if (clip.keys.length === 1) throw new RangeError(`removeKey: tracks[${ref.track}].clips[${ref.clip}].keys[${ref.key}]: a clip needs at least one key; remove the clip instead`);
  return withClip(timeline, ref, { ...clip, keys: clip.keys.filter((_, k) => k !== ref.key) });
}

/** A timeline with a clip added at the end of a track's list (so it wins where it overlaps the others). */
export function addClip(timeline: Timeline, track: number, clip: TimelineClip): Timeline {
  const t = trackOf('addClip', timeline, track);
  return withTrack(timeline, track, { ...t, clips: [...t.clips, { ...clip, keys: clip.keys.map((k) => ({ ...k })) }] });
}

/**
 * A timeline with one clip moved to start at `start`; its keys, being in
 * clip-local time, come with it unchanged. With `toTrack` it moves to the end
 * of that track's list (so it wins where it overlaps): the two tracks must be
 * of the same kind.
 */
export function moveClip(timeline: Timeline, ref: ClipRef, start: number, toTrack?: number): Timeline {
  const clip = clipOf('moveClip', timeline, ref);
  finite('moveClip', 'start', start);
  const moved: TimelineClip = { ...clip, start };
  if (toTrack === undefined || toTrack === ref.track) return withClip(timeline, ref, moved);
  const from = timeline.tracks[ref.track]!;
  const to = trackOf('moveClip', timeline, toTrack);
  if (to.kind !== from.kind) throw new RangeError(`moveClip: tracks[${toTrack}].kind: is "${to.kind}", but the clip's track tracks[${ref.track}] is "${from.kind}"`);
  return {
    ...timeline,
    tracks: timeline.tracks.map((x, k) => (k === ref.track ? { ...from, clips: from.clips.filter((_, i) => i !== ref.clip) } : k === toTrack ? { ...to, clips: [...to.clips, moved] } : x)),
  };
}

/** A timeline without one clip. */
export function removeClip(timeline: Timeline, ref: ClipRef): Timeline {
  clipOf('removeClip', timeline, ref);
  const track = timeline.tracks[ref.track]!;
  return withTrack(timeline, ref.track, { ...track, clips: track.clips.filter((_, k) => k !== ref.clip) });
}

/** A timeline with a track added at the end. Its address must not be another track's. */
export function addTrack(timeline: Timeline, track: TimelineTrack): Timeline {
  const at = timeline.tracks.findIndex((x) => x.target === track.target);
  if (at >= 0) throw new RangeError(`addTrack: target: "${track.target}" is already the target of tracks[${at}]: one track per address`);
  return { ...timeline, tracks: [...timeline.tracks, { ...track, clips: [...track.clips] }] };
}

/** A timeline without one track. */
export function removeTrack(timeline: Timeline, track: number): Timeline {
  trackOf('removeTrack', timeline, track);
  return { ...timeline, tracks: timeline.tracks.filter((_, k) => k !== track) };
}
