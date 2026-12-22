// The model description of a co-simulation participant: its variables
// (name, type, causality, variability, unit, start value) and, for an
// openflow3d participant, what each variable is bound to in the model. The
// layout follows FMI 3.0 Co-Simulation (modelDescription.xml) so it can be
// written out as one (`modelDescriptionXml`), but it is plain JSON.

/** The value types a variable can have (as in FMI 3.0). */
export type CosimType = 'Float64' | 'Int64' | 'Boolean' | 'String';
/** Who sets a variable: the master (input, parameter) or the participant (output). */
export type CosimCausality = 'input' | 'output' | 'parameter';
/** When a variable can change (as in FMI 3.0). */
export type CosimVariability = 'constant' | 'fixed' | 'tunable' | 'discrete' | 'continuous';
/** A variable's value: a number for Float64 and Int64, true or false, or text. */
export type CosimValue = number | boolean | string;

export const COSIM_TYPES: readonly CosimType[] = ['Float64', 'Int64', 'Boolean', 'String'];
export const COSIM_CAUSALITIES: readonly CosimCausality[] = ['input', 'output', 'parameter'];
export const COSIM_VARIABILITIES: readonly CosimVariability[] = ['constant', 'fixed', 'tunable', 'discrete', 'continuous'];

/** Sizes the model description and the messages are held to. */
export const COSIM_LIMITS = {
  /** Most variables in one model description. */
  maxVariables: 10_000,
  /** Longest variable or participant name, in characters. */
  maxName: 200,
  /** Longest String value, in characters. */
  maxString: 65_536,
  /** Longest description text, in characters. */
  maxDescription: 4_096,
} as const;

/** What a variable of an openflow3d participant reads or sets in the model. Give exactly one of the ids. */
export interface CosimBind {
  /** A conveyor track's id. Fields: speed, running, divert, loads, blocked, occupied, entered, lastLoad, lastLength, lastWidth, lastHeight, lastSpeed, radius. */
  track?: string;
  /** Anything that can fail (a node or a failure target such as "aisle1:lift"). Field: down. */
  equipment?: string;
  /** A source's id. Fields: rateFactor, count. */
  source?: string;
  /** A station's id. Fields: occupancy, down. */
  station?: string;
  /** A metrics counter's name (such as "sink.consumed"). No field. */
  counter?: string;
  /** A scenario KPI's name. No field. */
  kpi?: string;
  /** Which property of the thing (see each id). */
  field?: string;
  /** For `occupied`: metres along the track of the zone's middle. */
  at?: number;
  /** For `occupied`: the zone's length in metres. Default 0 (a photo-eye). */
  zone?: number;
}

/** One variable of a participant. */
export interface CosimVariable {
  /** Unique in the participant. Letters, digits, `.`, `_`, `-`, `[`, `]`. */
  name: string;
  type: CosimType;
  causality: CosimCausality;
  /** Default: "continuous" for a Float64 input or output, "discrete" for other inputs and outputs, "fixed" for parameters. */
  variability?: CosimVariability;
  /** Unit text such as "m/s"; values are never converted. */
  unit?: string;
  /** Initial value. Required for inputs and parameters. */
  start?: CosimValue;
  description?: string;
  /** FMI value reference. Default: the variable's place in the list, counting from 1. */
  valueReference?: number;
  /** Outputs only: a change of this output may end a step early, so the master can shorten its step to land on it. */
  earlyReturn?: boolean;
  /** openflow3d participants only: what the variable reads or sets in the model. */
  bind?: CosimBind;
}

/** What a participant can do (FMI 3.0 Co-Simulation capability flags). */
export interface CosimCapabilities {
  /** It can save and restore its state (`getState`, `setState`), so a master can roll it back. */
  canGetAndSetState?: boolean;
  /** It may end a step early when an output changes (`earlyReturn` variables). */
  mightReturnEarly?: boolean;
  /** Its own fixed internal step in seconds; step sizes must be whole multiples of it. */
  fixedInternalStepSize?: number;
}

/** A participant's model description (JSON; schema/cosim-model-v1.json). */
export interface CosimModel {
  $schema?: string;
  /** Format version: 1. */
  cosim: 1;
  /** The model's name (FMI modelName). */
  name: string;
  description?: string;
  /** Suggested communication step in seconds. */
  stepSize?: number;
  capabilities?: CosimCapabilities;
  variables: CosimVariable[];
}

/** One problem found in a model description. */
export interface CosimIssue {
  /** Where, as a JSON path (`$.variables[2].start`). */
  path: string;
  message: string;
}

/** Thrown by `assertCosimModel` with every problem found. */
export class CosimModelError extends Error {
  constructor(readonly issues: CosimIssue[]) {
    super(`co-simulation model description: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`);
    this.name = 'CosimModelError';
  }
}

/** The fields of each kind of bind: type, the causalities allowed, and the default unit. */
export const BIND_FIELDS: Readonly<Record<string, Readonly<Record<string, { type: CosimType; causality: readonly CosimCausality[]; unit?: string }>>>> = {
  track: {
    speed: { type: 'Float64', causality: ['input', 'output'], unit: 'm/s' },
    running: { type: 'Boolean', causality: ['input', 'output'] },
    divert: { type: 'Int64', causality: ['input', 'output'] },
    loads: { type: 'Int64', causality: ['output'] },
    blocked: { type: 'Boolean', causality: ['output'] },
    occupied: { type: 'Boolean', causality: ['output'] },
    entered: { type: 'Int64', causality: ['output'] },
    lastLoad: { type: 'Int64', causality: ['output'] },
    lastLength: { type: 'Float64', causality: ['output'], unit: 'm' },
    lastWidth: { type: 'Float64', causality: ['output'], unit: 'm' },
    lastHeight: { type: 'Float64', causality: ['output'], unit: 'm' },
    lastSpeed: { type: 'Float64', causality: ['output'], unit: 'm/s' },
    radius: { type: 'Float64', causality: ['output'], unit: 'm' },
  },
  equipment: { down: { type: 'Boolean', causality: ['input', 'output'] } },
  source: {
    rateFactor: { type: 'Float64', causality: ['input', 'output'] },
    count: { type: 'Int64', causality: ['output'] },
  },
  station: {
    occupancy: { type: 'Int64', causality: ['output'] },
    down: { type: 'Boolean', causality: ['output'] },
  },
  counter: { '': { type: 'Float64', causality: ['output'] } },
  kpi: { '': { type: 'Float64', causality: ['output'] } },
};
const BIND_KINDS = Object.keys(BIND_FIELDS);
const NAME = /^[A-Za-z_][A-Za-z0-9_.\-[\]]*$/;
const MODEL_KEYS = ['$schema', 'cosim', 'name', 'description', 'stepSize', 'capabilities', 'variables'];
const VAR_KEYS = ['name', 'type', 'causality', 'variability', 'unit', 'start', 'description', 'valueReference', 'earlyReturn', 'bind'];
const CAP_KEYS = ['canGetAndSetState', 'mightReturnEarly', 'fixedInternalStepSize'];
const BIND_KEYS = [...BIND_KINDS, 'field', 'at', 'zone'];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const show = (v: unknown): string => {
  const s = JSON.stringify(v);
  return s === undefined ? String(v) : s.length > 60 ? `${s.slice(0, 57)}...` : s;
};

/** The variability a variable has when it gives none. */
export function variabilityOf(v: Pick<CosimVariable, 'type' | 'causality' | 'variability'>): CosimVariability {
  if (v.variability) return v.variability;
  if (v.causality === 'parameter') return 'fixed';
  return v.type === 'Float64' ? 'continuous' : 'discrete';
}

/** Why `value` is not a valid value of `type`, or null when it is. */
export function checkValue(type: CosimType, value: unknown): string | null {
  switch (type) {
    case 'Float64':
      return typeof value === 'number' && Number.isFinite(value) ? null : `must be a finite number (Float64), got ${show(value)}`;
    case 'Int64':
      return typeof value === 'number' && Number.isSafeInteger(value) ? null : `must be a whole number (Int64, within ±2^53), got ${show(value)}`;
    case 'Boolean':
      return typeof value === 'boolean' ? null : `must be true or false (Boolean), got ${show(value)}`;
    case 'String':
      if (typeof value !== 'string') return `must be text (String), got ${show(value)}`;
      return value.length > COSIM_LIMITS.maxString ? `is ${value.length} characters long, more than ${COSIM_LIMITS.maxString}` : null;
  }
}

/**
 * Check a model description. Returns every problem found (an empty list when
 * it is valid): unknown keys, types, causality and variability that don't go
 * together (as FMI 3.0 says), missing start values, duplicate names and value
 * references, and binds that name no thing or an unknown field.
 */
export function validateCosimModel(input: unknown): CosimIssue[] {
  const issues: CosimIssue[] = [];
  const add = (path: string, message: string) => issues.push({ path, message });
  if (!isObj(input)) {
    add('$', `must be an object such as { "cosim": 1, "name": "cell", "variables": [] }, got ${show(input)}`);
    return issues;
  }
  for (const k of Object.keys(input)) if (!MODEL_KEYS.includes(k)) add(`$.${k}`, `unknown key; allowed: ${MODEL_KEYS.join(', ')}`);
  if (input.cosim !== 1) add('$.cosim', `must be 1 (the format version), got ${show(input.cosim)}`);
  if (typeof input.name !== 'string' || !input.name.trim()) add('$.name', `must be a non-empty string, got ${show(input.name)}`);
  else if (input.name.length > COSIM_LIMITS.maxName) add('$.name', `is longer than ${COSIM_LIMITS.maxName} characters`);
  if (input.description !== undefined && (typeof input.description !== 'string' || input.description.length > COSIM_LIMITS.maxDescription))
    add('$.description', `must be text of at most ${COSIM_LIMITS.maxDescription} characters`);
  if (input.stepSize !== undefined && !(typeof input.stepSize === 'number' && Number.isFinite(input.stepSize) && input.stepSize > 0)) add('$.stepSize', `must be a number of seconds > 0, got ${show(input.stepSize)}`);
  if (input.capabilities !== undefined) {
    if (!isObj(input.capabilities)) add('$.capabilities', `must be an object, got ${show(input.capabilities)}`);
    else {
      const c = input.capabilities;
      for (const k of Object.keys(c)) if (!CAP_KEYS.includes(k)) add(`$.capabilities.${k}`, `unknown key; allowed: ${CAP_KEYS.join(', ')}`);
      for (const k of ['canGetAndSetState', 'mightReturnEarly']) if (c[k] !== undefined && typeof c[k] !== 'boolean') add(`$.capabilities.${k}`, `must be true or false, got ${show(c[k])}`);
      if (c.fixedInternalStepSize !== undefined && !(typeof c.fixedInternalStepSize === 'number' && Number.isFinite(c.fixedInternalStepSize) && c.fixedInternalStepSize > 0))
        add('$.capabilities.fixedInternalStepSize', `must be a number of seconds > 0, got ${show(c.fixedInternalStepSize)}`);
    }
  }
  if (!Array.isArray(input.variables)) {
    add('$.variables', `must be a list of variables, got ${show(input.variables)}`);
    return issues;
  }
  if (input.variables.length > COSIM_LIMITS.maxVariables) {
    add('$.variables', `has ${input.variables.length} variables, more than ${COSIM_LIMITS.maxVariables}`);
    return issues;
  }
  const names = new Map<string, number>();
  const refs = new Map<number, number>();
  input.variables.forEach((v: unknown, i: number) => {
    const at = `$.variables[${i}]`;
    if (!isObj(v)) {
      add(at, `must be an object with name, type and causality, got ${show(v)}`);
      return;
    }
    for (const k of Object.keys(v)) if (!VAR_KEYS.includes(k)) add(`${at}.${k}`, `unknown key; allowed: ${VAR_KEYS.join(', ')}`);
    const name = v.name;
    if (typeof name !== 'string' || !NAME.test(name)) add(`${at}.name`, `must start with a letter or _ and hold only letters, digits, . _ - [ ], got ${show(name)}`);
    else if (name.length > COSIM_LIMITS.maxName) add(`${at}.name`, `is longer than ${COSIM_LIMITS.maxName} characters`);
    else if (names.has(name)) add(`${at}.name`, `"${name}" is used twice (also variables[${names.get(name)}])`);
    else names.set(name, i);
    const type = v.type as CosimType;
    const typeOk = COSIM_TYPES.includes(type);
    if (!typeOk) add(`${at}.type`, `must be one of ${COSIM_TYPES.join(', ')}, got ${show(v.type)}`);
    const causality = v.causality as CosimCausality;
    const causalityOk = COSIM_CAUSALITIES.includes(causality);
    if (!causalityOk) add(`${at}.causality`, `must be one of ${COSIM_CAUSALITIES.join(', ')}, got ${show(v.causality)}`);
    if (v.variability !== undefined && !COSIM_VARIABILITIES.includes(v.variability as CosimVariability)) add(`${at}.variability`, `must be one of ${COSIM_VARIABILITIES.join(', ')}, got ${show(v.variability)}`);
    else if (typeOk && causalityOk) {
      const vb = variabilityOf({ type, causality, variability: v.variability as CosimVariability | undefined });
      if (vb === 'continuous' && type !== 'Float64') add(`${at}.variability`, `"continuous" is for Float64 only (FMI 3.0); use "discrete" for ${type}`);
      if (causality === 'parameter' && vb !== 'fixed' && vb !== 'tunable') add(`${at}.variability`, `a parameter is "fixed" or "tunable", got "${vb}"`);
      if (causality === 'input' && vb !== 'discrete' && vb !== 'continuous') add(`${at}.variability`, `an input is "discrete" or "continuous", got "${vb}"`);
      if (causality === 'output' && (vb === 'fixed' || vb === 'tunable')) add(`${at}.variability`, `an output is "constant", "discrete" or "continuous", got "${vb}"`);
    }
    if (typeOk) {
      if (v.start !== undefined) {
        const why = checkValue(type, v.start);
        if (why) add(`${at}.start`, why);
      } else if (causality === 'input' || causality === 'parameter') add(`${at}.start`, `an ${causality === 'input' ? 'input' : 'parameter'} needs a start value (FMI 3.0)`);
    }
    if (v.unit !== undefined && (typeof v.unit !== 'string' || !v.unit.trim() || v.unit.length > 64)) add(`${at}.unit`, `must be a short non-empty string such as "m/s", got ${show(v.unit)}`);
    if (v.description !== undefined && (typeof v.description !== 'string' || v.description.length > COSIM_LIMITS.maxDescription)) add(`${at}.description`, `must be text of at most ${COSIM_LIMITS.maxDescription} characters`);
    if (v.valueReference !== undefined) {
      if (!(typeof v.valueReference === 'number' && Number.isInteger(v.valueReference) && v.valueReference >= 0 && v.valueReference <= 0xffffffff))
        add(`${at}.valueReference`, `must be a whole number from 0 to 4294967295, got ${show(v.valueReference)}`);
    }
    const vr = typeof v.valueReference === 'number' ? v.valueReference : i + 1;
    if (refs.has(vr)) add(`${at}.valueReference`, `${vr} is also the value reference of variables[${refs.get(vr)}]`);
    else refs.set(vr, i);
    if (v.earlyReturn !== undefined) {
      if (typeof v.earlyReturn !== 'boolean') add(`${at}.earlyReturn`, `must be true or false, got ${show(v.earlyReturn)}`);
      else if (v.earlyReturn && causality !== 'output') add(`${at}.earlyReturn`, 'is for outputs only');
    }
    if (v.bind !== undefined) checkBind(v.bind, `${at}.bind`, typeOk ? type : undefined, causalityOk ? causality : undefined, add);
  });
  return issues;
}

function checkBind(b: unknown, at: string, type: CosimType | undefined, causality: CosimCausality | undefined, add: (p: string, m: string) => void): void {
  if (!isObj(b)) {
    add(at, `must be an object such as { "track": "curve", "field": "speed" }, got ${show(b)}`);
    return;
  }
  for (const k of Object.keys(b)) if (!BIND_KEYS.includes(k)) add(`${at}.${k}`, `unknown key; allowed: ${BIND_KEYS.join(', ')}`);
  const kinds = BIND_KINDS.filter((k) => b[k] !== undefined);
  if (kinds.length !== 1) {
    add(at, `give exactly one of ${BIND_KINDS.join(', ')}${kinds.length ? ` (got ${kinds.join(' and ')})` : ''}`);
    return;
  }
  const kind = kinds[0] as string;
  if (typeof b[kind] !== 'string' || !(b[kind] as string).trim()) add(`${at}.${kind}`, `must be a non-empty id or name, got ${show(b[kind])}`);
  const fields = BIND_FIELDS[kind] as Record<string, { type: CosimType; causality: readonly CosimCausality[] }>;
  const field = b.field === undefined ? '' : b.field;
  const spec = typeof field === 'string' ? fields[field] : undefined;
  if (!spec) {
    const names = Object.keys(fields).filter((f) => f);
    add(`${at}.field`, names.length ? `must be one of ${names.join(', ')} for a ${kind}, got ${show(b.field)}` : `a ${kind} takes no field, got ${show(b.field)}`);
    return;
  }
  if (type && spec.type !== type) add(at, `${kind} ${field ? `field "${field}"` : 'value'} is ${spec.type}, but the variable's type is ${type}`);
  if (causality && !spec.causality.includes(causality)) add(at, `${kind} ${field ? `field "${field}"` : 'value'} can only be ${spec.causality.map((c) => `an ${c}`).join(' or ')}, not ${causality === 'input' ? 'an input' : causality === 'output' ? 'an output' : 'a parameter'}`);
  if (field === 'occupied') {
    if (!(typeof b.at === 'number' && Number.isFinite(b.at) && b.at >= 0)) add(`${at}.at`, `"occupied" needs at: metres along the track, 0 or more, got ${show(b.at)}`);
    if (b.zone !== undefined && !(typeof b.zone === 'number' && Number.isFinite(b.zone) && b.zone >= 0)) add(`${at}.zone`, `must be metres, 0 or more, got ${show(b.zone)}`);
  } else {
    if (b.at !== undefined) add(`${at}.at`, 'is only for the "occupied" field');
    if (b.zone !== undefined) add(`${at}.zone`, 'is only for the "occupied" field');
  }
}

/** Check a model description and return it typed; throws `CosimModelError` listing every problem. */
export function assertCosimModel(input: unknown): CosimModel {
  const issues = validateCosimModel(input);
  if (issues.length) throw new CosimModelError(issues);
  return input as CosimModel;
}

/** A variable's FMI value reference (its own, or its place in the list counting from 1). */
export function valueReferenceOf(model: CosimModel, index: number): number {
  return model.variables[index]?.valueReference ?? index + 1;
}
