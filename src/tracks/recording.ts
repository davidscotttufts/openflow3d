/**
 * A recording of tag tracks: per tag, its positions in time order. Written by
 * `LiveTracks.recording()` or `recordSimTracks`, read back for replay and the
 * analyses. JSON Schema: schema/tracks-v1.json.
 */
import { type TagMap, maxSpeedOf, validateTagMap } from './tags.js';

/** One position: [t, x, z] or [t, x, z, y]. */
export type TrackPoint = [t: number, x: number, z: number, y?: number];

export interface TracksRecording {
  tracks: 1;
  name?: string;
  /** Where the positions came from, such as "uwb-1" or "simulation". */
  source?: string;
  /** Who or what each tag is on. */
  tagMap?: TagMap;
  /** Per tag, its positions in time order. */
  points: Record<string, TrackPoint[]>;
}

/** Problems with a recording, empty when it is good. */
export function validateRecording(r: unknown): { path: string; message: string }[] {
  const out: { path: string; message: string }[] = [];
  if (!r || typeof r !== 'object' || Array.isArray(r)) return [{ path: '', message: 'a recording is an object { tracks: 1, points: { … } }' }];
  const o = r as Record<string, unknown>;
  if (o.tracks !== 1) out.push({ path: 'tracks', message: 'must be 1 (the format version)' });
  for (const k of Object.keys(o)) if (!['tracks', 'name', 'source', 'tagMap', 'points', '$schema'].includes(k)) out.push({ path: k, message: 'is not a recording key (tracks, name, source, tagMap, points)' });
  for (const k of ['name', 'source'] as const) if (o[k] !== undefined && typeof o[k] !== 'string') out.push({ path: k, message: 'must be a string' });
  if (o.tagMap !== undefined) out.push(...validateTagMap(o.tagMap).map((i) => ({ path: `tagMap${i.path ? `.${i.path}` : ''}`, message: i.message })));
  if (!o.points || typeof o.points !== 'object' || Array.isArray(o.points)) return [...out, { path: 'points', message: 'must be an object of tag id → [[t, x, z], …]' }];
  for (const [tag, list] of Object.entries(o.points as Record<string, unknown>)) {
    if (!Array.isArray(list)) {
      out.push({ path: `points.${tag}`, message: 'must be a list of [t, x, z] or [t, x, z, y]' });
      continue;
    }
    let last = -Infinity;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (!Array.isArray(p) || (p.length !== 3 && p.length !== 4) || !p.every((v) => typeof v === 'number' && Number.isFinite(v))) {
        out.push({ path: `points.${tag}[${i}]`, message: 'must be [t, x, z] or [t, x, z, y], numbers' });
        break;
      }
      if (p[0] < last) {
        out.push({ path: `points.${tag}[${i}]`, message: `is at ${p[0]} s, before the one before it (${last} s): positions must be in time order` });
        break;
      }
      last = p[0];
    }
  }
  return out;
}

/** The first and last times in a recording ([0, 0] if it has no positions). */
export function recordingSpan(r: TracksRecording): [from: number, to: number] {
  let a = Infinity;
  let b = -Infinity;
  for (const l of Object.values(r.points))
    if (l.length) {
      a = Math.min(a, l[0]![0]);
      b = Math.max(b, l[l.length - 1]![0]);
    }
  return a === Infinity ? [0, 0] : [a, b];
}

/** Where a tag was at time t: between two positions, on the straight line between them; undefined before its first, after its last, or in a gap longer than `gap` seconds. */
export function positionAt(points: readonly TrackPoint[], t: number, gap = Infinity): { x: number; z: number; y?: number } | undefined {
  if (!points.length || t < points[0]![0] || t > points[points.length - 1]![0]) return undefined;
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid]![0] <= t) lo = mid;
    else hi = mid;
  }
  const a = points[lo]!;
  const b = points[hi]!;
  if (b[0] - a[0] > gap) return undefined;
  const f = b[0] > a[0] ? (t - a[0]) / (b[0] - a[0]) : 0;
  const at = { x: a[1] + (b[1] - a[1]) * f, z: a[2] + (b[2] - a[2]) * f };
  return a[3] !== undefined && b[3] !== undefined ? { ...at, y: a[3] + (b[3] - a[3]) * f } : at;
}

/** Every tag's position at time t (tags with none then are left out). */
export function positionsAt(r: TracksRecording, t: number, gap = Infinity): Record<string, { x: number; z: number; y?: number }> {
  const out: Record<string, { x: number; z: number; y?: number }> = {};
  for (const [tag, l] of Object.entries(r.points)) {
    const p = positionAt(l, t, gap);
    if (p) out[tag] = p;
  }
  return out;
}

/** A problem in a recording: a gap with no positions, a jump faster than the tag can move, or a tag silent at the end. */
export interface TrackIssue {
  kind: 'gap' | 'jump' | 'stale';
  tag: string;
  /** When it began. */
  t: number;
  /** Seconds (a gap or how long stale), or m/s (a jump). */
  value: number;
  text: string;
}

/** Gaps longer than `gap` seconds (default 10), jumps above the tag's top speed (`maxSpeedOf`), and tags silent for `stale` seconds (default 30) at the end. */
export function trackIssues(r: TracksRecording, opts: { gap?: number; stale?: number } = {}): TrackIssue[] {
  const gap = opts.gap ?? 10;
  const stale = opts.stale ?? 30;
  const [, end] = recordingSpan(r);
  const out: TrackIssue[] = [];
  for (const [tag, l] of Object.entries(r.points)) {
    const top = maxSpeedOf(r.tagMap, tag);
    for (let i = 1; i < l.length; i++) {
      const a = l[i - 1]!;
      const b = l[i]!;
      const dt = b[0] - a[0];
      if (dt > gap) out.push({ kind: 'gap', tag, t: a[0], value: dt, text: `${tag}: no position for ${dt.toFixed(1)} s from ${a[0].toFixed(1)} s` });
      const d = Math.hypot(b[1] - a[1], b[2] - a[2]);
      const v = dt > 0 ? d / dt : d > 0 ? Infinity : 0;
      if (v > top * 1.2 && d > 0.5) out.push({ kind: 'jump', tag, t: a[0], value: v, text: `${tag}: moved ${d.toFixed(1)} m in ${dt.toFixed(2)} s at ${a[0].toFixed(1)} s (${Number.isFinite(v) ? v.toFixed(1) : '∞'} m/s, faster than its ${top} m/s)` });
    }
    const last = l[l.length - 1];
    if (last && end - last[0] >= stale) out.push({ kind: 'stale', tag, t: last[0], value: end - last[0], text: `${tag}: silent for the last ${(end - last[0]).toFixed(1)} s` });
  }
  return out.sort((a, b) => a.t - b.t || (a.tag < b.tag ? -1 : 1));
}
