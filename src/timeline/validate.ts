// Checks of a timeline file, with the path to each problem. They check more
// than the JSON Schema can (keys in time order, one track per address, vector
// sizes); keep the two in step.
import { isStepCurve, isTimelineCurve } from './curve.js';
import { timelineColor } from './evaluate.js';
import { TIMELINE_CURVES, TIMELINE_FIELDS, TIMELINE_LIMITS, TIMELINE_VALUE_KINDS, type Timeline, type TimelineValueKind } from './spec.js';

/** A problem in a timeline, with the path to the field (`tracks[0].clips[1].keys[2].t`). */
export interface TimelineIssue {
  path: string;
  message: string;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const show = (v: unknown) => (v === undefined ? 'nothing' : JSON.stringify(v));

const suggest = (k: string, known: readonly string[]) => {
  const near = known.find((x) => x.toLowerCase() === k.toLowerCase() || (x.startsWith(k) && k.length > 2));
  return near ? ` (did you mean "${near}"?)` : '';
};

/** What a value of each kind must be, in words. */
const VALUE_WORDS: Record<TimelineValueKind, string> = {
  number: 'a number',
  vector: 'a list of 2, 3 or 4 numbers',
  color: 'a colour: "#rrggbb", "#rgb" or a whole number 0 to 16777215',
  boolean: 'true or false',
  string: 'text',
};

function valueFits(kind: TimelineValueKind, v: unknown): boolean {
  switch (kind) {
    case 'number':
      return isNum(v);
    case 'vector':
      return Array.isArray(v) && v.length >= 2 && v.length <= 4 && v.every(isNum);
    case 'color':
      return timelineColor(v) !== null;
    case 'boolean':
      return typeof v === 'boolean';
    default:
      return typeof v === 'string';
  }
}

/**
 * Every problem in a timeline, with paths (empty when it is valid). Besides
 * the shape of the file it checks that keys are in time order, that each
 * value fits its track's kind, that a track's vectors all have the same size,
 * that `boolean` and `string` tracks only step, and that no two tracks have
 * the same address, and that nothing is over `TIMELINE_LIMITS` (a list that
 * is too long is reported once and not looked into). Overlapping clips are
 * allowed: the later one wins.
 */
export function validateTimeline(timeline: unknown): TimelineIssue[] {
  const out: TimelineIssue[] = [];
  const err = (path: string, message: string) => out.push({ path, message });
  if (!isObj(timeline)) return [{ path: '', message: 'a timeline must be a JSON object' }];
  const known = (o: Record<string, unknown>, fields: readonly string[], path: string) => {
    for (const k of Object.keys(o)) if (!fields.includes(k)) err(`${path}${path ? '.' : ''}${k}`, `unknown field${suggest(k, fields)} (expected ${fields.join(', ')})`);
  };
  const s = timeline;
  const L = TIMELINE_LIMITS;
  /** Optional text, no longer than the limit. */
  const text = (v: unknown, path: string, what = 'must be text') => {
    if (typeof v !== 'string') err(path, what);
    else if (v.length > L.maxText) err(path, `is ${v.length} characters long: the most is ${L.maxText}`);
  };
  /** Whether a list is short enough to look into; says so when it is not. */
  const fits = (list: unknown[], most: number, path: string, what: string) => {
    if (list.length <= most) return true;
    err(path, `has ${list.length} ${what}: the most is ${most}`);
    return false;
  };
  if (s.timeline !== 1) err('timeline', `must be 1 (the format version), got ${show(s.timeline)}`);
  known(s, TIMELINE_FIELDS.timeline, '');
  if (s.$schema !== undefined) text(s.$schema, '$schema');
  if (s.title !== undefined) text(s.title, 'title');
  if (!isNum(s.duration) || s.duration <= 0) err('duration', `must be a number of seconds > 0, got ${show(s.duration)}`);
  if (s.fps !== undefined && (!isNum(s.fps) || s.fps < TIMELINE_LIMITS.fps[0] || s.fps > TIMELINE_LIMITS.fps[1])) err('fps', `must be a number from ${TIMELINE_LIMITS.fps[0]} to ${TIMELINE_LIMITS.fps[1]}, got ${show(s.fps)}`);

  if (!Array.isArray(s.tracks)) err('tracks', `must be a list of tracks, got ${show(s.tracks)}`);
  else if (fits(s.tracks, L.maxTracks, 'tracks', 'tracks')) {
    const targets = new Map<string, number>();
    s.tracks.forEach((track: unknown, ti: number) => {
      const tp = `tracks[${ti}]`;
      if (!isObj(track)) return err(tp, 'must be an object with target, kind and clips');
      known(track, TIMELINE_FIELDS.track, tp);
      if (typeof track.target !== 'string' || !track.target) err(`${tp}.target`, `must be the address of a property (for example "camera.position"), got ${show(track.target)}`);
      else if (track.target.length > L.maxText) err(`${tp}.target`, `is ${track.target.length} characters long: the most is ${L.maxText}`);
      else if (targets.has(track.target)) err(`${tp}.target`, `"${track.target}" is already the target of tracks[${targets.get(track.target)}]: one track per address`);
      else targets.set(track.target, ti);
      const kind = TIMELINE_VALUE_KINDS.includes(track.kind as TimelineValueKind) ? (track.kind as TimelineValueKind) : undefined;
      if (!kind) err(`${tp}.kind`, `must be one of ${TIMELINE_VALUE_KINDS.join(', ')}, got ${show(track.kind)}`);
      if (track.name !== undefined) text(track.name, `${tp}.name`);
      if (track.muted !== undefined && typeof track.muted !== 'boolean') err(`${tp}.muted`, 'must be true or false');
      if (!Array.isArray(track.clips)) return err(`${tp}.clips`, `must be a list of clips, got ${show(track.clips)}`);
      if (!fits(track.clips, L.maxClips, `${tp}.clips`, 'clips')) return;
      // The size of the track's vectors: that of the first one found.
      let size: { n: number; path: string } | undefined;
      track.clips.forEach((clip: unknown, ci: number) => {
        const cp = `${tp}.clips[${ci}]`;
        if (!isObj(clip)) return err(cp, 'must be an object with start, duration and keys');
        known(clip, TIMELINE_FIELDS.clip, cp);
        if (clip.name !== undefined) text(clip.name, `${cp}.name`);
        if (!isNum(clip.start)) err(`${cp}.start`, `must be a number of seconds, got ${show(clip.start)}`);
        if (!isNum(clip.duration) || clip.duration <= 0) err(`${cp}.duration`, `must be a number of seconds > 0, got ${show(clip.duration)}`);
        if (clip.offset !== undefined && !isNum(clip.offset)) err(`${cp}.offset`, `must be a number of seconds, got ${show(clip.offset)}`);
        if (clip.speed !== undefined && (!isNum(clip.speed) || clip.speed <= 0)) err(`${cp}.speed`, `must be a number > 0, got ${show(clip.speed)}`);
        if (clip.loop !== undefined && (!isNum(clip.loop) || clip.loop <= 0)) err(`${cp}.loop`, `must be a number of seconds > 0, got ${show(clip.loop)}`);
        for (const side of ['before', 'after'] as const) {
          if (clip[side] !== undefined && clip[side] !== 'hold' && clip[side] !== 'none') err(`${cp}.${side}`, `must be "hold" or "none", got ${show(clip[side])}`);
        }
        if (!Array.isArray(clip.keys) || clip.keys.length === 0) return err(`${cp}.keys`, 'must be a list of at least one key');
        if (!fits(clip.keys, L.maxKeys, `${cp}.keys`, 'keys')) return;
        let last: number | undefined;
        clip.keys.forEach((key: unknown, ki: number) => {
          const kp = `${cp}.keys[${ki}]`;
          if (!isObj(key)) return err(kp, 'must be an object with t and value');
          known(key, TIMELINE_FIELDS.key, kp);
          if (!isNum(key.t)) err(`${kp}.t`, `must be a number of seconds, got ${show(key.t)}`);
          else {
            if (last !== undefined && key.t <= last) err(`${kp}.t`, `keys must be in time order, no two at the same time: ${key.t} is not after ${last}`);
            last = key.t;
          }
          if (kind) {
            if (!valueFits(kind, key.value)) err(`${kp}.value`, `must be ${VALUE_WORDS[kind]} (the track's kind is "${kind}"), got ${show(key.value)}`);
            else if (kind === 'string' && (key.value as string).length > L.maxText) err(`${kp}.value`, `is ${(key.value as string).length} characters long: the most is ${L.maxText}`);
            else if (kind === 'vector') {
              const n = (key.value as number[]).length;
              if (!size) size = { n, path: `${kp}.value` };
              else if (size.n !== n) err(`${kp}.value`, `has ${n} numbers, but ${size.path} has ${size.n}: a track's vectors must all be the same size`);
            }
          }
          if (key.curve !== undefined) {
            if (!isTimelineCurve(key.curve)) err(`${kp}.curve`, `must be one of ${TIMELINE_CURVES.join(', ')}, or { "bezier": [x1, y1, x2, y2] } with x1 and x2 from 0 to 1, got ${show(key.curve)}`);
            else if ((kind === 'boolean' || kind === 'string') && !isStepCurve(key.curve)) err(`${kp}.curve`, `a "${kind}" track only steps: leave the curve out or use "step", got ${show(key.curve)}`);
          }
        });
      });
    });
  }

  if (s.markers !== undefined) {
    if (!Array.isArray(s.markers)) err('markers', `must be a list of markers, got ${show(s.markers)}`);
    else if (fits(s.markers, L.maxMarkers, 'markers', 'markers')) {
      s.markers.forEach((m: unknown, mi: number) => {
        const mp = `markers[${mi}]`;
        if (!isObj(m)) return err(mp, 'must be an object with t and name');
        known(m, TIMELINE_FIELDS.marker, mp);
        const inRange = isNum(m.t) && m.t >= 0 && (!isNum(s.duration) || m.t <= s.duration);
        if (!inRange) err(`${mp}.t`, `must be a time from 0 to the timeline's duration, got ${show(m.t)}`);
        if (typeof m.name !== 'string' || !m.name) err(`${mp}.name`, `must be text, got ${show(m.name)}`);
        else text(m.name, `${mp}.name`);
        if (m.duration !== undefined && (!isNum(m.duration) || m.duration < 0)) err(`${mp}.duration`, `must be a number of seconds, 0 or more, got ${show(m.duration)}`);
        if (m.color !== undefined && timelineColor(m.color) === null) err(`${mp}.color`, `must be "#rrggbb", "#rgb" or a whole number 0 to 16777215, got ${show(m.color)}`);
        if (m.note !== undefined) text(m.note, `${mp}.note`);
      });
    }
  }
  return out;
}

/** The timeline, checked: throws a RangeError that lists every problem with its path when it is not valid. */
export function assertTimeline(timeline: unknown): Timeline {
  const issues = validateTimeline(timeline);
  if (issues.length) throw new RangeError(`timeline: ${issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join('; ')}`);
  return timeline as Timeline;
}
