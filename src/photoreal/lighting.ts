// Light for a photoreal render: a hall's high-bay fixtures, daylight (sun and
// sky), or the scene's own lights. Sky and ambient light are an
// equirectangular environment the path tracer samples; it is made here, with
// no file to load. All figures are assumptions chosen to look plausible.
import {
  type Box3,
  Color,
  DataTexture,
  DirectionalLight,
  EquirectangularReflectionMapping,
  FloatType,
  LinearFilter,
  LinearSRGBColorSpace,
  type Object3D,
  PointLight,
  RGBAFormat,
  RectAreaLight,
  type Scene,
  SpotLight,
  Vector3,
} from 'three';
import type { PhotorealLightingOptions } from './options.js';

/**
 * The numbers behind the lighting presets (assumptions, not measurements).
 * `high-bay`: an even grid of rectangular ceiling fixtures (2 × 0.6 m,
 * neutral white) over the layout and a margin round it, `spacing` apart (6 m)
 * at 10 m (or 2 m above the tallest thing), at most `maxFixtures`, all as
 * bright as they must be for the floor under the layout to get
 * `floorIrradiance` on average, whatever the spacing and size; and a soft warm-grey hall all round (the fill). With
 * ACES tone mapping at exposure 1 the light grey floor then reads as light
 * grey concrete. `daylight`: a sun and a clear sky over sunlit ground.
 */
export const PHOTOREAL_LIGHTING = {
  'high-bay': {
    fixture: { width: 2, depth: 0.6, color: 0xfff1e0 },
    /** Mean irradiance the fixtures give the floor (three.js units: a white floor's radiance is this / π). */
    floorIrradiance: 1.3,
    /** Mounting height (m), and the least clearance above the tallest traced object. */
    height: 10,
    above: 2,
    /** The grid covers the layout and this much round it: a fraction of its size, at least `minMargin` m. */
    margin: 0.2,
    minMargin: 8,
    maxFixtures: 512,
    hall: { zenith: [0.42, 0.41, 0.39], horizon: [0.34, 0.33, 0.31], ground: [0.14, 0.14, 0.13] },
  },
  daylight: {
    sun: { color: 0xfff4e6, intensity: 2.6 },
    sky: { zenith: [0.3, 0.46, 0.85], horizon: [0.72, 0.78, 0.88], ground: [0.3, 0.28, 0.25] },
  },
} as const;

type Rgb = readonly [number, number, number];

/** A small equirectangular sky: zenith to horizon to ground, linear colour. */
export function gradientEnvironment(zenith: Rgb, horizon: Rgb, ground: Rgb, scale = 1, size: [number, number] = [64, 32]): DataTexture {
  const [w, h] = size;
  const data = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    // Row 0 is the bottom (straight down), row h-1 the top.
    const el = ((y + 0.5) / h - 0.5) * Math.PI;
    const up = Math.sin(el);
    const [a, b, f] = up >= 0 ? [horizon, zenith, Math.pow(up, 0.6)] : [horizon, ground, Math.pow(-up, 0.35)];
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) data[o + c] = (a[c]! + (b[c]! - a[c]!) * f) * scale;
      data[o + 3] = 1;
    }
  }
  const tex = new DataTexture(data, w, h, RGBAFormat, FloatType);
  tex.mapping = EquirectangularReflectionMapping;
  tex.colorSpace = LinearSRGBColorSpace;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/** The lights and environment added to a traced scene; `dispose` takes them away. */
export interface AppliedLighting {
  lights: Object3D[];
  dispose(): void;
}

/** The floor area the high-bay grid covers: the bounds' plan with the margin round it. */
export function litArea(bounds: Box3): { x0: number; x1: number; z0: number; z1: number } {
  const p = PHOTOREAL_LIGHTING['high-bay'];
  if (bounds.isEmpty()) return { x0: -p.minMargin, x1: p.minMargin, z0: -p.minMargin, z1: p.minMargin };
  const mx = Math.max(p.minMargin, (bounds.max.x - bounds.min.x) * p.margin);
  const mz = Math.max(p.minMargin, (bounds.max.z - bounds.min.z) * p.margin);
  return { x0: bounds.min.x - mx, x1: bounds.max.x + mx, z0: bounds.min.z - mz, z1: bounds.max.z + mz };
}

/**
 * Fixture positions for the high-bay preset: an even grid over the lit area
 * (the bounds and a margin), about `spacing` apart (never more than
 * `spacing`, so a small layout still gets fixtures at its edges), at most
 * `max` (the spacing grows past that). Returns the positions and the area
 * each fixture serves (m²).
 */
export function fixtureGrid(bounds: Box3, spacing: number, max: number): { at: { x: number; z: number }[]; cell: number } {
  const a = litArea(bounds);
  const sx = a.x1 - a.x0;
  const sz = a.z1 - a.z0;
  let s = spacing;
  let nx = 1;
  let nz = 1;
  for (;;) {
    nx = Math.max(1, Math.ceil(sx / s));
    nz = Math.max(1, Math.ceil(sz / s));
    if (nx * nz <= max) break;
    s *= 1.1;
  }
  const at: { x: number; z: number }[] = [];
  for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) at.push({ x: a.x0 + ((i + 0.5) * sx) / nx, z: a.z0 + ((j + 0.5) * sz) / nz });
  return { at, cell: (sx / nx) * (sz / nz) };
}

/**
 * Irradiance on the floor (y = 0) at (x, z) from rectangular fixtures facing
 * straight down, each of luminance 1, at `at` (y = `height`), integrated over
 * each panel in 3 × 3 pieces.
 */
export function gridIrradiance(at: readonly { x: number; z: number }[], height: number, width: number, depth: number, x: number, z: number): number {
  const n = 3;
  const dA = (width * depth) / (n * n);
  let e = 0;
  for (const f of at)
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) {
        const dx = f.x + ((i + 0.5) / n - 0.5) * width - x;
        const dz = f.z + ((j + 0.5) / n - 0.5) * depth - z;
        const r2 = dx * dx + dz * dz + height * height;
        // cos at the panel and at the floor are both height / r.
        e += (dA * height * height) / (r2 * r2);
      }
  return e;
}

/**
 * The fixtures' luminance for the floor under the layout to get irradiance
 * `e` on average: the grid's irradiance at luminance 1, measured on a 9 × 5
 * grid of points over the layout's plan, scaled to `e`.
 */
export function fixtureLuminance(e: number, at: readonly { x: number; z: number }[], height: number, width: number, depth: number, bounds: Box3): number {
  const x0 = bounds.isEmpty() ? 0 : bounds.min.x;
  const x1 = bounds.isEmpty() ? 0 : bounds.max.x;
  const z0 = bounds.isEmpty() ? 0 : bounds.min.z;
  const z1 = bounds.isEmpty() ? 0 : bounds.max.z;
  let sum = 0;
  let count = 0;
  for (let i = 0; i < 9; i++)
    for (let j = 0; j < 5; j++) {
      sum += gridIrradiance(at, height, width, depth, x0 + ((x1 - x0) * i) / 8, z0 + ((z1 - z0) * j) / 4);
      count++;
    }
  return e / Math.max(sum / count, 1e-9);
}

/**
 * Light a traced scene. `source` is the scene the copy came from (the `scene`
 * preset copies its lights: directional, point, spot and rectangular; a
 * hemisphere or ambient light becomes the environment, since the path tracer
 * has neither).
 */
export function applyLighting(scene: Scene, bounds: Box3, opts: Required<PhotorealLightingOptions>, source?: Object3D): AppliedLighting {
  const lights: Object3D[] = [];
  let env: DataTexture | null = null;
  // The path tracer orders lights by uuid, and picks one to sample by its place in that order:
  // a uuid from the order added, not a random one, keeps the noise the same on every render.
  const add = (o: Object3D) => (((o as { uuid: string }).uuid = `photoreal-light-${String(lights.length).padStart(4, '0')}`), scene.add(o), lights.push(o));
  if (opts.preset === 'high-bay') {
    const p = PHOTOREAL_LIGHTING['high-bay'];
    const y = Math.max(p.height, (bounds.isEmpty() ? 0 : bounds.max.y) + p.above);
    const grid = fixtureGrid(bounds, opts.spacing, p.maxFixtures);
    const luminance = fixtureLuminance(p.floorIrradiance, grid.at, y, p.fixture.width, p.fixture.depth, bounds) * opts.intensity;
    for (const at of grid.at) {
      const l = new RectAreaLight(p.fixture.color, luminance, p.fixture.width, p.fixture.depth);
      l.position.set(at.x, y, at.z);
      l.lookAt(at.x, 0, at.z);
      add(l);
    }
    env = gradientEnvironment(p.hall.zenith, p.hall.horizon, p.hall.ground, opts.environment);
  } else if (opts.preset === 'daylight') {
    const p = PHOTOREAL_LIGHTING.daylight;
    const sun = new DirectionalLight(p.sun.color, p.sun.intensity * opts.intensity);
    const el = (opts.sunElevation * Math.PI) / 180;
    const az = (opts.sunAzimuth * Math.PI) / 180;
    const c = bounds.isEmpty() ? new Vector3() : bounds.getCenter(new Vector3());
    sun.position.set(c.x + Math.cos(az) * Math.cos(el) * 100, c.y + Math.sin(el) * 100, c.z + Math.sin(az) * Math.cos(el) * 100);
    sun.target.position.copy(c);
    add(sun);
    add(sun.target);
    env = gradientEnvironment(p.sky.zenith, p.sky.horizon, p.sky.ground, opts.environment);
  } else {
    let sky: Rgb = [0, 0, 0];
    let ground: Rgb = [0, 0, 0];
    source?.updateMatrixWorld(true);
    source?.traverseVisible((o) => {
      const l = o as Object3D & Record<string, unknown>;
      const world = new Vector3().setFromMatrixPosition(o.matrixWorld);
      if (l.isDirectionalLight) {
        const d = o as DirectionalLight;
        const copy = new DirectionalLight(d.color, d.intensity * opts.intensity);
        copy.position.copy(world);
        copy.target.position.setFromMatrixPosition(d.target.matrixWorld);
        add(copy);
        add(copy.target);
      } else if (l.isSpotLight) {
        const s = o as SpotLight;
        const copy = new SpotLight(s.color, s.intensity * opts.intensity, s.distance, s.angle, s.penumbra, s.decay);
        copy.position.copy(world);
        copy.target.position.setFromMatrixPosition(s.target.matrixWorld);
        add(copy);
        add(copy.target);
      } else if (l.isPointLight) {
        const pt = o as PointLight;
        const copy = new PointLight(pt.color, pt.intensity * opts.intensity, pt.distance, pt.decay);
        copy.position.copy(world);
        add(copy);
      } else if (l.isRectAreaLight) {
        const r = o as RectAreaLight;
        const copy = new RectAreaLight(r.color, r.intensity * opts.intensity, r.width, r.height);
        o.matrixWorld.decompose(copy.position, copy.quaternion, copy.scale);
        add(copy);
      } else if (l.isHemisphereLight) {
        const h = o as unknown as { color: Color; groundColor: Color; intensity: number };
        sky = [sky[0] + h.color.r * h.intensity, sky[1] + h.color.g * h.intensity, sky[2] + h.color.b * h.intensity];
        ground = [ground[0] + h.groundColor.r * h.intensity, ground[1] + h.groundColor.g * h.intensity, ground[2] + h.groundColor.b * h.intensity];
      } else if (l.isAmbientLight) {
        const a = o as unknown as { color: Color; intensity: number };
        const add3 = (v: Rgb): Rgb => [v[0] + a.color.r * a.intensity, v[1] + a.color.g * a.intensity, v[2] + a.color.b * a.intensity];
        sky = add3(sky);
        ground = add3(ground);
      }
    });
    if (sky.some((v) => v > 0) || ground.some((v) => v > 0)) {
      const mid: Rgb = [(sky[0] + ground[0]) / 2, (sky[1] + ground[1]) / 2, (sky[2] + ground[2]) / 2];
      env = gradientEnvironment(sky, mid, ground, opts.environment);
    }
  }
  const prevEnv = scene.environment;
  const prevBg = scene.background;
  if (env) {
    scene.environment = env;
    scene.background = env;
  }
  return {
    lights,
    dispose() {
      for (const l of lights) l.removeFromParent();
      if (env) {
        scene.environment = prevEnv;
        scene.background = prevBg;
        env.dispose();
      }
    },
  };
}
