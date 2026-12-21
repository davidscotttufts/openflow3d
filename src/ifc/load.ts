// Loading the IFC reader (the optional `web-ifc` package) on demand, and the
// small part of its API this entry point uses. web-ifc is never imported
// statically: openflow3d works without it, and only `openflow3d/ifc` asks for it.

/** The version of web-ifc openflow3d is tested with (an optional peer dependency). */
export const WEB_IFC_VERSION = '0.0.79';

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
  `openflow3d/ifc needs the optional package web-ifc to read IFC files. Install it next to openflow3d:\n` +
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

// The name is a variable, so a bundler does not try to resolve web-ifc when
// building a page that never reads IFC; a page passes the module instead
// (the webIfc option). Node imports it from node_modules.
const PACKAGE = 'web-ifc';
const realImport = () => import(/* @vite-ignore */ /* webpackIgnore: true */ PACKAGE);
// Swapped out by tests to stand for an install without web-ifc.
let importer: () => Promise<unknown> = realImport;

/** @internal For tests: replace how web-ifc is imported (undefined restores the real import). */
export function setWebIfcImporter(fn: (() => Promise<unknown>) | undefined): void {
  importer = fn ?? realImport;
  ready.clear();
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
  if (mod !== undefined) {
    if (!mod || typeof (mod as WebIfcModule).IfcAPI !== 'function') throw new TypeError('importIfc: webIfc must be the web-ifc module (import * as WebIFC from "web-ifc"), with its IfcAPI class');
    m = mod;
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
  }
  if (wasmPath !== undefined && (typeof wasmPath !== 'string' || !wasmPath)) throw new TypeError(`importIfc: wasmPath must be a non-empty string (the folder that holds web-ifc.wasm), not ${JSON.stringify(wasmPath)}`);
  const key = wasmPath ?? '';
  let perModule = ready.get(m);
  if (!perModule) ready.set(m, (perModule = new Map()));
  let p = perModule.get(key);
  if (!p) {
    p = (async () => {
      const api = new m.IfcAPI();
      if (wasmPath !== undefined) {
        if (typeof api.SetWasmPath !== 'function') throw new TypeError('importIfc: this web-ifc has no SetWasmPath; leave wasmPath out');
        api.SetWasmPath(wasmPath, /^([a-z]+:|\/)/i.test(wasmPath));
      }
      // Single-threaded: the threaded build needs cross-origin isolation in a page.
      await api.Init(undefined, true);
      return api;
    })();
    p.catch(() => perModule!.delete(key));
    perModule.set(key, p);
  }
  return p;
}
