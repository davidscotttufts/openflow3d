import {
  type ShareCamera,
  type ShareLimits,
  type ShareLook,
  type ShareMessage,
  type ShareMode,
  type Vec3,
  checkShareLimits,
  isPeerId,
  isSceneDigest,
  isShareColor,
  parseShareMessage,
} from './protocol.js';
import type { ShareTransport } from './transports.js';

/**
 * The time source of a session: `now()` in milliseconds (any origin; viewers'
 * clocks need not agree, the session measures how far apart they are) and
 * timers. Tests pass a fake one.
 */
export interface ShareClock {
  now(): number;
  /** Call `fn` every `ms`; returns a function that stops it. */
  every(ms: number, fn: () => void): () => void;
  /** Call `fn` once after `ms`; returns a function that cancels it. */
  after(ms: number, fn: () => void): () => void;
}

/** The real clock: `performance.timeOrigin + performance.now()` (steady, never jumps) and `setInterval`/`setTimeout`. */
export const systemClock: ShareClock = {
  now: () => performance.timeOrigin + performance.now(),
  every(ms, fn) {
    const h = setInterval(fn, ms);
    return () => clearInterval(h);
  },
  after(ms, fn) {
    const h = setTimeout(fn, ms);
    return () => clearTimeout(h);
  },
};

export interface ShareOptions {
  /** How messages travel: `broadcastChannelTransport`, `callbackTransport` or `relayTransport`. */
  transport: ShareTransport;
  /**
   * The scenario's digest (`scenarioDigest(scenario)`, 64 hex digits). A viewer
   * whose digest differs from the room's is refused. If you give the seed
   * apart from the scenario, fold it in: `sha256Hex(scenarioDigest(s) + ':' + seed)`.
   */
  scenario: string;
  /** Shown to the others: 1 to 40 characters. Default "Viewer" and the start of the id. */
  name?: string;
  /** `#rrggbb`. Default: one of eight colours, picked from the id. */
  color?: string;
  /** Peer id: 1 to 32 letters, digits, - and _. Default: random. Must differ from the others' ids. */
  id?: string;
  /** How often presence, the clock and time checks are sent, ms. Default 1000. */
  heartbeatMs?: number;
  /** A viewer not heard from for this long has left, ms. Default 3.5 heartbeats. */
  timeoutMs?: number;
  /** Playback within this many ms of the shared clock is left alone. Default 100. */
  toleranceMs?: number;
  /** Further than this many ms of playback from the shared clock, a viewer jumps (seeks) instead of catching up. Default 1000. */
  seekBeyondMs?: number;
  /** To catch up, playback runs at most this much faster or slower (0.2 = ±20%). Default 0.2. */
  maxRateChange?: number;
  /** The presenter's camera is sent at most this often, ms. Default 100. */
  lookMs?: number;
  /**
   * Present as soon as this viewer has joined (`present()`), locked or not
   * (`{ locked: true }`), for the viewer that opens a room. Ignored, with
   * `present()` returning false, if someone has already locked the room.
   */
  present?: boolean | { locked?: boolean };
  /** The clock to start from when this viewer is the first in the room. Default 0 s, paused, speed 1. */
  start?: { time?: number; playing?: boolean; speed?: number };
  /** Message limits (`SHARE_LIMITS`). */
  limits?: Partial<ShareLimits>;
  /** Time source. Default `systemClock`. */
  clock?: ShareClock;
}

/** A viewer in the room. */
export interface SharePeer {
  id: string;
  name: string;
  color: string;
  /** This viewer. */
  self: boolean;
  presenter: boolean;
  /** Keeps the shared clock (the presenter, else the viewer with the smallest id). */
  keeper: boolean;
  /** Follows the presenter's view (in presenter mode). */
  following: boolean;
  /** The point the viewer's camera looks at, or null. */
  target: Vec3 | null;
  view: string;
}

/** The shared clock as this viewer sees it now. */
export interface ShareClockState {
  /** Simulated seconds now. */
  time: number;
  playing: boolean;
  speed: number;
  /** Version: goes up with every change. */
  version: number;
}

/** What a viewer should do to stay on the shared clock (`ShareSession.correction`). */
export interface ShareCorrection {
  /** Shared simulated time now. */
  target: number;
  /** Local time − shared time, simulated seconds (positive: ahead). */
  error: number;
  /** `none`: close enough; `adjust`: play at `speed` for now; `seek`: jump to `target`. */
  action: 'none' | 'adjust' | 'seek';
  playing: boolean;
  /** The speed to play at: the shared speed, a little faster or slower while catching up. */
  speed: number;
}

export interface ShareStats {
  /** Messages handed in by the transport. */
  received: number;
  /** Messages used. */
  accepted: number;
  sent: number;
  /** Messages refused, by reason. */
  dropped: {
    /** Over `limits.maxMessageBytes`. */
    oversized: number;
    /** Not JSON, or not a valid message. */
    invalid: number;
    /** For another scenario. */
    mismatch: number;
    /** Over a sender's rate (`limits.maxPerSecond`, `limits.burst`). */
    rate: number;
    /** A command or change its sender may not make (only the presenter controls in presenter mode). */
    notAllowed: number;
    /** From a new viewer when `limits.maxPeers` are already there. */
    full: number;
  };
}

export interface ShareEvents {
  /** The shared clock changed (play, pause, seek, speed, or a new keeper). */
  clock: ShareClockState;
  /** The look to show changed: the presenter's when following, or a "bring everyone here". */
  look: { look: ShareLook; summon: boolean; from: string };
  /** Presenter mode, the presenter, the clock keeper or following changed. */
  room: { mode: ShareMode; presenter: string | null; keeper: string | null; following: boolean; locked: boolean };
  /** Someone came, left, or moved their camera. */
  peers: SharePeer[];
  /** The room shows another scenario: the session has closed. */
  refused: { message: string };
  /** A message was dropped. */
  drop: { reason: keyof ShareStats['dropped']; error: string };
}

interface Peer {
  id: string;
  name: string;
  color: string;
  seen: number;
  following: boolean;
  target: Vec3 | null;
  view: string;
  /** Best (lowest round trip) clock offsets measured: their clock − ours. */
  samples: { rtt: number; offset: number }[];
  /** Offset from the last clock message, when no ping has been answered yet. */
  rough: number | null;
  bucket: { tokens: number; at: number };
  /** From when this viewer may keep the clock in free mode: one that has just come is still joining. */
  eligibleAt: number;
  /** Its hello has been answered (a hello is answered once). */
  welcomed: boolean;
  /** When its last ping was answered. */
  lastPong: number;
}

interface Clock {
  v: number;
  by: string;
  time: number;
  playing: boolean;
  speed: number;
  /** The ms at which the shared time was `time`: on our clock, or on `src`'s when that is set. */
  anchor: number;
  /** The viewer whose clock `anchor` is on (the keeper that sent it), or null for ours. Read through the best offset known now, so it gets better as pings are answered. */
  src?: string | null;
}

const COLORS = ['#2f6fd6', '#0f9d8a', '#8a4fd1', '#d1662f', '#c23b6c', '#5b8c1e', '#b8860b', '#2a8fb5'];
const DEFAULT_LOOK: ShareLook = { view: 'orbit', camera: null, selected: null, rider: null, heat: null, labels: false };
const shown = (v: unknown): string => (typeof v === 'string' ? JSON.stringify(v) : v === null ? 'null' : typeof v === 'object' ? (Array.isArray(v) ? 'a list' : 'an object') : String(v));
/** (v, by) order: a higher version wins, the larger id breaks a tie. */
const newer = (a: { v: number; by: string }, b: { v: number; by: string }) => a.v > b.v || (a.v === b.v && a.by > b.by);
/** A room version more than this far ahead of the one we have is refused: one message must not push it near the largest a message may carry, where no later change could follow it. */
const MAX_VERSION_JUMP = 1_000_000;
/** A keeper that takes over a clock whose version is past this starts again at 1 (a new keeper's clock is taken whatever its version). */
const VERSION_RESTART = 2 ** 52;
/** Once this many clock offsets have been measured, the keeper is pinged only every PING_EVERY heartbeats. */
const PING_SAMPLES = 4;
const PING_EVERY = 8;
const randomId = (): string => {
  const b = new Uint8Array(9);
  globalThis.crypto.getRandomValues(b);
  return [...b].map((x) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[x & 63]).join('');
};

function positive(where: string, k: string, v: unknown, d: number, max = 3_600_000): number {
  if (v === undefined) return d;
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v > max) throw new RangeError(`${where}: ${k} must be a number above 0 and at most ${max}, got ${shown(v)}`);
  return v;
}

const OPTION_KEYS = ['transport', 'scenario', 'name', 'color', 'id', 'heartbeatMs', 'timeoutMs', 'toleranceMs', 'seekBeyondMs', 'maxRateChange', 'lookMs', 'present', 'start', 'limits', 'clock'];

/**
 * One viewer's side of a shared viewing: keeps the shared clock, who presents
 * and the presenter's view in step with the others in the room. It draws
 * nothing; `attachView` connects it to a `FlowView`, or read `correction()`,
 * `look` and `peers` yourself.
 *
 * How it works: one viewer keeps the clock (the presenter, else the one with
 * the smallest id) and sends it every heartbeat and on every change; the
 * others measure how far their clock is from the keeper's (ping and pong) and
 * so know the shared time to within a few milliseconds. Changes from others go
 * to the keeper as commands and take effect in the order it gets them, so
 * every viewer ends with the same clock. Who presents is last-writer-wins.
 *
 * Every change is judged by its sender's id (`from`): only the keeper's clock
 * is taken, only the presenter changes the room while presenting, and no one
 * while it is locked. The relay proves `from` (an id belongs to one stream);
 * a `BroadcastChannel` or your own channel does not (docs/share.md, "Who can
 * do what").
 */
export class ShareSession {
  readonly id: string;
  readonly name: string;
  readonly color: string;
  readonly scenario: string;
  readonly stats: ShareStats = { received: 0, accepted: 0, sent: 0, dropped: { oversized: 0, invalid: 0, mismatch: 0, rate: 0, notAllowed: 0, full: 0 } };

  private readonly transport: ShareTransport;
  private readonly clockSource: ShareClock;
  private readonly limits: ShareLimits;
  private readonly heartbeatMs: number;
  private readonly timeoutMs: number;
  private readonly toleranceMs: number;
  private readonly seekBeyondMs: number;
  private readonly maxRate: number;
  private readonly lookMs: number;
  private readonly peerMap = new Map<string, Peer>();
  private readonly listeners: { [K in keyof ShareEvents]: Set<(v: ShareEvents[K]) => void> } = {
    clock: new Set(),
    look: new Set(),
    room: new Set(),
    peers: new Set(),
    refused: new Set(),
    drop: new Set(),
  };
  private clockState: Clock;
  private pending: { clock: Clock; base: number; until: number } | null = null;
  private room: { v: number; by: string; mode: ShareMode; presenter: string | null; locked: boolean } = { v: 0, by: '', mode: 'free', presenter: null, locked: false };
  private ownLook: ShareLook = { ...DEFAULT_LOOK };
  private presenterLook: ShareLook | null = null;
  private followValue = true;
  private joining = true;
  private mismatchSeen = false;
  private isClosed = false;
  private wasRefused = false;
  private keeperId: string | null = null;
  private lastLookSent = -Infinity;
  private lookTimer: (() => void) | null = null;
  private presenceTimer: (() => void) | null = null;
  private lastPresence = -Infinity;
  private lastWelcome = -Infinity;
  private welcomeTimer: (() => void) | null = null;
  private pingWait = 0;
  /** The last viewer whose clock this one took. */
  private lastClockFrom: string | null = null;
  /** Pongs this viewer may still send: at most a fifth of `limits.maxPerSecond`, so the keeper's answers to everyone's pings leave room for the rest. */
  private pongBucket: { tokens: number; at: number };
  private readonly stops: (() => void)[] = [];
  private readonly refusedIds = new Set<string>();
  private readonly presentAtStart: { locked: boolean } | null;

  constructor(opts: ShareOptions) {
    const W = 'ShareSession';
    if (!opts || typeof opts !== 'object') throw new TypeError(`${W}: options must be an object, got ${shown(opts)}`);
    for (const k of Object.keys(opts)) if (!OPTION_KEYS.includes(k)) throw new RangeError(`${W}: unknown option ${shown(k)} (options: ${OPTION_KEYS.join(', ')})`);
    const t = opts.transport;
    if (!t || typeof t.send !== 'function' || typeof t.onMessage !== 'function' || typeof t.close !== 'function')
      throw new TypeError(`${W}: transport must have send, onMessage and close (use broadcastChannelTransport, callbackTransport or relayTransport), got ${shown(t)}`);
    if (!isSceneDigest(opts.scenario)) throw new RangeError(`${W}: scenario must be the scenario's digest, 64 lower-case hex digits (scenarioDigest(scenario)), got ${shown(opts.scenario)}`);
    const id = opts.id ?? randomId();
    if (!isPeerId(id)) throw new RangeError(`${W}: id must be 1 to 32 letters, digits, - and _, got ${shown(id)}`);
    this.limits = checkShareLimits(W, opts.limits);
    const name = opts.name ?? `Viewer ${id.slice(0, 4)}`;
    if (typeof name !== 'string' || name.length < 1 || name.length > this.limits.maxNameLength || /[\u0000-\u001f\u007f]/.test(name))
      throw new RangeError(`${W}: name must be 1 to ${this.limits.maxNameLength} characters without control characters, got ${shown(name)}`);
    const color = opts.color === undefined ? COLORS[[...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % COLORS.length]! : typeof opts.color === 'string' ? opts.color.toLowerCase() : opts.color;
    if (!isShareColor(color)) throw new RangeError(`${W}: color must be #rrggbb, got ${shown(opts.color)}`);
    const clock = opts.clock ?? systemClock;
    if (!clock || typeof clock.now !== 'function' || typeof clock.every !== 'function' || typeof clock.after !== 'function')
      throw new TypeError(`${W}: clock must have now, every and after, got ${shown(clock)}`);
    this.heartbeatMs = positive(W, 'heartbeatMs', opts.heartbeatMs, 1000, 60_000);
    this.timeoutMs = positive(W, 'timeoutMs', opts.timeoutMs, this.heartbeatMs * 3.5);
    if (this.timeoutMs <= this.heartbeatMs) throw new RangeError(`${W}: timeoutMs (${this.timeoutMs}) must be longer than heartbeatMs (${this.heartbeatMs})`);
    this.toleranceMs = positive(W, 'toleranceMs', opts.toleranceMs, 100);
    this.seekBeyondMs = positive(W, 'seekBeyondMs', opts.seekBeyondMs, 1000);
    if (this.seekBeyondMs <= this.toleranceMs) throw new RangeError(`${W}: seekBeyondMs (${this.seekBeyondMs}) must be more than toleranceMs (${this.toleranceMs})`);
    this.maxRate = positive(W, 'maxRateChange', opts.maxRateChange, 0.2, 0.9);
    this.lookMs = positive(W, 'lookMs', opts.lookMs, 100);
    const s = opts.start ?? {};
    if (!s || typeof s !== 'object') throw new TypeError(`${W}: start must be an object, got ${shown(s)}`);
    for (const k of Object.keys(s)) if (!['time', 'playing', 'speed'].includes(k)) throw new RangeError(`${W}: start has an unknown key ${shown(k)} (keys: time, playing, speed)`);
    const time = s.time ?? 0;
    if (typeof time !== 'number' || !Number.isFinite(time) || time < 0 || time > 1e9) throw new RangeError(`${W}: start.time must be a number from 0 to 1e9, got ${shown(time)}`);
    const speed = s.speed ?? 1;
    if (typeof speed !== 'number' || !Number.isFinite(speed) || speed < 0 || speed > 1e5) throw new RangeError(`${W}: start.speed must be a number from 0 to 100000, got ${shown(speed)}`);
    if (s.playing !== undefined && typeof s.playing !== 'boolean') throw new TypeError(`${W}: start.playing must be true or false, got ${shown(s.playing)}`);

    const p = opts.present;
    if (p !== undefined && typeof p !== 'boolean' && (!p || typeof p !== 'object' || Object.keys(p).some((k) => k !== 'locked') || (p.locked !== undefined && typeof p.locked !== 'boolean')))
      throw new TypeError(`${W}: present must be true, false or { locked: true or false }, got ${shown(p)}`);
    this.presentAtStart = p === true ? { locked: false } : p && typeof p === 'object' ? { locked: p.locked ?? false } : null;
    this.id = id;
    this.name = name;
    this.color = color;
    this.scenario = opts.scenario;
    this.transport = t;
    this.clockSource = clock;
    // Version 0: any clock from the room (version 1 and up) replaces it.
    this.clockState = { v: 0, by: '', time, playing: s.playing ?? false, speed, anchor: clock.now() };
    this.pongBucket = { tokens: this.pongRate(), at: clock.now() };

    this.stops.push(t.onMessage((text) => this.receive(text)));
    this.stops.push(clock.every(this.heartbeatMs, () => this.tick()));
    // Listen for the room for two heartbeats before keeping the clock: a room that
    // is already there sends its clock in that time, and this viewer joins it.
    this.stops.push(clock.after(this.heartbeatMs * 2, () => this.settle()));
    this.send({ type: 'hello', name, color });
  }

  // ------------------------------------------------------------ reading

  /** True once the session has listened to the room long enough to keep the clock. */
  get joined(): boolean {
    return !this.joining && !this.isClosed;
  }
  get closed(): boolean {
    return this.isClosed;
  }
  /** True when the room showed another scenario and the session closed. */
  get refused(): boolean {
    return this.wasRefused;
  }
  /** 'present' (everyone follows the presenter) or 'free' (each looks around on their own, same clock). */
  get mode(): ShareMode {
    return this.room.mode === 'present' && this.room.presenter !== null && this.isLive(this.room.presenter) ? 'present' : 'free';
  }
  /** The presenter's id, or null. */
  get presenter(): string | null {
    return this.mode === 'present' ? this.room.presenter : null;
  }
  get isPresenter(): boolean {
    return this.presenter === this.id;
  }
  /** The id of the viewer keeping the clock, or null while joining an empty room. */
  get keeper(): string | null {
    return this.keeperId;
  }
  /** In presenter mode: whether this viewer follows the presenter's view. */
  get following(): boolean {
    return this.followValue;
  }
  /**
   * True when the presenter has locked the room: no one else may take over
   * presenting or end it (and, as always in presenter mode, only the presenter
   * changes the time, play and pause, and speed). Others' attempts are dropped
   * and counted as `notAllowed`. Judged by the sender's id, which the relay
   * proves and a shared channel does not.
   */
  get locked(): boolean {
    return this.mode === 'present' && this.room.locked;
  }
  /** May this viewer start presenting now (false while someone else has locked the room)? */
  get canPresent(): boolean {
    return !this.locked || this.isPresenter;
  }
  /** May this viewer play, pause, seek or change speed (everyone in free mode, the presenter in presenter mode)? */
  get canControl(): boolean {
    return this.mode === 'free' || this.isPresenter;
  }

  /** Everyone in the room, this viewer first. */
  get peers(): SharePeer[] {
    const p = this.presenter;
    const k = this.keeperId;
    const own: SharePeer = { id: this.id, name: this.name, color: this.color, self: true, presenter: p === this.id, keeper: k === this.id, following: this.followValue, target: this.ownLook.camera?.target ?? null, view: this.ownLook.view };
    return [
      own,
      ...[...this.peerMap.values()].map((x) => ({ id: x.id, name: x.name, color: x.color, self: false, presenter: p === x.id, keeper: k === x.id, following: x.following, target: x.target, view: x.view })),
    ];
  }

  /** The shared clock now. */
  get clock(): ShareClockState {
    const c = this.current();
    return { time: this.timeAt(c, this.clockSource.now()), playing: c.playing, speed: c.speed, version: c.v };
  }

  /** Shared simulated time now, seconds. */
  time(): number {
    return this.timeAt(this.current(), this.clockSource.now());
  }

  /** This viewer's own look (what it last gave `setLook`). */
  get ownView(): ShareLook {
    return structuredCloneLook(this.ownLook);
  }

  /** The look to show: the presenter's while following one, else this viewer's own. */
  get look(): ShareLook {
    const l = this.mode === 'present' && !this.isPresenter && this.followValue && this.presenterLook ? this.presenterLook : this.ownLook;
    return structuredCloneLook(l);
  }

  /**
   * How to stay on the shared clock, given the local view's time (and the
   * simulation's step, so a paused view isn't moved for less than one step).
   * Within `toleranceMs` of playback: nothing. Up to `seekBeyondMs`: play a
   * little faster or slower (at most `maxRateChange`), so the gap closes in
   * about a second without a jump. Further, or paused: seek.
   */
  correction(localTime: number, step = 0): ShareCorrection {
    if (typeof localTime !== 'number' || !Number.isFinite(localTime)) throw new RangeError(`ShareSession.correction: localTime must be a finite number, got ${shown(localTime)}`);
    if (typeof step !== 'number' || !Number.isFinite(step) || step < 0) throw new RangeError(`ShareSession.correction: step must be a finite number >= 0, got ${shown(step)}`);
    const c = this.current();
    const target = this.timeAt(c, this.clockSource.now());
    const error = localTime - target;
    const tol = Math.max(step, c.playing ? (c.speed * this.toleranceMs) / 1000 : 0, 1e-6);
    const far = Math.max(tol, (c.speed * this.seekBeyondMs) / 1000);
    const out = (action: ShareCorrection['action'], speed = c.speed): ShareCorrection => ({ target, error, action, playing: c.playing, speed });
    if (!c.playing || c.speed === 0) return out(Math.abs(error) <= tol ? 'none' : 'seek');
    if (Math.abs(error) > far) return out('seek');
    // Close the gap over about one second of playback. Steered inside the
    // tolerance too (beyond a quarter of it), so a view that runs a little fast
    // or slow settles well inside it instead of bouncing along its edge.
    const rate = Math.abs(error) <= tol / 4 ? 1 : 1 - Math.max(-this.maxRate, Math.min(this.maxRate, error / c.speed));
    return out(Math.abs(error) <= tol ? 'none' : 'adjust', c.speed * rate);
  }

  // ------------------------------------------------------------ the clock

  /** Play. Returns false (and changes nothing) when this viewer may not control the clock. */
  play(): boolean {
    return this.command('play');
  }
  pause(): boolean {
    return this.command('pause');
  }
  /** Jump to `time` simulated seconds (0 to 1e9, else RangeError). */
  seek(time: number): boolean {
    if (typeof time !== 'number' || !Number.isFinite(time) || time < 0 || time > 1e9) throw new RangeError(`ShareSession.seek: time must be a number from 0 to 1e9 seconds, got ${shown(time)}`);
    return this.command('seek', time);
  }
  /** Simulated seconds per real second (0 to 100000, else RangeError). */
  setSpeed(speed: number): boolean {
    if (typeof speed !== 'number' || !Number.isFinite(speed) || speed < 0 || speed > 1e5) throw new RangeError(`ShareSession.setSpeed: speed must be a number from 0 to 100000, got ${shown(speed)}`);
    return this.command('speed', speed);
  }

  // ------------------------------------------------------------ presenting

  /**
   * Become the presenter (taking over from anyone presenting now): everyone
   * follows this viewer's view and only it controls the clock. With
   * `{ locked: true }` no one else can take over or end presenting until the
   * presenter unlocks (`setLocked(false)`), hands over or leaves. Returns false
   * (and changes nothing) while someone else has locked the room.
   */
  present(options: { locked?: boolean } = {}): boolean {
    this.assertOpen('present');
    if (!options || typeof options !== 'object' || Object.keys(options).some((k) => k !== 'locked')) throw new TypeError(`ShareSession.present: options must be { locked?: boolean }, got ${shown(options)}`);
    if (options.locked !== undefined && typeof options.locked !== 'boolean') throw new TypeError(`ShareSession.present: locked must be true or false, got ${shown(options.locked)}`);
    if (!this.canPresent) return false;
    this.setRoom('present', this.id, options.locked ?? (this.isPresenter && this.room.locked));
    this.sendLook(false);
    return true;
  }
  /** Lock or unlock the room (see `locked`). Only the presenter can; returns false otherwise. */
  setLocked(on: boolean): boolean {
    this.assertOpen('setLocked');
    if (typeof on !== 'boolean') throw new TypeError(`ShareSession.setLocked: on must be true or false, got ${shown(on)}`);
    if (!this.isPresenter) return false;
    if (this.room.locked !== on) this.setRoom('present', this.id, on);
    return true;
  }
  /** Stop presenting: back to free mode. Returns false if this viewer isn't the presenter. */
  stopPresenting(): boolean {
    this.assertOpen('stopPresenting');
    if (!this.isPresenter) return false;
    this.setRoom('free', null);
    return true;
  }
  /** Hand presenting to another viewer in the room (a lock stays, now held by them). Returns false if this viewer isn't the presenter; RangeError for an id not in the room. */
  handOver(id: string): boolean {
    this.assertOpen('handOver');
    if (!this.isPresenter) return false;
    if (!this.peerMap.has(id)) throw new RangeError(`ShareSession.handOver: no viewer ${shown(id)} in the room`);
    this.setRoom('present', id, this.room.locked);
    return true;
  }
  /** Follow the presenter's view again (after looking around on your own). */
  follow(): void {
    this.setFollowing(true);
  }
  /** Look around on your own; the clock stays shared. */
  unfollow(): void {
    this.setFollowing(false);
  }
  /**
   * Bring everyone here: everyone's view jumps to this viewer's (and in
   * presenter mode, everyone follows again). Only the presenter can in
   * presenter mode; returns false otherwise.
   */
  bringEveryoneHere(): boolean {
    this.assertOpen('bringEveryoneHere');
    if (!this.canControl) return false;
    this.sendLook(true);
    return true;
  }

  /**
   * Tell the session what this viewer sees now (any of its fields). The
   * presenter's look goes to everyone (at most every `lookMs`); everyone's
   * camera target goes into presence, for the markers.
   */
  setLook(look: Partial<ShareLook>): void {
    this.assertOpen('setLook');
    if (!look || typeof look !== 'object') throw new TypeError(`ShareSession.setLook: look must be an object, got ${shown(look)}`);
    for (const k of Object.keys(look)) if (!Object.hasOwn(DEFAULT_LOOK, k)) throw new RangeError(`ShareSession.setLook: unknown key ${shown(k)} (keys: ${Object.keys(DEFAULT_LOOK).join(', ')})`);
    const next = { ...this.ownLook, ...look };
    const check = parseShareMessage({ share: 1, type: 'look', from: this.id, scene: this.scenario, summon: false, ...next }, this.limits);
    if (!check.ok) throw new RangeError(`ShareSession.setLook: ${check.error}`);
    const before = this.ownLook;
    this.ownLook = structuredCloneLook(next);
    if (this.isPresenter) this.sendLookSoon();
    // Where this viewer looks, for the others' markers: sent soon, not only with the next heartbeat.
    // Not by the presenter: its look carries its camera already.
    else if (before.view !== next.view || String(before.camera?.target) !== String(next.camera?.target)) this.presenceSoon();
  }

  /** Listen for an event; returns a function that stops listening. */
  on<K extends keyof ShareEvents>(event: K, fn: (v: ShareEvents[K]) => void): () => void {
    if (!Object.hasOwn(this.listeners, event)) throw new TypeError(`ShareSession.on: unknown event ${shown(event)} (events: ${Object.keys(this.listeners).join(', ')})`);
    if (typeof fn !== 'function') throw new TypeError(`ShareSession.on('${event}'): the listener must be a function, got ${shown(fn)}`);
    const set = this.listeners[event] as Set<(v: ShareEvents[K]) => void>;
    set.add(fn);
    return () => set.delete(fn);
  }

  /** Leave the room: says goodbye, stops the timers and closes the transport. */
  close(): void {
    if (this.isClosed) return;
    if (!this.wasRefused) this.send({ type: 'bye' });
    this.isClosed = true;
    for (const s of this.stops.splice(0)) s();
    this.lookTimer?.();
    this.presenceTimer?.();
    this.welcomeTimer?.();
    this.transport.close();
  }

  // ------------------------------------------------------------ inside

  private assertOpen(what: string): void {
    if (this.isClosed) throw new Error(`ShareSession.${what}: the session is closed`);
  }

  private emit<K extends keyof ShareEvents>(event: K, v: ShareEvents[K]): void {
    for (const f of [...this.listeners[event]])
      try {
        (f as (x: ShareEvents[K]) => void)(v);
      } catch (err) {
        console.error(`openflow3d/share: a "${event}" listener threw`, err);
      }
  }

  private send(body: Record<string, unknown>): void {
    if (this.isClosed) return;
    this.stats.sent++;
    this.transport.send(JSON.stringify({ share: 1, from: this.id, scene: this.scenario, ...body }));
  }

  private isLive(id: string): boolean {
    return id === this.id || this.peerMap.has(id);
  }

  private current(): Clock {
    const p = this.pending;
    if (p && this.clockSource.now() < p.until) return p.clock;
    this.pending = null;
    return this.clockState;
  }

  private timeAt(c: Clock, now: number): number {
    return Math.max(0, c.playing ? c.time + ((now - this.localAnchor(c)) * c.speed) / 1000 : c.time);
  }

  /** A clock's anchor on our clock. */
  private localAnchor(c: Clock): number {
    if (!c.src) return c.anchor;
    return c.anchor - (this.offsetOf(this.peerMap.get(c.src)) ?? 0);
  }

  /** Forget a viewer; a clock anchored on theirs is moved onto ours first. */
  private removePeer(id: string): void {
    for (const c of [this.clockState, this.pending?.clock])
      if (c && c.src === id) {
        c.anchor = this.localAnchor(c);
        c.src = null;
      }
    this.peerMap.delete(id);
  }

  /** Their clock − ours, ms: from the best answered ping, else from the last clock message. */
  private offsetOf(p: Peer | undefined): number | null {
    if (!p) return null;
    // The shortest round trip; of equal ones the latest, so a measurement made when latency was uneven gives way.
    if (p.samples.length) return p.samples.reduce((a, b) => (b.rtt <= a.rtt ? b : a)).offset;
    return p.rough;
  }

  private applyOp(c: Clock, op: 'play' | 'pause' | 'seek' | 'speed', value: number | undefined, now: number): Clock {
    const t = this.timeAt(c, now);
    const n: Clock = { ...c, time: t, anchor: now, src: null };
    if (op === 'play') n.playing = true;
    else if (op === 'pause') n.playing = false;
    else if (op === 'seek') n.time = value!;
    else n.speed = value!;
    return n;
  }

  private command(op: 'play' | 'pause' | 'seek' | 'speed', value?: number): boolean {
    this.assertOpen(op === 'speed' ? 'setSpeed' : op);
    if (!this.canControl) return false;
    const now = this.clockSource.now();
    if (this.keeperId === this.id) {
      this.clockState = { ...this.applyOp(this.current(), op, value, now), v: this.clockState.v + 1, by: this.id };
      this.pending = null;
      this.sendClock();
    } else if (this.keeperId === null) {
      // Still joining and no one heard yet: change the local clock, but keep its
      // version, so a clock from a room that is already there still replaces it.
      this.clockState = { ...this.applyOp(this.current(), op, value, now), v: this.clockState.v, by: this.clockState.by };
      this.pending = null;
    } else {
      // Shown at once, until the keeper's answer (a newer clock) arrives.
      this.pending = { clock: this.applyOp(this.current(), op, value, now), base: this.clockState.v, until: now + this.heartbeatMs * 2 };
      this.send(value === undefined ? { type: 'command', op } : { type: 'command', op, value });
    }
    this.emit('clock', this.clock);
    return true;
  }

  private sendClock(): void {
    const c = this.clockState;
    const now = this.clockSource.now();
    this.send({ type: 'clock', v: c.v, by: c.by, time: Math.min(1e9, this.timeAt(c, now)), playing: c.playing, speed: c.speed, now });
  }

  private setRoom(mode: ShareMode, presenter: string | null, locked = false): void {
    this.room = { v: this.room.v + 1, by: this.id, mode, presenter, locked: mode === 'present' && locked };
    this.send({ type: 'room', ...this.room });
    if (presenter === this.id) this.followValue = true;
    this.elect();
    this.emitRoom();
  }

  private emitRoom(): void {
    this.emit('room', { mode: this.mode, presenter: this.presenter, keeper: this.keeperId, following: this.followValue, locked: this.locked });
  }

  private setFollowing(on: boolean): void {
    this.assertOpen(on ? 'follow' : 'unfollow');
    if (this.followValue === on) return;
    this.followValue = on;
    this.emitRoom();
    if (on && this.mode === 'present' && !this.isPresenter && this.presenterLook) this.emit('look', { look: this.look, summon: false, from: this.room.presenter! });
  }

  private sendLook(summon: boolean): void {
    this.lastLookSent = this.clockSource.now();
    this.lookTimer?.();
    this.lookTimer = null;
    this.send({ type: 'look', summon, ...this.ownLook });
  }

  /** The presenter's camera moves every frame: send it at most every `lookMs`, and the last one always. */
  private sendLookSoon(): void {
    const wait = this.lastLookSent + this.lookMs - this.clockSource.now();
    if (wait <= 0) this.sendLook(false);
    else if (!this.lookTimer) this.lookTimer = this.clockSource.after(wait, () => {
      this.lookTimer = null;
      if (!this.isClosed && this.isPresenter) this.sendLook(false);
    });
  }

  private presenceSoon(): void {
    if (this.presenceTimer) return;
    const wait = Math.max(0, this.lastPresence + 250 - this.clockSource.now());
    this.presenceTimer = this.clockSource.after(wait, () => {
      this.presenceTimer = null;
      if (!this.isClosed) this.presence();
    });
  }

  private presence(): void {
    this.lastPresence = this.clockSource.now();
    this.send({ type: 'presence', name: this.name, color: this.color, following: this.followValue, view: this.ownLook.view, target: this.ownLook.camera?.target ?? null });
  }

  /** Choose the clock keeper: the presenter if there is one, else the smallest id of those that have joined. */
  private elect(): void {
    const before = this.keeperId;
    let k: string | null;
    if (this.mode === 'present') k = this.room.presenter;
    else {
      // Not a viewer that has only just come (it is still joining and won't send a clock), unless it has sent one.
      const now = this.clockSource.now();
      const ids = [...this.peerMap.values()].filter((p) => p.eligibleAt <= now).map((p) => p.id);
      if (!this.joining) ids.push(this.id);
      k = ids.length ? ids.reduce((a, b) => (b < a ? b : a)) : null;
      // While joining, someone already there keeps the clock; until heard from, no one.
    }
    if (k === before) return;
    this.keeperId = k;
    if (k === this.id) {
      // Take over from where the shared clock is now, with a newer version, so the hand-over doesn't jump.
      const now = this.clockSource.now();
      const c = this.current();
      const v = Math.max(this.clockState.v, c.v);
      this.clockState = { ...c, time: this.timeAt(c, now), anchor: now, src: null, v: v >= VERSION_RESTART ? 1 : v + 1, by: this.id };
      this.pending = null;
      this.sendClock();
      this.emit('clock', this.clock);
    } else if (k) this.ping(k);
    this.emitRoom();
  }

  private ping(to: string): void {
    this.send({ type: 'ping', to, t0: this.clockSource.now() });
  }

  private settle(): void {
    if (this.isClosed || !this.joining) return;
    this.joining = false;
    // Only messages for other scenarios, nobody with this one: this is not our room.
    if (this.mismatchSeen && this.peerMap.size === 0) return this.refuse('the room shows another scenario');
    this.elect();
    if (this.presentAtStart) this.present(this.presentAtStart);
  }

  private refuse(why: string): void {
    if (this.wasRefused) return;
    this.wasRefused = true;
    const message = `openflow3d/share: ${why}; this viewer has scenario ${this.scenario.slice(0, 12)}…, so it left the room`;
    this.close();
    this.emit('refused', { message });
  }

  private tick(): void {
    if (this.isClosed) return;
    const now = this.clockSource.now();
    let changed = false;
    for (const [id, p] of this.peerMap)
      if (now - p.seen > this.timeoutMs) {
        this.removePeer(id);
        changed = true;
      }
    if (changed) this.afterPeersChanged();
    // A viewer heard for two heartbeats has joined and may keep the clock now.
    else this.elect();
    this.presence();
    if (this.keeperId === this.id) {
      // The room (before the clock, which only the room's keeper may send), so a viewer that missed a change (or was cut off) catches up.
      if (this.room.v > 0) this.send({ type: 'room', ...this.room });
      this.sendClock();
      // The presenter left without a word: the keeper says the room is free again.
      if (this.room.mode === 'present' && this.room.presenter !== null && !this.isLive(this.room.presenter)) this.setRoom('free', null);
    } else {
      // The viewer that made the last change says it again too: one who missed a hand-over takes it only from the presenter it knows.
      if (this.room.v > 0 && this.room.by === this.id) this.send({ type: 'room', ...this.room });
      if (this.keeperId) {
        // Every heartbeat until a few offsets are measured, then now and then: the keeper answers everyone's pings.
        const k = this.peerMap.get(this.keeperId);
        if (!k || k.samples.length < PING_SAMPLES || ++this.pingWait >= PING_EVERY) {
          this.pingWait = 0;
          this.ping(this.keeperId);
        }
      }
    }
    // The presenter's look, unless the camera moving has just sent it.
    if (this.isPresenter && this.clockSource.now() - this.lastLookSent >= this.heartbeatMs / 2) this.sendLook(false);
  }

  private pongRate(): number {
    return Math.max(1, this.limits.maxPerSecond / 5);
  }

  /** Answer newcomers: at most once a heartbeat, however many say hello. */
  private welcomeSoon(): void {
    if (this.welcomeTimer) return;
    const wait = this.lastWelcome + this.heartbeatMs - this.clockSource.now();
    if (wait <= 0) return this.welcome();
    this.welcomeTimer = this.clockSource.after(wait, () => {
      this.welcomeTimer = null;
      if (!this.isClosed) this.welcome();
    });
  }

  /** Tell newcomers who is here, the room, the clock and the presenter's view. */
  private welcome(): void {
    this.lastWelcome = this.clockSource.now();
    if (this.keeperId === this.id) {
      if (this.room.v > 0) this.send({ type: 'room', ...this.room });
      this.sendClock();
    } else this.presence();
    if (this.isPresenter) this.sendLookSoon();
  }

  private afterPeersChanged(): void {
    const wasPresenting = this.room.mode === 'present';
    this.elect();
    if (wasPresenting && this.mode === 'free') this.emitRoom();
    this.emit('peers', this.peers);
  }

  private drop(reason: keyof ShareStats['dropped'], error: string): void {
    this.stats.dropped[reason]++;
    this.emit('drop', { reason, error });
  }

  private receive(text: string): void {
    if (this.isClosed) return;
    this.stats.received++;
    const parsed = parseShareMessage(text, this.limits);
    if (!parsed.ok) return this.drop(parsed.reason, parsed.error);
    const m = parsed.message;
    if (m.from === this.id) return; // our own, echoed back
    const now = this.clockSource.now();
    if (m.scene !== this.scenario) {
      if (m.type === 'refuse' && m.to === this.id && this.joining) return this.refuse(`the room shows another scenario (${m.scene.slice(0, 12)}…)`);
      this.mismatchSeen = true;
      // Tell a viewer who joins with another scenario (they leave if they're new), once each.
      if (m.type === 'hello' && this.joined && !this.refusedIds.has(m.from) && this.refusedIds.size < 256) {
        this.refusedIds.add(m.from);
        this.send({ type: 'refuse', to: m.from });
      }
      return this.drop('mismatch', `message from ${m.from} is for another scenario`);
    }
    let p = this.peerMap.get(m.from);
    if (!p) {
      if (m.type === 'bye') return;
      if (this.peerMap.size >= this.limits.maxPeers) return this.drop('full', `already ${this.limits.maxPeers} viewers; ${m.from} ignored`);
      // Heard while joining: already in the room. Heard later: joining, so not the clock keeper for two heartbeats (or until it sends a clock).
      const eligibleAt = this.joining ? -Infinity : now + this.heartbeatMs * 2;
      p = { id: m.from, name: m.from, color: '#888888', seen: now, following: true, target: null, view: 'orbit', samples: [], rough: null, bucket: { tokens: this.limits.burst, at: now }, eligibleAt, welcomed: false, lastPong: -Infinity };
      this.peerMap.set(m.from, p);
      this.afterPeersChanged();
    }
    // A ping, pong or refuse for someone else: nothing to do, and not counted against the sender's rate (the keeper answers everyone's pings).
    if ('to' in m && m.to !== this.id) {
      p.seen = now;
      return;
    }
    // Token bucket per sender.
    const b = p.bucket;
    b.tokens = Math.min(this.limits.burst, b.tokens + ((now - b.at) / 1000) * this.limits.maxPerSecond);
    b.at = now;
    if (b.tokens < 1) return this.drop('rate', `${m.from} sends more than ${this.limits.maxPerSecond} messages a second`);
    b.tokens -= 1;
    p.seen = now;
    this.stats.accepted++;
    this.handle(m, p, now);
  }

  private handle(m: ShareMessage, p: Peer, now: number): void {
    switch (m.type) {
      case 'hello':
      case 'presence': {
        const moved = p.name !== m.name || p.color !== m.color || (m.type === 'presence' && (p.following !== m.following || p.view !== m.view || String(p.target) !== String(m.target)));
        p.name = m.name;
        p.color = m.color;
        if (m.type === 'presence') {
          p.following = m.following;
          p.view = m.view;
          p.target = m.target;
        }
        if (m.type === 'hello' && !p.welcomed) {
          // A newcomer: tell them who is here, the room, the clock and the presenter's view (once for each, at most once a heartbeat for all).
          p.welcomed = true;
          this.welcomeSoon();
        }
        if (moved) this.emit('peers', this.peers);
        break;
      }
      case 'bye':
        this.removePeer(p.id);
        this.afterPeersChanged();
        break;
      case 'refuse':
        break; // same scenario: not for us to act on
      case 'ping': {
        // At most one answer per viewer per half heartbeat, and a fifth of the rate limit in all.
        const b = this.pongBucket;
        const rate = this.pongRate();
        b.tokens = Math.min(rate, b.tokens + ((now - b.at) / 1000) * rate);
        b.at = now;
        if (now - p.lastPong < this.heartbeatMs / 2 || b.tokens < 1) break;
        b.tokens -= 1;
        p.lastPong = now;
        this.send({ type: 'pong', to: m.from, t0: m.t0, t1: now });
        break;
      }
      case 'pong': {
        if (m.to !== this.id) break;
        const rtt = now - m.t0;
        if (rtt < 0 || rtt > 60_000) break;
        p.samples.push({ rtt, offset: m.t1 - (m.t0 + now) / 2 });
        if (p.samples.length > 8) p.samples.shift();
        break;
      }
      case 'clock': {
        // Only a viewer that has joined sends a clock: it may keep it from now on.
        if (p.eligibleAt > now) p.eligibleAt = now;
        if (m.from !== this.keeperId) this.elect();
        // Only the keeper's clock counts (the presenter's in presenter mode): no one else can move it.
        const cur = this.clockState;
        if (m.from !== this.keeperId) {
          // The last clock of the keeper before it handed over is late, not wrong: ignored. Anyone else's is dropped and counted.
          if (this.lastClockFrom === p.id) break;
          return void this.drop('notAllowed', `${m.from} may not send the clock: ${this.keeperId ?? 'no one'} keeps it`);
        }
        // From the same keeper, an older one is late; a new keeper's clock is taken whatever its version.
        const sameKeeper = cur.src === p.id;
        if (sameKeeper && newer(cur, m)) break;
        if (p.rough === null || !p.samples.length) p.rough = m.now - now;
        const before = this.clock;
        this.clockState = { v: m.v, by: m.by, time: m.time, playing: m.playing, speed: m.speed, anchor: m.now, src: p.id };
        this.lastClockFrom = p.id;
        if (this.pending && (m.v > this.pending.base || !sameKeeper)) this.pending = null;
        const after = this.clock;
        if (before.version !== after.version || before.playing !== after.playing || before.speed !== after.speed) this.emit('clock', after);
        break;
      }
      case 'command': {
        if (this.keeperId !== this.id) break; // not ours to apply
        if (this.mode === 'present' && m.from !== this.room.presenter) return void this.drop('notAllowed', `${m.from} may not ${m.op}: only the presenter controls the clock`);
        this.clockState = { ...this.applyOp(this.current(), m.op, m.value, now), v: Math.max(this.clockState.v, this.current().v) + 1, by: this.id };
        this.pending = null;
        this.sendClock();
        this.emit('clock', this.clock);
        break;
      }
      case 'room': {
        // A room whose presenter has gone counts for nothing: the next room is taken whatever its version.
        const stale = this.room.mode === 'present' && this.room.presenter !== null && !this.isLive(this.room.presenter);
        if (!stale && !newer(m, this.room)) break;
        if (m.v > this.room.v + MAX_VERSION_JUMP) return void this.drop('notAllowed', `${m.from} may not change the room: version ${m.v} is too far ahead of ${this.room.v}`);
        // Who may: judged by the sender (\`from\`, which the relay ties to one stream), never by \`by\`, which the sender writes.
        // In presenter mode only the presenter may hand over, stop or lock; anyone may take over for themselves, unless the room is locked.
        // In free mode anyone may start presenting, but only for themselves.
        const presenter = this.mode === 'present' ? this.room.presenter : null;
        if (presenter !== null && m.from !== presenter) {
          if (this.room.locked) return void this.drop('notAllowed', `${m.from} may not change the room: the presenter has locked it`);
          if (!(m.mode === 'present' && m.presenter === m.from)) return void this.drop('notAllowed', `${m.from} may not change the room: only the presenter hands over`);
        } else if (presenter === null && m.mode === 'present' && m.presenter !== m.from)
          return void this.drop('notAllowed', `${m.from} may not make ${m.presenter} the presenter`);
        const mode = this.mode;
        const locked = this.locked;
        this.room = { v: m.v, by: m.by, mode: m.mode, presenter: m.presenter, locked: m.locked };
        if (m.presenter !== presenter) {
          this.presenterLook = null;
          this.followValue = true;
        }
        this.elect();
        if (this.mode !== mode || this.presenter !== presenter || this.locked !== locked) {
          this.emitRoom();
          // Handed over to us: show everyone what we see.
          if (this.isPresenter) this.sendLook(false);
        }
        break;
      }
      case 'look': {
        const { share: _s, type: _t, from: _f, scene: _sc, summon, ...look } = m;
        if (this.mode === 'present' && m.from === this.room.presenter) {
          this.presenterLook = look;
          // The presenter sends no presence while its camera moves: its marker follows its look.
          const target = look.camera?.target ?? null;
          if (p.view !== look.view || String(p.target) !== String(target)) {
            p.view = look.view;
            p.target = target;
            this.emit('peers', this.peers);
          }
          if (summon && !this.followValue) {
            this.followValue = true;
            this.emitRoom();
          }
          if (this.followValue) this.emit('look', { look: structuredCloneLook(look), summon, from: m.from });
        } else if (summon) {
          if (this.mode === 'present') return void this.drop('notAllowed', `${m.from} may not bring everyone: only the presenter can`);
          // Free mode: jump there once; still free.
          this.emit('look', { look: structuredCloneLook(look), summon, from: m.from });
        }
        break;
      }
    }
  }
}

function structuredCloneLook(l: ShareLook): ShareLook {
  const cam = (c: ShareCamera | null): ShareCamera | null =>
    c ? { position: [...c.position] as Vec3, target: [...c.target] as Vec3, ...(c.zoom !== undefined ? { zoom: c.zoom } : {}) } : null;
  return { view: l.view, camera: cam(l.camera), selected: l.selected, rider: l.rider, heat: l.heat, labels: l.labels };
}
