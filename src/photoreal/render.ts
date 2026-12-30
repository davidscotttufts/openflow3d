// Path-traced stills and films of a FlowView (or any scene and camera): seek
// to time t, copy the scene with physically based materials, light it, add
// samples until there are enough, then hand over a PNG.
import { type Camera, type Object3D, OrthographicCamera, PerspectiveCamera } from 'three';
import { PhotorealBlackFrameError, type PhotorealEngine, createEngine } from './engine.js';
import { type AppliedLighting, applyLighting } from './lighting.js';
import {
  type PhotorealCommonOptions,
  type PhotorealFilmOptions,
  type PhotorealFrame,
  type PhotorealProgress,
  type PhotorealSettings,
  type PhotorealStillOptions,
  autoTiles,
  filmSettings,
  fitSize,
  stillSettings,
} from './options.js';
import { type TraceStats, TracingScene } from './trace.js';

/**
 * What can be rendered: a scene and its camera, and a way to draw a time.
 * A `FlowView` is one as it is (its `renderAt(t)` seeks exactly).
 */
export interface PhotorealSource {
  readonly scene: Object3D;
  readonly camera: Camera;
  renderAt?(t: number): unknown;
  /** Colours of the view's theme, used to tell surfaces apart (a FlowView has one). */
  readonly theme?: unknown;
}

/** A finished still. */
export interface PhotorealImage {
  /** The image as a PNG data URL. */
  dataUrl: string;
  /** The canvas it was drawn on (yours, if you passed `canvas`). */
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  /** Simulation time drawn (null: the source as it was). */
  t: number | null;
  samples: number;
  seed: number;
  /** False when the path tracer could not take the seed (the image is then the same for every seed). */
  seeded: boolean;
  denoised: boolean;
  backend: 'webgl2' | 'webgpu';
  /** What was traced. */
  stats: TraceStats;
  elapsedMs: number;
}

/** A finished film. */
export interface PhotorealFilm {
  frames: number;
  /** Simulation time of every frame. */
  times: number[];
  fps: number;
  /** The PNG data URLs, only when no `sink` was given. */
  images?: string[];
  seeded: boolean;
  backend: 'webgl2' | 'webgpu';
  elapsedMs: number;
}

/** The error a render stops with when its `signal` is aborted. */
export class PhotorealCancelledError extends Error {
  /** Frames finished before the cancel (films). */
  readonly framesDone: number;
  constructor(framesDone = 0, reason?: unknown) {
    super(`photoreal: cancelled${framesDone ? ` after ${framesDone} frame${framesDone === 1 ? '' : 's'}` : ''}`);
    this.name = 'PhotorealCancelledError';
    this.framesDone = framesDone;
    if (reason !== undefined) (this as { cause?: unknown }).cause = reason;
  }
}

/** The error a render stops with when it runs past `timeoutMs`. */
export class PhotorealTimeoutError extends Error {
  readonly timeoutMs: number;
  /** Samples of the frame in progress, and frames finished before it. */
  readonly samples: number;
  readonly framesDone: number;
  constructor(timeoutMs: number, samples: number, framesDone: number) {
    super(`photoreal: timed out after ${timeoutMs} ms (${framesDone} frame${framesDone === 1 ? '' : 's'} done, ${Math.floor(samples)} samples into the next)`);
    this.name = 'PhotorealTimeoutError';
    this.timeoutMs = timeoutMs;
    this.samples = samples;
    this.framesDone = framesDone;
  }
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

// Give the page (and a shader compile) a turn between samples, without the
// 4 ms floor nested timers get.
function yieldTurn(): Promise<void> {
  if (typeof MessageChannel === 'undefined') return new Promise((r) => setTimeout(r, 0));
  return new Promise((r) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      r();
    };
    ch.port2.postMessage(0);
  });
}

function checkSource(fn: string, source: unknown): PhotorealSource {
  const s = source as PhotorealSource | null;
  if (!s || typeof s !== 'object') throw new TypeError(`${fn}: source must be a FlowView or { scene, camera }, got ${source === null ? 'null' : typeof source}`);
  if (!(s.scene as { isObject3D?: boolean })?.isObject3D) throw new TypeError(`${fn}: source.scene must be a three.js scene (Object3D)`);
  return s;
}

/** The aspect ratio (width / height) a camera draws: a perspective camera's `aspect`, an orthographic camera's frustum. */
export function cameraAspect(camera: Camera): number {
  const c = camera as Camera & { isPerspectiveCamera?: boolean; isOrthographicCamera?: boolean };
  if (c.isPerspectiveCamera) return (camera as PerspectiveCamera).aspect;
  if (c.isOrthographicCamera) {
    const o = camera as OrthographicCamera;
    return (o.right - o.left) / (o.top - o.bottom);
  }
  return Number.NaN;
}

/**
 * The camera the path tracer uses: a copy of the view's, exactly (world
 * matrix, field of view, near and far, zoom, view offset, projection). Only
 * when the image's aspect differs from the camera's (both width and height
 * given) is the projection widened or narrowed to fit it, keeping the
 * vertical field of view.
 */
export function fitCamera(source: Camera, width: number, height: number): Camera {
  const fn = 'photoreal';
  const c = source as Camera & { isPerspectiveCamera?: boolean; isOrthographicCamera?: boolean };
  if (!c || !(c as { isCamera?: boolean }).isCamera) throw new TypeError(`${fn}: source.camera must be a three.js camera`);
  if (!c.isPerspectiveCamera && !c.isOrthographicCamera) throw new TypeError(`${fn}: source.camera must be a perspective or orthographic camera`);
  source.updateMatrixWorld();
  const out = (source as PerspectiveCamera).clone() as unknown as Camera;
  // The world pose as a fixed matrix: the tracer's updateMatrixWorld() then keeps it bit for bit.
  out.matrixAutoUpdate = false;
  out.matrix.copy(source.matrixWorld);
  out.matrixWorld.copy(source.matrixWorld);
  source.matrixWorld.decompose(out.position, out.quaternion, out.scale);
  out.matrixWorldInverse.copy(source.matrixWorld).invert();
  const aspect = width / height;
  const own = cameraAspect(source);
  // Rounding the size to whole pixels moves the aspect by less than a pixel: keep the view's projection then.
  const tolerance = 1 / Math.min(width, height);
  if (Math.abs(aspect - own) / own <= tolerance) {
    out.projectionMatrix.copy(source.projectionMatrix);
    out.projectionMatrixInverse.copy(source.projectionMatrixInverse);
    return out;
  }
  if (c.isPerspectiveCamera) (out as PerspectiveCamera).aspect = aspect;
  else {
    const o = out as OrthographicCamera;
    const h = (o.top - o.bottom) / 2;
    const cx = (o.left + o.right) / 2;
    o.left = cx - h * aspect;
    o.right = cx + h * aspect;
  }
  (out as PerspectiveCamera).updateProjectionMatrix();
  return out;
}

type Rgb = { r: number; g: number; b: number };

/**
 * Whether anything in the traced scene gives light: a light with intensity
 * and colour above 0 (a rectangle also with an area), an environment with
 * intensity above 0 and some texel above 0, or a glowing material. Lights
 * that exist but give none (intensity 0, black) do not count, so a scene lit
 * by nothing renders black without an error.
 */
export function givesLight(scene: Object3D): boolean {
  const s = scene as Object3D & { environment?: { image?: { data?: ArrayLike<number> } } | null; environmentIntensity?: number };
  const env = s.environment;
  if (env && (s.environmentIntensity ?? 1) > 0) {
    const data = env.image?.data;
    if (!data) return true; // a texture openflow3d did not make: assume it gives light
    for (let i = 0; i < data.length; i++) if (i % 4 !== 3 && data[i]! > 0) return true;
  }
  let found = false;
  scene.traverseVisible((o) => {
    if (found) return;
    const l = o as Object3D & { isLight?: boolean; intensity?: number; color?: Rgb; groundColor?: Rgb; isRectAreaLight?: boolean; width?: number; height?: number; material?: unknown };
    if (l.isLight) {
      const sum = (c?: Rgb) => (c ? c.r + c.g + c.b : 0);
      const area = l.isRectAreaLight ? (l.width ?? 0) * (l.height ?? 0) : 1;
      if ((l.intensity ?? 0) > 0 && area > 0 && (!l.color || sum(l.color) + sum(l.groundColor) > 0)) found = true;
      return;
    }
    const mats = Array.isArray(l.material) ? l.material : l.material ? [l.material] : [];
    for (const m of mats as { emissive?: Rgb; emissiveIntensity?: number }[])
      if (m.emissive && (m.emissiveIntensity ?? 1) > 0 && m.emissive.r + m.emissive.g + m.emissive.b > 0) found = true;
  });
  return found;
}

interface Run {
  fn: string;
  source: PhotorealSource;
  opts: PhotorealCommonOptions;
  settings: PhotorealSettings;
  times: (number | null)[];
  onFrame(engine: PhotorealEngine, index: number, t: number | null, dataUrl: string, stats: TraceStats, samples: number): Promise<void>;
}

async function run(r: Run): Promise<{ engine: PhotorealEngine; elapsedMs: number }> {
  const { fn, source, opts, settings: s, times } = r;
  const t0 = now();
  const deadline = t0 + s.timeoutMs;
  const signal = opts.signal;
  let done = 0;
  let current = 0;
  const check = () => {
    if (signal?.aborted) throw new PhotorealCancelledError(done, signal.reason);
    if (now() > deadline) throw new PhotorealTimeoutError(s.timeoutMs, current, done);
  };
  const seek = opts.seek ?? (typeof source.renderAt === 'function' ? (t: number) => source.renderAt!(t) : undefined);
  if (times.some((t) => t !== null) && !seek) throw new TypeError(`${fn}: to draw a time t the source needs renderAt(t) (a FlowView has it), or pass seek`);
  const progress = (phase: PhotorealProgress['phase'], frame: number, t: number | null, samples: number) =>
    opts.onProgress?.({ phase, frame, frames: times.length, t, samples, of: s.samples, fraction: Math.min(1, (frame + Math.min(samples, s.samples) / s.samples) / times.length), elapsedMs: now() - t0 });
  check();
  // The image keeps the view's shape unless both width and height were given.
  if (!s.given.width || !s.given.height) Object.assign(s, fitSize({ width: s.given.width ? s.width : undefined, height: s.given.height ? s.height : undefined }, cameraAspect(source.camera)));
  const theme = source.theme && typeof source.theme === 'object' ? (source.theme as Record<string, unknown>) : undefined;
  const tracing = new TracingScene({ materials: s.materials, surfaces: opts.surfaces, classify: opts.classify, include: opts.include, theme });
  let engine: PhotorealEngine | null = null;
  let lighting: AppliedLighting | null = null;
  try {
    engine = await createEngine({ settings: s, canvas: opts.canvas, pathTracer: opts.pathTracer, webgpu: opts.webgpu });
    for (let k = 0; k < times.length; k++) {
      const t = times[k]!;
      current = 0;
      progress('prepare', k, t, 0);
      if (t !== null) await seek!(t);
      check();
      const stats = tracing.update(source.scene);
      // Lights are placed once, from the first frame: they do not move during a film.
      lighting ??= applyLighting(tracing.scene, tracing.bounds, s.lighting, source.scene);
      await engine.setScene(tracing.scene, fitCamera(source.camera, s.width, s.height));
      while (engine.complete !== true && engine.samples < s.samples) {
        check();
        await engine.sample();
        current = engine.samples;
        progress('sampling', k, t, current);
        await yieldTurn();
      }
      check();
      // Never hand over a black image where there is light: the GPU dropped the work.
      if (engine.blank?.() && givesLight(tracing.scene)) throw new PhotorealBlackFrameError(k, s.width, s.height, engine.samples, engine.tiles ?? (s.tiles || autoTiles(s.width, s.height)));
      engine.present(s.denoise);
      const dataUrl = await engine.capture();
      await r.onFrame(engine, k, t, dataUrl, stats, engine.samples);
      done = k + 1;
      progress('done', k, t, engine.samples);
    }
    return { engine, elapsedMs: now() - t0 };
  } finally {
    lighting?.dispose();
    tracing.dispose();
    engine?.dispose();
  }
}

/**
 * Render a path-traced still of a FlowView (or `{ scene, camera, renderAt? }`)
 * at simulation time `t`. Needs a browser with WebGL 2 and the optional
 * package three-gpu-pathtracer. The same seed and t give the same image
 * (see docs/photoreal.md for the limits).
 *
 * ```ts
 * const still = await renderPhotoreal(view, { t: 600, samples: 512, lighting: 'daylight' });
 * img.src = still.dataUrl;
 * ```
 */
export async function renderPhotoreal(source: PhotorealSource, opts: PhotorealStillOptions = {}): Promise<PhotorealImage> {
  const fn = 'renderPhotoreal';
  const src = checkSource(fn, source);
  const s = stillSettings(opts);
  let image: Omit<PhotorealImage, 'elapsedMs'> | null = null;
  const { elapsedMs } = await run({
    fn,
    source: src,
    opts,
    settings: s,
    times: [s.t],
    async onFrame(engine, _k, t, dataUrl, stats, samples) {
      image = { dataUrl, canvas: engine.canvas, width: s.width, height: s.height, t, samples, seed: s.seed, seeded: engine.seeded, denoised: s.denoise && engine.backend === 'webgl2', backend: engine.backend, stats };
    },
  });
  return { ...image!, elapsedMs };
}

/**
 * Render a path-traced film: frames at a fixed rate, frame k at simulation
 * time `start + k / fps` (or `timeAt(k / fps)`), each drawn through the
 * source's deterministic seek and handed to `sink` as a PNG data URL.
 *
 * ```ts
 * await renderPhotorealFilm(view, { fps: 30, start: 120, frames: 90, samples: 128, sink: (f) => frames.push(f.dataUrl) });
 * ```
 */
export async function renderPhotorealFilm(source: PhotorealSource, opts: PhotorealFilmOptions): Promise<PhotorealFilm> {
  const fn = 'renderPhotorealFilm';
  const src = checkSource(fn, source);
  const s = filmSettings(opts);
  const images: string[] = [];
  const sink = opts.sink;
  let seeded = true;
  let backend: 'webgl2' | 'webgpu' = s.backend;
  const { elapsedMs } = await run({
    fn,
    source: src,
    opts,
    settings: s,
    times: s.times,
    async onFrame(engine, index, t, dataUrl, _stats, samples) {
      seeded = engine.seeded;
      backend = engine.backend;
      const frame: PhotorealFrame = { index, t: t!, dataUrl, width: s.width, height: s.height, samples };
      if (sink) await sink(frame);
      else images.push(dataUrl);
    },
  });
  return { frames: s.times.length, times: s.times, fps: s.fps, ...(sink ? {} : { images }), seeded, backend, elapsedMs };
}
