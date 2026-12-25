// The native layer of binary FMUs: the FMI 2.0 and FMI 3.0 C functions of a
// co-simulation FMU's shared library, called through koffi (an optional peer
// dependency, MIT, with prebuilt binaries for macOS, Linux and Windows; no
// compiler needed). koffi is loaded with a dynamic import() only when an FMU
// is opened, never statically, so openflow3d works without it and no page
// bundle holds it. Node only. Everything here runs native code: `loadFmu`
// refuses to get this far unless the caller passed `allowNativeCode: true`.
import type { FmiVersion } from './fmu-description.js';
import type { FmuNativeInstance, FmuNativeKind, FmuNativeLibrary, FmuNativeStep, FmuRuntime } from './fmu-native.js';

/** The koffi version openflow3d is tested with (an optional peer dependency). */
export const KOFFI_VERSION = '3.5.1';
/** The koffi versions openflow3d accepts (its peer range). */
export const KOFFI_RANGE = '>=3.5.0 <4.0.0';

/** The error thrown when koffi cannot be loaded; `cause` holds the loader's own error. */
export class FmuRuntimeMissingError extends Error {
  constructor(cause?: unknown) {
    super(
      `Binary FMUs need the optional package koffi (a foreign function interface for Node, MIT licence, prebuilt for macOS, Linux and Windows). ` +
        `Install it next to openflow3d (${KOFFI_VERSION} is the tested version; any version ${KOFFI_RANGE} is accepted):\n` +
        `  npm install koffi@${KOFFI_VERSION}\n` +
        `(or pass your own FFI layer as the runtime option of loadFmu)`,
    );
    this.name = 'FmuRuntimeMissingError';
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

/** The error thrown when the koffi found is outside `KOFFI_RANGE` or lacks a function openflow3d calls. */
export class FmuRuntimeVersionError extends Error {
  readonly found: string | undefined;
  readonly missing: string[];
  readonly tested = KOFFI_VERSION;
  readonly range = KOFFI_RANGE;
  constructor(found: string | undefined, missing: string[]) {
    const why: string[] = [];
    if (found === undefined) why.push('it does not say its version');
    else if (!koffiInRange(found)) why.push(`its version ${found} is outside ${KOFFI_RANGE}`);
    if (missing.length) why.push(`it lacks ${missing.join(', ')}`);
    super(`Binary FMUs cannot use this koffi: ${why.join(' and ')}. openflow3d is tested with koffi ${KOFFI_VERSION}; install it (npm install koffi@${KOFFI_VERSION}) or another version ${KOFFI_RANGE}.`);
    this.name = 'FmuRuntimeVersionError';
    this.found = found;
    this.missing = missing;
  }
}

/** True when a koffi version is in `KOFFI_RANGE`. */
export function koffiInRange(v: string): boolean {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(v.trim());
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 3 && b >= 5;
}

type Ptr = bigint | null;
interface KoffiFn {
  (...args: unknown[]): unknown;
}
interface KoffiLib {
  func(definition: string): KoffiFn;
  unload(): void;
}
/** The members of koffi this file calls. */
export interface KoffiModule {
  version?: string;
  load(path: string): KoffiLib;
  proto(result: string, args: string[]): unknown;
  pointer(ref: unknown): unknown;
  struct(def: Record<string, string>): unknown;
  register(fn: (...args: never[]) => unknown, type: unknown): bigint;
  unregister(cb: bigint): void;
  alloc(type: string | unknown, len: number): bigint;
  free(p: bigint): void;
  encode(ref: bigint, type: unknown, value: unknown): void;
}

const NEEDED = ['load', 'proto', 'pointer', 'struct', 'register', 'unregister', 'alloc', 'free', 'encode'] as const;

/** Check a loaded koffi: its version is in range and it has every function used. Throws `FmuRuntimeVersionError`. */
export function checkKoffi(mod: unknown): KoffiModule {
  const m = mod as Record<string, unknown> | undefined;
  const missing = NEEDED.filter((k) => typeof m?.[k] !== 'function').map((k) => `koffi.${k}`);
  const version = typeof m?.version === 'string' ? m.version : undefined;
  if (missing.length || version === undefined || !koffiInRange(version)) throw new FmuRuntimeVersionError(version, missing);
  return m as unknown as KoffiModule;
}

// The name is a variable so a bundler never tries to resolve koffi.
const PACKAGE = 'koffi';
let importer: () => Promise<unknown> = () => import(/* @vite-ignore */ /* webpackIgnore: true */ PACKAGE);

/** @internal For tests: replace how koffi is imported (undefined restores the real import). */
export function setKoffiImporter(fn: (() => Promise<unknown>) | undefined): void {
  importer = fn ?? (() => import(/* @vite-ignore */ /* webpackIgnore: true */ PACKAGE));
}

/** Import koffi and check it; `FmuRuntimeMissingError` when it is not installed. */
export async function loadKoffi(): Promise<KoffiModule> {
  let ns: unknown;
  try {
    ns = await importer();
  } catch (e) {
    throw new FmuRuntimeMissingError(e);
  }
  const n = ns as { default?: unknown; load?: unknown };
  return checkKoffi(typeof n?.load === 'function' ? n : n?.default);
}

/** The FMI 3.0 typed arrays and C element type of each native kind. */
const FMI3_ARRAYS: Record<string, { c: string; make: (n: number) => ArrayLike<number | bigint> & { [i: number]: number | bigint } }> = {
  Float64: { c: 'double', make: (n) => new Float64Array(n) },
  Float32: { c: 'float', make: (n) => new Float32Array(n) },
  Int8: { c: 'int8_t', make: (n) => new Int8Array(n) },
  UInt8: { c: 'uint8_t', make: (n) => new Uint8Array(n) },
  Int16: { c: 'int16_t', make: (n) => new Int16Array(n) },
  UInt16: { c: 'uint16_t', make: (n) => new Uint16Array(n) },
  Int32: { c: 'int32_t', make: (n) => new Int32Array(n) },
  UInt32: { c: 'uint32_t', make: (n) => new Uint32Array(n) },
  Int64: { c: 'int64_t', make: (n) => new BigInt64Array(n) },
  UInt64: { c: 'uint64_t', make: (n) => new BigUint64Array(n) },
  Boolean: { c: 'uint8_t', make: (n) => new Uint8Array(n) }, // fmi3Boolean is C bool: one byte
};

const toNative = (kind: FmuNativeKind, values: readonly (number | boolean)[], arr: { [i: number]: number | bigint }) => {
  values.forEach((v, i) => {
    if (kind === 'Int64' || kind === 'UInt64') arr[i] = BigInt(v as number);
    else arr[i] = typeof v === 'boolean' ? (v ? 1 : 0) : v;
  });
};
const fromNative = (kind: FmuNativeKind, arr: ArrayLike<number | bigint>): (number | boolean)[] =>
  Array.from(arr, (x) => (kind === 'Boolean' ? x !== 0 && x !== 0n : typeof x === 'bigint' ? Number(x) : x));

/**
 * The FFI layer over koffi: opens an FMU's shared library and binds its FMI
 * 2.0 or 3.0 co-simulation functions. 64-bit processes only.
 */
export function koffiRuntime(koffi: KoffiModule): FmuRuntime {
  const logProto2 = koffi.pointer(koffi.proto('void', ['void *', 'const char *', 'int', 'const char *', 'const char *']));
  const allocProto = koffi.pointer(koffi.proto('void *', ['size_t', 'size_t']));
  const freeProto = koffi.pointer(koffi.proto('void', ['void *']));
  const logProto3 = koffi.pointer(koffi.proto('void', ['void *', 'int', 'const char *', 'const char *']));
  const callbacks2 = koffi.struct({ logger: 'void *', allocateMemory: 'void *', freeMemory: 'void *', stepFinished: 'void *', componentEnvironment: 'void *' });
  return {
    name: `koffi ${koffi.version ?? ''}`.trim(),
    open({ libraryPath, fmiVersion, log }): FmuNativeLibrary {
      const lib = koffi.load(libraryPath);
      const registered: bigint[] = [];
      const allocated: bigint[] = [];
      let closed = false;
      const fn = (decl: string): KoffiFn => {
        try {
          return lib.func(decl);
        } catch (e) {
          const name = /\b(fmi[23]\w+)\(/.exec(decl)?.[1] ?? decl;
          throw new Error(`the FMU's binary has no ${name} (${e instanceof Error ? e.message : String(e)})`);
        }
      };
      const optional = (decl: string): KoffiFn | undefined => {
        try {
          return lib.func(decl);
        } catch {
          return undefined;
        }
      };
      const close = () => {
        if (closed) return;
        closed = true;
        for (const p of allocated) koffi.free(p);
        for (const cb of registered) koffi.unregister(cb);
        lib.unload();
      };
      try {
        const impl = fmiVersion === '2.0' ? bind2(fn, optional) : bind3(fn);
        return {
          instantiate(o) {
            let handle: Ptr;
            if (fmiVersion === '2.0') {
              const logger = koffi.register((_env: Ptr, _inst: string, status: number, category: string, message: string) => log(status, category ?? '', message ?? ''), logProto2);
              const alloc = koffi.register((n: number | bigint, size: number | bigint) => {
                const bytes = Number(n) * Number(size);
                return bytes > 0 ? koffi.alloc('uint8_t', bytes) : null;
              }, allocProto);
              const free = koffi.register((p: Ptr) => {
                if (p) koffi.free(p);
              }, freeProto);
              registered.push(logger, alloc, free);
              // FMI 2.0: the callbacks must stay valid until fmi2FreeInstance, so they live in memory that does not move.
              const cbs = koffi.alloc(callbacks2, 1);
              allocated.push(cbs);
              koffi.encode(cbs, callbacks2, { logger, allocateMemory: alloc, freeMemory: free, stepFinished: null, componentEnvironment: null });
              handle = impl.instantiate2!(o.instanceName, 1, o.token, o.resourceLocation, cbs, o.visible ? 1 : 0, o.loggingOn ? 1 : 0) as Ptr;
            } else {
              const logger = koffi.register((_env: Ptr, status: number, category: string, message: string) => log(status, category ?? '', message ?? ''), logProto3);
              registered.push(logger);
              handle = impl.instantiate3!(o.instanceName, o.token, o.resourceLocation, o.visible, o.loggingOn, false, false, null, 0, null, logger, null) as Ptr;
            }
            if (!handle) return null;
            return instance(fmiVersion, impl, handle);
          },
          close,
        };
      } catch (e) {
        close();
        throw e;
      }
    },
  };
}

interface Bound {
  instantiate2?: KoffiFn;
  instantiate3?: KoffiFn;
  setup?: KoffiFn;
  enter: KoffiFn;
  exit: KoffiFn;
  get: Record<string, KoffiFn>;
  set: Record<string, KoffiFn>;
  doStep: KoffiFn;
  realStatus?: KoffiFn;
  boolStatus?: KoffiFn;
  terminate: KoffiFn;
  free: KoffiFn;
  getState?: KoffiFn;
  setState?: KoffiFn;
  freeState?: KoffiFn;
}

function bind2(fn: (d: string) => KoffiFn, optional: (d: string) => KoffiFn | undefined): Bound {
  const g = (t: string, c: string) => fn(`int fmi2Get${t}(void *c, const uint32_t *vr, size_t nvr, ${c} *value)`);
  const s = (t: string, c: string) => fn(`int fmi2Set${t}(void *c, const uint32_t *vr, size_t nvr, const ${c} *value)`);
  const getState = optional('int fmi2GetFMUstate(void *c, void *state)');
  const setState = optional('int fmi2SetFMUstate(void *c, void *state)');
  const freeState = optional('int fmi2FreeFMUstate(void *c, void *state)');
  const b: Bound = {
    instantiate2: fn('void *fmi2Instantiate(const char *instanceName, int fmuType, const char *guid, const char *resourceLocation, void *functions, int visible, int loggingOn)'),
    setup: fn('int fmi2SetupExperiment(void *c, int toleranceDefined, double tolerance, double startTime, int stopTimeDefined, double stopTime)'),
    enter: fn('int fmi2EnterInitializationMode(void *c)'),
    exit: fn('int fmi2ExitInitializationMode(void *c)'),
    get: { Real: g('Real', 'double'), Integer: g('Integer', 'int32_t'), Boolean: g('Boolean', 'int32_t') },
    set: { Real: s('Real', 'double'), Integer: s('Integer', 'int32_t'), Boolean: s('Boolean', 'int32_t') },
    doStep: fn('int fmi2DoStep(void *c, double currentCommunicationPoint, double communicationStepSize, int noSetFMUStatePriorToCurrentPoint)'),
    terminate: fn('int fmi2Terminate(void *c)'),
    free: fn('void fmi2FreeInstance(void *c)'),
  };
  const realStatus = optional('int fmi2GetRealStatus(void *c, int kind, double *value)');
  const boolStatus = optional('int fmi2GetBooleanStatus(void *c, int kind, int32_t *value)');
  if (realStatus) b.realStatus = realStatus;
  if (boolStatus) b.boolStatus = boolStatus;
  if (getState && setState && freeState) Object.assign(b, { getState, setState, freeState });
  return b;
}

function bind3(fn: (d: string) => KoffiFn): Bound {
  const get: Record<string, KoffiFn> = {};
  const set: Record<string, KoffiFn> = {};
  // Every FMI 3.0 FMU exports every function of its interface type, so all are bound.
  for (const [kind, { c }] of Object.entries(FMI3_ARRAYS)) {
    get[kind] = fn(`int fmi3Get${kind}(void *i, const uint32_t *vr, size_t nvr, ${c} *values, size_t nValues)`);
    set[kind] = fn(`int fmi3Set${kind}(void *i, const uint32_t *vr, size_t nvr, const ${c} *values, size_t nValues)`);
  }
  return {
    instantiate3: fn(
      'void *fmi3InstantiateCoSimulation(const char *instanceName, const char *instantiationToken, const char *resourcePath, bool visible, bool loggingOn, bool eventModeUsed, bool earlyReturnAllowed, const uint32_t *requiredIntermediateVariables, size_t nRequiredIntermediateVariables, void *instanceEnvironment, void *logMessage, void *intermediateUpdate)',
    ),
    enter: fn('int fmi3EnterInitializationMode(void *i, bool toleranceDefined, double tolerance, double startTime, bool stopTimeDefined, double stopTime)'),
    exit: fn('int fmi3ExitInitializationMode(void *i)'),
    get,
    set,
    doStep: fn('int fmi3DoStep(void *i, double currentCommunicationPoint, double communicationStepSize, bool noSetFMUStatePriorToCurrentPoint, uint8_t *eventHandlingNeeded, uint8_t *terminateSimulation, uint8_t *earlyReturn, double *lastSuccessfulTime)'),
    terminate: fn('int fmi3Terminate(void *i)'),
    free: fn('void fmi3FreeInstance(void *i)'),
    getState: fn('int fmi3GetFMUState(void *i, void *state)'),
    setState: fn('int fmi3SetFMUState(void *i, void *state)'),
    freeState: fn('int fmi3FreeFMUState(void *i, void *state)'),
  };
}

function instance(v: FmiVersion, b: Bound, h: bigint): FmuNativeInstance {
  const call = (f: KoffiFn, ...args: unknown[]) => f(h, ...args) as number;
  const inst: FmuNativeInstance = {
    enterInitializationMode(startTime, stopTime, tolerance) {
      if (v === '2.0') {
        const s = call(b.setup!, tolerance !== undefined ? 1 : 0, tolerance ?? 0, startTime, stopTime !== undefined ? 1 : 0, stopTime ?? 0);
        if (s > 1) return s;
        return call(b.enter);
      }
      return call(b.enter, tolerance !== undefined, tolerance ?? 0, startTime, stopTime !== undefined, stopTime ?? 0);
    },
    exitInitializationMode: () => call(b.exit),
    get(kind, vrs) {
      const n = vrs.length;
      if (v === '2.0') {
        const out = kind === 'Real' ? new Float64Array(n) : new Int32Array(n);
        const status = call(b.get[kind]!, vrs, n, out);
        return { status, values: fromNative(kind, out) };
      }
      const out = FMI3_ARRAYS[kind]!.make(n);
      const status = call(b.get[kind]!, vrs, n, out, n);
      return { status, values: fromNative(kind, out) };
    },
    set(kind, vrs, values) {
      const n = vrs.length;
      if (v === '2.0') {
        const arr = kind === 'Real' ? new Float64Array(n) : new Int32Array(n);
        toNative(kind, values, arr);
        return call(b.set[kind]!, vrs, n, arr);
      }
      const arr = FMI3_ARRAYS[kind]!.make(n);
      toNative(kind, values, arr);
      return call(b.set[kind]!, vrs, n, arr, n);
    },
    doStep(t, step, noSetPrior): FmuNativeStep {
      if (v === '2.0') {
        const status = call(b.doStep, t, step, noSetPrior ? 1 : 0);
        const r: FmuNativeStep = { status };
        if (status === 2) {
          // Discard: ask how far it got and whether it ended.
          if (b.realStatus) {
            const last = new Float64Array(1);
            if (call(b.realStatus, 2 /* fmi2LastSuccessfulTime */, last) <= 1) r.lastSuccessfulTime = last[0]!;
          }
          if (b.boolStatus) {
            const term = new Int32Array(1);
            if (call(b.boolStatus, 3 /* fmi2Terminated */, term) <= 1) r.terminateSimulation = term[0] !== 0;
          }
        }
        return r;
      }
      const ev = new Uint8Array(1);
      const term = new Uint8Array(1);
      const early = new Uint8Array(1);
      const last = new Float64Array(1);
      const status = call(b.doStep, t, step, noSetPrior, ev, term, early, last);
      return { status, eventHandlingNeeded: ev[0] !== 0, terminateSimulation: term[0] !== 0, earlyReturn: early[0] !== 0, lastSuccessfulTime: last[0]! };
    },
    terminate: () => call(b.terminate),
    free: () => void call(b.free),
  };
  if (b.getState && b.setState && b.freeState) {
    const [gs, ss, fs] = [b.getState, b.setState, b.freeState];
    inst.getState = () => {
      const out = new BigUint64Array(1);
      const status = call(gs, out);
      return { status, state: out[0]! };
    };
    inst.setState = (state) => call(ss, state as bigint);
    inst.freeState = (state) => call(fs, new BigUint64Array([state as bigint]));
  }
  return inst;
}
