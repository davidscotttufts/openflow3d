// Binary FMUs as co-simulation participants (Node only): `loadFmu` unpacks an
// FMU (FMI 2.0 or 3.0, co-simulation), reads its modelDescription.xml, finds
// the shared library built for this platform, opens it through an FFI layer
// (koffi, an optional peer dependency, by default) and gives a participant a
// master can couple to openflow3d like any other. An FMU's binary is native
// code that runs inside this process with all of its rights, so nothing is
// loaded unless the caller passes `allowNativeCode: true`. Node's modules are
// fetched at run time with `process.getBuiltinModule`; nothing is imported
// statically. docs/cosim.md, "Binary FMUs".
import { FmuError, type FmuCosimModel, type FmuDescription, type FmuVariable, fmuCosimModel, fmuPlatform, parseFmuModelDescription } from './fmu-description.js';
import { koffiRuntime, loadKoffi } from './fmu-koffi.js';
import type { FmuNativeInstance, FmuNativeKind, FmuNativeLibrary, FmuRuntime } from './fmu-native.js';
import type { CosimValue } from './model.js';
import { CosimError, type CosimStepResult, ParticipantBase, sameTime } from './participant.js';
import { readZip, safeZipPath } from './zip-read.js';

/** Options of `loadFmu`. */
export interface LoadFmuOptions {
  /**
   * Must be `true`. An FMU's binary is native code: it runs inside this
   * process with all of its rights (files, network, memory) and is not
   * sandboxed. Load only FMUs you would run as a program.
   */
  allowNativeCode: true;
  /** The participant's instance name. Default the model identifier, made a valid name. */
  name?: string;
  /** FMU variables to share, by name (default its inputs, outputs and parameters). Locals named here are read as outputs. */
  variables?: readonly string[];
  /** Ask the FMU to log (FMI loggingOn). Default false. */
  loggingOn?: boolean;
  /** Called with every message the FMU logs. The last 20 are kept in `participant.log` and shown in errors either way. */
  onLog?: (m: FmuLogMessage) => void;
  /** Tolerance passed when initialising, if any. */
  tolerance?: number;
  /** Keep the folder an `.fmu` file was unpacked into after `terminate` (it is removed by default). */
  keepUnpacked?: boolean;
  /** Most bytes the FMU may unpack to. Default 1 GiB. */
  maxUnpackedBytes?: number;
  /** The FFI layer. Default koffi (the optional peer dependency), loaded on first use. */
  runtime?: FmuRuntime;
}

/** A message an FMU logged. */
export interface FmuLogMessage {
  /** FMI status: 0 OK, 1 warning, 2 discard, 3 error, 4 fatal. */
  status: number;
  category: string;
  /** As the FMU gave it (FMI 2.0 printf-style arguments are not filled in). */
  message: string;
}

const STATUS = ['OK', 'Warning', 'Discard', 'Error', 'Fatal', 'Pending'];

interface NodeFs {
  readFileSync(p: string): Uint8Array;
  readFileSync(p: string, enc: 'utf8'): string;
  statSync(p: string, o?: { throwIfNoEntry?: boolean }): { isFile(): boolean; isDirectory(): boolean } | undefined;
  readdirSync(p: string): string[];
  mkdtempSync(prefix: string): string;
  mkdirSync(p: string, o: { recursive: boolean }): unknown;
  writeFileSync(p: string, d: Uint8Array): void;
  rmSync(p: string, o: { recursive: boolean; force: boolean }): void;
  realpathSync(p: string): string;
}

function builtin<T>(name: string): T {
  const g = globalThis as { process?: { getBuiltinModule?: (m: string) => unknown } };
  const m = g.process?.getBuiltinModule?.(name) as T | undefined;
  if (!m) throw new FmuError(`loadFmu: needs Node 20.16 or newer (${name} through process.getBuiltinModule); binary FMUs cannot run in a browser`);
  return m;
}

function nativeKind(v: FmuVariable, fmi: FmuDescription['fmiVersion']): FmuNativeKind {
  if (fmi === '2.0') return v.type === 'Real' ? 'Real' : v.type === 'Boolean' ? 'Boolean' : 'Integer';
  return v.type === 'Enumeration' ? 'Int64' : (v.type as FmuNativeKind);
}

const RANGES: Partial<Record<FmuNativeKind, [number, number]>> = {
  Integer: [-2147483648, 2147483647],
  Int8: [-128, 127],
  UInt8: [0, 255],
  Int16: [-32768, 32767],
  UInt16: [0, 65535],
  Int32: [-2147483648, 2147483647],
  UInt32: [0, 4294967295],
  UInt64: [0, Number.MAX_SAFE_INTEGER],
};

interface Group {
  kind: FmuNativeKind;
  vrs: Uint32Array;
  names: string[];
}

/** Opening options the participant needs from `loadFmu`. */
interface FmuParts {
  description: FmuDescription;
  cosim: FmuCosimModel;
  library: FmuNativeLibrary;
  instance: FmuNativeInstance;
  runtime: string;
  log: FmuLogMessage[];
  tolerance: number | undefined;
  cleanup: () => void;
}

/**
 * A binary FMU as a co-simulation participant. Made by `loadFmu`. Inputs are
 * passed to the FMU as they are set, outputs read back after every call that
 * can change them, and `doStep` calls the FMU's own doStep at the master's
 * time. With `canGetAndSetFMUState`, saved states are the FMU's own.
 */
export class FmuParticipant extends ParticipantBase {
  /** The FMU's model description, as read. */
  readonly description: FmuDescription;
  /** FMU variable names changed to be valid co-simulation names: FMU name → name used. */
  readonly renamed: Readonly<Record<string, string>>;
  /** FMU variables not shared, with why. */
  readonly skipped: readonly { name: string; why: string }[];
  /** The FFI layer, such as "koffi 3.5.1". */
  readonly runtime: string;
  /** The last messages the FMU logged (at most 20). */
  readonly log: FmuLogMessage[];
  private readonly lib: FmuNativeLibrary;
  private readonly inst: FmuNativeInstance;
  private readonly byName = new Map<string, { vr: number; kind: FmuNativeKind }>();
  private readonly outputs: Group[];
  private readonly fmuStates = new Map<number, unknown>();
  private readonly tolerance: number | undefined;
  private readonly cleanup: () => void;
  private stepSize: number | undefined;
  private closed = false;
  private dead = false;

  /** @internal Use `loadFmu`. */
  constructor(name: string, parts: FmuParts) {
    super(name, parts.cosim.model);
    this.description = parts.description;
    this.renamed = parts.cosim.renamed;
    this.skipped = parts.cosim.skipped;
    this.runtime = parts.runtime;
    this.log = parts.log;
    this.lib = parts.library;
    this.inst = parts.instance;
    this.tolerance = parts.tolerance;
    this.cleanup = parts.cleanup;
    const groups = new Map<FmuNativeKind, { vrs: number[]; names: string[] }>();
    for (const b of parts.cosim.bindings) {
      const kind = nativeKind(b.fmu, parts.description.fmiVersion);
      this.byName.set(b.name, { vr: b.fmu.valueReference, kind });
      if (this.vars.get(b.name)!.causality !== 'output') continue;
      let g = groups.get(kind);
      if (!g) groups.set(kind, (g = { vrs: [], names: [] }));
      g.vrs.push(b.fmu.valueReference);
      g.names.push(b.name);
    }
    this.outputs = [...groups].map(([kind, g]) => ({ kind, vrs: Uint32Array.from(g.vrs), names: g.names }));
  }

  /** Throw for an FMI status of error or worse (fatal marks the FMU unusable), with what it logged. */
  private check(status: number, what: string): void {
    if (status <= 1) return;
    if (status === 4) this.dead = true;
    const recent = this.log.slice(-5).map((m) => `[${STATUS[m.status] ?? m.status}${m.category ? ` ${m.category}` : ''}] ${m.message}`);
    throw new CosimError(`${this.name}: ${what} returned ${STATUS[status] ?? `status ${status}`}${recent.length ? `; the FMU logged: ${recent.join(' | ')}` : ''}`);
  }

  private live(what: string): void {
    if (this.dead) throw new CosimError(`${this.name}: the FMU reported a fatal error; ${what} is not possible`);
    if (this.closed) throw new CosimError(`${this.name}: the FMU is closed; ${what} is not possible`);
  }

  protected override checkInput(name: string, value: CosimValue): string | null {
    const b = this.byName.get(name);
    const r = b && RANGES[b.kind];
    if (r && typeof value === 'number' && (value < r[0] || value > r[1])) return `is ${b!.kind} in the FMU: ${r[0]} to ${r[1]}, got ${value}`;
    return null;
  }

  protected override onSet(name: string, value: CosimValue): void {
    this.live('setValues');
    const b = this.byName.get(name)!;
    this.check(this.inst.set(b.kind, Uint32Array.of(b.vr), [value as number | boolean]), `set ${JSON.stringify(name)}`);
  }

  protected override onEnterInitialization(startTime: number, stopTime: number | undefined): void {
    this.live('enterInitializationMode');
    this.check(this.inst.enterInitializationMode(startTime, stopTime, this.tolerance), 'enterInitializationMode');
  }

  protected override onExitInitialization(): void {
    this.live('exitInitializationMode');
    this.check(this.inst.exitInitializationMode(), 'exitInitializationMode');
  }

  protected override updateOutputs(): void {
    if (this.dead || this.closed) return;
    for (const g of this.outputs) {
      const r = this.inst.get(g.kind, g.vrs);
      this.check(r.status, `get ${g.kind} outputs`);
      g.names.forEach((n, i) => {
        const v = r.values[i]!;
        this.output(n, typeof v === 'number' && this.vars.get(n)!.type === 'Int64' && !Number.isSafeInteger(v) ? Math.trunc(v) : v);
      });
    }
  }

  protected advance(currentTime: number, stepSize: number): CosimStepResult {
    this.live('doStep');
    const cs = this.description.coSimulation!;
    if (!cs.canHandleVariableCommunicationStepSize) {
      if (this.stepSize !== undefined && !sameTime(this.stepSize, stepSize))
        throw new CosimError(
          `${this.name}: this FMU takes one fixed step size (canHandleVariableCommunicationStepSize is false): ${stepSize} s asked after ${this.stepSize} s. Run the master with a step that divides the run, without eventAware.`,
        );
      this.stepSize = stepSize;
    }
    const r = this.inst.doStep(currentTime, stepSize, false);
    if (r.status === 2) {
      // Discard: the FMU could not go on; it may say how far it got.
      this.time = r.lastSuccessfulTime ?? currentTime;
      return { earlyReturn: false, lastSuccessfulTime: this.time, eventHandlingNeeded: false, terminateSimulation: true };
    }
    if (r.status === 5) throw new CosimError(`${this.name}: doStep returned Pending; asynchronous FMI 2.0 steps are not supported`);
    this.check(r.status, `doStep from ${currentTime} s by ${stepSize} s`);
    const early = r.earlyReturn === true && r.lastSuccessfulTime !== undefined && r.lastSuccessfulTime < currentTime + stepSize;
    this.time = early ? r.lastSuccessfulTime! : currentTime + stepSize;
    return { earlyReturn: early, lastSuccessfulTime: this.time, eventHandlingNeeded: r.eventHandlingNeeded === true, terminateSimulation: r.terminateSimulation === true };
  }

  override getState(): number {
    if (!this.model.capabilities?.canGetAndSetState || !this.inst.getState) throw new CosimError(`${this.name}: this FMU cannot save its state (canGetAndSetFMUState is false)`);
    const id = super.getState();
    this.fmuStates.set(id, this.pending);
    return id;
  }

  private pending: unknown;

  protected override saveExtra(): unknown {
    this.live('getState');
    const r = this.inst.getState!();
    this.check(r.status, 'getFMUState');
    this.pending = r.state;
    return r.state;
  }

  protected override restoreExtra(extra: unknown): void {
    this.live('setState');
    this.check(this.inst.setState!(extra), 'setFMUState');
  }

  override freeState(state: number): void {
    const s = this.fmuStates.get(state);
    if (s !== undefined && !this.dead && !this.closed) this.inst.freeState?.(s);
    this.fmuStates.delete(state);
    super.freeState(state);
  }

  protected override onTerminate(): void {
    const errors: unknown[] = [];
    if (!this.dead && !this.closed) {
      for (const s of this.fmuStates.values()) this.inst.freeState?.(s);
      this.fmuStates.clear();
      try {
        this.check(this.inst.terminate(), 'terminate');
      } catch (e) {
        errors.push(e);
      }
    }
    this.close();
    if (errors.length) throw errors[0];
  }

  /**
   * Free the FMU instance, unload its library and remove the folder it was
   * unpacked into, in any state (also when it was never initialised). `terminate` calls it.
   */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      // After a fatal error FMI allows no further call, freeing included.
      if (!this.dead) this.inst.free();
    } finally {
      try {
        this.lib.close();
      } finally {
        this.cleanup();
      }
    }
  }
}

/**
 * Load a binary co-simulation FMU (FMI 2.0 or 3.0; an `.fmu` file or the
 * folder it was unpacked into) as a participant. **The FMU's binary is native
 * code that runs in this process with its rights**: loadFmu refuses unless
 * `allowNativeCode: true` is passed. Needs the optional package koffi
 * (`npm install koffi`) unless another `runtime` is given.
 *
 * ```ts
 * const fmu = await loadFmu('controller.fmu', { allowNativeCode: true });
 * const co = new CoSimulation({ participants: [plant, fmu], connections: [...], stepSize: 0.1 });
 * ```
 */
export async function loadFmu(path: string, options: LoadFmuOptions): Promise<FmuParticipant> {
  if (options?.allowNativeCode !== true)
    throw new FmuError(
      'loadFmu: an FMU\'s binary is native code that runs inside this process with all of its rights (files, network, memory) and is not sandboxed. ' +
        'Pass { allowNativeCode: true } to load it, and load only FMUs you would run as a program.',
    );
  if (typeof path !== 'string' || !path) throw new TypeError('loadFmu: path must be an .fmu file or the folder an FMU was unpacked into');
  const fs = builtin<NodeFs>('node:fs');
  const nodePath = builtin<{ join(...p: string[]): string; resolve(p: string): string; sep: string }>('node:path');
  const os = builtin<{ tmpdir(): string }>('node:os');
  const proc = (globalThis as unknown as { process: { platform: string; arch: string } }).process;
  const stat = fs.statSync(path, { throwIfNoEntry: false });
  if (!stat) throw new FmuError(`loadFmu: ${path} does not exist`);
  let dir: string;
  let unpacked: string | undefined;
  const removeUnpacked = () => {
    if (unpacked && !options.keepUnpacked) fs.rmSync(unpacked, { recursive: true, force: true });
  };
  if (stat.isDirectory()) dir = nodePath.resolve(path);
  else {
    const zlib = builtin<{ inflateRawSync(d: Uint8Array, o: { maxOutputLength: number }): Uint8Array }>('node:zlib');
    let files;
    try {
      files = readZip(fs.readFileSync(path), (d, max) => zlib.inflateRawSync(d, { maxOutputLength: Math.max(1, max) }), { maxTotalBytes: options.maxUnpackedBytes });
    } catch (e) {
      throw new FmuError(`loadFmu: ${path} is not a readable FMU archive: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    }
    unpacked = fs.realpathSync(fs.mkdtempSync(nodePath.join(os.tmpdir(), 'openflow3d-fmu-')));
    dir = unpacked;
    try {
      for (const f of files) {
        if (!safeZipPath(f.name)) throw new FmuError(`loadFmu: unsafe path ${JSON.stringify(f.name)} in the archive`);
        const target = nodePath.join(dir, ...f.name.split('/'));
        if (!target.startsWith(dir + nodePath.sep)) throw new FmuError(`loadFmu: ${JSON.stringify(f.name)} would unpack outside its folder`);
        fs.mkdirSync(target.slice(0, target.lastIndexOf(nodePath.sep)), { recursive: true });
        fs.writeFileSync(target, f.data);
      }
    } catch (e) {
      removeUnpacked();
      throw e;
    }
  }
  let library: FmuNativeLibrary | undefined;
  try {
    const mdPath = nodePath.join(dir, 'modelDescription.xml');
    if (!fs.statSync(mdPath, { throwIfNoEntry: false })?.isFile()) throw new FmuError(`loadFmu: ${path} has no modelDescription.xml; is it an FMU?`);
    const description = parseFmuModelDescription(fs.readFileSync(mdPath, 'utf8'));
    const cs = description.coSimulation;
    if (!cs) {
      if (description.modelExchange)
        throw new FmuError(
          `loadFmu: ${description.modelName} is a model-exchange FMU only. openflow3d runs co-simulation FMUs (which bring their own solver); export a co-simulation FMU from the tool that made it.`,
        );
      throw new FmuError(`loadFmu: ${description.modelName} has no CoSimulation interface`);
    }
    if (proc.arch !== 'x64' && proc.arch !== 'arm64') throw new FmuError(`loadFmu: binary FMUs need a 64-bit process (x64 or arm64); this one is ${proc.arch}`);
    // The shared library for this platform.
    const plat = fmuPlatform(proc.platform, proc.arch);
    const folders = (description.fmiVersion === '3.0' ? [plat.fmi3] : [plat.fmi2, plat.fmi3]).filter((f): f is string => !!f);
    // FMI requires a C identifier here; anything else (a path such as "../x") would load a library from outside the FMU.
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,255}$/.test(cs.modelIdentifier)) throw new FmuError(`loadFmu: modelIdentifier ${JSON.stringify(cs.modelIdentifier.slice(0, 80))} is not a C identifier (letters, digits and _), as FMI requires`);
    const file = `${cs.modelIdentifier}${plat.extension}`;
    const libraryPath = folders.map((f) => nodePath.join(dir, 'binaries', f, file)).find((p) => fs.statSync(p, { throwIfNoEntry: false })?.isFile());
    if (!libraryPath) {
      const binDir = nodePath.join(dir, 'binaries');
      const has = fs.statSync(binDir, { throwIfNoEntry: false })?.isDirectory() ? fs.readdirSync(binDir).sort() : [];
      const src = fs.statSync(nodePath.join(dir, 'sources'), { throwIfNoEntry: false })?.isDirectory();
      throw new FmuError(
        `loadFmu: ${description.modelName} has no binary for this platform (${proc.platform} ${proc.arch}: looked for ${folders.map((f) => `binaries/${f}/${file}`).join(' or ') || 'nothing FMI names'}). ` +
          `It has binaries for: ${has.length ? has.join(', ') : 'none'}.${src ? ' It has sources/: build the binary for this platform with the FMU\'s tool or a C compiler first.' : ''}`,
      );
    }
    const runtime = options.runtime ?? koffiRuntime(await loadKoffi());
    const log: FmuLogMessage[] = [];
    const onLog = options.onLog;
    library = runtime.open({
      libraryPath,
      fmiVersion: description.fmiVersion,
      modelIdentifier: cs.modelIdentifier,
      log: (status, category, message) => {
        const m = { status, category, message };
        log.push(m);
        if (log.length > 20) log.shift();
        onLog?.(m);
      },
    });
    const cosim = fmuCosimModel(description, options.variables ? { variables: options.variables } : {});
    const name = options.name ?? (cs.modelIdentifier.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^([^A-Za-z_])/, '_$1').slice(0, 64) || 'fmu');
    const resources = nodePath.join(dir, 'resources');
    const resourceLocation = description.fmiVersion === '2.0' ? fileUri(resources) : resources + nodePath.sep;
    const instance = library.instantiate({ instanceName: name, token: description.token, resourceLocation, visible: false, loggingOn: options.loggingOn === true });
    if (!instance) {
      const recent = log.slice(-5).map((m) => m.message);
      throw new FmuError(`loadFmu: ${description.modelName} refused to instantiate${recent.length ? `: ${recent.join(' | ')}` : ' (it logged nothing; try loggingOn: true)'}`);
    }
    try {
      return new FmuParticipant(name, { description, cosim, library, instance, runtime: runtime.name, log, tolerance: options.tolerance, cleanup: removeUnpacked });
    } catch (e) {
      instance.free();
      throw e;
    }
  } catch (e) {
    try {
      library?.close();
    } finally {
      removeUnpacked();
    }
    throw e;
  }
}

/** A file: URI for an absolute path (FMI 2.0 fmuResourceLocation). */
function fileUri(p: string): string {
  const url = builtin<{ pathToFileURL(p: string): { href: string } }>('node:url');
  return url.pathToFileURL(p).href;
}
