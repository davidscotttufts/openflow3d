// Loading the path tracer (the optional `three-gpu-pathtracer` package) on
// demand, and the small part of its API this entry point uses. It is never
// imported statically: openflow3d works without it, and only
// `openflow3d/photoreal` asks for it, with import() when a render starts.

/** The version of three-gpu-pathtracer openflow3d is tested with (an optional peer dependency). */
export const PATH_TRACER_VERSION = '0.0.28';

/**
 * The three-gpu-pathtracer versions openflow3d accepts (its peer range).
 * 0.0.29 and later dropped the WebGL 2 path tracer (they are WebGPU only), so
 * they are outside it.
 */
export const PATH_TRACER_RANGE = '>=0.0.26 <0.0.29';

/** The members of three-gpu-pathtracer's `WebGLPathTracer` that openflow3d uses. */
export interface WebGLPathTracerLike {
  readonly samples: number;
  readonly target: { texture: unknown };
  readonly tiles: { set(x: number, y: number): unknown };
  bounces: number;
  multipleImportanceSampling: boolean;
  filterGlossyFactor: number;
  stableNoise: boolean;
  renderDelay: number;
  minSamples: number;
  fadeDuration: number;
  dynamicLowRes: boolean;
  rasterizeScene: boolean;
  renderToCanvas: boolean;
  renderScale: number;
  setScene(scene: unknown, camera: unknown): unknown;
  renderSample(): void;
  reset(): void;
  dispose(): void;
}

/** The parts of the three-gpu-pathtracer module openflow3d uses. */
export interface PathTracerModule {
  WebGLPathTracer: new (renderer: unknown) => WebGLPathTracerLike;
  /** The edge-preserving denoise pass; needed only when `denoise` is on. */
  DenoiseMaterial?: new (params?: Record<string, unknown>) => unknown;
}

const INSTALL = `npm install three-gpu-pathtracer@${PATH_TRACER_VERSION} three-mesh-bvh@0.9.18`;

const MISSING =
  `openflow3d/photoreal needs the optional package three-gpu-pathtracer (and its peer three-mesh-bvh) to path trace. ` +
  `Install them next to openflow3d (${PATH_TRACER_VERSION} is the tested version; any version ${PATH_TRACER_RANGE} is accepted):\n` +
  `  ${INSTALL}\n` +
  `(or pass the loaded module as the pathTracer option)`;

/** The error thrown when three-gpu-pathtracer cannot be loaded; `cause` holds the loader's own error. */
export class PathTracerMissingError extends Error {
  constructor(cause?: unknown) {
    super(MISSING);
    this.name = 'PathTracerMissingError';
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

/**
 * The error thrown when the three-gpu-pathtracer that was loaded is outside
 * the accepted range (`PATH_TRACER_RANGE`) or lacks a class or function
 * openflow3d calls. `found` is its version (undefined when it cannot be read,
 * as in a page), `tested` the tested version and `missing` what is missing.
 */
export class PathTracerVersionError extends Error {
  readonly found: string | undefined;
  readonly tested = PATH_TRACER_VERSION;
  readonly range = PATH_TRACER_RANGE;
  readonly missing: string[];
  constructor(found: string | undefined, missing: string[]) {
    const v = found === undefined ? 'this three-gpu-pathtracer' : `three-gpu-pathtracer ${found}`;
    const why: string[] = [];
    if (found !== undefined && !pathTracerVersionOk(found)) why.push(`its version is outside ${PATH_TRACER_RANGE}`);
    if (missing.length) why.push(`it lacks ${missing.join(', ')}`);
    const note = missing.includes('WebGLPathTracer') ? ' (versions from 0.0.29 on have no WebGL 2 path tracer)' : '';
    super(
      `openflow3d/photoreal cannot use ${v}: ${why.join(' and ')}${note}. openflow3d is tested with ${PATH_TRACER_VERSION}; ` +
        `install that one (${INSTALL}) or another version ${PATH_TRACER_RANGE}.`,
    );
    this.name = 'PathTracerVersionError';
    this.found = found;
    this.missing = missing;
  }
}

function parseVersion(v: string): [number, number, number] | undefined {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

function compare(a: [number, number, number], b: [number, number, number]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** True when `v` is a version in `PATH_TRACER_RANGE`. */
export function pathTracerVersionOk(v: string): boolean {
  const p = parseVersion(v);
  return !!p && compare(p, [0, 0, 26]) >= 0 && compare(p, [0, 0, 29]) < 0;
}

// The WebGLPathTracer methods openflow3d calls.
const METHODS = ['setScene', 'renderSample', 'reset', 'dispose'];

/** What the module lacks that openflow3d needs ("WebGLPathTracer", "WebGLPathTracer.renderSample", "DenoiseMaterial"). */
export function missingFromPathTracer(mod: unknown, denoise: boolean): string[] {
  const m = mod as Partial<Record<string, unknown>> | null | undefined;
  const out: string[] = [];
  const cls = m?.WebGLPathTracer;
  if (typeof cls !== 'function') out.push('WebGLPathTracer');
  else {
    const proto = (cls as { prototype?: Record<string, unknown> }).prototype;
    for (const name of METHODS) if (typeof proto?.[name] !== 'function') out.push(`WebGLPathTracer.${name}`);
  }
  if (denoise && typeof m?.DenoiseMaterial !== 'function') out.push('DenoiseMaterial');
  return out;
}

const warned = new Set<string>();

function checkModule(mod: unknown, version: string | undefined, denoise: boolean): PathTracerModule {
  const missing = missingFromPathTracer(mod, denoise);
  if (missing.length || (version !== undefined && !pathTracerVersionOk(version))) throw new PathTracerVersionError(version, missing);
  if (version !== undefined && version.trim().replace(/^v/, '') !== PATH_TRACER_VERSION && !warned.has(version)) {
    warned.add(version);
    console.warn(`openflow3d/photoreal: using three-gpu-pathtracer ${version}; openflow3d is tested with ${PATH_TRACER_VERSION}.`);
  }
  return mod as PathTracerModule;
}

const PACKAGE = 'three-gpu-pathtracer';
// A plain specifier, so a bundler building a page that imports
// openflow3d/photoreal puts the path tracer in that page (or a lazy chunk).
const realImport = () => import('three-gpu-pathtracer') as Promise<unknown>;

// In Node, the version in the package.json of the three-gpu-pathtracer that
// import() finds. Undefined in a page, where only the classes are checked.
async function realVersion(): Promise<string | undefined> {
  try {
    const resolve = (import.meta as { resolve?: (s: string) => string }).resolve;
    const proc = (globalThis as { process?: { versions?: { node?: string } } }).process;
    if (typeof resolve !== 'function' || !proc?.versions?.node) return undefined;
    const fsName = 'node:fs/promises';
    const urlName = 'node:url';
    const fs = (await import(/* @vite-ignore */ /* webpackIgnore: true */ fsName)) as { readFile(path: string, enc: 'utf8'): Promise<string> };
    const { fileURLToPath } = (await import(/* @vite-ignore */ /* webpackIgnore: true */ urlName)) as { fileURLToPath(url: string): string };
    let dir = fileURLToPath(resolve(PACKAGE));
    for (let i = 0; i < 6; i++) {
      dir = dir.replace(/[\\/][^\\/]*$/, '');
      if (!dir) break;
      try {
        const pkg = JSON.parse(await fs.readFile(`${dir}/package.json`, 'utf8')) as { name?: unknown; version?: unknown };
        if (pkg.name === PACKAGE) return typeof pkg.version === 'string' ? pkg.version : undefined;
      } catch {
        // no package.json at this level; go up
      }
    }
  } catch {
    // not resolvable here (a bundler, a page)
  }
  return undefined;
}

// Swapped out by tests to stand for an install without the package, or another version.
let importer: () => Promise<unknown> = realImport;
let versionReader: () => Promise<string | undefined> = realVersion;

/** @internal For tests: replace how the path tracer is imported (undefined restores the real import), and how its version is read. */
export function setPathTracerImporter(fn: (() => Promise<unknown>) | undefined, version?: () => Promise<string | undefined>): void {
  importer = fn ?? realImport;
  versionReader = fn ? (version ?? (async () => undefined)) : realVersion;
}

/** @internal For tests: forget which versions were already warned about. */
export function resetPathTracerWarnings(): void {
  warned.clear();
}

/**
 * The three-gpu-pathtracer module, checked: `mod` is one the caller loaded
 * (the `pathTracer` option); without it the package is imported, with a
 * `PathTracerMissingError` when it is not installed and a
 * `PathTracerVersionError` when it is the wrong version or lacks a class.
 */
export async function loadPathTracer(mod?: unknown, opts: { denoise?: boolean } = {}): Promise<PathTracerModule> {
  const denoise = opts.denoise ?? false;
  if (mod !== undefined) {
    if (!mod || (typeof mod !== 'object' && typeof mod !== 'function')) throw new TypeError('photoreal: pathTracer must be the three-gpu-pathtracer module (import * as PT from "three-gpu-pathtracer")');
    const v = (mod as { version?: unknown }).version;
    return checkModule(mod, typeof v === 'string' ? v : undefined, denoise);
  }
  let loaded: unknown;
  try {
    loaded = await importer();
  } catch (e) {
    throw new PathTracerMissingError(e);
  }
  const ns = loaded as Record<string, unknown> & { default?: Record<string, unknown> };
  const found = typeof ns?.WebGLPathTracer === 'function' ? ns : typeof ns?.default?.WebGLPathTracer === 'function' ? ns.default : ns;
  return checkModule(found, await versionReader(), denoise);
}

/** The modules the WebGPU path needs: `three-gpu-pathtracer/webgpu` and `three/webgpu`. */
export interface WebGPUModules {
  pathTracer: unknown;
  three: unknown;
}

// Not plain specifiers: a bundler should not pull three's WebGPU build into a
// page that only path traces with WebGL 2. Pass the modules (the webgpu
// option) to use it from a bundled page.
const WEBGPU_TRACER = 'three-gpu-pathtracer/webgpu';
const THREE_WEBGPU = 'three/webgpu';

/** The WebGPU modules, given or imported, checked for the classes used. */
export async function loadWebGPUModules(given?: Partial<WebGPUModules>): Promise<{ WebGPUPathTracer: new (r: unknown) => Record<string, unknown>; WebGPURenderer: new (o: object) => Record<string, unknown> }> {
  let pt = given?.pathTracer;
  let three = given?.three;
  try {
    pt ??= await import(/* @vite-ignore */ /* webpackIgnore: true */ WEBGPU_TRACER);
    three ??= await import(/* @vite-ignore */ /* webpackIgnore: true */ THREE_WEBGPU);
  } catch (e) {
    throw new PathTracerMissingError(e);
  }
  const P = (pt as { WebGPUPathTracer?: unknown })?.WebGPUPathTracer;
  const R = (three as { WebGPURenderer?: unknown })?.WebGPURenderer;
  const missing = [...(typeof P === 'function' ? [] : ['WebGPUPathTracer (three-gpu-pathtracer/webgpu)']), ...(typeof R === 'function' ? [] : ['WebGPURenderer (three/webgpu)'])];
  if (missing.length) throw new PathTracerVersionError(undefined, missing);
  return { WebGPUPathTracer: P as never, WebGPURenderer: R as never };
}
