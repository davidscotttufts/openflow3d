/**
 * Tag positions from a location system (UWB, RTLS, GPS-in-yard, camera
 * tracking): one generic JSON message format, and omlox hub Location objects
 * (the open location-hub standard), read into the same `TagPosition`.
 */

/** Where a tag was, in the site's frame (metres; x and z on the floor, y up). */
export interface TagPosition {
  tag: string;
  /** Seconds on the site's clock (see `LiveTracksOptions.epoch`). */
  t: number;
  x: number;
  z: number;
  /** Height above the floor, metres. */
  y?: number;
  /** Heading in degrees, 0 along +x, counter-clockwise seen from above. */
  heading?: number;
  /** Metres per second, if the system says. */
  speed?: number;
  /** Battery charge, 0 to 1. */
  battery?: number;
}

/**
 * The generic message: `{ "positions": 1, "source": "uwb-1", "seq": 17, "tags": [ { "tag": "P1", "t": 12.5, "x": 3, "z": 4 } ] }`.
 * `seq` (optional) counts the source's messages, so duplicates and late ones are found. JSON Schema: schema/tag-positions-v1.json.
 */
export interface TagMessage {
  positions: 1;
  source: string;
  seq?: number;
  tags: TagPosition[];
}

/** Limits on what a message may hold, so a bad feed can't grow memory without bound. */
export const TRACK_LIMITS = { maxTagsPerMessage: 5000, maxIdLength: 128, maxTags: 20_000, maxCoordinate: 1e6 } as const;

/** A message read: the positions, its source and sequence number, or why it was refused. */
export type ReadResult = { ok: true; source: string; seq?: number; positions: TagPosition[] } | { ok: false; reason: string };

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= TRACK_LIMITS.maxIdLength;

function position(p: unknown, at: string): TagPosition | string {
  if (!p || typeof p !== 'object') return `${at} is not an object`;
  const o = p as Record<string, unknown>;
  if (!id(o.tag)) return `${at}.tag must be a non-empty string of at most ${TRACK_LIMITS.maxIdLength} characters`;
  for (const k of ['t', 'x', 'z'] as const) if (!num(o[k])) return `${at}.${k} must be a number`;
  if (Math.abs(o.x as number) > TRACK_LIMITS.maxCoordinate || Math.abs(o.z as number) > TRACK_LIMITS.maxCoordinate) return `${at} is more than ${TRACK_LIMITS.maxCoordinate} m from the origin`;
  const out: TagPosition = { tag: o.tag as string, t: o.t as number, x: o.x as number, z: o.z as number };
  for (const k of ['y', 'heading', 'speed', 'battery'] as const) {
    if (o[k] === undefined) continue;
    if (!num(o[k])) return `${at}.${k} must be a number`;
    out[k] = o[k] as number;
  }
  if (out.speed !== undefined && out.speed < 0) return `${at}.speed must be 0 or more`;
  if (out.battery !== undefined && (out.battery < 0 || out.battery > 1)) return `${at}.battery must be from 0 to 1`;
  return out;
}

/** How omlox Locations map to the site's frame. */
export interface OmloxOptions {
  /** Milliseconds since 1970 that are second 0 on the site's clock. */
  epoch: number;
  /** Which omlox coordinate is the floor's z: "y" (the default; omlox local coordinates are x, y on the floor and z up) or "-y". */
  zFrom?: 'y' | '-y';
}

/**
 * Read a generic message, or one or a list of omlox hub Location objects
 * (`provider_id` is the tag, `position.coordinates` local metres, `timestamp_generated`
 * the time). Locations in another `crs` than "local" are refused: give positions in metres.
 */
export function readTagMessage(payload: unknown, omlox?: OmloxOptions): ReadResult {
  if (payload && typeof payload === 'object' && !Array.isArray(payload) && (payload as { positions?: unknown }).positions !== undefined) {
    const m = payload as Record<string, unknown>;
    if (m.positions !== 1) return { ok: false, reason: 'positions must be 1 (the format version)' };
    if (!id(m.source)) return { ok: false, reason: 'source must be a non-empty string' };
    if (m.seq !== undefined && !(Number.isInteger(m.seq) && (m.seq as number) >= 0)) return { ok: false, reason: 'seq must be a whole number, 0 or more' };
    if (!Array.isArray(m.tags)) return { ok: false, reason: 'tags must be a list' };
    if (m.tags.length > TRACK_LIMITS.maxTagsPerMessage) return { ok: false, reason: `more than ${TRACK_LIMITS.maxTagsPerMessage} tags in one message` };
    const positions: TagPosition[] = [];
    for (let i = 0; i < m.tags.length; i++) {
      const p = position(m.tags[i], `tags[${i}]`);
      if (typeof p === 'string') return { ok: false, reason: p };
      positions.push(p);
    }
    return { ok: true, source: m.source as string, ...(m.seq !== undefined && { seq: m.seq as number }), positions };
  }
  const list = Array.isArray(payload) ? payload : [payload];
  if (!list.length || !list.every((l) => l && typeof l === 'object' && 'provider_id' in (l as object))) return { ok: false, reason: 'not a tag-positions message ({ positions: 1, … }) or omlox Location (provider_id, position, timestamp_generated)' };
  if (!omlox) return { ok: false, reason: 'an omlox Location needs the omlox option (its epoch)' };
  if (list.length > TRACK_LIMITS.maxTagsPerMessage) return { ok: false, reason: `more than ${TRACK_LIMITS.maxTagsPerMessage} locations in one message` };
  const positions: TagPosition[] = [];
  let source = '';
  for (let i = 0; i < list.length; i++) {
    const l = list[i] as Record<string, unknown>;
    const at = Array.isArray(payload) ? `[${i}]` : 'location';
    if (l.crs !== undefined && l.crs !== 'local') return { ok: false, reason: `${at}.crs is ${JSON.stringify(l.crs)}: only "local" (metres in the site's frame) is read` };
    const c = (l.position as { coordinates?: unknown } | undefined)?.coordinates;
    if (!Array.isArray(c) || c.length < 2 || !c.every(num)) return { ok: false, reason: `${at}.position.coordinates must be [x, y] or [x, y, z] numbers` };
    const ms = typeof l.timestamp_generated === 'string' ? Date.parse(l.timestamp_generated) : NaN;
    if (!Number.isFinite(ms)) return { ok: false, reason: `${at}.timestamp_generated must be an ISO 8601 time` };
    const [x, y, z] = c as number[];
    const p = position({ tag: l.provider_id, t: (ms - omlox.epoch) / 1000, x, z: omlox.zFrom === '-y' ? -y! : y, ...(z !== undefined && { y: z }), ...(num(l.speed) && { speed: l.speed }), ...(num(l.course) && { heading: omloxHeading(l.course as number, omlox.zFrom) }) }, at);
    if (typeof p === 'string') return { ok: false, reason: p };
    positions.push(p);
    source ||= typeof l.source === 'string' && l.source ? l.source : 'omlox';
  }
  return { ok: true, source, positions };
}

/**
 * An omlox `course` (degrees clockwise from the local +y axis) as a heading here
 * (degrees from +x, counter-clockwise seen from above, so 90 is -z), in [0, 360).
 * Local +y becomes -z with `zFrom: '-y'` and +z otherwise.
 */
function omloxHeading(course: number, zFrom: string | undefined): number {
  const h = zFrom === '-y' ? 90 - course : course - 90;
  return ((h % 360) + 360) % 360;
}
