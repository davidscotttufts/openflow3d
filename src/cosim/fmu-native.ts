// The interface between a binary FMU participant and the FFI layer that calls
// the FMU's C functions. openflow3d's own layer uses koffi (fmu-koffi.ts);
// tests put a fake one behind the same interface, and you can pass your own
// (the runtime option of loadFmu). Types only.
import type { FmiVersion } from './fmu-description.js';

/**
 * The C type family a get or set call uses: FMI 2.0 `Real`, `Integer` (also
 * enumerations), `Boolean`; FMI 3.0 `Float64`, `Float32`, `Int8` to `UInt64`
 * (`Int64` also for enumerations), `Boolean`.
 */
export type FmuNativeKind = 'Real' | 'Integer' | 'Boolean' | 'Float64' | 'Float32' | 'Int8' | 'UInt8' | 'Int16' | 'UInt16' | 'Int32' | 'UInt32' | 'Int64' | 'UInt64';

/** What a native doStep gave: its FMI status (0 OK, 1 warning, 2 discard, 3 error, 4 fatal, 5 pending) and, for FMI 3.0, its flags. */
export interface FmuNativeStep {
  status: number;
  earlyReturn?: boolean;
  lastSuccessfulTime?: number;
  terminateSimulation?: boolean;
  eventHandlingNeeded?: boolean;
}

/** One instance of an FMU: each method is one FMI call and gives its status. */
export interface FmuNativeInstance {
  /** FMI 2.0: fmi2SetupExperiment then fmi2EnterInitializationMode; FMI 3.0: fmi3EnterInitializationMode. */
  enterInitializationMode(startTime: number, stopTime: number | undefined, tolerance: number | undefined): number;
  exitInitializationMode(): number;
  get(kind: FmuNativeKind, valueReferences: Uint32Array): { status: number; values: (number | boolean)[] };
  set(kind: FmuNativeKind, valueReferences: Uint32Array, values: readonly (number | boolean)[]): number;
  doStep(currentTime: number, stepSize: number, noSetFMUStatePriorToCurrentPoint: boolean): FmuNativeStep;
  /** Present when the binary exports the FMU state functions. */
  getState?(): { status: number; state: unknown };
  setState?(state: unknown): number;
  freeState?(state: unknown): number;
  terminate(): number;
  /** fmi2FreeInstance / fmi3FreeInstance. */
  free(): void;
}

/** An FMU's shared library, opened. */
export interface FmuNativeLibrary {
  /** Instantiate the co-simulation interface; null when the FMU refuses (its log says why). */
  instantiate(o: { instanceName: string; token: string; resourceLocation: string; visible: boolean; loggingOn: boolean }): FmuNativeInstance | null;
  /** Unload the library and release its callbacks. No call after this. */
  close(): void;
}

/** An FFI layer that can open an FMU's shared library. */
export interface FmuRuntime {
  /** Shown in errors, such as "koffi 3.5.1". */
  readonly name: string;
  open(o: { libraryPath: string; fmiVersion: FmiVersion; modelIdentifier: string; log: (status: number, category: string, message: string) => void }): FmuNativeLibrary;
}
