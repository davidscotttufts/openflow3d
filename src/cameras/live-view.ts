// The live switch in a camera's view: Simulation | Live | Blend | Split, the
// real picture laid exactly over the simulated one (lens distortion taken
// out in a shader), check mode (the simulated equipment's outlines over the
// video), the picture's delay and "sync on this event", and lining the
// camera up from clicked point pairs.
//
// Video never leaves the page: it is drawn into a canvas of its own over
// the view (never into the view's canvas, so captures, films and exports of
// the view never hold it), nothing of it goes to a share session, an export,
// a page bundle or an assistant, and the stream's token stays with its
// source. If the stream stalls or fails, the view says so and shows the
// simulation: a frozen frame is never shown as live.
import { equipmentBoxes, projectOutlines, rayHit } from './align-check.js';
import { type PoseSolution, solveCameraPose } from './align-pose.js';
import { type VideoPainter, canvasPainter, overlayDirection, overlayPixel, webglPainter } from './align-undistort.js';
import { applyAlignment, delayFromEvent, frameSimTime } from './alignment.js';
import type { CameraSource, CameraSourceState, RecordedSource } from './live-source.js';
import { type CameraLens, cameraName, distort, frustumTangents, inPicture, poseAxes } from './model.js';
import type { AlignmentPointSpec, CameraPoint, CameraSpec, CamerasFile } from './spec.js';
import { type CameraLayer, addCameraCss } from './three.js';

/** What a camera's view shows: the simulation, the live video, the two blended, or split by a slider. */
export type LiveMode = 'simulation' | 'live' | 'blend' | 'split';
export const LIVE_MODES: readonly LiveMode[] = ['simulation', 'live', 'blend', 'split'];

/** Visible and spoken text of the live switch, for translation. */
export interface LiveStrings {
  modes: Record<LiveMode, string>;
  switchLabel: string;
  blend: string;
  split: string;
  check: string;
  live: string;
  recording: string;
  lineUp: string;
  connecting: string;
  /** Shown when the video can't be shown: {why}. */
  fallback: string;
  noPainter: string;
  alignTitle: string;
  alignImage: string;
  alignModel: string;
  alignSolve: string;
  alignSave: string;
  alignUndo: string;
  alignClose: string;
  /** {n} pairs, {error} pixels. */
  alignResult: string;
  alignNeed: string;
}

export const defaultLiveStrings: LiveStrings = {
  modes: { simulation: 'Simulation', live: 'Live', blend: 'Blend', split: 'Split' },
  switchLabel: 'Picture',
  blend: 'Blend: video opacity',
  split: 'Split: where the video ends',
  check: 'Check',
  live: 'Live',
  recording: 'Recording',
  lineUp: 'Line up',
  connecting: 'Connecting to the camera…',
  fallback: 'Live video unavailable ({why}): showing the simulation.',
  noPainter: 'this page cannot draw video',
  alignTitle: 'Line up the camera',
  alignImage: 'Click a point in the video that is easy to find in the model (a floor mark, a rack upright, a column corner).',
  alignModel: 'Now click the same point in the model.',
  alignSolve: 'Solve',
  alignSave: 'Save',
  alignUndo: 'Undo last',
  alignClose: 'Close',
  alignResult: '{n} pairs: the pictures match to {error} px.',
  alignNeed: 'Click 4 or more point pairs, spread across the picture.',
};

/** Clocks for the live switch (tests pass their own). */
export interface LiveTimers {
  now(): number;
  wall(): number;
  frame(cb: () => void): unknown;
}

const DEFAULT_LIVE_TIMERS: LiveTimers = {
  now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  wall: () => Date.now(),
  frame: (cb) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : setTimeout(cb, 16)),
};

export interface LiveVideoOptions {
  /** Each camera's source, by id, or a function that makes one (null: the camera has no video). */
  sources: Record<string, CameraSource> | ((camera: CameraSpec) => CameraSource | null | undefined);
  /** Wall-clock time (ms since 1970) at which the twin's time was 0. Default: worked out from the view's time when attached (right for mirror mode). */
  epoch?: number;
  /** A frame older than this (ms) is never drawn as live. Default 2000. */
  staleMs?: number;
  /** Recordings follow the twin's time, speed and pause. Default true. */
  follow?: boolean;
  /** Draws video into the overlay canvas. Default: WebGL, else canvas 2D. */
  painter?: (canvas: HTMLCanvasElement) => VideoPainter | null;
  /** Show the Line up button and panel. Default true. */
  lineUp?: boolean;
  /** Called with the changed cameras file when a camera's alignment or delay is saved. */
  onAlign?: (file: CamerasFile, cameraId: string) => void;
  strings?: Partial<LiveStrings>;
  timers?: LiveTimers;
}

const CSS = `
.of3d-cam-live{display:inline-flex;gap:4px;align-items:center;margin-left:6px}
.of3d-cam-live button[aria-pressed=true]{background:#fff;color:#141a21}
.of3d-cam-live input[type=range]{width:90px}
.of3d-cam-live em{font-style:normal;font-size:11px;padding:1px 6px;border-radius:9px;background:#c8463d}
.of3d-cam-live em.rec{background:#7d8590}
.of3d-cam-video,.of3d-cam-check{position:absolute;z-index:5;pointer-events:none}
.of3d-cam-split{position:absolute;z-index:5;width:2px;background:#fff;box-shadow:0 0 0 1px rgba(0,0,0,.4);pointer-events:none}
.of3d-cam-banner{position:absolute;z-index:6;box-sizing:border-box;background:#8a2b23;color:#fff;border-radius:6px;padding:5px 10px;font:13px/1.35 system-ui,sans-serif}
.of3d-cam-banner.info{background:rgba(20,26,33,.86)}
.of3d-cam-align{position:absolute;z-index:7;right:10px;top:10px;width:280px;background:#fff;color:#141a21;border-radius:6px;padding:8px 10px;box-shadow:0 4px 14px rgba(0,0,0,.2);font:13px/1.35 system-ui,sans-serif}
.of3d-cam-align h2{font-size:14px;margin:0 0 6px}
.of3d-cam-align ol{margin:6px 0;padding-left:18px;max-height:140px;overflow:auto}
.of3d-cam-align button{font:inherit;margin:2px 4px 0 0;border:1px solid #c9d1da;background:#fff;border-radius:5px;padding:3px 8px;cursor:pointer}
`;

let cssAdded = false;
function ensureCss(): void {
  addCameraCss();
  if (cssAdded || typeof document === 'undefined') return;
  const s = document.createElement('style');
  s.id = 'of3d-cams-live-css';
  s.textContent = CSS;
  document.head.append(s);
  cssAdded = true;
}

const isRecorded = (s: CameraSource): s is RecordedSource => s.recorded && typeof (s as Partial<RecordedSource>).follow === 'function';

/** The live switch on a camera layer. Make it with `attachLiveVideo`. */
export class LiveVideo {
  readonly strings: LiveStrings;
  private readonly timers: LiveTimers;
  private readonly staleMs: number;
  private readonly epochValue: number;
  private fileValue: CamerasFile;
  private activeId: string | null = null;
  private source: CameraSource | null = null;
  private sourceOff: (() => void) | null = null;
  private requested: LiveMode = 'simulation';
  private shownMode: LiveMode = 'simulation';
  private opacityValue = 0.5;
  private splitValue = 0.5;
  private checkOn = false;
  private readonly delays = new Map<string, number>();
  private readonly made = new Map<string, CameraSource | null>();
  private controls: HTMLElement | null = null;
  private video: HTMLCanvasElement | null = null;
  private checkCanvas: HTMLCanvasElement | null = null;
  private splitLine: HTMLElement | null = null;
  private banner: HTMLElement | null = null;
  private painter: VideoPainter | null | undefined;
  private looping = false;
  private lastCheck = -Infinity;
  private lastDrawn = -1;
  private readonly listeners = { mode: new Set<(m: LiveMode) => void>(), status: new Set<(s: { state: CameraSourceState; message: string | null }) => void>() };
  private readonly offs: (() => void)[] = [];
  private disposed = false;
  private align: AlignSession | null = null;

  constructor(
    readonly layer: CameraLayer,
    private readonly opts: LiveVideoOptions,
  ) {
    this.strings = { ...defaultLiveStrings, ...opts.strings, modes: { ...defaultLiveStrings.modes, ...opts.strings?.modes } };
    this.timers = opts.timers ?? DEFAULT_LIVE_TIMERS;
    this.staleMs = opts.staleMs ?? 2000;
    this.epochValue = opts.epoch ?? this.timers.wall() - layer.view.time * 1000;
    this.fileValue = layer.file;
    for (const c of layer.cameras) if (c.alignment?.delay !== undefined) this.delays.set(c.id, c.alignment.delay);
    this.offs.push(layer.on('camera', (id) => this.cameraChanged(id)));
    if (layer.active !== null) this.cameraChanged(layer.active);
  }

  /** The cameras file as lined up so far (the layer's file, with saved alignments). */
  get file(): CamerasFile {
    return this.fileValue;
  }

  /** Wall-clock ms at which the twin's time was 0. */
  get epoch(): number {
    return this.epochValue;
  }

  /** The mode chosen. */
  get mode(): LiveMode {
    return this.requested;
  }

  /** The mode shown: the one chosen, or 'simulation' while the video is connecting, stalled, failed or ended. */
  get shown(): LiveMode {
    return this.shownMode;
  }

  /** The active camera's source state and why, or null when it has none. */
  get status(): { state: CameraSourceState; message: string | null } | null {
    return this.source ? { state: this.source.state, message: this.source.message } : null;
  }

  /** The video's opacity in Blend, 0 to 1. */
  get opacity(): number {
    return this.opacityValue;
  }

  /** Where the video ends in Split, 0 (left edge) to 1 (right edge). */
  get split(): number {
    return this.splitValue;
  }

  get check(): boolean {
    return this.checkOn;
  }

  /** The active camera's source, made on first use. */
  sourceOf(id: string): CameraSource | null {
    if (this.made.has(id)) return this.made.get(id)!;
    const spec = this.layer.cameras.find((c) => c.id === id);
    if (!spec) throw new RangeError(`LiveVideo: no camera "${id}"`);
    const s = this.opts.sources;
    const src = typeof s === 'function' ? (s(spec) ?? null) : (Object.prototype.hasOwnProperty.call(s, id) ? s[id]! : null);
    if (src !== null && (typeof src !== 'object' || typeof src.start !== 'function' || typeof src.frame !== 'function')) throw new TypeError(`LiveVideo: the source for "${id}" is not a CameraSource`);
    this.made.set(id, src);
    return src;
  }

  on(event: 'mode', fn: (mode: LiveMode) => void): () => void;
  on(event: 'status', fn: (status: { state: CameraSourceState; message: string | null }) => void): () => void;
  on(event: 'mode' | 'status', fn: never): () => void {
    const set = this.listeners[event] as Set<unknown> | undefined;
    if (!set) throw new RangeError(`LiveVideo.on: unknown event ${JSON.stringify(event)} (events: mode, status)`);
    set.add(fn);
    return () => void set.delete(fn);
  }

  /** Choose what the camera's view shows. The video is started when first needed; it stays connected until the camera's view is left. */
  setMode(mode: LiveMode): void {
    this.assertLive('setMode');
    if (!LIVE_MODES.includes(mode)) throw new RangeError(`LiveVideo.setMode: mode must be one of ${LIVE_MODES.join(', ')}, got ${JSON.stringify(mode)}`);
    if (mode !== 'simulation' && !this.source) throw new Error(`LiveVideo.setMode: ${this.activeId === null ? 'no camera view is shown' : `camera "${this.activeId}" has no video source`}`);
    this.requested = mode;
    if (mode !== 'simulation' && this.source && (this.source.state === 'idle' || this.source.state === 'failed' || this.source.state === 'ended')) void this.source.start();
    this.refresh();
  }

  /** The video's opacity in Blend (0 to 1). */
  setOpacity(v: number): void {
    if (!(typeof v === 'number' && v >= 0 && v <= 1)) throw new RangeError(`LiveVideo.setOpacity: must be from 0 to 1, got ${String(v)}`);
    this.opacityValue = v;
    this.refresh();
  }

  /** Where the video ends in Split (0 to 1 across the picture). */
  setSplit(v: number): void {
    if (!(typeof v === 'number' && v >= 0 && v <= 1)) throw new RangeError(`LiveVideo.setSplit: must be from 0 to 1, got ${String(v)}`);
    this.splitValue = v;
    this.refresh();
  }

  /** Check mode: draw the simulated equipment's outlines over the video. */
  setCheck(on: boolean): void {
    if (typeof on !== 'boolean') throw new TypeError('LiveVideo.setCheck: must be true or false');
    this.checkOn = on;
    this.lastCheck = -Infinity;
    this.refresh();
  }

  /** Seconds a camera's picture runs behind the plant (its alignment's delay, or as set). */
  delayOf(id: string): number {
    return this.delays.get(id) ?? 0;
  }

  /** Set the active camera's delay, seconds. Save it with `saveDelay`. */
  setDelay(seconds: number): void {
    if (this.activeId === null) throw new Error('LiveVideo.setDelay: no camera view is shown');
    if (!(typeof seconds === 'number' && Number.isFinite(seconds) && Math.abs(seconds) <= 86400)) throw new RangeError(`LiveVideo.setDelay: must be seconds from -86400 to 86400, got ${String(seconds)}`);
    this.delays.set(this.activeId, seconds);
  }

  /** The twin's time the video's current frame shows (its wall-clock time, less the delay, from the epoch), or null with no frame. */
  frameSimTime(): number | null {
    const f = this.source?.frame();
    if (!f || this.activeId === null) return null;
    return frameSimTime(f.wallTime, this.epochValue, this.delayOf(this.activeId));
  }

  /**
   * "Sync on this event": with the video on a moment that is easy to see in
   * both pictures (a tote passing a photo-eye), give the twin's time of the
   * same moment (default: the view's time now). Sets and returns the delay.
   */
  syncOnEvent(simTime: number = this.layer.view.time): number {
    const f = this.source?.frame();
    if (!f) throw new Error('LiveVideo.syncOnEvent: there is no video frame to sync on');
    const d = delayFromEvent(f.wallTime, simTime, this.epochValue);
    this.setDelay(Math.round(d * 1000) / 1000);
    return this.delayOf(this.activeId!);
  }

  /** Save the active camera's delay into the cameras file (`onAlign` is called with it). */
  saveDelay(): CamerasFile {
    const id = this.need('saveDelay');
    return this.commit(applyAlignment(this.fileValue, id, { delay: this.delayOf(id) }), id);
  }

  private need(what: string): string {
    if (this.activeId === null) throw new Error(`LiveVideo.${what}: no camera view is shown`);
    return this.activeId;
  }

  // ------------------------------------------------------------ picture geometry

  private lens(): CameraLens {
    return this.layer.lensOf(this.activeId!);
  }

  /** The pinhole direction (x, y down) under a client point in the camera's view, or null outside a camera's view. */
  private direction(clientX: number, clientY: number): [number, number] | null {
    const r = this.layer.pictureRect();
    if (!r || !(r.width > 0 && r.height > 0)) return null;
    const box = this.layer.container.getBoundingClientRect();
    const t = frustumTangents(this.lens());
    return overlayDirection(t, r.width, r.height, clientX - box.left - r.left, clientY - box.top - r.top);
  }

  /** The pixel of the camera's real picture (as delivered, distorted) under a client point, or null outside it. */
  videoPixelAt(clientX: number, clientY: number): [number, number] | null {
    const d = this.direction(clientX, clientY);
    if (!d) return null;
    const lens = this.lens();
    const [xd, yd] = distort(d[0], d[1], lens.distortion);
    const u = lens.fx * xd + lens.cx;
    const v = lens.fy * yd + lens.cy;
    return inPicture(lens, u, v) ? [u, v] : null;
  }

  /** The model point under a client point in the camera's view (equipment, else the floor), or null. */
  modelPointAt(clientX: number, clientY: number): CameraPoint | null {
    const d = this.direction(clientX, clientY);
    if (!d) return null;
    const pose = this.layer.poseOf(this.activeId!);
    const ax = poseAxes(pose);
    const w: CameraPoint = [d[0] * ax.right[0] - d[1] * ax.up[0] + ax.forward[0], d[0] * ax.right[1] - d[1] * ax.up[1] + ax.forward[1], d[0] * ax.right[2] - d[1] * ax.up[2] + ax.forward[2]];
    const n = Math.hypot(...w);
    return rayHit(pose.position, [w[0] / n, w[1] / n, w[2] / n], equipmentBoxes(this.layer.view.sim, this.fileValue));
  }

  // ------------------------------------------------------------ lining up

  /** Solve the active camera's pose from point pairs (4 or more), starting from its pose now. */
  solve(points: readonly AlignmentPointSpec[]): PoseSolution {
    const id = this.need('solve');
    const spec = this.layer.cameras.find((c) => c.id === id)!;
    if (spec.mount?.type === 'attached') throw new Error(`LiveVideo.solve: camera "${id}" rides its equipment; line up a fixed or PTZ camera`);
    return solveCameraPose(points, this.lens(), { start: this.layer.poseOf(id) });
  }

  /** Save a solved pose (with its points) and the delay into the cameras file, and move the camera to it. */
  saveAlignment(solution: PoseSolution, points: readonly AlignmentPointSpec[]): CamerasFile {
    const id = this.need('saveAlignment');
    const file = applyAlignment(this.fileValue, id, { pose: { ...solution, points: points.map((p) => ({ image: [...p.image], world: [...p.world] })) as AlignmentPointSpec[] }, delay: this.delayOf(id) });
    return this.commit(file, id);
  }

  private commit(file: CamerasFile, id: string): CamerasFile {
    this.fileValue = file;
    this.layer.replaceCamera(file.list.find((c) => c.id === id)!);
    this.opts.onAlign?.(file, id);
    return file;
  }

  /** Open the Line up panel: click pairs of points (video, then model), solve, and save. */
  openAlignment(): void {
    const id = this.need('openAlignment');
    this.align?.close();
    this.align = new AlignSession(this, id);
  }

  /** Internal: the panel closed. */
  alignClosed(s: AlignSession): void {
    if (this.align === s) this.align = null;
  }

  // ------------------------------------------------------------ the camera's view

  private cameraChanged(id: string | null): void {
    if (this.disposed) return;
    this.align?.close();
    if (this.source && this.activeId !== id) {
      this.source.stop();
      this.sourceOff?.();
      this.sourceOff = null;
    }
    this.activeId = id;
    this.requested = 'simulation';
    this.source = id === null ? null : this.sourceOf(id);
    if (this.source) {
      const s = this.source;
      this.sourceOff = s.on('state', (state, message) => {
        for (const fn of [...this.listeners.status]) fn({ state, message });
        this.refresh();
      });
    }
    this.buildControls();
    this.refresh();
  }

  private buildControls(): void {
    if (typeof document === 'undefined') return;
    ensureCss();
    const bar = this.layer.bar;
    if (!this.controls && bar) {
      const box = document.createElement('span');
      box.className = 'of3d-cam-live';
      box.setAttribute('role', 'group');
      box.setAttribute('aria-label', this.strings.switchLabel);
      for (const m of LIVE_MODES) {
        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.mode = m;
        b.textContent = this.strings.modes[m];
        b.addEventListener('click', () => this.setMode(m));
        box.append(b);
      }
      const range = document.createElement('input');
      range.type = 'range';
      range.min = '0';
      range.max = '1';
      range.step = '0.01';
      range.addEventListener('input', () => (this.requested === 'blend' ? this.setOpacity(Number(range.value)) : this.setSplit(Number(range.value))));
      const check = document.createElement('button');
      check.type = 'button';
      check.dataset.role = 'check';
      check.textContent = this.strings.check;
      check.addEventListener('click', () => this.setCheck(!this.checkOn));
      const badge = document.createElement('em');
      box.append(range, check, badge);
      if (this.opts.lineUp !== false) {
        const line = document.createElement('button');
        line.type = 'button';
        line.dataset.role = 'line-up';
        line.textContent = this.strings.lineUp;
        line.addEventListener('click', () => this.openAlignment());
        box.append(line);
      }
      // Before Back, so Back stays last.
      bar.insertBefore(box, bar.lastElementChild);
      this.controls = box;
    }
    if (this.controls) this.controls.hidden = !this.source;
  }

  private ensureOverlay(): void {
    if (this.video || typeof document === 'undefined') return;
    const c = this.layer.container;
    const v = document.createElement('canvas');
    v.className = 'of3d-cam-video';
    // Marked so a host's own capture code can leave it out too.
    v.dataset.of3dPrivate = 'video';
    v.setAttribute('aria-hidden', 'true');
    const k = document.createElement('canvas');
    k.className = 'of3d-cam-check';
    k.dataset.of3dPrivate = 'video';
    k.setAttribute('aria-hidden', 'true');
    const line = document.createElement('div');
    line.className = 'of3d-cam-split';
    line.setAttribute('aria-hidden', 'true');
    const banner = document.createElement('div');
    banner.className = 'of3d-cam-banner';
    banner.setAttribute('role', 'status');
    banner.setAttribute('aria-live', 'polite');
    c.append(v, k, line, banner);
    this.video = v;
    this.checkCanvas = k;
    this.splitLine = line;
    this.banner = banner;
  }

  private getPainter(): VideoPainter | null {
    if (this.painter !== undefined) return this.painter;
    const make = this.opts.painter ?? ((cv: HTMLCanvasElement) => webglPainter(cv) ?? canvasPainter(cv));
    try {
      this.painter = make(this.video!);
    } catch {
      this.painter = null;
    }
    return this.painter;
  }

  /** Work out what is shown, and show it. */
  /** The banner: centred, just above the camera bar (just below it when the bar is at the top), inside the view. */
  private placeBanner(): void {
    const el = this.banner;
    if (!el) return;
    const m = 10;
    const gap = 8;
    const box = this.layer.container;
    const cw = box.clientWidth;
    const ch = box.clientHeight;
    el.style.maxWidth = `${Math.max(0, cw - 2 * m)}px`;
    const w = Math.min(el.offsetWidth, Math.max(0, cw - 2 * m));
    const h = el.offsetHeight;
    const bar = this.layer.placeBar();
    let top: number;
    if (!bar) top = ch - h - m;
    else if (bar.position === 'top') top = bar.top + bar.height + gap;
    else top = bar.top - h - gap;
    top = Math.min(Math.max(m, top), Math.max(m, ch - h - m));
    Object.assign(el.style, { left: `${Math.round(Math.max(m, (cw - w) / 2))}px`, top: `${Math.round(top)}px` });
  }

  private refresh(): void {
    if (this.disposed) return;
    const s = this.source;
    const want = this.requested;
    let shown: LiveMode = 'simulation';
    let why: string | null = null;
    let info = false;
    if (want !== 'simulation' && s) {
      const f = s.frame();
      const fresh = !!f && (s.recorded || this.timers.now() - f.at <= this.staleMs);
      if (s.state === 'live' && fresh) shown = want;
      else if (s.state === 'live') why = `no new frame for ${Math.round((this.timers.now() - (f?.at ?? 0)) / 100) / 10} s`;
      else if (s.state === 'connecting' || s.state === 'idle') {
        why = this.strings.connecting;
        info = true;
      } else why = s.message ?? s.state;
      if (shown !== 'simulation') {
        this.ensureOverlay();
        if (!this.getPainter()) {
          shown = 'simulation';
          why = this.strings.noPainter;
          info = false;
        }
      }
    }
    if (shown !== this.shownMode) {
      this.shownMode = shown;
      for (const fn of [...this.listeners.mode]) fn(shown);
    }
    this.layout(why, info);
    if (want !== 'simulation' && s && !this.looping) this.loop();
  }

  private layout(why: string | null, info: boolean): void {
    const ctl = this.controls;
    if (ctl) {
      for (const b of ctl.querySelectorAll<HTMLButtonElement>('button[data-mode]')) b.setAttribute('aria-pressed', String(b.dataset.mode === this.requested));
      const range = ctl.querySelector('input')!;
      range.hidden = this.requested !== 'blend' && this.requested !== 'split';
      range.value = String(this.requested === 'blend' ? this.opacityValue : this.splitValue);
      range.setAttribute('aria-label', this.requested === 'blend' ? this.strings.blend : this.strings.split);
      const check = ctl.querySelector<HTMLButtonElement>('button[data-role=check]')!;
      check.setAttribute('aria-pressed', String(this.checkOn));
      const badge = ctl.querySelector('em')!;
      badge.textContent = this.source?.recorded ? this.strings.recording : this.strings.live;
      badge.className = this.source?.recorded ? 'rec' : '';
      badge.hidden = this.shownMode === 'simulation';
    }
    // What is in the bar changed: put it back in its place.
    this.layer.placeBar();
    const rect = this.layer.pictureRect();
    const place = (el: HTMLElement | null) => {
      if (!el || !rect) return;
      Object.assign(el.style, { left: `${Math.round(rect.left)}px`, top: `${Math.round(rect.top)}px`, width: `${Math.round(rect.width)}px`, height: `${Math.round(rect.height)}px` });
    };
    const on = this.shownMode !== 'simulation' && !!rect;
    if (this.video) {
      this.video.hidden = !on;
      place(this.video);
      this.video.style.opacity = String(this.shownMode === 'blend' ? this.opacityValue : 1);
      this.video.style.clipPath = this.shownMode === 'split' ? `inset(0 ${((1 - this.splitValue) * 100).toFixed(2)}% 0 0)` : '';
      if (!on) {
        this.painter?.clear();
        this.lastDrawn = -1;
      }
    }
    if (this.checkCanvas) {
      this.checkCanvas.hidden = !(on && this.checkOn);
      place(this.checkCanvas);
    }
    if (this.splitLine) {
      this.splitLine.hidden = !(on && this.shownMode === 'split');
      if (rect) Object.assign(this.splitLine.style, { left: `${Math.round(rect.left + rect.width * this.splitValue) - 1}px`, top: `${Math.round(rect.top)}px`, height: `${Math.round(rect.height)}px` });
    }
    if (why !== null) this.ensureOverlay();
    if (this.banner) {
      this.banner.hidden = why === null;
      this.banner.textContent = why === null ? '' : info ? why : this.strings.fallback.replace('{why}', why);
      this.banner.className = `of3d-cam-banner${info ? ' info' : ''}`;
      if (why !== null) this.placeBanner();
    }
  }

  private loop(): void {
    this.looping = true;
    const tick = () => {
      if (this.disposed || this.requested === 'simulation' || !this.source || this.activeId === null) {
        this.looping = false;
        return;
      }
      this.step();
      this.timers.frame(tick);
    };
    this.timers.frame(tick);
  }

  /** One frame: follow the twin's time with a recording, draw the newest frame, the outlines, or fall back. */
  step(): void {
    const s = this.source;
    if (!s || this.activeId === null || this.requested === 'simulation') return;
    const view = this.layer.view;
    if (this.opts.follow !== false && isRecorded(s)) {
      const wall = this.epochValue + (view.time + this.delayOf(this.activeId)) * 1000;
      s.follow((wall - s.startTime) / 1000, view.speed, view.playing);
    }
    this.refresh();
    if (this.shownMode === 'simulation') return;
    const f = s.frame()!;
    const lens = this.lens();
    const v = this.video!;
    const rect = this.layer.pictureRect()!;
    const dpr = Math.min(2, (typeof devicePixelRatio === 'number' && devicePixelRatio) || 1);
    const w = Math.max(1, Math.min(lens.width, Math.round(rect.width * dpr)));
    const h = Math.max(1, Math.min(lens.height, Math.round(rect.height * dpr)));
    if (v.width !== w || v.height !== h) {
      v.width = w;
      v.height = h;
      this.lastDrawn = -1;
    }
    if (f.seq !== this.lastDrawn || (typeof HTMLVideoElement !== 'undefined' && f.image instanceof HTMLVideoElement)) {
      this.painter!.draw(f.image, f.width, f.height, lens);
      this.lastDrawn = f.seq;
    }
    if (this.checkOn && this.timers.now() - this.lastCheck > 100) {
      this.lastCheck = this.timers.now();
      this.drawCheck(w, h, lens);
    }
  }

  /** The outlines of the simulated equipment in overlay pixels (check mode), for the active camera now. */
  checkOutlines(w: number, h: number): [number, number][][] {
    const id = this.need('checkOutlines');
    const lens = this.layer.lensOf(id);
    const pose = this.layer.poseOf(id);
    const t = frustumTangents(lens);
    const lines: [number, number][][] = [];
    for (const b of projectOutlines(equipmentBoxes(this.layer.view.sim, this.fileValue), pose, lens, { distorted: false }))
      for (const l of b.lines) lines.push(l.map(([u, v]) => overlayPixel(t, w, h, (u - lens.cx) / lens.fx, (v - lens.cy) / lens.fy)));
    return lines;
  }

  private drawCheck(w: number, h: number, _lens: CameraLens): void {
    const k = this.checkCanvas!;
    if (k.width !== w || k.height !== h) {
      k.width = w;
      k.height = h;
    }
    let g: CanvasRenderingContext2D | null = null;
    try {
      g = k.getContext('2d');
    } catch {
      g = null;
    }
    if (!g) return;
    g.clearRect(0, 0, w, h);
    g.strokeStyle = '#00e5ff';
    g.lineWidth = Math.max(1, w / 640);
    g.beginPath();
    for (const l of this.checkOutlines(w, h)) {
      g.moveTo(l[0]![0], l[0]![1]);
      for (let i = 1; i < l.length; i++) g.lineTo(l[i]![0], l[i]![1]);
    }
    g.stroke();
  }

  private assertLive(what: string): void {
    if (this.disposed) throw new Error(`LiveVideo.${what}: it has been disposed`);
  }

  /** Stop every source, remove the switch and overlay. */
  dispose(): void {
    if (this.disposed) return;
    this.align?.close();
    this.disposed = true;
    for (const off of this.offs.splice(0)) off();
    this.sourceOff?.();
    for (const s of this.made.values()) s?.stop();
    this.painter?.dispose();
    for (const el of [this.controls, this.video, this.checkCanvas, this.splitLine, this.banner]) el?.remove();
  }
}

/** The Line up panel: pairs of clicks (video, then model), solve, save. */
class AlignSession {
  readonly points: AlignmentPointSpec[] = [];
  private pending: [number, number] | null = null;
  private solution: PoseSolution | null = null;
  private readonly el: HTMLElement;
  private readonly off: () => void;
  private readonly before: LiveMode;

  constructor(
    private readonly live: LiveVideo,
    id: string,
  ) {
    const S = live.strings;
    this.before = live.mode === 'simulation' ? 'live' : live.mode;
    const el = document.createElement('div');
    el.className = 'of3d-cam-align';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', S.alignTitle);
    el.innerHTML = '<h2></h2><p data-role="say" aria-live="polite"></p><ol></ol><div></div>';
    el.querySelector('h2')!.textContent = `${S.alignTitle}: ${cameraName(live.layer.cameras.find((c) => c.id === id)!)}`;
    const row = el.querySelector('div')!;
    const btn = (label: string, role: string, fn: () => void) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.dataset.role = role;
      b.addEventListener('click', fn);
      row.append(b);
      return b;
    };
    btn(S.alignUndo, 'undo', () => {
      if (this.pending) this.pending = null;
      else this.points.pop();
      this.solution = null;
      this.step();
    });
    btn(S.alignSolve, 'solve', () => this.solve());
    btn(S.alignSave, 'save', () => {
      if (!this.solution) return;
      live.saveAlignment(this.solution, this.points);
      this.close();
    });
    btn(S.alignClose, 'close', () => this.close());
    live.layer.container.append(el);
    // Clear of the camera bar: below it when it is at the top.
    const bar = live.layer.placeBar();
    el.style.top = `${bar?.position === 'top' ? bar.top + bar.height + 8 : 10}px`;
    this.el = el;
    // Clicks in the camera's picture: on the video first, then on the model.
    const c = live.layer.container;
    const click = (e: MouseEvent) => {
      if (el.contains(e.target as Node) || live.layer.bar?.contains(e.target as Node)) return;
      if (this.pending === null) {
        const p = live.videoPixelAt(e.clientX, e.clientY);
        if (!p) return;
        e.stopPropagation();
        this.pending = p;
      } else {
        const w = live.modelPointAt(e.clientX, e.clientY);
        if (!w) return;
        e.stopPropagation();
        this.points.push({ image: this.pending, world: w });
        this.pending = null;
        this.solution = null;
      }
      this.step();
    };
    c.addEventListener('click', click, true);
    this.off = () => c.removeEventListener('click', click, true);
    this.step();
  }

  /** Show the next step: the video to click a point in, or the model. */
  private step(): void {
    const S = this.live.strings;
    const want: LiveMode = this.pending === null ? this.before : 'simulation';
    try {
      if (this.live.mode !== want) this.live.setMode(want);
    } catch {
      // no video: the model step still works
    }
    const say = this.el.querySelector('[data-role=say]')!;
    say.textContent = this.solution ? S.alignResult.replace('{n}', String(this.points.length)).replace('{error}', this.solution.rms.toFixed(2)) : this.pending === null ? (this.points.length >= 4 ? S.alignImage : `${S.alignNeed} ${S.alignImage}`) : S.alignModel;
    const ol = this.el.querySelector('ol')!;
    ol.replaceChildren(
      ...this.points.map((p, i) => {
        const li = document.createElement('li');
        const e = this.solution?.errors[i];
        li.textContent = `(${p.image.map((x) => x.toFixed(0)).join(', ')}) ↔ (${p.world.map((x) => x.toFixed(2)).join(', ')})${e !== undefined ? `: ${e.toFixed(2)} px` : ''}`;
        return li;
      }),
    );
    (this.el.querySelector('[data-role=solve]') as HTMLButtonElement).disabled = this.points.length < 4;
    (this.el.querySelector('[data-role=save]') as HTMLButtonElement).disabled = !this.solution;
  }

  private solve(): void {
    try {
      this.solution = this.live.solve(this.points);
    } catch (e) {
      this.el.querySelector('[data-role=say]')!.textContent = (e as Error).message;
      return;
    }
    this.step();
  }

  close(): void {
    this.off();
    this.el.remove();
    this.live.alignClosed(this);
  }
}

/**
 * Add the live switch to a camera layer: in a camera's view with a video
 * source, Simulation | Live | Blend | Split, Check, the Recording/Live badge
 * and Line up appear in the camera bar.
 *
 * ```ts
 * const live = attachLiveVideo(cams, { sources: { 'dock-north': whepSource({ url, token: () => host.token() }) } });
 * await cams.enter('dock-north');
 * live.setMode('blend');
 * ```
 */
export function attachLiveVideo(layer: CameraLayer, opts: LiveVideoOptions): LiveVideo {
  const W = 'attachLiveVideo';
  if (!layer || typeof layer.on !== 'function' || typeof layer.pictureRect !== 'function') throw new TypeError(`${W}: layer must be a CameraLayer (attachCameras)`);
  if (!opts || typeof opts !== 'object') throw new TypeError(`${W}: options must be { sources, … }`);
  const known = ['sources', 'epoch', 'staleMs', 'follow', 'painter', 'lineUp', 'onAlign', 'strings', 'timers'];
  for (const k of Object.keys(opts)) if (!known.includes(k)) throw new RangeError(`${W}: unknown option "${k}" (options: ${known.join(', ')})`);
  if (!opts.sources || (typeof opts.sources !== 'object' && typeof opts.sources !== 'function')) throw new TypeError(`${W}: sources must be { cameraId: source } or a function of the camera`);
  if (typeof opts.sources === 'object') for (const id of Object.keys(opts.sources)) if (!layer.cameras.some((c) => c.id === id)) throw new RangeError(`${W}: sources has "${id}", which is not a camera here (cameras: ${layer.cameras.map((c) => c.id).join(', ')})`);
  if (opts.epoch !== undefined && !(typeof opts.epoch === 'number' && Number.isFinite(opts.epoch))) throw new TypeError(`${W}: epoch must be ms since 1970`);
  if (opts.staleMs !== undefined && !(typeof opts.staleMs === 'number' && opts.staleMs >= 50 && opts.staleMs <= 600000)) throw new RangeError(`${W}: staleMs must be milliseconds from 50 to 600000, got ${String(opts.staleMs)}`);
  for (const k of ['painter', 'onAlign'] as const) if (opts[k] !== undefined && typeof opts[k] !== 'function') throw new TypeError(`${W}: ${k} must be a function`);
  return new LiveVideo(layer, opts);
}
