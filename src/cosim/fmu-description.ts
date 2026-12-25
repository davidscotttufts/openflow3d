// What an FMU says about itself: its modelDescription.xml (FMI 2.0 and FMI
// 3.0), read into plain objects, and turned into a co-simulation model
// description (`CosimModel`) so a master can connect it like any other
// participant. Pure: no Node module, no native code. Loading and running the
// FMU's binary is `loadFmu` in openflow3d/cosim/node (docs/cosim.md, "Binary
// FMUs").
import { COSIM_LIMITS, type CosimModel, type CosimType, type CosimValue, type CosimVariability, type CosimVariable, assertCosimModel } from './model.js';
import { type XmlElement, parseXml } from './xml.js';

/** The FMI versions openflow3d can load. */
export type FmiVersion = '2.0' | '3.0';

/**
 * A variable's type as the FMU's own C API reads and writes it: FMI 2.0
 * `Real`, `Integer`, `Boolean`, `String`, `Enumeration`; FMI 3.0 `Float64`,
 * `Float32`, `Int8` to `UInt64`, `Boolean`, `String`, `Binary`, `Clock`,
 * `Enumeration`.
 */
export type FmuVariableType =
  | 'Real'
  | 'Integer'
  | 'Boolean'
  | 'String'
  | 'Enumeration'
  | 'Float64'
  | 'Float32'
  | 'Int8'
  | 'UInt8'
  | 'Int16'
  | 'UInt16'
  | 'Int32'
  | 'UInt32'
  | 'Int64'
  | 'UInt64'
  | 'Binary'
  | 'Clock';

/** One variable of an FMU, as its model description gives it. */
export interface FmuVariable {
  name: string;
  valueReference: number;
  type: FmuVariableType;
  /** parameter, calculatedParameter, input, output, local, independent (and FMI 3.0 structuralParameter). */
  causality: string;
  /** constant, fixed, tunable, discrete, continuous. */
  variability: string;
  /** exact, approx, calculated, when given. */
  initial?: string;
  /** Its start value, when given (an FMI 3.0 array's start values are not kept). */
  start?: number | boolean | string;
  unit?: string;
  description?: string;
  /** FMI 3.0: the variable is an array (it has Dimension elements). */
  array?: boolean;
}

/** The co-simulation part of a model description (the `CoSimulation` element). */
export interface FmuCoSimulation {
  /** The binary's file name without extension. */
  modelIdentifier: string;
  canGetAndSetFMUState: boolean;
  canHandleVariableCommunicationStepSize: boolean;
  /** FMI 3.0: its fixed internal step, seconds. */
  fixedInternalStepSize?: number;
  /** FMI 3.0: it has an event mode (openflow3d does not use it). */
  hasEventMode?: boolean;
}

/** An FMU's modelDescription.xml, read. */
export interface FmuDescription {
  fmiVersion: FmiVersion;
  modelName: string;
  /** FMI 2.0 `guid`, FMI 3.0 `instantiationToken`: passed back when instantiating. */
  token: string;
  description?: string;
  generationTool?: string;
  /** Present when the FMU is a co-simulation FMU. */
  coSimulation?: FmuCoSimulation;
  /** The model-exchange identifier, when the FMU supports model exchange (openflow3d does not run it). */
  modelExchange?: { modelIdentifier: string };
  defaultExperiment?: { startTime?: number; stopTime?: number; tolerance?: number; stepSize?: number };
  variables: FmuVariable[];
}

/** Thrown for an FMU openflow3d cannot use; says why and, where there is one, what to do. */
export class FmuError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = 'FmuError';
    if (options?.cause !== undefined) (this as { cause?: unknown }).cause = options.cause;
  }
}

const FMI3_TYPES = new Set(['Float64', 'Float32', 'Int8', 'UInt8', 'Int16', 'UInt16', 'Int32', 'UInt32', 'Int64', 'UInt64', 'Boolean', 'String', 'Binary', 'Clock', 'Enumeration']);
const FMI2_TYPES = new Set(['Real', 'Integer', 'Boolean', 'String', 'Enumeration']);

const child = (el: XmlElement, name: string) => el.children.find((c) => c.name === name);
const num = (s: string | undefined, what: string): number | undefined => {
  if (s === undefined) return undefined;
  const v = Number(s);
  if (!Number.isFinite(v)) throw new FmuError(`modelDescription.xml: ${what} must be a number, got ${JSON.stringify(s)}`);
  return v;
};
const bool = (s: string | undefined) => s === 'true' || s === '1';

function startOf(type: FmuVariableType, raw: string | undefined, what: string): number | boolean | string | undefined {
  if (raw === undefined) return undefined;
  if (type === 'String') return raw;
  if (type === 'Boolean') {
    if (raw === 'true' || raw === '1') return true;
    if (raw === 'false' || raw === '0') return false;
    throw new FmuError(`modelDescription.xml: ${what} start must be true or false, got ${JSON.stringify(raw)}`);
  }
  if (type === 'Binary' || type === 'Clock') return undefined;
  return num(raw, `${what} start`);
}

/**
 * Read an FMU's modelDescription.xml (FMI 2.0 or 3.0). Throws `FmuError` for
 * another FMI version, a missing or malformed part, and XML it cannot read
 * (a document type declaration is refused).
 */
export function parseFmuModelDescription(xml: string): FmuDescription {
  let root: XmlElement;
  try {
    root = parseXml(xml);
  } catch (e) {
    throw new FmuError(`modelDescription.xml is not readable XML: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
  if (root.name !== 'fmiModelDescription') throw new FmuError(`modelDescription.xml: the root element is <${root.name}>, not <fmiModelDescription>`);
  const v = root.attrs.fmiVersion ?? '';
  const fmiVersion: FmiVersion | undefined = /^2\.0(\.\d+)?$/.test(v) ? '2.0' : /^3\.\d+(\.\d+)?(-.*)?$/.test(v) ? '3.0' : undefined;
  if (!fmiVersion)
    throw new FmuError(`FMI version ${JSON.stringify(v)} is not supported: openflow3d loads FMI 2.0 and FMI 3.0 co-simulation FMUs${/^1\./.test(v) ? ' (FMI 1.0 FMUs can be converted to 2.0 with the tool that made them)' : ''}`);
  const token = fmiVersion === '2.0' ? root.attrs.guid : root.attrs.instantiationToken;
  if (!token) throw new FmuError(`modelDescription.xml: ${fmiVersion === '2.0' ? 'guid' : 'instantiationToken'} is missing`);
  const modelName = root.attrs.modelName;
  if (!modelName) throw new FmuError('modelDescription.xml: modelName is missing');
  const desc: FmuDescription = { fmiVersion, modelName, token, variables: [] };
  if (root.attrs.description) desc.description = root.attrs.description;
  if (root.attrs.generationTool) desc.generationTool = root.attrs.generationTool;
  const cs = child(root, 'CoSimulation');
  if (cs) {
    if (!cs.attrs.modelIdentifier) throw new FmuError('modelDescription.xml: CoSimulation has no modelIdentifier');
    desc.coSimulation = {
      modelIdentifier: cs.attrs.modelIdentifier,
      canGetAndSetFMUState: bool(fmiVersion === '2.0' ? cs.attrs.canGetAndSetFMUstate : cs.attrs.canGetAndSetFMUState),
      canHandleVariableCommunicationStepSize: bool(cs.attrs.canHandleVariableCommunicationStepSize),
    };
    const fixed = num(cs.attrs.fixedInternalStepSize, 'fixedInternalStepSize');
    if (fixed !== undefined && fixed > 0) desc.coSimulation.fixedInternalStepSize = fixed;
    if (fmiVersion === '3.0') desc.coSimulation.hasEventMode = bool(cs.attrs.hasEventMode);
  }
  const me = child(root, 'ModelExchange');
  if (me) desc.modelExchange = { modelIdentifier: me.attrs.modelIdentifier ?? '' };
  const de = child(root, 'DefaultExperiment');
  if (de) {
    const d: NonNullable<FmuDescription['defaultExperiment']> = {};
    for (const k of ['startTime', 'stopTime', 'tolerance', 'stepSize'] as const) {
      const x = num(de.attrs[k], `DefaultExperiment ${k}`);
      if (x !== undefined) d[k] = x;
    }
    desc.defaultExperiment = d;
  }
  // Units of declared types (FMI 2.0 SimpleType/Real, FMI 3.0 Float64Type and Float32Type).
  const declared = new Map<string, string>();
  for (const t of child(root, 'TypeDefinitions')?.children ?? []) {
    if (fmiVersion === '2.0' && t.name === 'SimpleType' && t.attrs.name) {
      const unit = child(t, 'Real')?.attrs.unit;
      if (unit) declared.set(t.attrs.name, unit);
    } else if ((t.name === 'Float64Type' || t.name === 'Float32Type') && t.attrs.name && t.attrs.unit) declared.set(t.attrs.name, t.attrs.unit);
  }
  const vars = child(root, 'ModelVariables')?.children ?? [];
  vars.forEach((el, i) => {
    const what = `variable ${i + 1}${el.attrs.name ? ` ("${el.attrs.name}")` : ''}`;
    let type: FmuVariableType;
    let typeEl: XmlElement;
    if (fmiVersion === '2.0') {
      if (el.name !== 'ScalarVariable') return;
      const t = el.children.find((c) => FMI2_TYPES.has(c.name));
      if (!t) throw new FmuError(`modelDescription.xml: ${what} has no type element (Real, Integer, Boolean, String or Enumeration)`);
      type = t.name as FmuVariableType;
      typeEl = t;
    } else {
      if (!FMI3_TYPES.has(el.name)) return;
      type = el.name as FmuVariableType;
      typeEl = el;
    }
    const name = el.attrs.name;
    if (!name) throw new FmuError(`modelDescription.xml: ${what} has no name`);
    const vr = Number(el.attrs.valueReference);
    if (!(Number.isInteger(vr) && vr >= 0 && vr <= 0xffffffff)) throw new FmuError(`modelDescription.xml: ${what} has no valid valueReference (${JSON.stringify(el.attrs.valueReference)})`);
    const causality = el.attrs.causality ?? 'local';
    const variability = el.attrs.variability ?? (fmiVersion === '2.0' ? 'continuous' : type === 'Float64' || type === 'Float32' ? 'continuous' : 'discrete');
    const fv: FmuVariable = { name, valueReference: vr, type, causality, variability };
    if (el.attrs.initial) fv.initial = el.attrs.initial;
    if (el.attrs.description) fv.description = el.attrs.description;
    const array = fmiVersion === '3.0' && el.children.some((c) => c.name === 'Dimension');
    if (array) fv.array = true;
    else {
      const raw = fmiVersion === '3.0' && type === 'String' ? child(el, 'Start')?.attrs.value : typeEl.attrs.start;
      const start = startOf(type, raw, what);
      if (start !== undefined) fv.start = start;
    }
    const unit = typeEl.attrs.unit ?? (typeEl.attrs.declaredType ? declared.get(typeEl.attrs.declaredType) : undefined);
    if (unit && (type === 'Real' || type === 'Float64' || type === 'Float32')) fv.unit = unit;
    desc.variables.push(fv);
  });
  return desc;
}

/** The kind of value openflow3d gives an FMU variable (or undefined when it cannot pass that type). */
export function cosimTypeOf(t: FmuVariableType): CosimType | undefined {
  switch (t) {
    case 'Real':
    case 'Float64':
    case 'Float32':
      return 'Float64';
    case 'Integer':
    case 'Enumeration':
    case 'Int8':
    case 'UInt8':
    case 'Int16':
    case 'UInt16':
    case 'Int32':
    case 'UInt32':
    case 'Int64':
    case 'UInt64':
      return 'Int64';
    case 'Boolean':
      return 'Boolean';
    default:
      return undefined; // String, Binary, Clock: not passed (see docs/cosim.md, limits)
  }
}

/** An FMU variable as a co-simulation variable: the name openflow3d uses, and the FMU's own. */
export interface FmuVariableBinding {
  /** The name in the co-simulation model (the FMU's, or made safe; see `FmuCosimModel.renamed`). */
  name: string;
  /** The FMU's variable. */
  fmu: FmuVariable;
}

/** An FMU's variables as a co-simulation model description. */
export interface FmuCosimModel {
  model: CosimModel;
  /** Each co-simulation variable and the FMU variable behind it, in the model's order. */
  bindings: FmuVariableBinding[];
  /** FMU variable names that had to change to be valid co-simulation names: FMU name → name used. */
  renamed: Record<string, string>;
  /** FMU variables left out, with why (a type openflow3d does not pass, an array, a local not asked for...). */
  skipped: { name: string; why: string }[];
}

const SAFE = /^[A-Za-z_][A-Za-z0-9_.\-[\]]*$/;

/**
 * Turn an FMU's description into a co-simulation model. By default its
 * inputs, outputs and parameters are shared; `variables` picks FMU variables
 * by name instead (locals and calculated parameters can then be read, as
 * outputs). Names that are not valid co-simulation names (`der(x)`, spaces)
 * are made safe and listed in `renamed`.
 */
export function fmuCosimModel(desc: FmuDescription, opts: { variables?: readonly string[] } = {}): FmuCosimModel {
  const cs = desc.coSimulation;
  const pick = opts.variables ? new Set(opts.variables) : undefined;
  if (pick) {
    const known = new Set(desc.variables.map((v) => v.name));
    const unknown = [...pick].filter((n) => !known.has(n));
    if (unknown.length) throw new FmuError(`${desc.modelName}: no variable ${unknown.map((n) => JSON.stringify(n)).join(', ')} in the FMU`);
  }
  const bindings: FmuVariableBinding[] = [];
  const renamed: Record<string, string> = {};
  const skipped: { name: string; why: string }[] = [];
  const used = new Set<string>();
  const variables: CosimVariable[] = [];
  for (const fv of desc.variables) {
    const shared = fv.causality === 'input' || fv.causality === 'output' || fv.causality === 'parameter';
    // Locals and the rest are not listed as skipped: there can be thousands.
    if (pick ? !pick.has(fv.name) : !shared) continue;
    const type = cosimTypeOf(fv.type);
    if (!type) {
      skipped.push({ name: fv.name, why: `${fv.type} variables are not passed` });
      continue;
    }
    if (fv.array) {
      skipped.push({ name: fv.name, why: 'arrays are not passed' });
      continue;
    }
    if (fv.causality === 'independent') {
      skipped.push({ name: fv.name, why: 'the independent variable (time) is the master clock' });
      continue;
    }
    if (fv.causality === 'structuralParameter') {
      skipped.push({ name: fv.name, why: 'structural parameters are not set' });
      continue;
    }
    if (variables.length >= COSIM_LIMITS.maxVariables) {
      skipped.push({ name: fv.name, why: `more than ${COSIM_LIMITS.maxVariables} variables` });
      continue;
    }
    let name = fv.name;
    if (!SAFE.test(name) || name.length > COSIM_LIMITS.maxName || used.has(name)) {
      const base = (fv.name.replace(/[^A-Za-z0-9_.\-[\]]/g, '_').replace(/^([^A-Za-z_])/, '_$1') || '_').slice(0, COSIM_LIMITS.maxName - 8);
      name = base;
      for (let k = 2; used.has(name) || desc.variables.some((o) => o !== fv && o.name === name); k++) name = `${base}_${k}`;
      renamed[fv.name] = name;
    }
    used.add(name);
    const cv: CosimVariable = { name, type, causality: 'output' };
    if (fv.causality === 'input' || fv.causality === 'parameter') {
      cv.causality = fv.causality;
      let vb = fv.variability as CosimVariability;
      if (fv.causality === 'parameter' && vb !== 'fixed' && vb !== 'tunable') vb = 'fixed';
      if (fv.causality === 'input' && vb !== 'discrete' && vb !== 'continuous') vb = type === 'Float64' ? 'continuous' : 'discrete';
      if (vb === 'continuous' && type !== 'Float64') vb = 'discrete';
      cv.variability = vb;
      cv.start = (fv.start !== undefined && typeof fv.start !== 'string' ? fv.start : type === 'Boolean' ? false : 0) as CosimValue;
    } else {
      // Outputs, and locals or calculated parameters read as outputs.
      const vb = fv.variability === 'constant' ? 'constant' : type === 'Float64' && fv.variability === 'continuous' ? 'continuous' : 'discrete';
      cv.variability = vb;
      if (vb === 'constant' && fv.start !== undefined && typeof fv.start !== 'string') cv.start = fv.start;
    }
    if (type === 'Int64' && typeof cv.start === 'number' && !Number.isSafeInteger(cv.start)) cv.start = 0;
    if (fv.unit && fv.unit.trim() && fv.unit.length <= 64 && type === 'Float64') cv.unit = fv.unit;
    if (fv.description) cv.description = fv.description.slice(0, COSIM_LIMITS.maxDescription);
    variables.push(cv);
    bindings.push({ name, fmu: fv });
  }
  const model: CosimModel = {
    cosim: 1,
    name: desc.modelName.slice(0, COSIM_LIMITS.maxName),
    capabilities: { canGetAndSetState: cs?.canGetAndSetFMUState === true, mightReturnEarly: false },
    variables,
  };
  if (desc.description) model.description = desc.description.slice(0, COSIM_LIMITS.maxDescription);
  if (cs?.fixedInternalStepSize) model.capabilities!.fixedInternalStepSize = cs.fixedInternalStepSize;
  const step = desc.defaultExperiment?.stepSize;
  if (step !== undefined && step > 0) model.stepSize = step;
  return { model: assertCosimModel(model), bindings, renamed, skipped };
}

/** The process's platform as FMI names it, from Node's `process.platform` and `process.arch`. */
export interface FmuPlatform {
  /** FMI 3.0 folder name, such as "aarch64-darwin". Undefined on a platform FMI names no folder for. */
  fmi3?: string;
  /** FMI 2.0 folder name, such as "darwin64". */
  fmi2?: string;
  /** The shared library's extension: ".so", ".dylib" or ".dll". */
  extension: string;
}

/** FMI's names for a platform (`process.platform`, `process.arch`). */
export function fmuPlatform(platform: string, arch: string): FmuPlatform {
  const os = platform === 'darwin' ? 'darwin' : platform === 'win32' ? 'windows' : platform === 'linux' ? 'linux' : undefined;
  const cpu = arch === 'x64' ? 'x86_64' : arch === 'arm64' ? 'aarch64' : arch === 'ia32' ? 'x86' : undefined;
  const extension = platform === 'darwin' ? '.dylib' : platform === 'win32' ? '.dll' : '.so';
  const out: FmuPlatform = { extension };
  if (os && cpu) out.fmi3 = `${cpu}-${os}`;
  // FMI 2.0 names only darwin64, linux32/64 and win32/64; Apple silicon builds use darwin64 too.
  if (platform === 'darwin' && (arch === 'x64' || arch === 'arm64')) out.fmi2 = 'darwin64';
  else if (platform === 'linux' && arch === 'x64') out.fmi2 = 'linux64';
  else if (platform === 'linux' && arch === 'ia32') out.fmi2 = 'linux32';
  else if (platform === 'win32' && arch === 'x64') out.fmi2 = 'win64';
  else if (platform === 'win32' && arch === 'ia32') out.fmi2 = 'win32';
  return out;
}
