// Loading the splat renderer (the optional `@sparkjsdev/spark` package) on
// demand, and the small part of its API this entry point uses. It is never
// imported statically: openflow3d works without it, and only
// `openflow3d/splat` asks for it, with import() when a backdrop is loaded.

/** The version of @sparkjsdev/spark openflow3d is tested with (an optional peer dependency). */
export const SPARK_VERSION = '2.4.0';

/** The @sparkjsdev/spark versions openflow3d accepts (its peer range). */
export const SPARK_RANGE = '>=2.4.0 <3.0.0';

/** The members of the renderer's `PackedSplats` that openflow3d uses. */
export interface PackedSplatsLike {
  numSplats: number;
  initialized: Promise<unknown>;
  pushSplat(center: unknown, scales: unknown, quaternion: unknown, opacity: number, color: unknown): void;
  forEachSplat(cb: (index: number, center: { x: number; y: number; z: number }, scales: { x: number; y: number; z: number }, quaternion: { x: number; y: number; z: number; w: number }, opacity: number, color: { r: number; g: number; b: number }) => void): void;
  dispose(): void;
}

/** The members of the renderer's `SplatMesh` (a three.js Object3D) that openflow3d uses. */
export interface SplatMeshLike {
  opacity: number;
  visible: boolean;
  raycastable?: boolean;
  initialized: Promise<unknown>;
  raycast: (...args: unknown[]) => void;
  dispose(): void;
}

/** The parts of the @sparkjsdev/spark module openflow3d uses. */
export interface SparkModule {
  SparkRenderer: new (options: { renderer: unknown; onDirty?: () => void }) => unknown;
  SplatMesh: new (options: Record<string, unknown>) => SplatMeshLike;
  PackedSplats: new (options?: Record<string, unknown>) => PackedSplatsLike;
}

const PACKAGE = '@sparkjsdev/spark';
const INSTALL = `npm install ${PACKAGE}@${SPARK_VERSION}`;

const MISSING =
  `openflow3d/splat needs the optional package ${PACKAGE} to draw Gaussian splats. ` +
  `Install it next to openflow3d (${SPARK_VERSION} is the tested version; any version ${SPARK_RANGE} is accepted):\n` +
  `  ${INSTALL}\n` +
  `(or pass the loaded module as the spark option)`;

/** The error thrown when @sparkjsdev/spark cannot be loaded; `cause` holds the loader's own error. */
export class SplatRendererMissingError extends Error {
  constructor(cause?: unknown) {
    super(MISSING);
    this.name = 'SplatRendererMissingError';
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

/**
 * The error thrown when the @sparkjsdev/spark that was loaded is outside the
 * accepted range (`SPARK_RANGE`) or lacks a class or method openflow3d calls.
 * `found` is its version (undefined when it cannot be read, as in a page),
 * `tested` the tested version and `missing` what is missing.
 */
export class SplatRendererVersionError extends Error {
  readonly found: string | undefined;
  readonly tested = SPARK_VERSION;
  readonly range = SPARK_RANGE;
  readonly missing: string[];
  constructor(found: string | undefined, missing: string[]) {
    const v = found === undefined ? `this ${PACKAGE}` : `${PACKAGE} ${found}`;
    const why: string[] = [];
    if (found !== undefined && !sparkVersionOk(found)) why.push(`its version is outside ${SPARK_RANGE}`);
    if (missing.length) why.push(`it lacks ${missing.join(', ')}`);
    super(`openflow3d/splat cannot use ${v}: ${why.join(' and ')}. openflow3d is tested with ${SPARK_VERSION}; install that one (${INSTALL}) or another version ${SPARK_RANGE}.`);
    this.name = 'SplatRendererVersionError';
    this.found = found;
    this.missing = missing;
  }
}

function parseVersion(v: string): [number, number, number] | undefined {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

/** True when `v` is a version in `SPARK_RANGE`. */
export function sparkVersionOk(v: string): boolean {
  const p = parseVersion(v);
  return !!p && p[0] === 2 && (p[1] > 4 || (p[1] === 4 && p[2] >= 0));
}

const CLASSES: Record<string, string[]> = {
  SparkRenderer: [],
  SplatMesh: ['dispose'],
  PackedSplats: ['pushSplat', 'forEachSplat', 'dispose'],
};

/** What the module lacks that openflow3d needs ("SplatMesh", "PackedSplats.pushSplat"). */
export function missingFromSpark(mod: unknown): string[] {
  const m = mod as Partial<Record<string, unknown>> | null | undefined;
  const out: string[] = [];
  for (const [cls, methods] of Object.entries(CLASSES)) {
    const c = m?.[cls];
    if (typeof c !== 'function') {
      out.push(cls);
      continue;
    }
    const proto = (c as { prototype?: Record<string, unknown> }).prototype;
    for (const name of methods) if (typeof proto?.[name] !== 'function') out.push(`${cls}.${name}`);
  }
  return out;
}

const warned = new Set<string>();

function checkModule(mod: unknown, version: string | undefined): SparkModule {
  const missing = missingFromSpark(mod);
  if (missing.length || (version !== undefined && !sparkVersionOk(version))) throw new SplatRendererVersionError(version, missing);
  if (version !== undefined && version.trim().replace(/^v/, '') !== SPARK_VERSION && !warned.has(version)) {
    warned.add(version);
    console.warn(`openflow3d/splat: using ${PACKAGE} ${version}; openflow3d is tested with ${SPARK_VERSION}.`);
  }
  return mod as SparkModule;
}

// A plain specifier, so a bundler building a page that imports
// openflow3d/splat puts the renderer in that page (or a lazy chunk).
const realImport = () => import('@sparkjsdev/spark') as Promise<unknown>;

// In Node, the version in the package.json of the package import() finds.
// Undefined in a page, where only the classes are checked.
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

/** @internal For tests: replace how the renderer is imported (undefined restores the real import), and how its version is read. */
export function setSparkImporter(fn: (() => Promise<unknown>) | undefined, version?: () => Promise<string | undefined>): void {
  importer = fn ?? realImport;
  versionReader = fn ? (version ?? (async () => undefined)) : realVersion;
}

/** @internal For tests: forget which versions were already warned about. */
export function resetSparkWarnings(): void {
  warned.clear();
}

/**
 * The @sparkjsdev/spark module, checked: `mod` is one the caller loaded (the
 * `spark` option); without it the package is imported, with a
 * `SplatRendererMissingError` when it is not installed and a
 * `SplatRendererVersionError` when it is the wrong version or lacks a class.
 */
export async function loadSpark(mod?: unknown): Promise<SparkModule> {
  if (mod !== undefined) {
    if (!mod || (typeof mod !== 'object' && typeof mod !== 'function')) throw new TypeError(`splat: the spark option must be the ${PACKAGE} module (import * as spark from "${PACKAGE}")`);
    return checkModule(mod, undefined);
  }
  let loaded: unknown;
  try {
    loaded = await importer();
  } catch (e) {
    throw new SplatRendererMissingError(e);
  }
  const ns = loaded as Record<string, unknown> & { default?: Record<string, unknown> };
  const found = typeof ns?.SplatMesh === 'function' ? ns : typeof ns?.default?.SplatMesh === 'function' ? ns.default : ns;
  return checkModule(found, await versionReader());
}
