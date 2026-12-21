/**
 * Messages between viewers watching one simulation together
 * (`openflow3d/share`). Every message is one JSON object, sent as text, with
 * `share: 1`, a `type`, the sender's id (`from`) and the scenario's digest
 * (`scene`). Runs are deterministic, so only shared state travels (the clock,
 * the presenter's camera, what is selected), never the positions of loads.
 *
 * Text from another viewer is untrusted: `parseShareMessage` checks every field
 * (types, ranges, lengths, no unknown keys) and refuses anything else, the same
 * way the embed protocol's scene side does.
 */

/** Shared views. `walk` is not shared: a presenter walking is shown to followers as an orbit view from the same place. */
export type ShareViewMode = 'orbit' | 'plan' | 'ride';
export type ShareHeat = 'congestion' | 'utilisation' | null;
export type ShareMode = 'present' | 'free';
export type Vec3 = [number, number, number];

/** Where a camera is: its position, the point it looks at, and (plan view) its zoom. */
export interface ShareCamera {
  position: Vec3;
  target: Vec3;
  zoom?: number;
}

/** What one viewer sees, apart from the clock. The presenter's is everyone's in presenter mode. */
export interface ShareLook {
  view: ShareViewMode;
  camera: ShareCamera | null;
  /** The selected (and in ride view followed) load id, or null. */
  selected: number | null;
  /** The selected (and in ride view followed) person, vehicle or machine id, or null. */
  rider: string | null;
  heat: ShareHeat;
  labels: boolean;
}

/** The fields every message has. */
interface Envelope {
  share: 1;
  /** Sender's peer id. */
  from: string;
  /** The scenario's digest (64 hex digits). Messages for another scenario are dropped. */
  scene: string;
}

export type ShareMessage = Envelope &
  (
    | { type: 'hello'; name: string; color: string }
    | { type: 'presence'; name: string; color: string; following: boolean; view: ShareViewMode | 'walk'; target: Vec3 | null }
    | { type: 'bye' }
    /** Sent to a viewer that joins with another scenario. */
    | { type: 'refuse'; to: string }
    | { type: 'ping'; to: string; t0: number }
    | { type: 'pong'; to: string; t0: number; t1: number }
    /** The shared clock, from the clock keeper. `now` is the keeper's clock (ms) when it sent it. */
    | { type: 'clock'; v: number; by: string; time: number; playing: boolean; speed: number; now: number }
    /** Asks the clock keeper to change the clock. */
    | { type: 'command'; op: 'play' | 'pause' | 'seek' | 'speed'; value?: number }
    /** Who presents, and whether the presenter has locked the room (no one else may take over or end presenting). Last writer wins by (v, by). */
    | { type: 'room'; v: number; by: string; mode: ShareMode; presenter: string | null; locked: boolean }
    /** What the presenter sees; `summon` asks everyone to look at it now ("bring everyone here"). */
    | ({ type: 'look'; summon: boolean } & ShareLook)
  );

export type ShareMessageType = ShareMessage['type'];

/** Limits on what a session accepts. Change them with the session's `limits` option. */
export const SHARE_LIMITS = {
  /** Largest message, in bytes of UTF-8. The largest valid message is about 1.2 KB (a look with a long rider). */
  maxMessageBytes: 4096,
  /** Longest viewer name, in characters. */
  maxNameLength: 40,
  /** Most other viewers a session keeps track of; more are ignored. */
  maxPeers: 64,
  /** Messages per second accepted from one viewer, on average... */
  maxPerSecond: 20,
  /** ...with bursts of up to this many. */
  burst: 40,
} as const;

export interface ShareLimits {
  maxMessageBytes: number;
  maxNameLength: number;
  maxPeers: number;
  maxPerSecond: number;
  burst: number;
}

/** Largest simulated time (about 31 years), speed and coordinate a message may carry. */
const MAX_TIME = 1e9;
const MAX_SPEED = 1e5;
const MAX_COORD = 1e6;
const MAX_VERSION = Number.MAX_SAFE_INTEGER;

const ID = /^[A-Za-z0-9_-]{1,32}$/;
const SCENE = /^[0-9a-f]{64}$/;
const COLOR = /^#[0-9a-f]{6}$/;
const VIEWS: readonly string[] = ['orbit', 'plan', 'ride'];
const HEATS: readonly unknown[] = ['congestion', 'utilisation', null];
const OPS: readonly string[] = ['play', 'pause', 'seek', 'speed'];

/** The keys each type may have, beyond `share`, `type`, `from` and `scene`. Optional keys end in `?`. */
const FIELDS: Record<ShareMessageType, readonly string[]> = {
  hello: ['name', 'color'],
  presence: ['name', 'color', 'following', 'view', 'target'],
  bye: [],
  refuse: ['to'],
  ping: ['to', 't0'],
  pong: ['to', 't0', 't1'],
  clock: ['v', 'by', 'time', 'playing', 'speed', 'now'],
  command: ['op', 'value?'],
  room: ['v', 'by', 'mode', 'presenter', 'locked'],
  look: ['summon', 'view', 'camera', 'selected', 'rider', 'heat', 'labels'],
};

/** A peer id: 1 to 32 letters, digits, `-` and `_`. */
export const isPeerId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);
/** A scenario digest: 64 lower-case hex digits (as `scenarioDigest` gives). */
export const isSceneDigest = (v: unknown): v is string => typeof v === 'string' && SCENE.test(v);
/** A colour as `#rrggbb`, lower case. */
export const isShareColor = (v: unknown): v is string => typeof v === 'string' && COLOR.test(v);

/** What `parseShareMessage` returns. `reason` says which counter a refused message goes to. */
export type ParsedShareMessage = { ok: true; message: ShareMessage } | { ok: false; reason: 'oversized' | 'invalid'; error: string };

class Bad extends Error {}
const shown = (v: unknown): string =>
  typeof v === 'string' ? JSON.stringify(v.length > 40 ? `${v.slice(0, 40)}…` : v) : v === null ? 'null' : typeof v === 'object' ? (Array.isArray(v) ? 'a list' : 'an object') : String(v);
const fail = (path: string, want: string, got: unknown): never => {
  throw new Bad(`${path} must be ${want}, got ${shown(got)}`);
};

function num(o: Record<string, unknown>, k: string, min: number, max: number): void {
  const v = o[k];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) fail(k, `a finite number from ${min} to ${max}`, v);
}
function int(o: Record<string, unknown>, k: string, min: number, max: number): void {
  const v = o[k];
  if (!Number.isInteger(v) || (v as number) < min || (v as number) > max) fail(k, `a whole number from ${min} to ${max}`, v);
}
function bool(o: Record<string, unknown>, k: string): void {
  if (typeof o[k] !== 'boolean') fail(k, 'true or false', o[k]);
}
function oneOf(o: Record<string, unknown>, k: string, list: readonly unknown[]): void {
  if (!list.includes(o[k])) fail(k, `one of ${list.map((x) => (x === null ? 'null' : String(x))).join(', ')}`, o[k]);
}
function vec(path: string, v: unknown): void {
  if (!Array.isArray(v) || v.length !== 3 || !v.every((c) => typeof c === 'number' && Number.isFinite(c) && Math.abs(c) <= MAX_COORD))
    fail(path, `[x, y, z]: three finite numbers within ±${MAX_COORD}`, v);
}
function peer(o: Record<string, unknown>, k: string): void {
  if (!isPeerId(o[k])) fail(k, 'a peer id (1 to 32 letters, digits, - and _)', o[k]);
}
function name(o: Record<string, unknown>, k: string, max: number): void {
  const v = o[k];
  // No control characters: a name is shown as text in a list and a marker.
  if (typeof v !== 'string' || v.length < 1 || v.length > max || /[\u0000-\u001f\u007f]/.test(v)) fail(k, `a name of 1 to ${max} characters without control characters`, v);
}

function checkLook(o: Record<string, unknown>): void {
  oneOf(o, 'view', VIEWS);
  if (o.camera !== null) {
    const c = o.camera;
    if (!c || typeof c !== 'object' || Array.isArray(c)) fail('camera', 'null or { position, target, zoom? }', c);
    const cam = c as Record<string, unknown>;
    for (const k of Object.keys(cam)) if (k !== 'position' && k !== 'target' && k !== 'zoom') throw new Bad(`camera has an unknown key ${shown(k)}`);
    vec('camera.position', cam.position);
    vec('camera.target', cam.target);
    if (cam.zoom !== undefined && (typeof cam.zoom !== 'number' || !Number.isFinite(cam.zoom) || cam.zoom <= 0 || cam.zoom > 1e4))
      fail('camera.zoom', 'a number above 0 and at most 10000', cam.zoom);
  }
  if (o.selected !== null) int(o, 'selected', 0, Number.MAX_SAFE_INTEGER);
  if (o.rider !== null && (typeof o.rider !== 'string' || o.rider.length < 1 || o.rider.length > 128)) fail('rider', 'null or an id of 1 to 128 characters', o.rider);
  oneOf(o, 'heat', HEATS);
  bool(o, 'labels');
}

/** UTF-8 length of a string without encoding it. */
function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

/**
 * Check a message from another viewer: text (JSON) of at most
 * `limits.maxMessageBytes` bytes, or an object, that is exactly one of the
 * `ShareMessage` types with every field valid and no other keys. Returns the
 * message, or why it was refused (`oversized` or `invalid`) with an error that
 * names the field. Never throws.
 */
export function parseShareMessage(data: unknown, limits: Partial<ShareLimits> = {}): ParsedShareMessage {
  const max = limits.maxMessageBytes ?? SHARE_LIMITS.maxMessageBytes;
  const maxName = limits.maxNameLength ?? SHARE_LIMITS.maxNameLength;
  let o: unknown = data;
  if (typeof data === 'string') {
    // Count before parsing: a long string is refused without being parsed.
    if (data.length > max || utf8Length(data) > max) return { ok: false, reason: 'oversized', error: `message is over ${max} bytes` };
    try {
      o = JSON.parse(data);
    } catch {
      return { ok: false, reason: 'invalid', error: 'message is not JSON' };
    }
  } else {
    let text: string | undefined;
    try {
      text = JSON.stringify(data);
    } catch {
      return { ok: false, reason: 'invalid', error: 'message cannot be written as JSON' };
    }
    if (text === undefined) return { ok: false, reason: 'invalid', error: 'message must be an object' };
    if (utf8Length(text) > max) return { ok: false, reason: 'oversized', error: `message is over ${max} bytes` };
  }
  try {
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Bad('message must be an object');
    const m = o as Record<string, unknown>;
    if (m.share !== 1) fail('share', '1', m.share);
    if (typeof m.type !== 'string' || !Object.hasOwn(FIELDS, m.type)) fail('type', `one of ${Object.keys(FIELDS).join(', ')}`, m.type);
    const type = m.type as ShareMessageType;
    const allowed = new Set(['share', 'type', 'from', 'scene', ...FIELDS[type].map((k) => k.replace('?', ''))]);
    // `__proto__` from JSON.parse is an own key: refused like any unknown key.
    for (const k of Object.keys(m)) if (!allowed.has(k)) throw new Bad(`${type} message has an unknown key ${shown(k)}`);
    for (const k of FIELDS[type]) if (!k.endsWith('?') && !Object.hasOwn(m, k)) throw new Bad(`${type} message needs ${k}`);
    peer(m, 'from');
    if (!isSceneDigest(m.scene)) fail('scene', 'a scenario digest (64 lower-case hex digits)', m.scene);
    switch (type) {
      case 'hello':
      case 'presence':
        name(m, 'name', maxName);
        if (!isShareColor(m.color)) fail('color', 'a colour #rrggbb (lower case)', m.color);
        if (type === 'presence') {
          bool(m, 'following');
          oneOf(m, 'view', [...VIEWS, 'walk']);
          if (m.target !== null) vec('target', m.target);
        }
        break;
      case 'bye':
        break;
      case 'refuse':
        peer(m, 'to');
        break;
      case 'ping':
        peer(m, 'to');
        num(m, 't0', -1e15, 1e15);
        break;
      case 'pong':
        peer(m, 'to');
        num(m, 't0', -1e15, 1e15);
        num(m, 't1', -1e15, 1e15);
        break;
      case 'clock':
        int(m, 'v', 0, MAX_VERSION);
        peer(m, 'by');
        num(m, 'time', 0, MAX_TIME);
        bool(m, 'playing');
        num(m, 'speed', 0, MAX_SPEED);
        num(m, 'now', -1e15, 1e15);
        break;
      case 'command':
        oneOf(m, 'op', OPS);
        if (m.op === 'seek') num(m, 'value', 0, MAX_TIME);
        else if (m.op === 'speed') num(m, 'value', 0, MAX_SPEED);
        else if (m.value !== undefined) throw new Bad(`command ${m.op} takes no value`);
        break;
      case 'room':
        int(m, 'v', 0, MAX_VERSION);
        peer(m, 'by');
        oneOf(m, 'mode', ['present', 'free']);
        if (m.presenter !== null) peer(m, 'presenter');
        if (m.mode === 'present' && m.presenter === null) throw new Bad('room in present mode needs a presenter');
        bool(m, 'locked');
        if (m.locked && m.mode !== 'present') throw new Bad('room can only be locked in present mode');
        break;
      case 'look':
        bool(m, 'summon');
        checkLook(m);
        break;
    }
    return { ok: true, message: m as unknown as ShareMessage };
  } catch (e) {
    if (e instanceof Bad) return { ok: false, reason: 'invalid', error: e.message };
    throw e;
  }
}

/** Limits as given, each checked: a whole number of at least 1 (else RangeError naming it). */
export function checkShareLimits(where: string, limits: unknown): ShareLimits {
  if (limits === undefined) return { ...SHARE_LIMITS };
  if (!limits || typeof limits !== 'object' || Array.isArray(limits)) throw new TypeError(`${where}: limits must be an object, got ${shown(limits)}`);
  const out: ShareLimits = { ...SHARE_LIMITS };
  for (const [k, v] of Object.entries(limits)) {
    if (!Object.hasOwn(SHARE_LIMITS, k)) throw new RangeError(`${where}: limits has an unknown key ${shown(k)} (known: ${Object.keys(SHARE_LIMITS).join(', ')})`);
    if (!Number.isInteger(v) || (v as number) < 1) throw new RangeError(`${where}: limits.${k} must be a whole number >= 1, got ${shown(v)}`);
    out[k as keyof ShareLimits] = v as number;
  }
  // The floor is 512 (kept as it was); the largest valid message is a look with a 128-character rider of
  // escaped or non-ASCII characters, about 1.2 KB, so a limit under 1300 can refuse some valid looks.
  if (out.maxMessageBytes < 512) throw new RangeError(`${where}: limits.maxMessageBytes must be at least 512 (and at least 1300 to take every valid message: a look with a long rider can be about 1.2 KB), got ${out.maxMessageBytes}`);
  return out;
}
