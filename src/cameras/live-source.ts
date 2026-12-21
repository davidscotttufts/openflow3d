// Live pictures from a site's cameras, through the browser's own players
// only: openflow3d never runs a video server and never passes video through
// anything of its own. A `CameraSource` gives the latest frame (a video
// element or an image bitmap), says whether it is live, and notices when
// frames stop coming, so a frozen frame is never shown as live.
//
// This file has the interface, the shared state machine and watchdog, and
// the sources that play through a <video> element: HLS (where the browser
// plays it itself), a recorded file with a start time, and the host's own.
// WHEP is in live-whep.ts and MJPEG in live-mjpeg.ts.

/** Where a source is: not started, connecting, showing live frames, stalled (no new frame for a while), failed, or ended. */
export type CameraSourceState = 'idle' | 'connecting' | 'live' | 'stalled' | 'failed' | 'ended';

/** The latest frame of a source. */
export interface CameraFrame {
  /** A <video> element or an ImageBitmap (anything a canvas can draw). */
  image: CanvasImageSource;
  width: number;
  height: number;
  /** Counts up with each new frame. */
  seq: number;
  /** The source's own time of the frame, seconds (a recording's position; a live stream's seconds since it started). */
  mediaTime: number;
  /** Wall-clock time of the frame, ms since 1970: when it was taken for a recording with a start time, else when it arrived. */
  wallTime: number;
  /** When it arrived, on the source's clock (`now()`, ms). */
  at: number;
}

/** Clocks and timers a source uses (tests pass their own). */
export interface SourceTimers {
  /** A monotonic clock, ms (default performance.now). */
  now(): number;
  /** Wall-clock time, ms since 1970 (default Date.now). */
  wall(): number;
  /** Call `fn` every `ms`; returns a function that stops it. */
  every(ms: number, fn: () => void): () => void;
}

export const DEFAULT_TIMERS: SourceTimers = {
  now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  wall: () => Date.now(),
  every: (ms, fn) => {
    const h = setInterval(fn, ms);
    return () => clearInterval(h);
  },
};

/** A camera's live (or recorded) picture. Make one with `whepSource`, `hlsSource`, `mjpegSource`, `fileSource` or `hostSource`. */
export interface CameraSource {
  readonly type: 'whep' | 'hls' | 'mjpeg' | 'file' | 'host';
  readonly state: CameraSourceState;
  /** Why it is stalled, failed or ended, in words; null otherwise. */
  readonly message: string | null;
  /** True for a recording (it can be paused and moved), false for live video. */
  readonly recorded: boolean;
  /** The <video> element it plays in, for sources that use one. */
  readonly video: HTMLVideoElement | null;
  /** The source's time of the latest frame, seconds, or null before the first. */
  readonly currentTime: number | null;
  /** Start (or restart) it. Resolves when it is connecting or live; a failure shows in `state`. */
  start(): Promise<void>;
  /** Stop it and let go of the connection. */
  stop(): void;
  /** The latest frame, or null (none yet, or stopped). */
  frame(): CameraFrame | null;
  /** Wall-clock time (ms since 1970) of a media time, when known. */
  wallTimeAt(mediaTime: number): number | null;
  on(event: 'state', fn: (state: CameraSourceState, message: string | null) => void): () => void;
  on(event: 'frame', fn: (frame: CameraFrame) => void): () => void;
}

/** Options every source takes. */
export interface SourceOptions {
  /** Milliseconds without a new frame before a live source counts as stalled. Default 2000. */
  staleMs?: number;
  timers?: SourceTimers;
}

const checkStale = (W: string, ms: unknown) => {
  if (ms !== undefined && !(typeof ms === 'number' && ms >= 50 && ms <= 600000)) throw new RangeError(`${W}: staleMs must be milliseconds from 50 to 600000, got ${String(ms)}`);
};

/** Shared state, listeners and the stale-frame watchdog. */
export abstract class SourceBase implements CameraSource {
  abstract readonly type: CameraSource['type'];
  readonly recorded: boolean = false;
  protected stateValue: CameraSourceState = 'idle';
  protected messageValue: string | null = null;
  protected latest: CameraFrame | null = null;
  protected seq = 0;
  protected readonly timers: SourceTimers;
  protected readonly staleMs: number;
  /** A recording paused on purpose: no new frames is not a stall. */
  protected paused = false;
  private readonly stateFns = new Set<(s: CameraSourceState, m: string | null) => void>();
  private readonly frameFns = new Set<(f: CameraFrame) => void>();
  private stopWatch: (() => void) | null = null;
  protected generation = 0;

  constructor(W: string, opts: SourceOptions) {
    checkStale(W, opts.staleMs);
    this.timers = opts.timers ?? DEFAULT_TIMERS;
    this.staleMs = opts.staleMs ?? 2000;
  }

  get state(): CameraSourceState {
    return this.stateValue;
  }
  get message(): string | null {
    return this.messageValue;
  }
  get video(): HTMLVideoElement | null {
    return null;
  }
  get currentTime(): number | null {
    return this.latest?.mediaTime ?? null;
  }
  frame(): CameraFrame | null {
    return this.latest;
  }
  wallTimeAt(_mediaTime: number): number | null {
    return null;
  }

  on(event: 'state', fn: (state: CameraSourceState, message: string | null) => void): () => void;
  on(event: 'frame', fn: (frame: CameraFrame) => void): () => void;
  on(event: 'state' | 'frame', fn: never): () => void {
    const set = event === 'state' ? this.stateFns : event === 'frame' ? this.frameFns : null;
    if (!set) throw new RangeError(`CameraSource.on: unknown event ${JSON.stringify(event)} (events: state, frame)`);
    set.add(fn);
    return () => void set.delete(fn);
  }

  protected setState(s: CameraSourceState, message: string | null = null): void {
    if (s === this.stateValue && message === this.messageValue) return;
    this.stateValue = s;
    this.messageValue = message;
    for (const fn of [...this.stateFns]) fn(s, message);
  }

  /** A new frame arrived. */
  protected noteFrame(f: Omit<CameraFrame, 'seq' | 'at'>): void {
    const frame: CameraFrame = { ...f, seq: ++this.seq, at: this.timers.now() };
    this.latest = frame;
    if (this.stateValue === 'connecting' || this.stateValue === 'stalled') this.setState('live');
    for (const fn of [...this.frameFns]) fn(frame);
  }

  /** Called by the watchdog: look for new frames a source can't announce (a <video> without frame callbacks). */
  protected poll(): void {}

  private watch(): void {
    if (this.stopWatch) return;
    this.stopWatch = this.timers.every(Math.max(25, Math.min(250, this.staleMs / 4)), () => {
      this.poll();
      if (this.paused) return;
      const s = this.stateValue;
      const last = this.latest?.at ?? this.startedAt;
      if ((s === 'live' || s === 'connecting') && this.timers.now() - last > this.staleMs) this.setState('stalled', s === 'connecting' ? 'no picture yet' : `no new frame for ${Math.round((this.timers.now() - last) / 100) / 10} s`);
    });
  }

  private startedAt = 0;

  async start(): Promise<void> {
    this.halt();
    const gen = ++this.generation;
    this.latest = null;
    this.paused = false;
    this.startedAt = this.timers.now();
    this.setState('connecting');
    this.watch();
    try {
      await this.open(gen);
    } catch (e) {
      if (gen === this.generation) this.fail(e instanceof Error ? e.message : String(e));
    }
  }

  stop(): void {
    this.generation++;
    this.halt();
    this.latest = null;
    if (this.stateValue !== 'failed') this.setState('idle');
  }

  private halt(): void {
    this.stopWatch?.();
    this.stopWatch = null;
    try {
      this.close();
    } catch {
      // closing is best effort
    }
  }

  /** It failed: stop, and say why. */
  protected fail(message: string): void {
    this.generation++;
    this.halt();
    this.latest = null;
    this.setState('failed', message);
  }

  /** It ended (a recording's end, or the server closed the stream). */
  protected end(message = 'the stream ended'): void {
    this.generation++;
    this.halt();
    this.latest = null;
    this.setState('ended', message);
  }

  protected abstract open(generation: number): Promise<void>;
  protected abstract close(): void;
}

/** Options of sources that play through a <video> element. */
export interface VideoSourceOptions extends SourceOptions {
  /** The <video> element to play in. Default: a new, muted one (never added to the page: the overlay draws from it). */
  video?: HTMLVideoElement;
}

/** A source that plays in a <video> element: frames are noticed by requestVideoFrameCallback, or by its time moving on. */
export abstract class VideoSource extends SourceBase {
  protected el: HTMLVideoElement | null;
  private lastTime = -1;
  private offs: (() => void)[] = [];
  private frameCb: number | null = null;
  protected streamStart = 0;

  constructor(W: string, opts: VideoSourceOptions) {
    super(W, opts);
    const v = opts.video as Partial<HTMLVideoElement> | undefined;
    if (v !== undefined && !(v && typeof v === 'object' && typeof v.play === 'function' && typeof v.addEventListener === 'function' && 'currentTime' in v)) throw new TypeError(`${W}: video must be a <video> element`);
    this.el = opts.video ?? null;
  }

  override get video(): HTMLVideoElement | null {
    return this.el;
  }

  /** The element, made if needed, with its events watched. */
  protected element(): HTMLVideoElement {
    if (!this.el) {
      if (typeof document === 'undefined') throw new Error('a video source needs a page (document)');
      const v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.autoplay = true;
      v.crossOrigin = 'anonymous';
      this.el = v;
    }
    const v = this.el;
    this.unwatchVideo();
    const add = (ev: string, fn: () => void) => {
      v.addEventListener(ev, fn);
      this.offs.push(() => v.removeEventListener(ev, fn));
    };
    add('error', () => this.fail(mediaError(v)));
    add('ended', () => (this.recorded ? this.end('the recording ended') : this.end()));
    add('playing', () => this.checkVideo());
    this.lastTime = -1;
    this.streamStart = this.timers.wall();
    const rvfc = (v as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }).requestVideoFrameCallback;
    if (typeof rvfc === 'function') {
      const loop = () => {
        this.frameCb = rvfc.call(v, () => {
          this.videoFrame();
          loop();
        });
      };
      loop();
    }
    return v;
  }

  protected unwatchVideo(): void {
    for (const off of this.offs.splice(0)) off();
    if (this.frameCb !== null && this.el) (this.el as HTMLVideoElement & { cancelVideoFrameCallback?: (h: number) => void }).cancelVideoFrameCallback?.(this.frameCb);
    this.frameCb = null;
  }

  protected override poll(): void {
    this.checkVideo();
  }

  private checkVideo(): void {
    const v = this.el;
    if (!v || v.readyState < 2) return;
    if (v.currentTime !== this.lastTime) this.videoFrame();
  }

  private videoFrame(): void {
    const v = this.el!;
    if (v.readyState < 2 || !v.videoWidth) return;
    this.lastTime = v.currentTime;
    this.noteFrame({ image: v, width: v.videoWidth, height: v.videoHeight, mediaTime: v.currentTime, wallTime: this.wallTimeAt(v.currentTime) ?? this.timers.wall() });
  }

  protected closeVideo(): void {
    this.unwatchVideo();
    const v = this.el;
    if (!v) return;
    v.pause?.();
    v.removeAttribute('src');
    (v as { srcObject?: unknown }).srcObject = null;
    try {
      v.load?.();
    } catch {
      // jsdom has no media loading
    }
  }

  protected async play(v: HTMLVideoElement): Promise<void> {
    try {
      await v.play?.();
    } catch (e) {
      // Autoplay refused: muted video is allowed almost everywhere; say so if not.
      if ((e as Error)?.name === 'NotAllowedError') throw new Error('the browser would not start the video without a click; start it from a button');
    }
  }
}

function mediaError(v: HTMLVideoElement): string {
  const code = v.error?.code;
  return code === 2 ? 'a network error stopped the video' : code === 3 ? 'the video could not be decoded' : code === 4 ? 'the browser cannot play this video (format or address)' : 'the video failed';
}

const checkUrl = (W: string, url: unknown) => {
  if (typeof url !== 'string' || !url) throw new TypeError(`${W}: url must be the stream's address`);
};

/** HLS (and low-latency HLS) through the browser's own player. */
export interface HlsSourceOptions extends VideoSourceOptions {
  url: string;
}

class HlsSource extends VideoSource {
  readonly type = 'hls' as const;
  constructor(private readonly opts: HlsSourceOptions) {
    super('hlsSource', opts);
    checkUrl('hlsSource', opts.url);
  }
  protected async open(): Promise<void> {
    const v = this.element();
    if (!v.canPlayType?.('application/vnd.apple.mpegurl')) throw new Error("this browser can't play HLS by itself: give the camera your own player through hostSource (see docs/cameras.md, Live video)");
    v.src = this.opts.url;
    await this.play(v);
  }
  protected close(): void {
    this.closeVideo();
  }
}

/**
 * HLS or low-latency HLS, played by the browser itself (Safari, and other
 * browsers that play it natively). Elsewhere it fails with a message: the
 * host then supplies its own player through `hostSource`; openflow3d adds no
 * HLS library.
 */
export function hlsSource(opts: HlsSourceOptions): CameraSource {
  if (!opts || typeof opts !== 'object') throw new TypeError('hlsSource: options must be { url }');
  return new HlsSource(opts);
}

/** A recorded video file with the wall-clock time its first frame was taken. */
export interface FileSourceOptions extends VideoSourceOptions {
  url: string;
  /** When the recording starts: ms since 1970, or an ISO 8601 date and time. */
  start: number | string;
  /** Play it again from the start when it ends. Default false. */
  loop?: boolean;
}

/** A recording: it can be paused and moved to follow the twin's time. */
export interface RecordedSource extends CameraSource {
  /** Wall-clock ms of the recording's first frame. */
  readonly startTime: number;
  /** Move to media time `t` (seconds), play at `rate`, or pause. */
  follow(t: number, rate: number, playing: boolean): void;
}

class FileSource extends VideoSource implements RecordedSource {
  readonly type = 'file' as const;
  override readonly recorded = true;
  readonly startTime: number;
  constructor(private readonly opts: FileSourceOptions) {
    super('fileSource', opts);
    checkUrl('fileSource', opts.url);
    const s = typeof opts.start === 'string' ? Date.parse(opts.start) : opts.start;
    if (!(typeof s === 'number' && Number.isFinite(s))) throw new RangeError(`fileSource: start must be ms since 1970 or an ISO 8601 date, got ${String(opts.start)}`);
    this.startTime = s;
  }
  override wallTimeAt(t: number): number {
    return this.startTime + t * 1000;
  }
  protected async open(): Promise<void> {
    const v = this.element();
    v.loop = this.opts.loop === true;
    v.src = this.opts.url;
    await this.play(v);
  }
  protected close(): void {
    this.closeVideo();
  }
  follow(t: number, rate: number, playing: boolean): void {
    const v = this.el;
    if (!v || this.stateValue === 'failed' || this.stateValue === 'idle') return;
    this.paused = !playing;
    const d = v.duration;
    const target = Number.isFinite(d) ? Math.max(0, Math.min(d, t)) : Math.max(0, t);
    if (Math.abs(v.currentTime - target) > 0.25) v.currentTime = target;
    const r = Math.max(0.0625, Math.min(16, rate));
    if (v.playbackRate !== r) v.playbackRate = r;
    if (playing && v.paused) void v.play?.()?.catch?.(() => {});
    if (!playing && !v.paused) v.pause();
  }
}

/** A recorded video file with a start time, for replays and demos. */
export function fileSource(opts: FileSourceOptions): RecordedSource {
  if (!opts || typeof opts !== 'object') throw new TypeError('fileSource: options must be { url, start }');
  return new FileSource(opts);
}

/** The host's own player: it plays into a <video> it owns, or pushes frames. */
export interface HostSourceOptions extends VideoSourceOptions {
  /** Called on start: connect the host's player (it may sign in to its video system). */
  connect?: () => void | Promise<void>;
  /** Called on stop. */
  disconnect?: () => void;
  /** It is a recording. Default false. */
  recorded?: boolean;
}

/** A source run by the host: push frames to it, or give it a <video> the host's player plays in. */
export class HostSource extends VideoSource {
  readonly type = 'host' as const;
  override readonly recorded: boolean;
  private pushes = false;
  constructor(private readonly opts: HostSourceOptions) {
    super('hostSource', opts);
    if (opts.connect !== undefined && typeof opts.connect !== 'function') throw new TypeError('hostSource: connect must be a function');
    if (opts.disconnect !== undefined && typeof opts.disconnect !== 'function') throw new TypeError('hostSource: disconnect must be a function');
    this.recorded = opts.recorded === true;
  }
  protected async open(): Promise<void> {
    this.pushes = false;
    if (this.el) this.element();
    this.streamStart = this.timers.wall();
    await this.opts.connect?.();
  }
  protected close(): void {
    // The host owns its element: only stop watching it.
    this.unwatchVideo();
    this.opts.disconnect?.();
  }
  /** A new frame from the host's player (an ImageBitmap, canvas or image). `wallTime` defaults to now. */
  push(image: CanvasImageSource, info: { width: number; height: number; wallTime?: number; mediaTime?: number }): void {
    if (this.stateValue === 'idle' || this.stateValue === 'failed' || this.stateValue === 'ended') return;
    if (!info || !(info.width > 0 && info.height > 0)) throw new RangeError('HostSource.push: width and height must be the frame size in pixels');
    this.pushes = true;
    const wall = info.wallTime ?? this.timers.wall();
    this.noteFrame({ image, width: info.width, height: info.height, wallTime: wall, mediaTime: info.mediaTime ?? (wall - this.streamStart) / 1000 });
  }
  /** The host's player failed: say why (shown in the camera's view). */
  hostFailed(message: string): void {
    this.fail(String(message));
  }
  /** The host's stream ended. */
  hostEnded(message?: string): void {
    this.end(message);
  }
}

/**
 * The host's own source: for a player that already signs in to the site's
 * video system, for HLS in browsers that don't play it themselves (with the
 * host's own player), or for anything else. Give `video` (the element the
 * host's player plays in) or call `push(frame, { width, height })` for
 * each frame.
 */
export function hostSource(opts: HostSourceOptions = {}): HostSource {
  if (!opts || typeof opts !== 'object') throw new TypeError('hostSource: options must be an object');
  return new HostSource(opts);
}
