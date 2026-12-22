// The path tracer behind a render, as a small interface: set a scene and
// camera, add samples, present the result (denoised or not) and read it as a
// PNG. The WebGL 2 engine wraps three-gpu-pathtracer's WebGLPathTracer; the
// WebGPU one its WebGPUPathTracer (not tried on a real GPU here, see
// docs/photoreal.md). Tests swap the factory for a fake engine.
import {
  ACESFilmicToneMapping,
  type Camera,
  Mesh,
  NoBlending,
  OrthographicCamera,
  PlaneGeometry,
  SRGBColorSpace,
  type Scene,
  ShaderMaterial,
  type Texture,
  WebGLRenderer,
} from 'three';
import { type PathTracerModule, type WebGLPathTracerLike, loadPathTracer, loadWebGPUModules } from './load.js';
import type { PhotorealSettings } from './options.js';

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

/** The WebGL 2 engine (three-gpu-pathtracer's WebGLPathTracer). */
export class WebGL2Engine implements PhotorealEngine {
  readonly backend = 'webgl2' as const;
  readonly seeded: boolean;
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: WebGLRenderer;
  private readonly tracer: WebGLPathTracerLike;
  private readonly plain: Quad;
  private readonly smooth: Quad | null;

  constructor(mod: PathTracerModule, ctx: EngineContext) {
    const s = ctx.settings;
    this.canvas = newCanvas(ctx.canvas, s);
    try {
      this.renderer = new WebGLRenderer({ canvas: this.canvas, antialias: false, alpha: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    } catch (e) {
      throw new PhotorealUnsupportedError(`openflow3d/photoreal needs WebGL 2, which this browser could not start (${e instanceof Error ? e.message : String(e)})`, e);
    }
    const r = this.renderer;
    r.setPixelRatio(1);
    r.setSize(s.width, s.height, false);
    r.toneMapping = ACESFilmicToneMapping;
    r.toneMappingExposure = s.exposure;
    r.outputColorSpace = SRGBColorSpace;
    const t = new mod.WebGLPathTracer(r);
    this.tracer = t;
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
    t.tiles.set(s.tiles, s.tiles);
    // Stable noise: the sampler starts from a fixed state at every reset, so
    // the same scene gives the same image. The seed is applied on top.
    t.stableNoise = true;
    this.seeded = seedSampler(t, s.seed);
    this.plain = new Quad(new ShaderMaterial({ uniforms: { map: { value: null } }, vertexShader: OUTPUT_VERTEX, fragmentShader: OUTPUT_FRAGMENT, depthTest: false, depthWrite: false, blending: NoBlending }));
    this.smooth = s.denoise && mod.DenoiseMaterial ? new Quad(new mod.DenoiseMaterial({ map: null, blending: NoBlending, premultipliedAlpha: r.getContextAttributes()?.premultipliedAlpha ?? true }) as ShaderMaterial) : null;
  }

  get samples(): number {
    return this.tracer.samples;
  }

  setScene(scene: Scene, camera: Camera): void {
    this.tracer.setScene(scene, camera);
    this.tracer.reset();
  }

  sample(): void {
    this.tracer.renderSample();
  }

  present(denoise: boolean): void {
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

  dispose(): void {
    this.tracer.dispose();
    this.plain.dispose();
    this.smooth?.dispose();
    this.renderer.dispose();
  }
}

/**
 * Seed the sampler of a WebGLPathTracer. It has no seed option: with stable
 * noise each reset sets its sample counter and random generator to 0. This
 * sets them to `seed` after each reset instead. It reaches into the tracer's
 * inner renderer, so it checks that the parts are there and says (false)
 * when they are not; the image is then still the same on every run, but the
 * same for every seed.
 */
export function seedSampler(tracer: unknown, seed: number): boolean {
  const inner = (tracer as { _pathTracer?: { reset?: () => void; material?: { seed?: unknown; stratifiedTexture?: { generator?: { seed?: unknown } } } } })._pathTracer;
  const reset = inner?.reset;
  const mat = inner?.material;
  if (!inner || typeof reset !== 'function' || typeof mat?.seed !== 'number' || typeof mat.stratifiedTexture?.generator?.seed !== 'number') return false;
  inner.reset = function seededReset(this: unknown) {
    reset.call(inner);
    const m = inner.material!;
    m.seed = seed;
    m.stratifiedTexture!.generator!.seed = seed;
  };
  return true;
}

/** The WebGPU engine (three-gpu-pathtracer's WebGPUPathTracer). Not tried on a real GPU here. */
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
  ) {
    this.canvas = canvas;
    tracer.addEventListener?.('progress', (e) => {
      const avg = e.samples?.avg;
      if (typeof avg === 'number') this.counted = avg;
    });
  }

  static async create(ctx: EngineContext): Promise<WebGPUEngine> {
    const s = ctx.settings;
    if (typeof navigator === 'undefined' || !('gpu' in navigator)) throw new PhotorealUnsupportedError("openflow3d/photoreal: backend 'webgpu' needs a browser with WebGPU; use 'webgl2'");
    const { WebGPUPathTracer, WebGPURenderer } = await loadWebGPUModules(ctx.webgpu);
    const canvas = newCanvas(ctx.canvas, s);
    const r = new WebGPURenderer({ canvas, antialias: false }) as unknown as Record<string, unknown> & { init(): Promise<void>; setSize(w: number, h: number, s?: boolean): void; setPixelRatio(v: number): void; dispose(): void };
    try {
      await r.init();
    } catch (e) {
      throw new PhotorealUnsupportedError(`openflow3d/photoreal: WebGPU could not start (${e instanceof Error ? e.message : String(e)}); use backend 'webgl2'`, e);
    }
    r.setPixelRatio(1);
    r.setSize(s.width, s.height, false);
    r.toneMapping = ACESFilmicToneMapping;
    r.toneMappingExposure = s.exposure;
    const t = new WebGPUPathTracer(r) as WebGPUEngine['tracer'];
    Object.assign(t, { maxBounces: s.maxBounces, maxSamples: s.samples, stableNoise: true, renderDelay: 0, minSamples: 1, fadeDuration: 0, dynamicLowRes: false, renderToCanvas: true });
    return new WebGPUEngine(r, t, canvas);
  }

  get samples(): number {
    return this.counted;
  }

  get complete(): boolean {
    return this.tracer.complete === true;
  }

  setScene(scene: Scene, camera: Camera): void {
    this.counted = 0;
    this.tracer.setScene(scene, camera);
    this.tracer.reset();
  }

  sample(): void {
    this.tracer.renderSample();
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
