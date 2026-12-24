/**
 * Tags as a location system reports them, live: each message checked (format,
 * per-source sequence, late positions, limits), a card per tag (where, how fast,
 * battery, last heard) and a history that becomes a recording.
 */
import { assertKnownKeys } from '../core/keys.js';
import { type OmloxOptions, type TagPosition, TRACK_LIMITS, readTagMessage } from './messages.js';
import type { TracksRecording, TrackPoint } from './recording.js';
import { type TagInfo, type TagKind, type TagMap, maxSpeedOf, validateTagMap } from './tags.js';

/** What happened to one message. */
export type TrackApplyResult = 'applied' | 'duplicate' | 'outOfOrder' | 'invalid' | 'tooMany';

/** One tag now. */
export interface TagCard {
  tag: string;
  kind?: TagKind;
  name?: string;
  color?: string;
  team?: string;
  x: number;
  z: number;
  y?: number;
  heading?: number;
  /** m/s: reported, else worked out from the last two positions. */
  speed: number;
  battery?: number;
  /** Site time of its last position. */
  lastSeen: number;
  /** "moving" above 0.2 m/s, "still", or "stale" when not heard from for `staleAfter` seconds. */
  status: 'moving' | 'still' | 'stale';
  /** Seconds it has been still (0 while moving). */
  stillFor: number;
  /** Positions faster than it can move, since the start. */
  jumps: number;
}

export interface LiveTracksOptions {
  tagMap?: TagMap;
  /** For omlox Locations: the epoch (ms since 1970 that is second 0) and axes. Without it, omlox messages are refused. */
  omlox?: OmloxOptions;
  /** Seconds without a position before a tag is "stale". Default 30. */
  staleAfter?: number;
  /** Seconds of history kept per tag. Default 3600. */
  keep?: number;
}

const MOVING = 0.2;

interface Tag {
  info: TagInfo | undefined;
  last: TagPosition;
  points: TrackPoint[];
  speed: number;
  stillSince: number;
  jumps: number;
}

export class LiveTracks {
  private readonly tags = new Map<string, Tag>();
  private readonly seqs = new Map<string, number>();
  private readonly listeners: ((changed: readonly string[]) => void)[] = [];
  private readonly staleAfter: number;
  private readonly keep: number;
  private latest = -Infinity;
  /** Messages by what happened to them. */
  readonly results: Record<TrackApplyResult, number> = { applied: 0, duplicate: 0, outOfOrder: 0, invalid: 0, tooMany: 0 };
  /** Positions dropped because the tag already had a later one. */
  late = 0;
  /** The last few refusals, newest last, for a status line. */
  readonly reasons: string[] = [];

  constructor(private readonly opts: LiveTracksOptions = {}) {
    assertKnownKeys(opts, ['tagMap', 'omlox', 'staleAfter', 'keep'], 'LiveTracks');
    if (opts.tagMap) {
      const issues = validateTagMap(opts.tagMap);
      if (issues.length) throw new Error(`LiveTracks: tagMap: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`);
    }
    for (const k of ['staleAfter', 'keep'] as const)
      if (opts[k] !== undefined && !(typeof opts[k] === 'number' && opts[k]! > 0 && Number.isFinite(opts[k]))) throw new RangeError(`LiveTracks: ${k} must be a number of seconds above 0`);
    if (opts.omlox && !(typeof opts.omlox.epoch === 'number' && Number.isFinite(opts.omlox.epoch))) throw new TypeError('LiveTracks: omlox.epoch must be milliseconds since 1970');
    this.staleAfter = opts.staleAfter ?? 30;
    this.keep = opts.keep ?? 3600;
  }

  /**
   * Forget a source's last message number, so its next message is taken
   * whatever its number (after a gateway restarts its count). Its values stay.
   */
  resetSource(source: string): void {
    this.seqs.delete(source);
  }

  /** Read one message (as `connectMqtt`'s `onMessage` gives it, or parsed JSON from anywhere). */
  apply(payload: unknown): { result: TrackApplyResult; applied: number; reason?: string } {
    const r = readTagMessage(payload, this.opts.omlox);
    if (!r.ok) return this.refuse('invalid', r.reason);
    if (r.seq !== undefined) {
      const was = this.seqs.get(r.source);
      if (was !== undefined && r.seq === was) return this.refuse('duplicate', `${r.source}: message ${r.seq} again`);
      if (was !== undefined && r.seq < was) return this.refuse('outOfOrder', `${r.source}: message ${r.seq} after ${was}`);
    }
    const fresh = r.positions.filter((p) => !this.tags.has(p.tag)).map((p) => p.tag);
    if (this.tags.size + new Set(fresh).size > TRACK_LIMITS.maxTags) return this.refuse('tooMany', `more than ${TRACK_LIMITS.maxTags} tags`);
    if (r.seq !== undefined) this.seqs.set(r.source, r.seq);
    const changed = new Set<string>();
    for (const p of r.positions) if (this.take(p)) changed.add(p.tag);
    this.results.applied++;
    if (changed.size) for (const fn of this.listeners) fn([...changed]);
    return { result: 'applied', applied: changed.size };
  }

  private refuse(result: TrackApplyResult, reason: string): { result: TrackApplyResult; applied: number; reason: string } {
    this.results[result]++;
    this.reasons.push(reason);
    if (this.reasons.length > 20) this.reasons.shift();
    return { result, applied: 0, reason };
  }

  private take(p: TagPosition): boolean {
    const t = this.tags.get(p.tag);
    if (t && p.t <= t.last.t) {
      this.late++;
      return false;
    }
    const point: TrackPoint = p.y === undefined ? [p.t, p.x, p.z] : [p.t, p.x, p.z, p.y];
    if (!t) {
      this.tags.set(p.tag, { info: this.opts.tagMap?.tags[p.tag], last: p, points: [point], speed: p.speed ?? 0, stillSince: p.t, jumps: 0 });
    } else {
      const dt = p.t - t.last.t;
      const d = Math.hypot(p.x - t.last.x, p.z - t.last.z);
      const v = d / dt;
      if (v > maxSpeedOf(this.opts.tagMap, p.tag) * 1.2 && d > 0.5) t.jumps++;
      t.speed = p.speed ?? v;
      if (t.speed > MOVING) t.stillSince = p.t;
      t.last = p;
      t.points.push(point);
      const from = p.t - this.keep;
      let k = 0;
      while (k < t.points.length - 1 && t.points[k]![0] < from) k++;
      if (k) t.points.splice(0, k);
    }
    this.latest = Math.max(this.latest, p.t);
    return true;
  }

  /** The latest time any position was for (site time), or -Infinity before the first. */
  get now(): number {
    return this.latest;
  }

  /** One card per tag, by id. `now` (default the latest position) decides which are stale. */
  cards(now = this.latest): TagCard[] {
    return [...this.tags.keys()].sort().map((id) => this.card(id, now)!);
  }

  /** One tag's card, or undefined if it hasn't been heard from. */
  card(tag: string, now = this.latest): TagCard | undefined {
    const t = this.tags.get(tag);
    if (!t) return undefined;
    const p = t.last;
    const stale = now - p.t >= this.staleAfter;
    const moving = !stale && t.speed > MOVING;
    const { kind, name, color, team } = t.info ?? {};
    return {
      tag,
      ...(kind && { kind }),
      ...(name !== undefined && { name }),
      ...(color !== undefined && { color }),
      ...(team !== undefined && { team }),
      x: p.x,
      z: p.z,
      ...(p.y !== undefined && { y: p.y }),
      ...(p.heading !== undefined && { heading: p.heading }),
      speed: t.speed,
      ...(p.battery !== undefined && { battery: p.battery }),
      lastSeen: p.t,
      status: stale ? 'stale' : moving ? 'moving' : 'still',
      stillFor: moving ? 0 : Math.max(0, now - t.stillSince),
      jumps: t.jumps,
    };
  }

  /** Called with the tags a message moved. Returns a function that stops it. */
  onUpdate(fn: (changed: readonly string[]) => void): () => void {
    if (typeof fn !== 'function') throw new TypeError('LiveTracks.onUpdate needs a function');
    this.listeners.push(fn);
    return () => {
      const i = this.listeners.indexOf(fn);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }

  /** The history kept (the last `keep` seconds), as a recording, optionally from–to. */
  recording(opts: { from?: number; to?: number; name?: string; source?: string } = {}): TracksRecording {
    const from = opts.from ?? -Infinity;
    const to = opts.to ?? Infinity;
    const points: Record<string, TrackPoint[]> = {};
    for (const id of [...this.tags.keys()].sort()) {
      const l = this.tags.get(id)!.points.filter((p) => p[0] >= from && p[0] <= to);
      if (l.length) points[id] = l.map((p) => [...p] as TrackPoint);
    }
    return { tracks: 1, ...(opts.name && { name: opts.name }), ...(opts.source && { source: opts.source }), ...(this.opts.tagMap && { tagMap: this.opts.tagMap }), points };
  }
}
