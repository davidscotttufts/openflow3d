// @vitest-environment jsdom
// openflow3d/photoreal without a GPU: option checks, the film's frame times
// and seeking on a real FlowView, cancel and timeout, loading the optional
// path tracer (missing, wrong version, missing classes), the surface table
// and the traced copy of a scene (instanced meshes baked, people posed,
// overlays left out, the source untouched). The path tracer itself runs in a
// fake engine here; a real render needs a browser with WebGL 2 (docs/photoreal.md).
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Bone,
  BoxGeometry,
  Color,
  DirectionalLight,
  Float32BufferAttribute,
  HemisphereLight,
  InstancedMesh,
  type Material,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  type Object3D,
  PerspectiveCamera,
  RectAreaLight,
  Scene,
  Skeleton,
  SkinnedMesh,
  Uint16BufferAttribute,
  Vector3,
} from 'three';
import { Timeline, buildScenario } from '../src/core/index.js';
import { FlowView } from '../src/three/index.js';
import {
  PATH_TRACER_RANGE,
  PATH_TRACER_VERSION,
  PHOTOREAL_LIGHTING,
  PHOTOREAL_SURFACES,
  PHOTOREAL_THEME_SURFACES,
  PathTracerMissingError,
  PathTracerVersionError,
  PhotorealCancelledError,
  type PhotorealEngine,
  type PhotorealProgress,
  PhotorealTimeoutError,
  PhotorealUnsupportedError,
  SURFACE_KINDS,
  TracingScene,
  classifySurface,
  fitCamera,
  fitSize,
  loadPathTracer,
  photorealFrameTimes,
  renderPhotoreal,
  renderPhotorealFilm,
} from '../src/photoreal/index.js';
import {
  type EngineContext,
  PhotorealBlackFrameError,
  PhotorealGpuError,
  PhotorealSizeError,
  WebGL2Engine,
  WebGPUEngine,
  createWebGLTracer,
  deviceSizeLimit,
  forgetMergedGeometry,
  seedSampler,
  webgpuSizeLimit,
  setPhotorealEngineFactory,
} from '../src/photoreal/engine.js';
import { missingFromPathTracer, pathTracerVersionOk, resetPathTracerWarnings, setPathTracerImporter } from '../src/photoreal/load.js';
import { applyLighting, gradientEnvironment } from '../src/photoreal/lighting.js';
import { autoTiles, lightingSettings, stillSettings } from '../src/photoreal/options.js';
import { bakeInstances, poseSkinned } from '../src/photoreal/trace.js';

function stubRenderer() {
  const canvas = document.createElement('canvas');
  return {
    domElement: canvas,
    setPixelRatio() {},
    setSize() {},
    render() {},
    dispose() {},
    shadowMap: { enabled: true, type: 0 },
    capabilities: { maxTextureSize: 16384 },
    info: { render: { calls: 0, triangles: 0 } },
    outputColorSpace: '',
    toneMapping: 0,
    toneMappingExposure: 1,
  } as never;
}

// No Node types in this project's type check: the Node modules are loaded untyped, as other tests do.
const mod = (m: string) => import(m) as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const { readFileSync } = await mod('node:fs');
const { join } = await mod('node:path');
const { fileURLToPath } = await mod('node:url');
const root: string = join(fileURLToPath(import.meta.url), '../..');
const file = (p: string): string => readFileSync(join(root, p), 'utf8');
const spec = JSON.parse(file('examples/scenarios/goods-to-person.json'));
const views: FlowView[] = [];
function view(): FlowView {
  const container = document.createElement('div');
  document.body.append(container);
  const v = new FlowView({ container, source: new Timeline((sim) => buildScenario(sim, spec), { seed: spec.seed, dt: spec.dt, streams: spec.streams }), renderer: stubRenderer(), autoplay: false } as never);
  views.push(v);
  return v;
}

/** A path tracer stand-in: counts samples, records what it was given. */
class FakeEngine implements PhotorealEngine {
  readonly backend = 'webgl2' as const;
  seeded = true;
  /** What blank() says (the GPU dropped the work); undefined: no blank(). */
  static blank: boolean | undefined;
  blank = FakeEngine.blank === undefined ? undefined : () => FakeEngine.blank!;
  readonly canvas = document.createElement('canvas');
  samples = 0;
  disposed = false;
  readonly scenes: { scene: Scene; camera: unknown; meshes: number }[] = [];
  readonly presented: boolean[] = [];
  frame = 0;
  constructor(
    readonly ctx: EngineContext,
    private readonly msPerSample = 0,
    private readonly onSetScene?: (scene: Scene) => void,
  ) {}
  setScene(scene: Scene, camera: unknown): void {
    this.samples = 0;
    let meshes = 0;
    scene.traverse((o) => void ((o as Mesh).isMesh && meshes++));
    this.scenes.push({ scene, camera, meshes });
    this.onSetScene?.(scene);
  }
  sample(): void {
    const end = performance.now() + this.msPerSample;
    while (performance.now() < end) {
      // busy, like a GPU pass
    }
    this.samples++;
  }
  present(denoise: boolean): void {
    this.presented.push(denoise);
  }
  capture(): string {
    return `data:image/png;base64,frame${this.frame++}`;
  }
  dispose(): void {
    this.disposed = true;
  }
}

let engines: FakeEngine[] = [];
function fake(msPerSample = 0, onSetScene?: (scene: Scene) => void) {
  engines = [];
  setPhotorealEngineFactory(async (ctx) => {
    const e = new FakeEngine(ctx, msPerSample, onSetScene);
    engines.push(e);
    return e;
  });
}

afterEach(() => {
  FakeEngine.blank = undefined;
  for (const v of views.splice(0)) v.dispose();
  document.body.innerHTML = '';
  setPhotorealEngineFactory(undefined);
  setPathTracerImporter(undefined);
  resetPathTracerWarnings();
  vi.restoreAllMocks();
});

function simpleSource() {
  const scene = new Scene();
  scene.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ color: 0x808080 })));
  const camera = new PerspectiveCamera(50, 1, 0.1, 100);
  camera.position.set(3, 3, 3);
  camera.lookAt(0, 0, 0);
  return { scene, camera };
}

describe('options', () => {
  it('rejects bad options with errors that name them', async () => {
    fake();
    const src = simpleSource();
    const bad: [Record<string, unknown>, RegExp][] = [
      [{ samples: 0 }, /samples must be an integer from 1 to 65536, got 0/],
      [{ samples: 1.5 }, /samples must be an integer/],
      [{ width: 8 }, /width must be an integer from 16 to 8192, got 8/],
      [{ height: 9000 }, /height must be an integer from 16 to 8192/],
      [{ maxBounces: 0 }, /maxBounces must be an integer from 1 to 32/],
      [{ seed: -1 }, /seed must be an integer from 0/],
      [{ timeoutMs: 0 }, /timeoutMs must be a finite number above 0/],
      [{ exposure: -1 }, /exposure must be a finite number above 0/],
      [{ denoise: 'yes' }, /denoise must be true or false/],
      [{ lighting: 'studio' }, /lighting preset must be 'high-bay', 'daylight' or 'scene', got "studio"/],
      [{ lighting: { preset: 'daylight', sunElevation: 120 } }, /lighting.sunElevation must be a number from 1 to 90/],
      [{ lighting: { preset: 'high-bay', glow: 2 } }, /lighting has no option "glow"/],
      [{ materials: 'shiny' }, /materials must be 'physical' or 'keep'/],
      [{ backend: 'vulkan' }, /backend must be 'webgl2' or 'webgpu'/],
      [{ tiles: 9 }, /tiles must be an integer from 1 to 8/],
      [{ t: -1 }, /t must be a finite number of seconds, 0 or more/],
      [{ t: Number.NaN }, /t must be a finite number/],
      [{ onProgress: 3 }, /onProgress must be a function/],
      [{ signal: {} }, /signal must be an AbortSignal/],
      [{ sampels: 3 }, /unknown option "sampels"/],
      [{ surfaces: { chrome: {} } }, /surfaces has no kind "chrome"/],
      [{ surfaces: { 'rack-metal': { roughness: 'low' } } }, /surfaces.rack-metal.roughness must be a finite number/],
      [{ surfaces: { 'rack-metal': { shine: 1 } } }, /surfaces.rack-metal has no setting "shine"/],
    ];
    for (const [o, re] of bad) await expect(renderPhotoreal(src, o as never), JSON.stringify(o)).rejects.toThrow(re);
    // Nothing was rendered for any of them.
    expect(engines.every((e) => e.scenes.length === 0)).toBe(true);
    await expect(renderPhotoreal(null as never)).rejects.toThrow(/source must be a FlowView or \{ scene, camera \}/);
    await expect(renderPhotoreal({ scene: {}, camera: src.camera } as never)).rejects.toThrow(/source.scene must be a three.js scene/);
  });

  it('checks film options', async () => {
    fake();
    const src = simpleSource();
    await expect(renderPhotorealFilm(src, { frames: 3 } as never)).rejects.toThrow(/fps must be an integer from 1 to 240, got undefined/);
    await expect(renderPhotorealFilm(src, { fps: 30 })).rejects.toThrow(/give either frames or end/);
    await expect(renderPhotorealFilm(src, { fps: 30, frames: 2, end: 3 })).rejects.toThrow(/give either frames or end/);
    await expect(renderPhotorealFilm(src, { fps: 30, start: 5, end: 4 })).rejects.toThrow(/end must be a finite number of seconds after start \(5\), got 4/);
    await expect(renderPhotorealFilm(src, { fps: 30, frames: 2, sink: 'x' } as never)).rejects.toThrow(/sink must be a function/);
    await expect(renderPhotorealFilm(src, { fps: 30, frames: 2, t: 4 } as never)).rejects.toThrow(/unknown option "t"/);
    await expect(renderPhotorealFilm(src, { fps: 30, frames: 2, timeAt: (s) => s, start: 1 })).rejects.toThrow(/give timeAt, or start and speed, not both/);
    await expect(renderPhotorealFilm(src, { fps: 30, frames: 2, timeAt: () => Number.NaN })).rejects.toThrow(/timeAt\(0\) gave NaN/);
    await expect(renderPhotorealFilm(src, { fps: 30, frames: 2 })).rejects.toThrow(/source needs renderAt\(t\)/);
  });

  it('fills in defaults', () => {
    expect(lightingSettings('f', undefined)).toEqual({ preset: 'high-bay', intensity: 1, environment: 1, sunElevation: 50, sunAzimuth: 35, spacing: 6 });
    expect(lightingSettings('f', 'daylight').preset).toBe('daylight');
  });
});

describe('frame times', () => {
  it('frame k is exactly start + k / fps', () => {
    const times = photorealFrameTimes({ fps: 30, start: 12.5, frames: 91 });
    expect(times).toHaveLength(91);
    for (let k = 0; k < times.length; k++) expect(times[k]).toBe(12.5 + k / 30);
    // Computed from k, never added up: adding 1/30 ninety times drifts.
    let sum = 12.5;
    for (let k = 0; k < 90; k++) sum += 1 / 30;
    expect(times[90]).toBe(12.5 + 90 / 30);
    expect(sum).not.toBe(times[90]);
  });

  it('counts frames from end, speed and a cut', () => {
    expect(photorealFrameTimes({ fps: 24, start: 0, end: 2 })).toHaveLength(48);
    const fast = photorealFrameTimes({ fps: 10, start: 100, end: 160, speed: 10 });
    expect(fast).toHaveLength(60);
    fast.forEach((t, k) => expect(t).toBeCloseTo(100 + k, 9));
    expect(photorealFrameTimes({ fps: 2, frames: 4, timeAt: (s) => 50 + s * 3 })).toEqual([50, 51.5, 53, 54.5]);
  });
});

describe('films on a FlowView', () => {
  it('seeks each frame through renderAt at exactly start + k / fps, in order', async () => {
    const v = view();
    const seen: { t: number; sim: number }[] = [];
    const renderAt = vi.spyOn(v, 'renderAt');
    fake(0, () => seen.push({ t: renderAt.mock.calls.at(-1)![0], sim: v.time }));
    const frames: { index: number; t: number; dataUrl: string }[] = [];
    const film = await renderPhotorealFilm(v, { fps: 30, start: 40, frames: 6, samples: 3, sink: (f) => void frames.push({ index: f.index, t: f.t, dataUrl: f.dataUrl }) });
    expect(renderAt.mock.calls.map((c) => c[0])).toEqual([0, 1, 2, 3, 4, 5].map((k) => 40 + k / 30));
    expect(frames.map((f) => f.index)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(frames.map((f) => f.t)).toEqual(film.times);
    expect(frames.map((f) => f.dataUrl)).toEqual([0, 1, 2, 3, 4, 5].map((k) => `data:image/png;base64,frame${k}`));
    // The view really is at each time when the frame is traced (to within a simulation step).
    for (const s of seen) expect(Math.abs(s.sim - s.t)).toBeLessThanOrEqual(spec.dt ?? 0.05);
    expect(film).toMatchObject({ frames: 6, fps: 30, seeded: true, backend: 'webgl2' });
    expect(film.images).toBeUndefined();
    // One engine for the whole film, each frame sampled to the end, then freed.
    expect(engines).toHaveLength(1);
    expect(engines[0]!.scenes).toHaveLength(6);
    expect(engines[0]!.disposed).toBe(true);
  });

  it('seeks backward and forward to the same picture: the traced scene depends only on t', async () => {
    const snap = (scene: Scene) => {
      const out: number[] = [];
      scene.traverse((o) => {
        const m = o as Mesh;
        if (!m.isMesh) return;
        out.push(...m.matrixWorld.elements.map((x) => Math.round(x * 1e6)));
        const p = m.geometry.getAttribute('position');
        out.push(p.count, Math.round(p.getX(0) * 1e6), Math.round(p.getY(p.count - 1) * 1e6));
      });
      return out.join(',');
    };
    const shots: string[] = [];
    fake(0, (scene) => shots.push(snap(scene)));
    const a = view();
    await renderPhotorealFilm(a, { fps: 1, frames: 1, start: 90, samples: 1 });
    const b = view();
    b.renderAt(200);
    await renderPhotorealFilm(b, { fps: 1, frames: 1, start: 90, samples: 1 });
    expect(shots[0]).toBe(shots[1]);
    // And a different time is a different picture (loads moved).
    await renderPhotorealFilm(b, { fps: 1, frames: 1, start: 150, samples: 1 });
    expect(shots[2]).not.toBe(shots[0]);
  });

  it('uses seek when given (the page capture contract)', async () => {
    fake();
    const src = simpleSource();
    const calls: number[] = [];
    const film = await renderPhotorealFilm(src, { fps: 4, frames: 3, start: 1, samples: 1, seek: async (t) => void calls.push(t) });
    expect(calls).toEqual([1, 1.25, 1.5]);
    expect(film.images).toEqual(['data:image/png;base64,frame0', 'data:image/png;base64,frame1', 'data:image/png;base64,frame2']);
  });

  it('reports progress from 0 to 1, frame by frame', async () => {
    fake();
    const src = simpleSource();
    const ps: PhotorealProgress[] = [];
    await renderPhotorealFilm(src, { fps: 1, frames: 2, samples: 4, seek: () => {}, onProgress: (p) => void ps.push(p) });
    const sampling = ps.filter((p) => p.phase === 'sampling');
    expect(sampling.map((p) => [p.frame, p.samples])).toEqual([
      [0, 1],
      [0, 2],
      [0, 3],
      [0, 4],
      [1, 1],
      [1, 2],
      [1, 3],
      [1, 4],
    ]);
    const fr = ps.map((p) => p.fraction);
    for (let i = 1; i < fr.length; i++) expect(fr[i]).toBeGreaterThanOrEqual(fr[i - 1]!);
    expect(ps.at(-1)).toMatchObject({ phase: 'done', frame: 1, frames: 2, fraction: 1 });
  });
});

describe('stills', () => {
  it('samples to the count asked for, presents (denoised by default) and returns the PNG', async () => {
    fake();
    const v = view();
    const still = await renderPhotoreal(v, { t: 120, samples: 7, width: 320, height: 200, seed: 9 });
    expect(still).toMatchObject({ dataUrl: 'data:image/png;base64,frame0', width: 320, height: 200, t: 120, samples: 7, seed: 9, seeded: true, denoised: true, backend: 'webgl2' });
    expect(engines[0]!.presented).toEqual([true]);
    expect(engines[0]!.ctx.settings).toMatchObject({ samples: 7, seed: 9, width: 320, height: 200, maxBounces: 5 });
    expect(still.stats.meshes).toBeGreaterThan(5);
    expect(engines[0]!.disposed).toBe(true);
    const plain = await renderPhotoreal(v, { samples: 1, denoise: false });
    expect(plain).toMatchObject({ t: null, denoised: false });
    expect(engines.at(-1)!.presented).toEqual([false]);
  });

  it('cancels: before it starts, and while sampling', async () => {
    fake(1);
    const src = simpleSource();
    const early = new AbortController();
    early.abort();
    await expect(renderPhotoreal(src, { signal: early.signal })).rejects.toBeInstanceOf(PhotorealCancelledError);
    expect(engines).toHaveLength(0);
    const ac = new AbortController();
    const p = renderPhotoreal(src, { samples: 10_000, signal: ac.signal, onProgress: (x) => x.samples === 5 && ac.abort() });
    await expect(p).rejects.toBeInstanceOf(PhotorealCancelledError);
    expect(engines[0]!.samples).toBe(5);
    expect(engines[0]!.disposed).toBe(true);
  });

  it('cancels a film between frames, keeping the frames done', async () => {
    fake();
    const ac = new AbortController();
    const got: number[] = [];
    const err = await renderPhotorealFilm(simpleSource(), { fps: 10, frames: 10, samples: 2, seek: () => {}, signal: ac.signal, sink: (f) => (got.push(f.index), f.index === 2 && ac.abort()) }).catch((e) => e);
    expect(err).toBeInstanceOf(PhotorealCancelledError);
    expect(err.framesDone).toBe(3);
    expect(got).toEqual([0, 1, 2]);
    expect(engines[0]!.disposed).toBe(true);
  });

  it('times out with the samples reached', async () => {
    fake(5);
    const t0 = performance.now();
    const err = await renderPhotoreal(simpleSource(), { samples: 60_000, timeoutMs: 60 }).catch((e) => e);
    expect(err).toBeInstanceOf(PhotorealTimeoutError);
    expect(err.timeoutMs).toBe(60);
    expect(err.samples).toBeGreaterThan(0);
    expect(err.samples).toBeLessThan(100);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(engines[0]!.disposed).toBe(true);
    expect(err.message).toMatch(/timed out after 60 ms \(0 frames done, \d+ samples into the next\)/);
  });

  it('fits the camera to the image without moving the source camera', () => {
    const { camera } = simpleSource();
    camera.updateMatrixWorld();
    const before = camera.matrixWorld.clone();
    const c = fitCamera(camera, 400, 100) as PerspectiveCamera;
    expect(c).not.toBe(camera);
    expect(c.aspect).toBe(4);
    expect(camera.aspect).toBe(1);
    expect(c.matrixWorld.equals(before)).toBe(true);
    expect(c.position.distanceTo(new Vector3(3, 3, 3))).toBeLessThan(1e-9);
  });

  it("hands the tracer the view's camera exactly, at the view's aspect by default", async () => {
    fake();
    const v = view();
    // A tall panel, zoomed, with a view offset: all of it must reach the tracer unchanged.
    const cam = v.camera as PerspectiveCamera;
    // 0.77: whole-pixel sizes can't match it exactly, so the projection must be the view's, not refitted.
    cam.aspect = 0.77;
    cam.zoom = 1.3;
    cam.setViewOffset(770, 1000, 40, -30, 770, 1000); // (sets aspect to 770 / 1000 too)
    cam.position.set(-12, 9, 25);
    cam.lookAt(3, 0, -2);
    cam.updateMatrixWorld();
    const still = await renderPhotoreal(v, { t: 60, samples: 1 });
    const traced = engines[0]!.scenes[0]!.camera as PerspectiveCamera;
    // As the path tracer does before reading it.
    traced.updateMatrixWorld();
    expect(traced.projectionMatrix.elements).toEqual(cam.projectionMatrix.elements);
    expect(traced.projectionMatrixInverse.elements).toEqual(cam.projectionMatrixInverse.elements);
    expect(traced.matrixWorld.elements).toEqual(cam.matrixWorld.elements);
    expect(traced).toMatchObject({ fov: cam.fov, near: cam.near, far: cam.far, zoom: 1.3, aspect: 0.77 });
    expect(traced.view).toEqual(cam.view);
    // The image has the view's shape: longer side 1280.
    expect(still.width / still.height).toBeCloseTo(0.77, 2);
    expect([still.width, still.height]).toEqual([986, 1280]);
    // One side given: the other follows the view.
    expect(await renderPhotoreal(v, { samples: 1, width: 400 })).toMatchObject({ width: 400, height: 519 });
    expect(await renderPhotoreal(v, { samples: 1, height: 300 })).toMatchObject({ width: 231, height: 300 });
    expect(engines.at(-1)!.ctx.settings).toMatchObject({ width: 231, height: 300 });
    // Both given with another shape: same pose and vertical field of view, wider projection.
    await renderPhotoreal(v, { samples: 1, width: 400, height: 200 });
    const wide = engines.at(-1)!.scenes[0]!.camera as PerspectiveCamera;
    expect(wide.aspect).toBe(2);
    expect(wide.fov).toBe(cam.fov);
    expect(wide.matrixWorld.elements).toEqual(cam.matrixWorld.elements);
    expect(wide.projectionMatrix.elements).not.toEqual(cam.projectionMatrix.elements);
    // The view's own camera is untouched.
    expect(cam.aspect).toBe(0.77);
  });

  it('sizes the image from an aspect', () => {
    expect(fitSize({}, 16 / 9)).toEqual({ width: 1280, height: 720 });
    expect(fitSize({}, 0.5)).toEqual({ width: 640, height: 1280 });
    expect(fitSize({ width: 100 }, 2)).toEqual({ width: 100, height: 50 });
    expect(fitSize({ height: 100 }, 2)).toEqual({ width: 200, height: 100 });
    expect(fitSize({ width: 30, height: 40 }, 2)).toEqual({ width: 30, height: 40 });
    expect(fitSize({ width: 8000 }, 0.1)).toEqual({ width: 8000, height: 8192 });
    expect(fitSize({}, Number.NaN)).toEqual({ width: 1280, height: 720 });
  });
});

describe('the path tracer package', () => {
  it('loads the installed one, at the tested version', async () => {
    const mod = await loadPathTracer(undefined, { denoise: true });
    expect(typeof mod.WebGLPathTracer).toBe('function');
    expect(typeof mod.DenoiseMaterial).toBe('function');
    const pkg = JSON.parse(file('node_modules/three-gpu-pathtracer/package.json'));
    expect(pkg.version).toBe(PATH_TRACER_VERSION);
    const ours = JSON.parse(file('package.json'));
    expect(ours.peerDependencies['three-gpu-pathtracer']).toBe(PATH_TRACER_RANGE);
    expect(ours.peerDependenciesMeta['three-gpu-pathtracer']).toEqual({ optional: true });
    expect(ours.devDependencies['three-gpu-pathtracer']).toBe(PATH_TRACER_VERSION);
  });

  it('says how to install it when it is missing', async () => {
    const cause = new Error("Cannot find package 'three-gpu-pathtracer'");
    setPathTracerImporter(() => Promise.reject(cause));
    const err = await loadPathTracer().catch((e) => e);
    expect(err).toBeInstanceOf(PathTracerMissingError);
    expect(err.cause).toBe(cause);
    expect(err.message).toContain(`npm install three-gpu-pathtracer@${PATH_TRACER_VERSION} three-mesh-bvh@0.9.18`);
    // A render fails the same way, before touching WebGL.
    await expect(renderPhotoreal(simpleSource())).rejects.toBeInstanceOf(PathTracerMissingError);
  });

  it('refuses a version outside the range, and one without the WebGL 2 tracer', async () => {
    const real = await import('three-gpu-pathtracer');
    setPathTracerImporter(async () => real, async () => '0.0.31');
    const err = await loadPathTracer().catch((e) => e);
    expect(err).toBeInstanceOf(PathTracerVersionError);
    expect(err).toMatchObject({ found: '0.0.31', tested: PATH_TRACER_VERSION, range: PATH_TRACER_RANGE, missing: [] });
    expect(err.message).toMatch(/three-gpu-pathtracer 0.0.31: its version is outside >=0.0.26 <0.0.29/);
    // 0.0.29 and later: WebGPU only, no WebGLPathTracer (and no version readable in a page).
    setPathTracerImporter(async () => ({ WebGPUPathTracer: class {} }));
    const e2 = await loadPathTracer().catch((e) => e);
    expect(e2).toBeInstanceOf(PathTracerVersionError);
    expect(e2.missing).toEqual(['WebGLPathTracer']);
    expect(e2.message).toMatch(/lacks WebGLPathTracer \(versions from 0.0.29 on have no WebGL 2 path tracer\)/);
  });

  it('checks the functions it calls, and DenoiseMaterial only when denoising', async () => {
    class NoSample {
      setScene() {}
      reset() {}
      dispose() {}
    }
    expect(missingFromPathTracer({ WebGLPathTracer: NoSample }, false)).toEqual(['WebGLPathTracer.renderSample']);
    const real = await import('three-gpu-pathtracer');
    expect(missingFromPathTracer(real, true)).toEqual([]);
    expect(missingFromPathTracer({ WebGLPathTracer: real.WebGLPathTracer }, true)).toEqual(['DenoiseMaterial']);
    expect(missingFromPathTracer({ WebGLPathTracer: real.WebGLPathTracer }, false)).toEqual([]);
    await expect(loadPathTracer({ WebGLPathTracer: NoSample })).rejects.toThrow(/lacks WebGLPathTracer.renderSample/);
    await expect(loadPathTracer(42)).rejects.toThrow(/pathTracer must be the three-gpu-pathtracer module/);
    // A passed module is checked the same way (and the denoiser is the default).
    await expect(renderPhotoreal(simpleSource(), { pathTracer: { WebGLPathTracer: real.WebGLPathTracer } })).rejects.toThrow(/lacks DenoiseMaterial/);
  });

  it('accepts another version in the range, with one warning', async () => {
    const real = await import('three-gpu-pathtracer');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setPathTracerImporter(async () => real, async () => '0.0.27');
    await loadPathTracer();
    await loadPathTracer();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatch(/using three-gpu-pathtracer 0.0.27; openflow3d is tested with 0.0.28/);
    expect(pathTracerVersionOk('0.0.26')).toBe(true);
    expect(pathTracerVersionOk('0.0.28')).toBe(true);
    expect(pathTracerVersionOk('0.0.25')).toBe(false);
    expect(pathTracerVersionOk('0.0.29')).toBe(false);
    expect(pathTracerVersionOk('0.1.0')).toBe(false);
  });

  it('says so when there is no WebGL 2 (jsdom has none)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    await expect(renderPhotoreal(simpleSource(), { samples: 1 })).rejects.toBeInstanceOf(PhotorealUnsupportedError);
  });

  it('seeds the sampler after each reset, through the parts the 0.0.28 tracer has', () => {
    const inner = {
      material: { seed: 0, stratifiedTexture: { generator: { seed: 0 }, sampler: { reset() {} } as { reset(): void } | null, init() {} } },
      reset() {
        this.material.seed = 0;
        this.material.stratifiedTexture.sampler!.reset();
        this.material.stratifiedTexture.generator.seed = 0;
      },
    };
    const tracer = { _pathTracer: inner };
    expect(seedSampler(tracer, 42)).toBe(true);
    inner.material.seed = 7;
    inner.reset();
    expect(inner.material.seed).toBe(42);
    expect(inner.material.stratifiedTexture.generator.seed).toBe(42);
    // The sampler is dropped (the tracer makes a new, shuffled one), and a second reset in a row still works.
    expect(inner.material.stratifiedTexture.sampler).toBeNull();
    inner.reset();
    expect(inner.material.stratifiedTexture.sampler).toBeNull();
    expect(seedSampler({}, 42)).toBe(false);
    expect(seedSampler({ _pathTracer: { reset() {}, material: {} } }, 42)).toBe(false);
    // The installed tracer keeps those parts where seedSampler looks for them.
    const dir = 'node_modules/three-gpu-pathtracer/src/';
    const wrapper = file(`${dir}core/WebGLPathTracer.js`);
    const renderer = file(`${dir}core/PathTracingRenderer.js`);
    const samples = file(`${dir}uniforms/StratifiedSamplesTexture.js`);
    expect(wrapper).toContain('this._pathTracer = new PathTracingRenderer( renderer );');
    expect(renderer).toMatch(/if \( this\.stableNoise \) \{\s*this\.material\.seed = 0;\s*this\.material\.stratifiedTexture\.reset\(\);/);
    expect(samples).toContain('this.generator.seed = 0;');
    expect(samples).toContain('this.sampler !== null');
  });
});

describe('surfaces', () => {
  it('maps each theme colour to its surface (the table)', () => {
    expect(PHOTOREAL_THEME_SURFACES).toEqual({
      belt: 'rubber-belt',
      upright: 'rack-metal',
      beam: 'painted-steel',
      frame: 'painted-steel',
      shuttle: 'painted-steel',
      lift: 'painted-steel',
      station: 'painted-steel',
      operator: 'painted-steel',
      load: 'cardboard',
      floor: 'concrete',
    });
    for (const k of Object.values(PHOTOREAL_THEME_SURFACES)) expect(SURFACE_KINDS).toContain(k);
    expect(PHOTOREAL_SURFACES['rack-metal']).toMatchObject({ metalness: 0.75, roughness: 0.55 });
    expect(PHOTOREAL_SURFACES['rubber-belt']).toMatchObject({ metalness: 0, roughness: 0.9 });
    expect(PHOTOREAL_SURFACES.concrete.metalness).toBe(0);
    expect(PHOTOREAL_SURFACES.glass.transmission).toBeGreaterThan(0.9);
    for (const s of Object.values(PHOTOREAL_SURFACES)) {
      expect(s.roughness).toBeGreaterThanOrEqual(0);
      expect(s.roughness).toBeLessThanOrEqual(1);
      expect(s.metalness).toBeGreaterThanOrEqual(0);
      expect(s.metalness).toBeLessThanOrEqual(1);
    }
  });

  it('classifies by tag, name, see-through, glow, theme colour, then metalness', () => {
    const theme = { belt: 0x3a3f47, frame: 0x8a929c, upright: 0x4f6d8f, floor: 0xdfe3e8 };
    const mesh = (m: Material, name = '') => Object.assign(new Mesh(new BoxGeometry(), m), { name });
    const std = (o: ConstructorParameters<typeof MeshStandardMaterial>[0]) => new MeshStandardMaterial(o);
    expect(classifySurface(mesh(std({ color: 0x3a3f47 })), std({ color: 0x3a3f47 }), theme)).toBe('rubber-belt');
    const up = std({ color: 0x4f6d8f });
    expect(classifySurface(mesh(up), up, theme)).toBe('rack-metal');
    const frame = std({ color: 0x8a929c, metalness: 0.3 });
    expect(classifySurface(mesh(frame), frame, theme)).toBe('painted-steel');
    const rollers = std({ color: 0x8a929c, metalness: 0.6 });
    expect(classifySurface(mesh(rollers), rollers, theme)).toBe('galvanised');
    const floor = std({ color: 0x123456 });
    expect(classifySurface(mesh(floor, 'floor'), floor, theme)).toBe('concrete');
    const tagged = std({ color: 0x3a3f47 });
    tagged.userData.photoreal = 'wood';
    expect(classifySurface(mesh(tagged), tagged, theme)).toBe('wood');
    const parent = new Mesh();
    parent.userData.photoreal = 'plastic';
    const child = mesh(std({}));
    parent.add(child);
    expect(classifySurface(child, child.material as Material, theme)).toBe('plastic');
    const glass = std({ transparent: true, opacity: 0.3 });
    expect(classifySurface(mesh(glass), glass, theme)).toBe('glass');
    const lamp = std({ emissive: 0xffffff });
    expect(classifySurface(mesh(lamp), lamp, theme)).toBe('emissive');
    const box = std({ color: 0x777777 });
    expect(classifySurface(mesh(box, 'loads'), box, theme)).toBe('cardboard');
    const model = std({ color: 0x777777 });
    const loads = new Mesh();
    loads.name = 'loads';
    const part = mesh(model, 'loads:model:0');
    loads.add(part);
    expect(classifySurface(part, model, theme)).toBe('generic');
    const steel = std({ color: 0x777777, metalness: 0.8 });
    expect(classifySurface(mesh(steel), steel)).toBe('galvanised');
    expect(classifySurface(mesh(box), box)).toBe('generic');
  });

  it('turns a FlowView into rubber belts, rough metal racks, painted steel, cardboard and concrete, leaving the view alone', () => {
    const v = view();
    v.renderAt(300);
    const before = new Map<Object3D, unknown>();
    v.scene.traverse((o) => before.set(o, (o as Mesh).material));
    const tr = new TracingScene({ theme: v.theme as never });
    const stats = tr.update(v.scene);
    for (const k of ['rubber-belt', 'rack-metal', 'painted-steel', 'cardboard', 'concrete'] as const) expect(stats.kinds[k], k).toBeGreaterThan(0);
    expect(stats.instanced).toBeGreaterThan(0);
    // Every traced material is physically based; the view's are unchanged.
    tr.scene.traverse((o) => {
      const m = (o as Mesh).material;
      if ((o as Mesh).isMesh) for (const x of Array.isArray(m) ? m : [m]) expect(x).toBeInstanceOf(MeshPhysicalMaterial);
    });
    v.scene.traverse((o) => expect((o as Mesh).material).toBe(before.get(o)));
    // The belts became rubber: find a traced mesh whose source had the belt colour.
    let belts = 0;
    tr.scene.traverse((o) => {
      const m = (o as Mesh).material as MeshPhysicalMaterial;
      if ((o as Mesh).isMesh && m.userData.photorealKind === 'rubber-belt') {
        belts++;
        expect(m.roughness).toBe(PHOTOREAL_SURFACES['rubber-belt'].roughness);
        expect(m.color.getHex()).toBe(v.theme.belt);
      }
    });
    expect(belts).toBeGreaterThan(0);
    tr.dispose();
  });

  it('applies the surfaces option and keep', () => {
    const scene = new Scene();
    const m = new MeshStandardMaterial({ color: 0x4f6d8f });
    scene.add(new Mesh(new BoxGeometry(), m));
    const tr = new TracingScene({ theme: { upright: 0x4f6d8f }, surfaces: { 'rack-metal': { roughness: 0.2, keepColor: false, color: 0xff0000 } } });
    tr.update(scene);
    const traced = (tr.scene.children[0] as Mesh).material as MeshPhysicalMaterial;
    expect(traced.roughness).toBe(0.2);
    expect(traced.color.getHex()).toBe(0xff0000);
    const keep = new TracingScene({ materials: 'keep' });
    keep.update(scene);
    expect((keep.scene.children[0] as Mesh).material).toBe(m);
    const own = new TracingScene({ classify: () => 'glass' });
    own.update(scene);
    expect(((own.scene.children[0] as Mesh).material as MeshPhysicalMaterial).userData.photorealKind).toBe('glass');
    const wrong = new TracingScene({ classify: () => 'chrome' as never });
    expect(() => wrong.update(scene)).toThrow(/classify returned "chrome", which is not a surface kind/);
  });
});

describe('the traced scene', () => {
  it('bakes instanced meshes, one mesh per colour, colours multiplied as three draws them', () => {
    const scene = new Scene();
    const im = new InstancedMesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ color: 0xffffff }), 3);
    im.setMatrixAt(0, new Matrix4().makeTranslation(10, 0, 0));
    im.setMatrixAt(1, new Matrix4().makeTranslation(20, 0, 0));
    im.setMatrixAt(2, new Matrix4().makeTranslation(30, 0, 0));
    im.setColorAt(0, new Color(0xff0000));
    im.setColorAt(1, new Color(0x00ff00));
    im.setColorAt(2, new Color(0xff0000));
    im.position.set(0, 5, 0);
    scene.add(im);
    const tr = new TracingScene();
    const stats = tr.update(scene);
    expect(stats).toMatchObject({ meshes: 2, instanced: 1, instances: 3 });
    const meshes = tr.scene.children as Mesh[];
    const red = meshes.find((m) => (m.material as MeshPhysicalMaterial).color.getHex() === 0xff0000)!;
    expect(red.geometry.getAttribute('position').count).toBe(24 * 2);
    red.geometry.computeBoundingBox();
    const box = red.geometry.boundingBox!.clone().applyMatrix4(red.matrixWorld);
    expect(box.min.x).toBeCloseTo(9.5);
    expect(box.max.x).toBeCloseTo(30.5);
    expect(box.min.y).toBeCloseTo(4.5);
    // Unchanged instances are not baked again; moved ones are.
    const g = red.geometry;
    tr.update(scene);
    expect((tr.scene.children as Mesh[]).some((m) => m.geometry === g)).toBe(true);
    im.setMatrixAt(0, new Matrix4().makeTranslation(-10, 0, 0));
    im.instanceMatrix.needsUpdate = true;
    tr.update(scene);
    expect((tr.scene.children as Mesh[]).some((m) => m.geometry === g)).toBe(false);
    tr.dispose();
    expect(tr.scene.children).toHaveLength(0);
  });

  it('bakes positions and normals by each matrix', () => {
    const g = new BoxGeometry(2, 2, 2);
    const baked = bakeInstances(g, [new Matrix4().makeRotationY(Math.PI / 2), new Matrix4().makeTranslation(0, 10, 0)]);
    expect(baked.getAttribute('position').count).toBe(g.getAttribute('position').count * 2);
    expect(baked.index!.count).toBe(g.index!.count * 2);
    const n = g.getAttribute('position').count;
    // The +X face's normal turned to -Z by the rotation.
    expect(baked.getAttribute('normal').getZ(0)).toBeCloseTo(-1);
    expect(baked.getAttribute('position').getY(n)).toBeCloseTo(g.getAttribute('position').getY(0) + 10);
    expect(baked.index!.getX(g.index!.count)).toBe(g.index!.getX(0) + n);
  });

  it('poses skinned meshes (people) into plain geometry', () => {
    const geo = new BoxGeometry(1, 2, 1);
    const count = geo.getAttribute('position').count;
    geo.setAttribute('skinIndex', new Uint16BufferAttribute(new Array(count * 4).fill(0), 4));
    geo.setAttribute('skinWeight', new Float32BufferAttribute(new Array(count).fill(0).flatMap(() => [1, 0, 0, 0]), 4));
    const bone = new Bone();
    const mesh = new SkinnedMesh(geo, new MeshStandardMaterial());
    mesh.add(bone);
    mesh.bind(new Skeleton([bone]));
    bone.position.set(0, 3, 0);
    mesh.updateMatrixWorld(true);
    const posed = poseSkinned(mesh);
    expect(posed.getAttribute('position').getY(0)).toBeCloseTo(geo.getAttribute('position').getY(0) + 3);
    const scene = new Scene();
    scene.add(mesh);
    const stats = new TracingScene().update(scene);
    expect(stats.skinned).toBe(1);
  });

  it('leaves out overlays, lines, hidden objects and what include rejects', () => {
    const scene = new Scene();
    const keep = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    const marker = new Mesh(new BoxGeometry(), new MeshBasicMaterial({ depthTest: false }));
    const heat = new Mesh(new BoxGeometry(), new MeshBasicMaterial({ transparent: true }));
    heat.name = 'heat';
    const hidden = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    hidden.visible = false;
    const tagged = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    tagged.userData.photoreal = false;
    scene.add(keep, marker, heat, hidden, tagged);
    expect(new TracingScene().update(scene)).toMatchObject({ meshes: 1, skipped: 3 });
    expect(new TracingScene({ include: (o) => o === marker }).update(scene)).toMatchObject({ meshes: 1, skipped: 3 });
  });
});

describe('lighting', () => {
  const bounds = () => {
    const s = new Scene();
    s.add(new Mesh(new BoxGeometry(40, 6, 20).translate(0, 3, 0), new MeshStandardMaterial()));
    const tr = new TracingScene();
    tr.update(s);
    return tr;
  };

  const layout = (x: number, z: number, h = 6) => {
    const s = new Scene();
    s.add(new Mesh(new BoxGeometry(x, h, z).translate(0, h / 2, 0), new MeshStandardMaterial()));
    const tr = new TracingScene();
    tr.update(s);
    return tr;
  };
  const fixturesOf = (lit: { lights: Object3D[] }) => lit.lights.filter((l) => (l as RectAreaLight).isRectAreaLight) as RectAreaLight[];
  /** Irradiance on the floor at (x, z) from rectangular lights facing down, integrated over each panel. */
  const floorIrradiance = (lights: RectAreaLight[], x: number, z: number) => {
    let e = 0;
    const n = 4;
    for (const l of lights) {
      const dA = (l.width * l.height) / (n * n);
      for (let i = 0; i < n; i++)
        for (let j = 0; j < n; j++) {
          const p = new Vector3(((i + 0.5) / n - 0.5) * l.width, ((j + 0.5) / n - 0.5) * l.height, 0).applyQuaternion(l.quaternion).add(l.position);
          const d = p.clone().sub(new Vector3(x, 0, z));
          const r2 = d.lengthSq();
          const cos = d.y / Math.sqrt(r2); // the same at both ends: the panel faces straight down
          e += (l.intensity * dA * cos * cos) / r2;
        }
    }
    return e;
  };

  it('high-bay: an even grid of ceiling fixtures at 10 m over the layout and a margin, and a hall around', () => {
    const tr = layout(40, 20);
    const lit = applyLighting(tr.scene, tr.bounds, lightingSettings('t', 'high-bay'), undefined);
    const fixtures = fixturesOf(lit);
    // 40 × 20 m with an 8 m margin all round: 56 × 36 m, cells of at most 6 m: 10 × 6.
    expect(fixtures.length).toBe(10 * 6);
    for (const f of fixtures) {
      expect(f.position.y).toBe(10);
      // Facing down.
      expect(new Vector3(0, 0, -1).applyQuaternion(f.quaternion).y).toBeCloseTo(-1);
    }
    expect(tr.scene.environment).not.toBeNull();
    lit.dispose();
    expect(tr.scene.environment).toBeNull();
    expect(tr.scene.children.filter((c) => (c as RectAreaLight).isRectAreaLight)).toHaveLength(0);
  });

  it('high-bay: the count and positions follow the scene bounds, 5 to 6 m apart', () => {
    const counts: number[] = [];
    for (const [x, z] of [
      [10, 10],
      [40, 20],
      [120, 60],
    ] as const) {
      const tr = layout(x, z);
      const fixtures = fixturesOf(applyLighting(tr.scene, tr.bounds, lightingSettings('t', 'high-bay'), undefined));
      counts.push(fixtures.length);
      const xs = [...new Set(fixtures.map((f) => +f.position.x.toFixed(6)))].sort((a, b) => a - b);
      const zs = [...new Set(fixtures.map((f) => +f.position.z.toFixed(6)))].sort((a, b) => a - b);
      expect(xs.length * zs.length).toBe(fixtures.length);
      // The grid covers the layout and its margin evenly: centred, the outer rows beyond the layout's edges.
      expect(xs[0]! + xs.at(-1)!).toBeCloseTo(0);
      expect(zs[0]! + zs.at(-1)!).toBeCloseTo(0);
      expect(xs.at(-1)!).toBeGreaterThan(x / 2 - 1);
      expect(zs.at(-1)!).toBeGreaterThan(z / 2 - 1);
      for (const v of [xs, zs]) for (let i = 1; i < v.length; i++) expect(v[i]! - v[i - 1]!).toBeGreaterThanOrEqual(5), expect(v[i]! - v[i - 1]!).toBeLessThanOrEqual(6);
    }
    expect(counts[0]).toBeLessThan(counts[1]!);
    expect(counts[1]).toBeLessThan(counts[2]!);
    // Taller than 8 m: the fixtures go 2 m above the top.
    const tall = layout(20, 20, 12);
    expect(fixturesOf(applyLighting(tall.scene, tall.bounds, lightingSettings('t', 'high-bay'), undefined))[0]!.position.y).toBe(14);
    // A huge site: at most 512, each brighter to light the larger cell the same.
    const huge = layout(600, 600);
    const big = fixturesOf(applyLighting(huge.scene, huge.bounds, lightingSettings('t', 'high-bay'), undefined));
    expect(big.length).toBeLessThanOrEqual(512);
    const small = fixturesOf(applyLighting(layout(40, 20).scene, layout(40, 20).bounds, lightingSettings('t', 'high-bay'), undefined));
    expect(big[0]!.intensity).toBeGreaterThan(small[0]!.intensity * 10);
  });

  it('high-bay: lights the floor evenly at the level asked for, not one pool', () => {
    for (const [x, z] of [
      [40, 20],
      [120, 60],
    ] as const) {
      const tr = layout(x, z);
      const fixtures = fixturesOf(applyLighting(tr.scene, tr.bounds, lightingSettings('t', 'high-bay'), undefined));
      const e: number[] = [];
      for (let i = 0; i <= 8; i++) for (let j = 0; j <= 4; j++) e.push(floorIrradiance(fixtures, -x / 2 + (i * x) / 8, -z / 2 + (j * z) / 4));
      const mean = e.reduce((a, b) => a + b, 0) / e.length;
      const target = PHOTOREAL_LIGHTING['high-bay'].floorIrradiance;
      expect(mean).toBeGreaterThan(target * 0.75);
      expect(mean).toBeLessThan(target * 1.25);
      // Corners of the layout get at least 70% of the brightest spot.
      expect(Math.min(...e) / Math.max(...e)).toBeGreaterThan(0.7);
    }
  });

  it('daylight: a sun from the elevation asked for, and a sky', () => {
    const tr = bounds();
    const lit = applyLighting(tr.scene, tr.bounds, lightingSettings('t', { preset: 'daylight', sunElevation: 30, intensity: 2 }), undefined);
    const sun = lit.lights.find((l) => (l as DirectionalLight).isDirectionalLight) as DirectionalLight;
    const dir = sun.position.clone().sub(sun.target.position).normalize();
    expect(Math.asin(dir.y)).toBeCloseTo(Math.PI / 6);
    expect(sun.intensity).toBe(PHOTOREAL_LIGHTING.daylight.sun.intensity * 2);
    expect(tr.scene.background).toBe(tr.scene.environment);
  });

  it("scene: copies the scene's lights and turns a hemisphere light into the sky", () => {
    const tr = bounds();
    const src = new Scene();
    const d = new DirectionalLight(0xffffff, 2);
    d.position.set(5, 10, 0);
    src.add(d, new HemisphereLight(0x8899ff, 0x443322, 1));
    const lit = applyLighting(tr.scene, tr.bounds, lightingSettings('t', 'scene'), src);
    expect(lit.lights.filter((l) => (l as DirectionalLight).isDirectionalLight)).toHaveLength(1);
    expect(tr.scene.environment).not.toBeNull();
  });

  it('makes a sky brighter up than down', () => {
    const env = gradientEnvironment([1, 1, 1], [0.5, 0.5, 0.5], [0.1, 0.1, 0.1]);
    const data = env.image.data as Float32Array;
    const w = env.image.width;
    const h = env.image.height;
    expect(data[(h - 1) * w * 4]!).toBeGreaterThan(data[0]!);
  });
});

// Found on a real GPU (Apple M5, docs/photoreal.md "Tested on real hardware"); checked here without one.
describe('real-GPU fixes', () => {
  const pt = () => mod('three-gpu-pathtracer');
  /** A stand-in WebGLPathTracer around the real path-tracing material, its reset as 0.0.28 does it. */
  async function tracerModule() {
    const { PhysicalPathTracingMaterial } = await pt();
    class Tracer {
      samples = 0;
      target = { texture: null };
      tiles = { x: 0, y: 0, set(x: number, y: number) { Object.assign(this, { x, y }); } }; // prettier-ignore
      _pathTracer = {
        stableNoise: true,
        material: new PhysicalPathTracingMaterial(),
        reset() {
          this.material.stratifiedTexture.stableNoise = this.stableNoise;
          this.material.seed = 0;
          this.material.stratifiedTexture.reset();
        },
      };
      setScene() {}
      renderSample() {}
      reset() {}
      dispose() {}
    }
    return { WebGLPathTracer: Tracer } as never;
  }
  const settings = (o: Record<string, unknown> = {}) => stillSettings({ width: 320, height: 200, seed: 3, ...o });
  type Inner = { reset(): void; material: { seed: number; bounces: number; transmissiveBounces: number; stratifiedTexture: { init(count: number, depth: number): void; next(): void; image: { data: Float32Array } }; stratifiedOffsetTexture: { image: { data: Float32Array } } } };
  const inner = (t: unknown) => (t as { _pathTracer: Inner })._pathTracer;
  /** The stratified samples of a frame's first n samples, as the 0.0.28 tracer draws them after a reset. */
  const frameSamples = (p: Inner, n: number) => {
    p.reset();
    const out: number[][] = [];
    const st = p.material.stratifiedTexture;
    for (let i = 0; i < n; i++) {
      st.init(20, p.material.bounces + p.material.transmissiveBounces + 5);
      st.next();
      out.push([...st.image.data]);
    }
    return out;
  };

  it('two tracers made for the same still have the same blue noise (it was Math.random)', async () => {
    const m = await tracerModule();
    const random = Math.random;
    const a = createWebGLTracer(m, null, settings());
    const b = createWebGLTracer(m, null, settings());
    expect(inner(a.tracer).material.stratifiedOffsetTexture.image.data).toEqual(inner(b.tracer).material.stratifiedOffsetTexture.image.data);
    expect(Math.random).toBe(random);
    const c = createWebGLTracer(m, null, settings({ seed: 4 }));
    expect(inner(c.tracer).material.stratifiedOffsetTexture.image.data).not.toEqual(inner(a.tracer).material.stratifiedOffsetTexture.image.data);
  });

  it('every frame of a film starts its samples as the first does (later frames were a tenth darker)', async () => {
    const t = createWebGLTracer(await tracerModule(), null, settings()).tracer;
    const p = inner(t);
    const first = frameSamples(p, 64);
    const second = frameSamples(p, 64);
    expect(second).toEqual(first);
    // Shuffled strata: each 4-dimension set covers its range, not only the first twentieth of its last dimensions.
    const last = first.map((x) => x[3]!);
    expect(Math.max(...last)).toBeGreaterThan(0.5);
  });

  it('the traced copy and its lights get the same uuids every time (the tracer sorts by them)', () => {
    const v = view();
    v.renderAt(60);
    const uuids = () => {
      const tr = new TracingScene({ theme: v.theme as never });
      tr.update(v.scene);
      applyLighting(tr.scene, tr.bounds, lightingSettings('t', 'high-bay'));
      const out: string[] = [];
      tr.scene.traverse((o) => void (((o as Mesh).isMesh || (o as RectAreaLight).isLight) && out.push(o.uuid)));
      return out;
    };
    const a = uuids();
    expect(a.length).toBeGreaterThan(20);
    expect(uuids()).toEqual(a);
    expect(new Set(a).size).toBe(a.length);
  });

  it('chooses tiles from the size: at most about 2 million pixels a draw', () => {
    expect(autoTiles(960, 1123)).toBe(1);
    expect(autoTiles(1280, 1498)).toBe(1);
    expect(autoTiles(1920, 2247)).toBe(2);
    expect(autoTiles(4096, 4793)).toBe(4);
    expect(autoTiles(8192, 8192)).toBe(6);
    expect(stillSettings({}).tiles).toBe(0);
    expect(createWebGLTracer({ WebGLPathTracer: class { tiles = { set() {} }; } } as never, null, settings({ width: 1920, height: 2247 })).tiles).toBe(2);
    expect(createWebGLTracer({ WebGLPathTracer: class { tiles = { set() {} }; } } as never, null, settings({ width: 1920, height: 2247, tiles: 1 })).tiles).toBe(1);
  });

  it('names the device limit an image is over', () => {
    const gl = { MAX_TEXTURE_SIZE: 1, MAX_RENDERBUFFER_SIZE: 2, MAX_VIEWPORT_DIMS: 3, getParameter: (p: number) => [0, 16384, 8192, [16384, 16384]][p] };
    expect(deviceSizeLimit(gl as never)).toEqual({ limit: 'MAX_RENDERBUFFER_SIZE', max: 8192 });
    const e = new PhotorealSizeError(9000, 9000, 'MAX_RENDERBUFFER_SIZE', 8192);
    expect(e).toBeInstanceOf(RangeError);
    expect(e.message).toContain('MAX_RENDERBUFFER_SIZE is 8192');
  });

  it('waits for the GPU after each draw (queued work came back black)', async () => {
    let polls = 0;
    const calls: string[] = [];
    const gl = {
      SYNC_GPU_COMMANDS_COMPLETE: 1,
      TIMEOUT_EXPIRED: 2,
      CONDITION_SATISFIED: 3,
      isContextLost: () => false,
      fenceSync: () => (calls.push('fence'), {}),
      flush: () => calls.push('flush'),
      clientWaitSync: () => (++polls < 4 ? 2 : 3),
      deleteSync: () => calls.push('delete'),
    };
    const engine = Object.create(WebGL2Engine.prototype) as WebGL2Engine;
    Object.assign(engine, { inFlight: null, renderer: { getContext: () => gl }, tracer: { renderSample: () => calls.push('draw') } });
    await engine.sample();
    expect(calls).toEqual(['draw', 'fence', 'flush']);
    expect(polls).toBe(0);
    // The next draw waits for the one before: at most two in flight.
    await engine.sample();
    expect(calls).toEqual(['draw', 'fence', 'flush', 'draw', 'fence', 'flush', 'delete']);
    expect(polls).toBe(4);
  });

  it('throws PhotorealBlackFrameError instead of handing over a black image', async () => {
    fake();
    FakeEngine.blank = true;
    const err = await renderPhotoreal(view(), { t: 60, samples: 2, width: 64 }).catch((e) => e);
    expect(err).toBeInstanceOf(PhotorealBlackFrameError);
    expect(err).toMatchObject({ frame: 0, width: 64, samples: 2 });
    // Nothing to light the scene: black is the right answer.
    const dark = simpleSource();
    await expect(renderPhotoreal(dark, { samples: 1, lighting: 'scene' })).resolves.toMatchObject({ samples: 1 });
    FakeEngine.blank = false;
    await expect(renderPhotoreal(view(), { t: 60, samples: 1, width: 64 })).resolves.toMatchObject({ samples: 1 });
  });

  it('a scene with lights that give no light renders black without an error; a lit one that comes back black throws', async () => {
    fake();
    FakeEngine.blank = true;
    // high-bay and daylight with the fixtures or sun and the hall or sky at 0.
    for (const preset of ['high-bay', 'daylight'] as const)
      await expect(renderPhotoreal(view(), { t: 60, samples: 1, width: 64, lighting: { preset, intensity: 0, environment: 0 } })).resolves.toMatchObject({ samples: 1 });
    // 'scene' with the view's lamps switched off (intensity 0), and with black lamps.
    const v = view();
    const lamps: (Object3D & { intensity: number; color: Color })[] = [];
    v.scene.traverse((o) => void ((o as { isLight?: boolean }).isLight && lamps.push(o as never)));
    expect(lamps.length).toBeGreaterThan(0);
    for (const l of lamps) l.intensity = 0;
    await expect(renderPhotoreal(v, { t: 60, samples: 1, width: 64, lighting: 'scene' })).resolves.toMatchObject({ samples: 1 });
    // Black lamps (a hemisphere light's ground colour too).
    for (const l of lamps) (l.intensity = 1), l.color.setRGB(0, 0, 0), (l as { groundColor?: Color }).groundColor?.setRGB(0, 0, 0);
    await expect(renderPhotoreal(v, { t: 60, samples: 1, width: 64, lighting: 'scene' })).resolves.toMatchObject({ samples: 1 });
    // The lamps on: black is dropped work.
    for (const l of lamps) l.color.setRGB(1, 1, 1);
    await expect(renderPhotoreal(v, { t: 60, samples: 1, width: 64, lighting: 'scene' })).rejects.toBeInstanceOf(PhotorealBlackFrameError);
    // Only the hall lit (fixtures at 0) still counts as light.
    await expect(renderPhotoreal(view(), { t: 60, samples: 1, width: 64, lighting: { preset: 'high-bay', intensity: 0 } })).rejects.toBeInstanceOf(PhotorealBlackFrameError);
  });

  it('WebGPU: names the limit an image is over (texture side, or the pixel buffer in bytes)', () => {
    const limits = { maxTextureDimension2D: 8192, maxBufferSize: 268435456, maxStorageBufferBindingSize: 134217728 };
    expect(webgpuSizeLimit(limits, 4096, 4787)).toBeNull();
    expect(webgpuSizeLimit(limits, 9000, 100)).toEqual({ limit: 'maxTextureDimension2D', max: 8192 });
    expect(webgpuSizeLimit(limits, 8192, 8192)).toEqual({ limit: 'maxStorageBufferBindingSize', max: 134217728, pixels: 33554430 });
    expect(webgpuSizeLimit({ ...limits, maxStorageBufferBindingSize: 2 ** 32 }, 8192, 8192)).toEqual({ limit: 'maxBufferSize', max: 268435456, pixels: 67108862 });
    const e = new PhotorealSizeError(8192, 8192, 'maxBufferSize', 268435456, 67108862);
    expect(e.message).toContain('maxBufferSize is 268435456 bytes');
    expect(e.pixels).toBe(67108862);
  });

  it('WebGPU: a validation or out-of-memory error while sampling becomes a PhotorealGpuError', async () => {
    const scopes: string[] = [];
    let error: { message: string } | null = { message: 'Buffer size (268435464) exceeds the max buffer size limit' };
    const device = { limits: {}, pushErrorScope: (f: string) => scopes.push(f), popErrorScope: async () => (scopes.pop() === 'validation' ? error : null) };
    const engine = Object.create(WebGPUEngine.prototype) as WebGPUEngine;
    let drawn = 0;
    Object.assign(engine, { device, tracer: { renderSample: () => drawn++ } });
    const err = await engine.sample().catch((e) => e);
    expect(err).toBeInstanceOf(PhotorealGpuError);
    expect(err.message).toContain('exceeds the max buffer size');
    expect(drawn).toBe(1);
    expect(scopes).toEqual([]);
    error = null;
    await expect(engine.sample()).resolves.toBeUndefined();
  });

  it("each film frame builds the tracer's geometry and BVH afresh, as a still does (a refit differed)", async () => {
    const { PathTracingSceneGenerator } = await pt();
    const scene = new Scene();
    const box = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
    scene.add(box, new Mesh(new BoxGeometry(2, 1, 1).translate(3, 0, 0), new MeshStandardMaterial()));
    const gen = new PathTracingSceneGenerator();
    gen.setObjects(scene);
    const first = gen.generate().bvh;
    box.position.x = 0.001;
    box.updateMatrixWorld();
    expect(gen.generate().bvh).toBe(first); // only moved: the tracer refits its BVH
    box.position.x = 0.002;
    box.updateMatrixWorld();
    expect(forgetMergedGeometry({ _generator: gen })).toBe(true);
    expect(gen.generate().bvh).not.toBe(first); // built afresh
    expect(forgetMergedGeometry({})).toBe(false);
  });

  it('a traced mesh gets the same uuid whenever it is copied, so a later film frame orders meshes as a still does', () => {
    const scene = new Scene();
    const a = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
    const b = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
    scene.add(a, b);
    a.visible = false;
    const film = new TracingScene();
    film.update(scene); // frame 0: a hidden
    a.visible = true;
    film.update(scene); // a later frame: a shows up
    const still = new TracingScene();
    still.update(scene);
    // Each source mesh's copy has the same uuid in both, so the tracer's order (by uuid) is the same.
    const ids = (t: TracingScene) => [a, b].map((m) => t.scene.children.find((o) => (o as Mesh).geometry === m.geometry)!.uuid);
    expect(ids(film)).toEqual(ids(still));
  });

  it("WebGPU: create asks for the adapter's buffers, refuses an image past the device limits, and shows the image from the first sample", async () => {
    const limits = { maxTextureDimension2D: 8192, maxBufferSize: 2 ** 32 - 4, maxStorageBufferBindingSize: 2 ** 32 - 4 };
    const made: { options: Record<string, unknown>; disposed: boolean }[] = [];
    class Renderer {
      backend: { device: { limits: typeof limits }; isWebGPUBackend: true };
      disposed = false;
      constructor(readonly options: Record<string, unknown>) {
        made.push(this);
        const asked = options.requiredLimits as Partial<typeof limits> | undefined;
        this.backend = { device: { limits: { ...limits, maxBufferSize: asked?.maxBufferSize ?? 268435456, maxStorageBufferBindingSize: asked?.maxStorageBufferBindingSize ?? 134217728 } }, isWebGPUBackend: true };
      }
      async init() {}
      setPixelRatio() {}
      setSize() {}
      dispose() {
        this.disposed = true;
      }
    }
    class Tracer {
      constructor(readonly renderer: unknown) {}
    }
    const nav = globalThis.navigator as Navigator & { gpu?: unknown };
    Object.defineProperty(nav, 'gpu', { configurable: true, value: { requestAdapter: async () => ({ limits }) } });
    try {
      const ctx = (width: number, height: number): EngineContext => ({ settings: stillSettings({ width, height, samples: 1 }), webgpu: { pathTracer: { WebGPUPathTracer: Tracer }, three: { WebGPURenderer: Renderer } } });
      const ok = await WebGPUEngine.create(ctx(8192, 8192));
      expect(made[0]!.options.requiredLimits).toEqual({ maxBufferSize: limits.maxBufferSize, maxStorageBufferBindingSize: limits.maxStorageBufferBindingSize });
      // minSamples 0: the tracer otherwise draws nothing (opacity 0) until the average pixel has a sample, which a 1-sample render may never see.
      expect((ok as unknown as { tracer: Record<string, unknown> }).tracer).toMatchObject({ minSamples: 0, maxSamples: 1, fadeDuration: 0, renderToCanvas: true });
      limits.maxTextureDimension2D = 4096;
      const err = await WebGPUEngine.create(ctx(5000, 100)).catch((e) => e);
      expect(err).toBeInstanceOf(PhotorealSizeError);
      expect(err).toMatchObject({ limit: 'maxTextureDimension2D', max: 4096 });
      expect(made.at(-1)!.disposed).toBe(true);
    } finally {
      delete (nav as { gpu?: unknown }).gpu;
    }
  });

  // A stand-in for three.js's WebGPURenderer (0.188): init asks the adapter for a device and, when that
  // fails, quietly swaps in its WebGL 2 backend (through _getFallback) rather than rejecting.
  function fallingBackRenderer(made: { options: Record<string, unknown>; disposed: boolean; backend: Record<string, unknown> }[]) {
    return class Renderer {
      backend: Record<string, unknown> = { isWebGPUBackend: true };
      disposed = false;
      _getFallback: ((e: unknown) => unknown) | null = () => ({ isWebGLBackend: true });
      constructor(readonly options: Record<string, unknown>) {
        made.push(this);
      }
      async init() {
        const gpu = (navigator as unknown as { gpu: { requestAdapter(): Promise<{ requestDevice(d: unknown): Promise<unknown> }> } }).gpu;
        const adapter = await gpu.requestAdapter();
        try {
          const device = await adapter.requestDevice({ requiredLimits: this.options.requiredLimits ?? {} });
          this.backend = { isWebGPUBackend: true, device };
        } catch (e) {
          this.backend = this._getFallback!(e) as Record<string, unknown>;
        }
      }
      setPixelRatio() {}
      setSize() {}
      dispose() {
        this.disposed = true;
      }
    };
  }

  it('WebGPU: a device refused with the larger limits is asked for again without them (three.js would fall back to WebGL 2)', async () => {
    const limits = { maxTextureDimension2D: 8192, maxBufferSize: 2 ** 32 - 4, maxStorageBufferBindingSize: 2 ** 32 - 4 };
    const asked: unknown[] = [];
    const adapter = {
      limits,
      requestDevice: async (d: { requiredLimits: Record<string, number> }) => {
        asked.push(d.requiredLimits);
        if (Object.keys(d.requiredLimits).length) throw new Error('Required limit (4294967292) is greater than the supported limit');
        return { limits: { ...limits, maxBufferSize: 268435456, maxStorageBufferBindingSize: 134217728 } };
      },
    };
    const made: { options: Record<string, unknown>; disposed: boolean; backend: Record<string, unknown> }[] = [];
    const nav = globalThis.navigator as Navigator & { gpu?: unknown };
    Object.defineProperty(nav, 'gpu', { configurable: true, value: { requestAdapter: async () => adapter } });
    try {
      const ctx: EngineContext = { settings: stillSettings({ width: 640, height: 480, samples: 1 }), webgpu: { pathTracer: { WebGPUPathTracer: class {} }, three: { WebGPURenderer: fallingBackRenderer(made) } } };
      const engine = await WebGPUEngine.create(ctx);
      expect(engine.backend).toBe('webgpu');
      expect(asked).toEqual([{ maxBufferSize: limits.maxBufferSize, maxStorageBufferBindingSize: limits.maxStorageBufferBindingSize }, {}]);
      expect(made).toHaveLength(2);
      expect(made[0]!.disposed).toBe(true);
      expect(made[0]!.backend.isWebGLBackend).toBeUndefined(); // three.js's WebGL 2 fallback was not used
      expect(made[1]!.options.requiredLimits).toBeUndefined();
      expect(made[1]!.backend.isWebGPUBackend).toBe(true);
      // The smaller device's limits now bound the image.
      const err = await WebGPUEngine.create({ ...ctx, settings: stillSettings({ width: 8192, height: 8192, samples: 1 }) }).catch((e) => e);
      expect(err).toBeInstanceOf(PhotorealSizeError);
      expect(err).toMatchObject({ limit: 'maxStorageBufferBindingSize', max: 134217728 });
    } finally {
      delete (nav as { gpu?: unknown }).gpu;
    }
  });

  it('WebGPU: no device at all is a clear PhotorealUnsupportedError naming the cause, not a render on the WebGL 2 fallback', async () => {
    const limits = { maxTextureDimension2D: 8192, maxBufferSize: 268435456, maxStorageBufferBindingSize: 134217728 };
    const adapter = {
      limits,
      requestDevice: async () => {
        throw new Error('The adapter could not create a device');
      },
    };
    const made: { options: Record<string, unknown>; disposed: boolean; backend: Record<string, unknown> }[] = [];
    const nav = globalThis.navigator as Navigator & { gpu?: unknown };
    Object.defineProperty(nav, 'gpu', { configurable: true, value: { requestAdapter: async () => adapter } });
    try {
      const ctx: EngineContext = { settings: stillSettings({ width: 640, height: 480, samples: 1 }), webgpu: { pathTracer: { WebGPUPathTracer: class {} }, three: { WebGPURenderer: fallingBackRenderer(made) } } };
      const err = await WebGPUEngine.create(ctx).catch((e) => e);
      expect(err).toBeInstanceOf(PhotorealUnsupportedError);
      expect(err.message).toBe("openflow3d/photoreal: WebGPU could not start: The adapter could not create a device; use backend 'webgl2'");
      expect(err.cause).toBeInstanceOf(Error);
      expect(made).toHaveLength(2); // with the larger limits, then without
      expect(made.every((m) => m.disposed)).toBe(true);
      // Neither fell back to WebGL 2, which would take the canvas for WebGL.
      expect(made.map((m) => m.backend.isWebGLBackend)).toEqual([undefined, undefined]);
      // A three.js whose fallback openflow3d can't turn off: the WebGL 2 backend is still caught.
      made.length = 0;
      const Base = fallingBackRenderer(made);
      class Hidden extends Base {
        constructor(options: Record<string, unknown>) {
          super(options);
          const fallback = this._getFallback!;
          this._getFallback = null;
          this.init = async () => {
            this.backend = fallback(new Error('no device')) as Record<string, unknown>;
          };
        }
      }
      const err2 = await WebGPUEngine.create({ ...ctx, webgpu: { pathTracer: { WebGPUPathTracer: class {} }, three: { WebGPURenderer: Hidden } } }).catch((e) => e);
      expect(err2).toBeInstanceOf(PhotorealUnsupportedError);
      expect(err2.message).toBe("openflow3d/photoreal: WebGPU could not start: three.js fell back to its WebGL 2 backend, which the WebGPU path tracer cannot use; use backend 'webgl2'");
      expect(made).toHaveLength(2);
      expect(made.every((m) => m.disposed)).toBe(true);
    } finally {
      delete (nav as { gpu?: unknown }).gpu;
    }
  });
});
