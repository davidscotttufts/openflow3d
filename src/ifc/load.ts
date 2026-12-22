// Loading the IFC reader (the optional `web-ifc` package) on demand, and the
// small part of its API this entry point uses. web-ifc is never imported
// statically: openflow3d works without it, and only `openflow3d/ifc` asks for it.

/** The version of web-ifc openflow3d is tested with (an optional peer dependency). */
export const WEB_IFC_VERSION = '0.0.79';

/** The web-ifc versions openflow3d accepts (its peer range). Newer ones in it work with a warning. */
export const WEB_IFC_RANGE = '>=0.0.79 <0.1.0';

/** One placed piece of an element's geometry, as web-ifc streams it. */
export interface WebIfcPlacedGeometry {
  color: { x: number; y: number; z: number; w: number };
  hasColor?: boolean;
  geometryExpressID: number;
  flatTransformation: ArrayLike<number>;
}

interface WebIfcVector<T> {
  get(i: number): T;
  size(): number;
}

interface WebIfcFlatMesh {
  expressID: number;
  geometries: WebIfcVector<WebIfcPlacedGeometry>;
}

interface WebIfcGeometry {
  GetVertexData(): number;
  GetVertexDataSize(): number;
  GetIndexData(): number;
  GetIndexDataSize(): number;
  delete(): void;
}

/** The members of web-ifc's `IfcAPI` that openflow3d calls. */
export interface WebIfcApi {
  Init(locate?: (path: string, prefix: string) => string, forceSingleThread?: boolean): Promise<void>;
  SetWasmPath?(path: string, absolute?: boolean): void;
  OpenModel(data: Uint8Array, settings?: Record<string, unknown>): number;
  OpenModelFromCallback(cb: (offset: number, size: number) => Uint8Array, settings?: Record<string, unknown>): number;
  GetModelSchema(model: number): string;
  CloseModel(model: number): void;
  GetLine(model: number, id: number): any; // eslint-disable-line @typescript-eslint/no-explicit-any
  GetLineIDsWithType(model: number, type: number, includeInherited?: boolean): WebIfcVector<number>;
  GetLineType(model: number, id: number): number;
  GetNameFromTypeCode(type: number): string;
  GetTypeCodeFromName(name: string): number;
  StreamAllMeshes(model: number, cb: (mesh: WebIfcFlatMesh, index: number, total: number) => void, applyLinearScalingFactor?: boolean): void;
  GetFlatMesh(model: number, id: number, applyLinearScalingFactor?: boolean): WebIfcFlatMesh;
  GetGeometry(model: number, id: number): WebIfcGeometry;
  GetVertexArray(ptr: number, size: number): Float32Array;
  GetIndexArray(ptr: number, size: number): Uint32Array;
}

/** The web-ifc module (what `import('web-ifc')` gives), or just its IfcAPI class. */
export interface WebIfcModule {
  IfcAPI: new () => WebIfcApi;
}

const MISSING =
  `openflow3d/ifc needs the optional package web-ifc to read IFC files. Install it next to openflow3d ` +
  `(${WEB_IFC_VERSION} is the tested version; any version ${WEB_IFC_RANGE} is accepted):\n` +
  `  npm install web-ifc@${WEB_IFC_VERSION}\n` +
  `(or pass the loaded module as the webIfc option)`;

/** The error thrown when web-ifc cannot be loaded; `cause` holds the loader's own error. */
export class IfcReaderMissingError extends Error {
  constructor(cause?: unknown) {
    super(MISSING);
    this.name = 'IfcReaderMissingError';
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

/**
 * The error thrown when the web-ifc that was loaded is outside the accepted
 * range (`WEB_IFC_RANGE`) or lacks a function openflow3d calls. `found` is its
 * version (undefined when it does not say), `tested` the tested version and
 * `missing` the functions that are missing or take too few arguments.
 */
export class IfcReaderVersionError extends Error {
  readonly found: string | undefined;
  readonly tested = WEB_IFC_VERSION;
  readonly range = WEB_IFC_RANGE;
  readonly missing: string[];
  constructor(found: string | undefined, missing: string[]) {
    const v = found === undefined ? 'a web-ifc that does not say its version' : `web-ifc ${found}`;
    const why: string[] = [];
    if (found !== undefined && !inRange(found)) why.push(`its version is outside ${WEB_IFC_RANGE}`);
    if (missing.length) why.push(`it lacks ${missing.map((m) => `IfcAPI.${m}`).join(', ')}`);
    super(
      `openflow3d/ifc cannot use ${v}: ${why.join(' and ')}. openflow3d is tested with web-ifc ${WEB_IFC_VERSION}; ` +
        `install that one (npm install web-ifc@${WEB_IFC_VERSION}) or another version ${WEB_IFC_RANGE}.`,
    );
    this.name = 'IfcReaderVersionError';
    this.found = found;
    this.missing = missing;
  }
}

// The IfcAPI methods openflow3d calls and the fewest parameters each must
// declare (the arguments openflow3d always passes; web-ifc 0.0.79 declares
// at least these). SetWasmPath is checked only when wasmPath is given.
const NEEDED: Record<string, number> = {
  Init: 0,
  OpenModel: 1,
  OpenModelFromCallback: 1,
  GetModelSchema: 1,
  CloseModel: 1,
  GetLine: 2,
  GetLineIDsWithType: 2,
  GetLineType: 2,
  GetNameFromTypeCode: 1,
  GetTypeCodeFromName: 1,
  StreamAllMeshes: 2,
  GetFlatMesh: 2,
  GetGeometry: 2,
  GetVertexArray: 2,
  GetIndexArray: 2,
};

function parseVersion(v: string): [number, number, number] | undefined {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

function compare(a: [number, number, number], b: [number, number, number]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function inRange(v: string): boolean {
  const p = parseVersion(v);
  return !!p && compare(p, [0, 0, 79]) >= 0 && compare(p, [0, 1, 0]) < 0;
}

/** The needed methods that are missing or declare too few parameters ("Name (takes n, needs m)"). */
function missingMethods(api: Record<string, unknown> | undefined, wasmPath: boolean): string[] {
  const need = wasmPath ? { ...NEEDED, SetWasmPath: 1 } : NEEDED;
  const out: string[] = [];
  for (const [name, arity] of Object.entries(need)) {
    const fn = api?.[name];
    if (typeof fn !== 'function') out.push(name);
    else if (fn.length < arity) out.push(`${name} (takes ${fn.length} argument${fn.length === 1 ? '' : 's'}, needs ${arity})`);
  }
  return out;
}

const warned = new Set<string>();

/**
 * Checks a web-ifc version and its methods: throws IfcReaderVersionError when
 * the version is outside the range or a method is missing, and warns once per
 * version when it is newer than the tested one.
 */
function checkWebIfc(version: string | undefined, missing: string[]): void {
  if (missing.length || (version !== undefined && !inRange(version))) throw new IfcReaderVersionError(version, missing);
  if (version !== undefined && version.trim().replace(/^v/, '') !== WEB_IFC_VERSION && !warned.has(version)) {
    warned.add(version);
    console.warn(`openflow3d/ifc: using web-ifc ${version}; openflow3d is tested with ${WEB_IFC_VERSION}.`);
  }
}

/** A version the module itself exports (`version` or `VERSION`), if any. */
function exportedVersion(mod: unknown): string | undefined {
  const m = mod as { version?: unknown; VERSION?: unknown };
  const v = typeof m?.version === 'string' ? m.version : typeof m?.VERSION === 'string' ? m.VERSION : undefined;
  return v;
}

// The name is a variable, so a bundler does not try to resolve web-ifc when
// building a page that never reads IFC; a page passes the module instead
// (the webIfc option). Node imports it from node_modules.
const PACKAGE = 'web-ifc';
const realImport = () => import(/* @vite-ignore */ /* webpackIgnore: true */ PACKAGE);
// In Node, the version in the package.json of the web-ifc that `import()`
// found (resolved from this file, as the import is). Undefined in a page or
// when it cannot be read; the version is then asked of web-ifc after Init.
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
    // not resolvable here (a bundler, a page): fall back to GetVersion
  }
  return undefined;
}
// Swapped out by tests to stand for an install without web-ifc, or another version.
let importer: () => Promise<unknown> = realImport;
let versionReader: () => Promise<string | undefined> = realVersion;

/** @internal For tests: replace how web-ifc is imported (undefined restores the real import), and optionally how its package.json version is read. */
export function setWebIfcImporter(fn: (() => Promise<unknown>) | undefined, version?: () => Promise<string | undefined>): void {
  importer = fn ?? realImport;
  versionReader = fn ? (version ?? (async () => undefined)) : realVersion;
  ready.clear();
}

/** @internal For tests: forget which versions were already warned about. */
export function resetWebIfcWarnings(): void {
  warned.clear();
}

const ready = new Map<WebIfcModule, Map<string, Promise<WebIfcApi>>>();

/**
 * An initialised IfcAPI, made once per module and wasm path and reused (each
 * model is opened and closed by the caller). `mod` is a module given by the
 * caller; without it web-ifc is imported, with a clear error when it is not
 * installed.
 */
export async function webIfcApi(mod?: WebIfcModule, wasmPath?: string): Promise<WebIfcApi> {
  let m: WebIfcModule;
  let version: string | undefined;
  if (mod !== undefined) {
    if (!mod || typeof (mod as WebIfcModule).IfcAPI !== 'function') throw new TypeError('importIfc: webIfc must be the web-ifc module (import * as WebIFC from "web-ifc"), with its IfcAPI class');
    m = mod;
    version = exportedVersion(mod);
  } else {
    let loaded: unknown;
    try {
      loaded = await importer();
    } catch (e) {
      throw new IfcReaderMissingError(e);
    }
    const ns = loaded as Partial<WebIfcModule> & { default?: Partial<WebIfcModule> };
    const found = typeof ns?.IfcAPI === 'function' ? ns : typeof ns?.default?.IfcAPI === 'function' ? ns.default : undefined;
    if (!found) throw new IfcReaderMissingError(new Error('the module loaded as web-ifc has no IfcAPI class'));
    m = found as WebIfcModule;
    version = exportedVersion(found) ?? exportedVersion(ns) ?? (await versionReader());
  }
  if (wasmPath !== undefined && (typeof wasmPath !== 'string' || !wasmPath)) throw new TypeError(`importIfc: wasmPath must be a non-empty string (the folder that holds web-ifc.wasm), not ${JSON.stringify(wasmPath)}`);
  const key = wasmPath ?? '';
  let perModule = ready.get(m);
  if (!perModule) ready.set(m, (perModule = new Map()));
  let p = perModule.get(key);
  if (!p) {
    p = (async () => {
      // Before the wasm is loaded: the methods, and the version when known.
      const api = new m.IfcAPI();
      checkWebIfc(version, missingMethods(api as unknown as Record<string, unknown>, wasmPath !== undefined));
      if (wasmPath !== undefined) {
        if (typeof api.SetWasmPath !== 'function') throw new TypeError('importIfc: this web-ifc has no SetWasmPath; leave wasmPath out');
        api.SetWasmPath(wasmPath, /^([a-z]+:|\/)/i.test(wasmPath));
      }
      // Single-threaded: the threaded build needs cross-origin isolation in a page.
      await api.Init(undefined, true);
      // web-ifc reports its own version once its wasm is loaded (0.0.79 does).
      if (version === undefined) {
        let v: unknown;
        try {
          v = typeof (api as { GetVersion?: unknown }).GetVersion === 'function' ? (api as unknown as { GetVersion(): unknown }).GetVersion() : undefined;
        } catch {
          v = undefined;
        }
        if (typeof v === 'string' && v) checkWebIfc(v, []);
        else if (!warned.has('')) {
          warned.add('');
          console.warn(`openflow3d/ifc: this web-ifc does not say its version; openflow3d is tested with ${WEB_IFC_VERSION}.`);
        }
      }
      return api;
    })();
    p.catch(() => perModule!.delete(key));
    perModule.set(key, p);
  }
  return p;
}
