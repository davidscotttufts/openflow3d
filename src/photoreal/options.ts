// Options of openflow3d/photoreal and their checks. No three.js here, so the
// checks and the frame schedule run anywhere (and are tested in Node).
import type { SurfaceKind, SurfaceSpec } from './surfaces.js';

/** Light for a render: `high-bay` (a hall's ceiling fixtures), `daylight` (sun and sky) or `scene` (the scene's own lights). */
export type PhotorealLightingPreset = 'high-bay' | 'daylight' | 'scene';

/** A lighting preset with its numbers changed. */
export interface PhotorealLightingOptions {
  preset: PhotorealLightingPreset;
  /** Multiplies the fixtures' (or the sun's) brightness. Default 1. */
  intensity?: number;
  /** Multiplies the sky or the hall's ambient brightness. Default 1. */
  environment?: number;
  /** `daylight`: the sun's height above the horizon, degrees (1 to 90). Default 50. */
  sunElevation?: number;
  /** `daylight`: where the sun is, degrees round the vertical axis (0 is +X, 90 is +Z). Default 35. */
  sunAzimuth?: number;
  /** `high-bay`: distance between fixtures, metres (2 to 50; the grid is never sparser than this). Default 6. */
  spacing?: number;
}

/** Where the work is: `prepare` (seeking, building the scene), `sampling` or `done`. */
export interface PhotorealProgress {
  phase: 'prepare' | 'sampling' | 'done';
  /** Film frame index (0 for a still) and the number of frames. */
  frame: number;
  frames: number;
  /** Simulation time of the frame (null for a still without `t`). */
  t: number | null;
  /** Samples per pixel so far in this frame, and the number asked for. */
  samples: number;
  of: number;
  /** All the work so far, 0 to 1. */
  fraction: number;
  elapsedMs: number;
}

/** Options shared by stills and films. */
export interface PhotorealCommonOptions {
  /**
   * Image size in pixels (16 to 8192). The image keeps the view's aspect
   * ratio (its camera's) unless both are given: give one and the other
   * follows; give neither and the longer side is 1280.
   */
  width?: number;
  height?: number;
  /** Samples per pixel (1 to 65536). More is less noise and more time. Default 256. */
  samples?: number;
  /** Bounces of each light path (1 to 32). Default 5. */
  maxBounces?: number;
  /** Run the edge-preserving denoise pass on the result (WebGL 2 only). Default true. */
  denoise?: boolean;
  /** Seed of the sampler (an integer from 0 to 2^31 - 1). The same seed and t give the same image. Default 1. */
  seed?: number;
  /** Give up after this many milliseconds (a still: the image; a film: all of it), with a `PhotorealTimeoutError`. Default: no limit. */
  timeoutMs?: number;
  /** Cancel: abort it and the render stops with a `PhotorealCancelledError`. */
  signal?: AbortSignal;
  /** Called while rendering. */
  onProgress?: (progress: PhotorealProgress) => void;
  /** Light. Default `high-bay`. */
  lighting?: PhotorealLightingPreset | PhotorealLightingOptions;
  /** Exposure of the tone mapping (ACES filmic). Default 1. */
  exposure?: number;
  /** `physical` maps each surface to a physically plausible material (`PHOTOREAL_SURFACES`); `keep` traces the scene's own. Default `physical`. */
  materials?: 'physical' | 'keep';
  /** Changes to the surface table, by kind: `{ 'rack-metal': { roughness: 0.3 } }`. */
  surfaces?: Partial<Record<SurfaceKind, Partial<SurfaceSpec>>>;
  /** Your own surface choice for a mesh's material: a kind, or null/undefined to use openflow3d's. */
  classify?: (mesh: unknown, material: unknown) => SurfaceKind | null | undefined;
  /** Whether an object is traced. Default: visible meshes, without overlays (selection, heat map) and lines. */
  include?: (object: unknown) => boolean;
  /** Draw simulation time t on the source: default `source.renderAt(t)`. A page's capture contract works too: `seek: (t) => window.render(t)`. */
  seek?: (t: number) => unknown;
  /** Canvas to draw into (it is resized). Default: a new canvas, off the page. */
  canvas?: HTMLCanvasElement;
  /** `webgl2` (default) or `webgpu` (three-gpu-pathtracer's WebGPU tracer; untested here, see docs/photoreal.md). */
  backend?: 'webgl2' | 'webgpu';
  /** Tiles per side the image is traced in per sample (1 to 8): more keeps a page responsive at large sizes. Default: enough that a tile is at most about 2 million pixels (1 up to about 1400 × 1400). */
  tiles?: number;
  /** The three-gpu-pathtracer module, when you load it yourself; default `import('three-gpu-pathtracer')`. */
  pathTracer?: unknown;
  /** For `backend: 'webgpu'`: the modules `three-gpu-pathtracer/webgpu` and `three/webgpu`, when you load them yourself. */
  webgpu?: { pathTracer?: unknown; three?: unknown };
}

/** A still: one image at time `t`. */
export interface PhotorealStillOptions extends PhotorealCommonOptions {
  /** Simulation time to draw (seconds). Default: the source as it is now. */
  t?: number;
}

/** One finished film frame, as given to the sink. */
export interface PhotorealFrame {
  index: number;
  /** Simulation time of the frame. */
  t: number;
  /** The image as a PNG data URL. */
  dataUrl: string;
  width: number;
  height: number;
  samples: number;
}

/** A film: frames at a fixed rate through the source's deterministic seek. */
export interface PhotorealFilmOptions extends PhotorealCommonOptions {
  /** Frames per film second (1 to 240). */
  fps: number;
  /** Simulation time of frame 0. Default 0. */
  start?: number;
  /** Number of frames; or give `end`. */
  frames?: number;
  /** Simulation time the film ends at (exclusive): frames = round((end - start) × fps / speed). */
  end?: number;
  /** Simulation seconds per film second. Default 1: frame k is at start + k / fps exactly. */
  speed?: number;
  /** Simulation time of film second s, instead of start and speed (a cinema cut: `filmEdit(script.edit).simTime`). */
  timeAt?: (filmSeconds: number) => number;
  /** Gets each frame when it is done, in order; awaited before the next. Without it, the result keeps every image. */
  sink?: (frame: PhotorealFrame) => unknown;
}

export const DEFAULTS = {
  /** The longer side of the image when neither width nor height is given. */
  longSide: 1280,
  samples: 256,
  maxBounces: 5,
  denoise: true,
  seed: 1,
  exposure: 1,
  /** 0: chosen from the image size (`autoTiles`). */
  tiles: 0,
  lighting: 'high-bay' as PhotorealLightingPreset,
} as const;

export const LIMITS = { size: [16, 8192], samples: [1, 65536], maxBounces: [1, 32], tiles: [1, 8], fps: [1, 240], frames: [1, 100000], seed: [0, 2 ** 31 - 1] } as const;

const PRESETS: readonly PhotorealLightingPreset[] = ['high-bay', 'daylight', 'scene'];

const show = (v: unknown) => (typeof v === 'number' ? String(v) : typeof v === 'function' ? 'a function' : JSON.stringify(v) ?? String(v));

function int(fn: string, name: string, v: unknown, [lo, hi]: readonly [number, number]): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < lo || v > hi) throw new RangeError(`${fn}: ${name} must be an integer from ${lo} to ${hi}, got ${show(v)}`);
  return v;
}

function positive(fn: string, name: string, v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new RangeError(`${fn}: ${name} must be a finite number above 0, got ${show(v)}`);
  return v;
}

function fnOpt(fn: string, name: string, v: unknown): void {
  if (v !== undefined && typeof v !== 'function') throw new TypeError(`${fn}: ${name} must be a function, got ${show(v)}`);
}

/** The settings of a render with every default filled in. */
export interface PhotorealSettings {
  /** Image size; 0 until `fitSize` sets it from the view's aspect (when not given). */
  width: number;
  height: number;
  /** Which of width and height were given. */
  given: { width: boolean; height: boolean };
  samples: number;
  maxBounces: number;
  denoise: boolean;
  seed: number;
  timeoutMs: number;
  exposure: number;
  /** Tiles per side; 0 until the engine chooses them from the size (`autoTiles`). */
  tiles: number;
  lighting: Required<PhotorealLightingOptions>;
  materials: 'physical' | 'keep';
  backend: 'webgl2' | 'webgpu';
}

const KNOWN_COMMON = [
  'width',
  'height',
  'samples',
  'maxBounces',
  'denoise',
  'seed',
  'timeoutMs',
  'signal',
  'onProgress',
  'lighting',
  'exposure',
  'materials',
  'surfaces',
  'classify',
  'include',
  'seek',
  'canvas',
  'backend',
  'tiles',
  'pathTracer',
  'webgpu',
];
const KNOWN_STILL = [...KNOWN_COMMON, 't'];
const KNOWN_FILM = [...KNOWN_COMMON, 'fps', 'start', 'frames', 'end', 'speed', 'timeAt', 'sink'];

/** The lighting option with its defaults filled in, checked. */
export function lightingSettings(fn: string, v: unknown): Required<PhotorealLightingOptions> {
  const o = (typeof v === 'string' ? { preset: v } : v) as Partial<PhotorealLightingOptions> | undefined;
  if (o === undefined) return lightingSettings(fn, DEFAULTS.lighting);
  if (!o || typeof o !== 'object') throw new TypeError(`${fn}: lighting must be 'high-bay', 'daylight', 'scene' or an object with a preset, got ${show(v)}`);
  if (!PRESETS.includes(o.preset as PhotorealLightingPreset)) throw new RangeError(`${fn}: lighting preset must be 'high-bay', 'daylight' or 'scene', got ${show(o.preset)}`);
  for (const k of Object.keys(o)) if (!['preset', 'intensity', 'environment', 'sunElevation', 'sunAzimuth', 'spacing'].includes(k)) throw new RangeError(`${fn}: lighting has no option ${JSON.stringify(k)}`);
  const num = (name: keyof PhotorealLightingOptions, d: number, lo: number, hi: number) => {
    const x = o[name];
    if (x === undefined) return d;
    if (typeof x !== 'number' || !Number.isFinite(x) || x < lo || x > hi) throw new RangeError(`${fn}: lighting.${name} must be a number from ${lo} to ${hi}, got ${show(x)}`);
    return x;
  };
  return {
    preset: o.preset as PhotorealLightingPreset,
    intensity: num('intensity', 1, 0, 1000),
    environment: num('environment', 1, 0, 1000),
    sunElevation: num('sunElevation', 50, 1, 90),
    sunAzimuth: num('sunAzimuth', 35, -360, 360),
    spacing: num('spacing', 6, 2, 50),
  };
}

/** Check the options shared by stills and films; returns the settings with defaults. */
export function commonSettings(fn: string, o: PhotorealCommonOptions, known: readonly string[]): PhotorealSettings {
  if (!o || typeof o !== 'object') throw new TypeError(`${fn}: options must be an object, got ${show(o)}`);
  for (const k of Object.keys(o)) if (!known.includes(k)) throw new RangeError(`${fn}: unknown option ${JSON.stringify(k)}`);
  const width = o.width === undefined ? 0 : int(fn, 'width', o.width, LIMITS.size);
  const height = o.height === undefined ? 0 : int(fn, 'height', o.height, LIMITS.size);
  const samples = o.samples === undefined ? DEFAULTS.samples : int(fn, 'samples', o.samples, LIMITS.samples);
  const maxBounces = o.maxBounces === undefined ? DEFAULTS.maxBounces : int(fn, 'maxBounces', o.maxBounces, LIMITS.maxBounces);
  const tiles = o.tiles === undefined ? DEFAULTS.tiles : int(fn, 'tiles', o.tiles, LIMITS.tiles);
  const seed = o.seed === undefined ? DEFAULTS.seed : int(fn, 'seed', o.seed, LIMITS.seed);
  if (o.denoise !== undefined && typeof o.denoise !== 'boolean') throw new TypeError(`${fn}: denoise must be true or false, got ${show(o.denoise)}`);
  const timeoutMs = o.timeoutMs === undefined || o.timeoutMs === Infinity ? Infinity : positive(fn, 'timeoutMs', o.timeoutMs);
  const exposure = o.exposure === undefined ? DEFAULTS.exposure : positive(fn, 'exposure', o.exposure);
  if (o.materials !== undefined && o.materials !== 'physical' && o.materials !== 'keep') throw new RangeError(`${fn}: materials must be 'physical' or 'keep', got ${show(o.materials)}`);
  if (o.backend !== undefined && o.backend !== 'webgl2' && o.backend !== 'webgpu') throw new RangeError(`${fn}: backend must be 'webgl2' or 'webgpu', got ${show(o.backend)}`);
  if (o.signal !== undefined && (typeof o.signal !== 'object' || o.signal === null || typeof (o.signal as AbortSignal).aborted !== 'boolean')) throw new TypeError(`${fn}: signal must be an AbortSignal, got ${show(o.signal)}`);
  for (const k of ['onProgress', 'classify', 'include', 'seek'] as const) fnOpt(fn, k, o[k]);
  if (o.surfaces !== undefined && (typeof o.surfaces !== 'object' || o.surfaces === null)) throw new TypeError(`${fn}: surfaces must be an object of surface kinds, got ${show(o.surfaces)}`);
  if (o.canvas !== undefined && (typeof o.canvas !== 'object' || o.canvas === null || typeof (o.canvas as HTMLCanvasElement).getContext !== 'function')) throw new TypeError(`${fn}: canvas must be a canvas element`);
  if (o.webgpu !== undefined && (typeof o.webgpu !== 'object' || o.webgpu === null)) throw new TypeError(`${fn}: webgpu must be { pathTracer, three }`);
  return {
    width,
    height,
    given: { width: o.width !== undefined, height: o.height !== undefined },
    samples,
    maxBounces,
    denoise: o.denoise ?? DEFAULTS.denoise,
    seed,
    timeoutMs,
    exposure,
    tiles,
    lighting: lightingSettings(fn, o.lighting),
    materials: o.materials ?? 'physical',
    backend: o.backend ?? 'webgl2',
  };
}

/**
 * The image size for a view of aspect ratio `aspect` (width / height): both
 * given, as given; one given, the other from the aspect; neither, the longer
 * side 1280. Each side is kept within 16 to 8192.
 */
export function fitSize(given: { width?: number; height?: number }, aspect: number): { width: number; height: number } {
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
  const clamp = (v: number) => Math.min(LIMITS.size[1], Math.max(LIMITS.size[0], Math.round(v)));
  if (given.width && given.height) return { width: given.width, height: given.height };
  if (given.width) return { width: given.width, height: clamp(given.width / a) };
  if (given.height) return { width: clamp(given.height * a), height: given.height };
  return a >= 1 ? { width: DEFAULTS.longSide, height: clamp(DEFAULTS.longSide / a) } : { width: clamp(DEFAULTS.longSide * a), height: DEFAULTS.longSide };
}

/** The most pixels traced in one draw when `tiles` is not given (about 1448 × 1448). */
export const TILE_PIXELS = 2 ** 21;

/**
 * Tiles per side for an image when `tiles` is not given: enough that each
 * tile has at most `TILE_PIXELS` pixels (1 up to about 1448 × 1448, 2 at
 * 1920 × 2247, 6 at 8192 × 8192), at most 8.
 */
export function autoTiles(width: number, height: number): number {
  return Math.min(LIMITS.tiles[1], Math.max(1, Math.ceil(Math.sqrt((width * height) / TILE_PIXELS))));
}

/** Check a still's options. */
export function stillSettings(o: PhotorealStillOptions = {}): PhotorealSettings & { t: number | null } {
  const fn = 'renderPhotoreal';
  const s = commonSettings(fn, o, KNOWN_STILL);
  if (o.t !== undefined && (typeof o.t !== 'number' || !Number.isFinite(o.t) || o.t < 0)) throw new RangeError(`${fn}: t must be a finite number of seconds, 0 or more, got ${show(o.t)}`);
  return { ...s, t: o.t ?? null };
}

/** Check a film's options; returns the settings and the simulation time of every frame. */
export function filmSettings(o: PhotorealFilmOptions): PhotorealSettings & { times: number[]; fps: number } {
  const fn = 'renderPhotorealFilm';
  if (!o || typeof o !== 'object') throw new TypeError(`${fn}: options must be an object with at least fps, got ${show(o)}`);
  const s = commonSettings(fn, o, KNOWN_FILM);
  fnOpt(fn, 'sink', o.sink);
  return { ...s, times: photorealFrameTimes(o), fps: o.fps };
}

/**
 * The simulation time of every frame of a film: frame k is at
 * `start + (k / fps) × speed` (with the default speed 1, exactly
 * `start + k / fps`, each computed from k, never added up), or at
 * `timeAt(k / fps)`. The count is `frames`, or `round((end - start) × fps / speed)`.
 */
export function photorealFrameTimes(o: Pick<PhotorealFilmOptions, 'fps' | 'start' | 'frames' | 'end' | 'speed' | 'timeAt'>): number[] {
  const fn = 'photorealFrameTimes';
  if (!o || typeof o !== 'object') throw new TypeError(`${fn}: options must be an object with fps, got ${show(o)}`);
  const fps = int(fn, 'fps', o.fps, LIMITS.fps);
  const start = o.start ?? 0;
  if (typeof start !== 'number' || !Number.isFinite(start) || start < 0) throw new RangeError(`${fn}: start must be a finite number of seconds, 0 or more, got ${show(o.start)}`);
  const speed = o.speed === undefined ? 1 : positive(fn, 'speed', o.speed);
  fnOpt(fn, 'timeAt', o.timeAt);
  if (o.timeAt && (o.start !== undefined || o.speed !== undefined)) throw new RangeError(`${fn}: give timeAt, or start and speed, not both`);
  if ((o.frames === undefined) === (o.end === undefined)) throw new RangeError(`${fn}: give either frames or end`);
  let frames: number;
  if (o.frames !== undefined) frames = int(fn, 'frames', o.frames, LIMITS.frames);
  else {
    if (o.timeAt) throw new RangeError(`${fn}: with timeAt, give frames (end is a simulation time; the cut decides how long the film is)`);
    const end = o.end as unknown;
    if (typeof end !== 'number' || !Number.isFinite(end) || end <= start) throw new RangeError(`${fn}: end must be a finite number of seconds after start (${start}), got ${show(end)}`);
    frames = Math.max(1, Math.round(((end - start) * fps) / speed));
    if (frames > LIMITS.frames[1]) throw new RangeError(`${fn}: ${frames} frames is more than ${LIMITS.frames[1]}; shorten the film or lower fps`);
  }
  const times: number[] = [];
  for (let k = 0; k < frames; k++) {
    const t = o.timeAt ? o.timeAt(k / fps) : speed === 1 ? start + k / fps : start + (k / fps) * speed;
    if (typeof t !== 'number' || !Number.isFinite(t) || t < 0) throw new RangeError(`${fn}: timeAt(${k / fps}) gave ${show(t)}; it must give a finite number of seconds, 0 or more`);
    times.push(t);
  }
  return times;
}
