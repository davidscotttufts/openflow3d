// The path tracer behind a render, as a small interface: set a scene and
// camera, add samples, present the result (denoised or not) and read it as a
// PNG. The WebGL 2 engine wraps three-gpu-pathtracer's WebGLPathTracer; the
// WebGPU one its WebGPUPathTracer (not tried on a real GPU here, see
// docs/photoreal.md). Tests swap the factory for a fake engine.
import {
  ACESFilmicToneMapping,
  type Camera,
  DirectionalLight,
  Mesh,
  NoBlending,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  SRGBColorSpace,
  Scene,
  ShaderMaterial,
  type Texture,
  WebGLRenderer,
} from 'three';
import { gradientEnvironment } from './lighting.js';
import { type PathTracerModule, type WebGLPathTracerLike, loadPathTracer, loadWebGPUModules } from './load.js';
import { type PhotorealSettings, autoTiles } from './options.js';

/** A path tracer as openflow3d drives it. */
export interface PhotorealEngine {
  readonly backend: 'webgl2' | 'webgpu';
  /** Whether the sampler takes the seed (false: the same image each run, but the seed is not used). */
  readonly seeded: boolean;
  /** The canvas the result is drawn on. */
  readonly canvas: HTMLCanvasElement;
  /** Samples per pixel so far since the last `setScene`. */
  readonly samples: number;
  /** True once `samples` reached the number asked for (an engine that counts on its own may say so). */
  readonly complete?: boolean;
  setScene(scene: Scene, camera: Camera): void | Promise<void>;
  sample(): void | Promise<void>;
  /** Draw the result on the canvas (denoised when `denoise`). */
  present(denoise: boolean): void;
  /** True when every pixel checked in the result is black or not a number (the GPU dropped the work). */
  blank?(): boolean;
  /** Tiles per side each sample is traced in. */
  readonly tiles?: number;
  /** The canvas as a PNG data URL. */
  capture(): string | Promise<string>;
  dispose(): void;
}

/** What an engine is made from. */
export interface EngineContext {
  settings: PhotorealSettings;
  canvas?: HTMLCanvasElement;
  pathTracer?: unknown;
  webgpu?: { pathTracer?: unknown; three?: unknown };
}

/**
 * The error thrown when the image is larger than the GPU or browser can
 * draw: `limit` names the limit (`MAX_TEXTURE_SIZE`, `MAX_RENDERBUFFER_SIZE`,
 * `MAX_VIEWPORT_DIMS` or the canvas drawing buffer), `max` is its value.
 */
export class PhotorealSizeError extends RangeError {
  readonly limit: string;
  readonly max: number;
  readonly width: number;
  readonly height: number;
  /** When the limit is a buffer's size in bytes: the most pixels an image may have. */
  readonly pixels?: number;
  constructor(width: number, height: number, limit: string, max: number, pixels?: number) {
    super(
      pixels === undefined
        ? `photoreal: a ${width} × ${height} image is larger than this GPU allows (${limit} is ${max}); render at most ${max} pixels a side`
        : `photoreal: a ${width} × ${height} image needs a larger buffer than this GPU allows (${limit} is ${max} bytes); render at most ${pixels} pixels in all`,
    );
    this.name = 'PhotorealSizeError';
    this.limit = limit;
    this.max = max;
    this.width = width;
    this.height = height;
    if (pixels !== undefined) this.pixels = pixels;
  }
}

/** The error thrown when the GPU reports an error while path tracing (WebGPU: a validation or out-of-memory error). */
export class PhotorealGpuError extends Error {
  constructor(message: string, cause?: unknown) {
    super(`photoreal: the GPU reported an error while path tracing: ${message}`);
    this.name = 'PhotorealGpuError';
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

/** The WebGPU limits the size check reads (a GPUSupportedLimits has them). */
export interface WebGPUSizeLimits {
  maxTextureDimension2D: number;
  maxBufferSize: number;
  maxStorageBufferBindingSize: number;
}

/**
 * Whether a width × height image fits the WebGPU path tracer on a device
 * with these limits: each side within maxTextureDimension2D, and its pixel
 * queue (one 4-byte entry a pixel, plus 2) within maxBufferSize and
 * maxStorageBufferBindingSize. Null when it fits; else the limit it is over.
 */
export function webgpuSizeLimit(limits: WebGPUSizeLimits, width: number, height: number): { limit: string; max: number; pixels?: number } | null {
  const side = limits.maxTextureDimension2D;
  if (width > side || height > side) return { limit: 'maxTextureDimension2D', max: side };
  const bytes = (width * height + 2) * 4;
  const [limit, max] = limits.maxStorageBufferBindingSize < limits.maxBufferSize ? ['maxStorageBufferBindingSize', limits.maxStorageBufferBindingSize] : ['maxBufferSize', limits.maxBufferSize];
  if (bytes > max) return { limit, max, pixels: Math.floor(max / 4) - 2 };
  return null;
}

/**
 * The error thrown when a finished image is black where light was expected:
 * every pixel checked is black or not a number, so the GPU dropped the work.
 * Never handed over as an image.
 */
export class PhotorealBlackFrameError extends Error {
  readonly frame: number;
  readonly width: number;
  readonly height: number;
  readonly samples: number;
  readonly tiles: number;
  constructor(frame: number, width: number, height: number, samples: number, tiles: number) {
    super(
      `photoreal: frame ${frame} came back black (${width} × ${height}, ${samples} samples, ${tiles} tile${tiles === 1 ? '' : 's'} a side): the GPU dropped the work. ` +
        'Try more tiles or a smaller image, and check the browser has a GPU',
    );
    this.name = 'PhotorealBlackFrameError';
    this.frame = frame;
    this.width = width;
    this.height = height;
    this.samples = samples;
    this.tiles = tiles;
  }
}

/** The error thrown when the browser cannot path trace (no WebGL 2, no WebGPU, or not a browser). */
export class PhotorealUnsupportedError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'PhotorealUnsupportedError';
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

function newCanvas(given: HTMLCanvasElement | undefined, s: PhotorealSettings): HTMLCanvasElement {
  if (given) return given;
  if (typeof document === 'undefined')
    throw new PhotorealUnsupportedError(
      'openflow3d/photoreal renders in a browser (WebGL 2): there is no document here. From Node, drive a page with Playwright (examples/capture/photoreal-frames.mjs).',
    );
  const c = document.createElement('canvas');
  c.width = s.width;
  c.height = s.height;
  return c;
}

// The final picture: the accumulated (linear) image, tone mapped and in sRGB.
const OUTPUT_VERTEX = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const OUTPUT_FRAGMENT = /* glsl */ `
uniform sampler2D map;
varying vec2 vUv;
void main() {
  gl_FragColor = texture2D(map, vUv);
  gl_FragColor.a = 1.0;
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

class Quad {
  readonly mesh: Mesh;
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  constructor(material: ShaderMaterial) {
    this.mesh = new Mesh(new PlaneGeometry(2, 2), material);
    this.mesh.frustumCulled = false;
  }
  render(r: WebGLRenderer): void {
    r.setRenderTarget(null);
    r.render(this.mesh, this.camera);
  }
  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as ShaderMaterial).dispose();
  }
}

/**
 * The largest image side this WebGL 2 context can trace, and the limit that
 * sets it: the path tracer draws into float textures and the canvas, so
 * the image must fit the texture, renderbuffer and viewport limits.
 */
export function deviceSizeLimit(gl: Pick<WebGL2RenderingContext, 'getParameter' | 'MAX_TEXTURE_SIZE' | 'MAX_RENDERBUFFER_SIZE' | 'MAX_VIEWPORT_DIMS'>): { limit: string; max: number } {
  const viewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as ArrayLike<number> | null;
  const found: [string, number][] = [
    ['MAX_TEXTURE_SIZE', Number(gl.getParameter(gl.MAX_TEXTURE_SIZE))],
    ['MAX_RENDERBUFFER_SIZE', Number(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE))],
    ['MAX_VIEWPORT_DIMS', Math.min(Number(viewport?.[0]), Number(viewport?.[1]))],
  ];
  let best = { limit: 'MAX_TEXTURE_SIZE', max: Infinity };
  for (const [limit, max] of found) if (Number.isFinite(max) && max > 0 && max < best.max) best = { limit, max };
  return best;
}

// A seeded stand-in for Math.random (mulberry32).
function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Run `make` with Math.random seeded from `seed`, then put Math.random back.
 * three-gpu-pathtracer 0.0.28 fills each tracer's blue-noise texture (the
 * per-pixel offset of its samples) with Math.random when the tracer is made,
 * so two renders of the same still differed; made under a seed they match.
 */
export function withSeededRandom<T>(seed: number, make: () => T): T {
  const random = Math.random;
  Math.random = seededRandom(seed ^ 0x5eed);
  try {
    return make();
  } finally {
    Math.random = random;
  }
}

/** Make a three-gpu-pathtracer WebGLPathTracer set up for a render: stable, seeded noise and its tiles. */
export function createWebGLTracer(mod: PathTracerModule, renderer: unknown, s: PhotorealSettings): { tracer: WebGLPathTracerLike; seeded: boolean; tiles: number } {
  const t = withSeededRandom(s.seed, () => new mod.WebGLPathTracer(renderer));
  t.renderDelay = 0;
  t.minSamples = 1;
  t.fadeDuration = 0;
  t.dynamicLowRes = false;
  t.rasterizeScene = false;
  t.renderToCanvas = false;
  t.renderScale = 1;
  t.bounces = s.maxBounces;
  t.multipleImportanceSampling = true;
  // Blurs glossy paths after the first bounce a little: fewer fireflies.
  t.filterGlossyFactor = 0.5;
  const tiles = s.tiles || autoTiles(s.width, s.height);
  t.tiles.set(tiles, tiles);
  // Stable noise: the sampler starts from a fixed state at every reset, so
  // the same scene gives the same image. The seed is applied on top.
  t.stableNoise = true;
  return { tracer: t, seeded: seedSampler(t, s.seed), tiles };
}

// Wait for the GPU between draws without blocking the page: a fence, polled
// between tasks (its status changes only then).
function nextTurn(ms: number): Promise<void> {
  if (ms > 0 || typeof MessageChannel === 'undefined') return new Promise((r) => setTimeout(r, ms));
  return new Promise((r) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      r();
    };
    ch.port2.postMessage(0);
  });
}

/** The WebGL 2 engine (three-gpu-pathtracer's WebGLPathTracer). */
export class WebGL2Engine implements PhotorealEngine {
  readonly backend = 'webgl2' as const;
  readonly seeded: boolean;
  readonly canvas: HTMLCanvasElement;
  /** Tiles per side, as given or chosen from the size. */
  readonly tiles: number;
  private readonly renderer: WebGLRenderer;
  private readonly tracer: WebGLPathTracerLike;
  private readonly plain: Quad;
  private readonly smooth: Quad | null;
  /** The fence after the last draw, until the next draw waits for it. */
  private inFlight: WebGLSync | null = null;

  constructor(mod: PathTracerModule, ctx: EngineContext) {
    const s = ctx.settings;
    this.canvas = newCanvas(ctx.canvas, s);
    try {
      this.renderer = new WebGLRenderer({ canvas: this.canvas, antialias: false, alpha: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    } catch (e) {
      throw new PhotorealUnsupportedError(`openflow3d/photoreal needs WebGL 2, which this browser could not start (${e instanceof Error ? e.message : String(e)})`, e);
    }
    const r = this.renderer;
    const gl = r.getContext();
    // Larger than the GPU draws: say so, rather than hand back a black or cut image.
    const device = deviceSizeLimit(gl);
    if (s.width > device.max || s.height > device.max) {
      r.dispose();
      throw new PhotorealSizeError(s.width, s.height, device.limit, device.max);
    }
    r.setPixelRatio(1);
    r.setSize(s.width, s.height, false);
    if (gl.drawingBufferWidth < s.width || gl.drawingBufferHeight < s.height) {
      const max = gl.drawingBufferWidth < s.width ? gl.drawingBufferWidth : gl.drawingBufferHeight;
      r.dispose();
      throw new PhotorealSizeError(s.width, s.height, 'the canvas drawing buffer', max);
    }
    r.toneMapping = ACESFilmicToneMapping;
    r.toneMappingExposure = s.exposure;
    r.outputColorSpace = SRGBColorSpace;
    const made = createWebGLTracer(mod, r, s);
    this.tracer = made.tracer;
    this.seeded = made.seeded;
    this.tiles = made.tiles;
    this.plain = new Quad(new ShaderMaterial({ uniforms: { map: { value: null } }, vertexShader: OUTPUT_VERTEX, fragmentShader: OUTPUT_FRAGMENT, depthTest: false, depthWrite: false, blending: NoBlending }));
    this.smooth = s.denoise && mod.DenoiseMaterial ? new Quad(new mod.DenoiseMaterial({ map: null, blending: NoBlending, premultipliedAlpha: r.getContextAttributes()?.premultipliedAlpha ?? true }) as ShaderMaterial) : null;
  }

  get samples(): number {
    return this.tracer.samples;
  }

  setScene(scene: Scene, camera: Camera): void {
    forgetMergedGeometry(this.tracer);
    this.tracer.setScene(scene, camera);
    this.tracer.reset();
  }

  /**
   * One tile of a sample; then wait until the GPU has done the one before.
   * Queuing many samples ahead let the GPU drop them all on an Apple M5 (the
   * image came back black, with no error, from about 1.4 million pixels at
   * 64 samples); keeping at most two draws in flight stops that, and the GPU
   * is not left idle while the page takes its turn.
   */
  async sample(): Promise<void> {
    this.tracer.renderSample();
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (gl.isContextLost()) throw new PhotorealUnsupportedError('openflow3d/photoreal: the WebGL context was lost while path tracing (the GPU reset or ran out of memory)');
    const before = this.inFlight;
    this.inFlight = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    if (!before) return;
    try {
      for (let i = 0; ; i++) {
        const status = gl.clientWaitSync(before, 0, 0);
        if (status !== gl.TIMEOUT_EXPIRED) return;
        await nextTurn(i < 16 ? 0 : 1);
      }
    } finally {
      gl.deleteSync(before);
    }
  }

  private dropFence(): void {
    if (this.inFlight) (this.renderer.getContext() as WebGL2RenderingContext).deleteSync(this.inFlight);
    this.inFlight = null;
  }

  /** Rows across the accumulated image: black or not a number everywhere means the work was dropped. */
  blank(): boolean {
    this.dropFence();
    const target = this.tracer.target as unknown as Parameters<WebGLRenderer['readRenderTargetPixels']>[0];
    const w = target.width;
    const h = target.height;
    const row = new Float32Array(w * 4);
    for (let k = 1; k <= 7; k++) {
      this.renderer.readRenderTargetPixels(target, 0, Math.min(h - 1, Math.floor((h * k) / 8)), w, 1, row);
      for (let i = 0; i < row.length; i += 4) {
        const sum = row[i]! + row[i + 1]! + row[i + 2]!;
        if (Number.isFinite(sum) && sum > 0) return false;
      }
    }
    return true;
  }

  present(denoise: boolean): void {
    this.dropFence();
    const q = denoise && this.smooth ? this.smooth : this.plain;
    const mat = q.mesh.material as ShaderMaterial & { map?: Texture };
    const tex = this.tracer.target.texture as Texture;
    if (mat.uniforms.map) mat.uniforms.map.value = tex;
    if ('map' in mat) mat.map = tex;
    q.render(this.renderer);
  }

  capture(): string {
    return this.canvas.toDataURL('image/png');
  }

  /** Free the tracer; `loseContext` also gives the WebGL context back at once (only for a canvas of our own). */
  dispose(loseContext = false): void {
    this.dropFence();
    this.tracer.dispose();
    this.plain.dispose();
    this.smooth?.dispose();
    this.renderer.dispose();
    if (loseContext) this.renderer.forceContextLoss();
  }
}

let warmed = false;

/**
 * Before the first render in a page, make a throwaway 16 × 16 path tracer and
 * take one sample. On an Apple M5 (Chromium 147, ANGLE Metal) the first path
 * tracer a browser made drew some surfaces in another material's colour
 * (orange rack beams came out blue), every time, while every later one was
 * right; a tiny one first takes that turn (about a tenth of a second).
 */
export async function warmUpPathTracer(mod: PathTracerModule, s: PhotorealSettings): Promise<void> {
  if (warmed || typeof document === 'undefined') return;
  warmed = true;
  let engine: WebGL2Engine | null = null;
  let scene: Scene | null = null;
  try {
    engine = new WebGL2Engine(mod, { settings: { ...s, width: 16, height: 16, samples: 1, denoise: false, tiles: 1 } });
    scene = new Scene();
    scene.add(new DirectionalLight());
    scene.environment = scene.background = gradientEnvironment([0.3, 0.46, 0.85], [0.72, 0.78, 0.88], [0.3, 0.28, 0.25]);
    const camera = new PerspectiveCamera();
    engine.setScene(scene, camera);
    const t0 = performance.now();
    while (engine.samples < 1 && performance.now() - t0 < 10_000) await engine.sample();
  } catch {
    // The real render says what is wrong.
  } finally {
    engine?.dispose(true);
    (scene?.environment as { dispose?: () => void } | null)?.dispose?.();
  }
}

/** @internal For tests: make the next render warm up again. */
export function resetPathTracerWarmUp(): void {
  warmed = false;
}

/**
 * Make the tracer's next setScene build its geometry and BVH afresh, as for
 * the first frame. Left alone, a film's later frames refit the first frame's
 * BVH when meshes only moved: a looser tree, and on an Apple M5 about a
 * hundred pixel values a frame different from a still at the same time. It
 * reaches into three-gpu-pathtracer 0.0.28 (the merged geometry the scene
 * generator remembers) and does nothing if that is not there; says whether
 * it was.
 */
export function forgetMergedGeometry(tracer: unknown): boolean {
  const g = (tracer as { _generator?: { geometry?: object; staticGeometryGenerator?: { _geometryMergeSets?: { delete?(k: object): unknown } } } })._generator;
  const sets = g?.staticGeometryGenerator?._geometryMergeSets;
  if (!g?.geometry || typeof sets?.delete !== 'function') return false;
  sets.delete(g.geometry);
  return true;
}

/**
 * Seed the sampler of a WebGLPathTracer. It has no seed option: with stable
 * noise each reset sets its sample counter and random generator to 0. This
 * sets them to `seed` after each reset instead, and drops the sampler so the
 * tracer makes a freshly shuffled one: every frame of a film then starts its
 * samples as the first frame (and a still) does. It reaches into the tracer's
 * inner renderer, so it checks that the parts are there and says (false)
 * when they are not; the image is then still the same on every run, but the
 * same for every seed.
 */
export function seedSampler(tracer: unknown, seed: number): boolean {
  const inner = (tracer as { _pathTracer?: { reset?: () => void; material?: { seed?: unknown; stratifiedTexture?: { generator?: { seed?: unknown }; sampler?: unknown; init?: unknown } } } })._pathTracer;
  const reset = inner?.reset;
  const mat = inner?.material;
  const st = mat?.stratifiedTexture;
  if (!inner || typeof reset !== 'function' || typeof mat?.seed !== 'number' || typeof st?.generator?.seed !== 'number' || !('sampler' in st) || typeof st.init !== 'function') return false;
  inner.reset = function seededReset(this: unknown) {
    const m = inner.material!;
    const samples = m.stratifiedTexture!;
    // The tracer's reset calls sampler.reset(): give it one to call if the last reset took it away.
    samples.sampler ??= { reset() {} };
    reset.call(inner);
    m.seed = seed;
    samples.generator!.seed = seed;
    // A new sampler at every reset, as the first frame gets. The tracer's own
    // reset puts the strata back in order unshuffled, so every frame after
    // the first took its samples from the first few strata of each
    // dimension: darker by about a tenth with high-bay light. The tracer
    // makes a sampler (shuffled with the seeded generator) when it has none.
    samples.sampler = null;
  };
  return true;
}

type GPUErrorLike = { message: string } | null;
interface DeviceLike {
  limits: WebGPUSizeLimits;
  pushErrorScope(filter: 'validation' | 'out-of-memory'): void;
  popErrorScope(): Promise<GPUErrorLike>;
}

/** The WebGPU engine (three-gpu-pathtracer's WebGPUPathTracer). */
export class WebGPUEngine implements PhotorealEngine {
  readonly backend = 'webgpu' as const;
  readonly seeded = false;
  readonly canvas: HTMLCanvasElement;
  private counted = 0;
  private constructor(
    private readonly renderer: Record<string, unknown> & { setSize(w: number, h: number, s?: boolean): void; dispose(): void },
    private readonly tracer: Record<string, unknown> & {
      setScene(s: Scene, c: Camera): void;
      renderSample(): void;
      reset(): void;
      dispose(): void;
      complete?: boolean;
      addEventListener?(type: string, fn: (e: { samples?: { avg?: number } }) => void): void;
    },
    canvas: HTMLCanvasElement,
    private readonly device: DeviceLike | null,
    private readonly exposure: number,
  ) {
    this.canvas = canvas;
    tracer.addEventListener?.('progress', (e) => {
      const avg = e.samples?.avg;
      if (typeof avg === 'number') this.counted = avg;
    });
  }

  static async create(ctx: EngineContext): Promise<WebGPUEngine> {
    const s = ctx.settings;
    const gpu = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { gpu?: { requestAdapter(o?: unknown): Promise<{ limits: WebGPUSizeLimits } | null> } }).gpu;
    if (!gpu) throw new PhotorealUnsupportedError("openflow3d/photoreal: backend 'webgpu' needs a browser with WebGPU; use 'webgl2'");
    const { WebGPUPathTracer, WebGPURenderer } = await loadWebGPUModules(ctx.webgpu);
    const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new PhotorealUnsupportedError("openflow3d/photoreal: WebGPU has no adapter here; use backend 'webgl2'");
    // Ask for the adapter's own buffer limits (a device gets small defaults): large images need them.
    const requiredLimits = { maxBufferSize: adapter.limits.maxBufferSize, maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize };
    const canvas = newCanvas(ctx.canvas, s);
    type Renderer = Record<string, unknown> & {
      init(): Promise<void>;
      setSize(w: number, h: number, s?: boolean): void;
      setPixelRatio(v: number): void;
      dispose(): void;
      backend?: { device?: DeviceLike; isWebGPUBackend?: boolean };
      _getFallback?: ((e: unknown) => unknown) | null;
    };
    const why = (e: unknown) => (e instanceof Error ? e.message : String(e));
    // When WebGPU fails to start (a device refused with the larger limits, say), three.js quietly
    // falls back to its WebGL 2 backend, which the WebGPU path tracer cannot use, and which takes the
    // canvas for WebGL. Turn that fallback off so the failure (and its cause) comes back here.
    const start = async (limits: boolean): Promise<Renderer> => {
      const r = new WebGPURenderer({ canvas, antialias: false, powerPreference: 'high-performance', ...(limits ? { requiredLimits } : {}) }) as unknown as Renderer;
      if (typeof r._getFallback === 'function')
        r._getFallback = (e: unknown) => {
          throw e;
        };
      try {
        await r.init();
      } catch (e) {
        r.dispose();
        throw e;
      }
      if (r.backend?.isWebGPUBackend !== true) {
        r.dispose();
        throw new Error('three.js fell back to its WebGL 2 backend, which the WebGPU path tracer cannot use');
      }
      return r;
    };
    let r: Renderer;
    try {
      r = await start(true).catch(() => start(false));
    } catch (e) {
      throw new PhotorealUnsupportedError(`openflow3d/photoreal: WebGPU could not start: ${why(e)}; use backend 'webgl2'`, e);
    }
    const device = r.backend?.device ?? null;
    // Larger than the device draws: say so, rather than hand back a black image.
    const over = webgpuSizeLimit(device?.limits ?? adapter.limits, s.width, s.height);
    if (over) {
      r.dispose();
      throw new PhotorealSizeError(s.width, s.height, over.limit, over.max, over.pixels);
    }
    r.setPixelRatio(1);
    r.setSize(s.width, s.height, false);
    r.toneMapping = ACESFilmicToneMapping;
    r.toneMappingExposure = s.exposure;
    const t = new WebGPUPathTracer(r) as WebGPUEngine['tracer'];
    Object.assign(t, { maxBounces: s.maxBounces, maxSamples: s.samples, stableNoise: true, renderDelay: 0, minSamples: 0, fadeDuration: 0, dynamicLowRes: false, renderToCanvas: true });
    return new WebGPUEngine(r, t, canvas, device, s.exposure);
  }

  get samples(): number {
    return this.counted;
  }

  get complete(): boolean {
    return this.tracer.complete === true;
  }

  /** Run `work` inside GPU error scopes: a validation or out-of-memory error becomes a PhotorealGpuError. */
  private async checked(work: () => void): Promise<void> {
    const d = this.device;
    if (!d) return work();
    d.pushErrorScope('out-of-memory');
    d.pushErrorScope('validation');
    try {
      work();
    } finally {
      const validation = await d.popErrorScope();
      const memory = await d.popErrorScope();
      const err = validation ?? memory;
      if (err) throw new PhotorealGpuError(err.message, err);
    }
  }

  async setScene(scene: Scene, camera: Camera): Promise<void> {
    this.counted = 0;
    await this.checked(() => {
      this.tracer.setScene(scene, camera);
      this.tracer.reset();
    });
  }

  async sample(): Promise<void> {
    await this.checked(() => this.tracer.renderSample());
  }

  /**
   * Whether the finished image is black everywhere: the work was dropped.
   * WebGPU keeps its sums on the GPU, so this reads the tone-mapped canvas
   * (scaled to fit 2048 pixels a side): the check is skipped below exposure
   * 0.05, where a lit image can be black too.
   */
  blank(): boolean {
    if (this.exposure < 0.05 || typeof document === 'undefined') return false;
    const k = Math.min(1, 2048 / Math.max(this.canvas.width, this.canvas.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(this.canvas.width * k));
    c.height = Math.max(1, Math.round(this.canvas.height * k));
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!g) return false;
    g.drawImage(this.canvas, 0, 0, c.width, c.height);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    for (let i = 0; i < d.length; i += 4) if (d[i]! + d[i + 1]! + d[i + 2]! > 0) return false;
    return true;
  }

  present(): void {
    // The tracer draws on the canvas itself; its denoiser needs weights from the network, so none here.
  }

  capture(): string {
    return this.canvas.toDataURL('image/png');
  }

  dispose(): void {
    this.tracer.dispose();
    this.renderer.dispose();
  }
}

async function defaultFactory(ctx: EngineContext): Promise<PhotorealEngine> {
  if (ctx.settings.backend === 'webgpu') return WebGPUEngine.create(ctx);
  const mod = await loadPathTracer(ctx.pathTracer, { denoise: ctx.settings.denoise });
  await warmUpPathTracer(mod, ctx.settings);
  return new WebGL2Engine(mod, ctx);
}

let factory: (ctx: EngineContext) => Promise<PhotorealEngine> = defaultFactory;

/** @internal For tests: replace how engines are made (undefined restores the real one). */
export function setPhotorealEngineFactory(fn: ((ctx: EngineContext) => Promise<PhotorealEngine>) | undefined): void {
  factory = fn ?? defaultFactory;
}

/** Make the engine for a render. */
export function createEngine(ctx: EngineContext): Promise<PhotorealEngine> {
  return factory(ctx);
}
