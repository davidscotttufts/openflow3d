// The JSON Schema of a facility capacity file (schema/capacity-curve-v1.json,
// written by `npm run scenarios`), and a small checker of the parts of JSON
// Schema it uses, so a file is read against the same schema it is documented by.

const num = { type: 'number' } as const;
const numOrNull = { type: ['number', 'null'] } as const;
const str = { type: 'string' } as const;
const strOrNull = { type: ['string', 'null'] } as const;

/** One row: one staffing option at one volume. The CSV has the same fields, in snake_case. */
const row = {
  type: 'object',
  additionalProperties: false,
  required: ['option', 'staffing', 'shift', 'headcount', 'volume', 'throughput', 'throughputLow', 'throughputHigh', 'serviceLevel', 'serviceLevelLow', 'serviceLevelHigh', 'leadTimeMean', 'leadTimeP95', 'bindingResource', 'bindingUtilisation', 'labourHoursPerHour', 'labourCostPerHour', 'fixedCostPerHour', 'costPerHour', 'costPerUnit', 'costPerUnitLow', 'costPerUnitHigh', 'keepsUp', 'meetsService', 'feasible', 'envelope', 'knee', 'optionBinding'],
  properties: {
    option: { ...str, description: 'Staffing option: "pickers=4", with " @ <shift pattern>" when there is one.' },
    staffing: { ...str, description: 'People per staffed crew or station: "pickers=4,packers=2".' },
    shift: { ...strOrNull, description: 'Shift pattern name, or null for the crews\' own shifts.' },
    headcount: { type: 'integer', minimum: 1, description: 'People in the staffed crews and stations together.' },
    volume: { ...num, exclusiveMinimum: 0, description: 'Offered volume, units per hour.' },
    throughput: { ...num, minimum: 0, description: 'Mean units finished per hour over the seeds.' },
    throughputLow: { ...numOrNull, description: 'Lower end of its confidence interval (null with one seed).' },
    throughputHigh: numOrNull,
    serviceLevel: { ...num, minimum: 0, maximum: 1, description: 'Mean share of units finished within the target time.' },
    serviceLevelLow: numOrNull,
    serviceLevelHigh: numOrNull,
    leadTimeMean: { ...numOrNull, description: 'Mean lead time, seconds (null when nothing finished).' },
    leadTimeP95: { ...numOrNull, description: '95th percentile of lead time, seconds, averaged over the seeds.' },
    bindingResource: { ...strOrNull, description: 'The busiest resource at this point.' },
    bindingUtilisation: { ...num, minimum: 0, maximum: 1 },
    labourHoursPerHour: { ...num, minimum: 0, description: 'Paid hours of the staffed people per hour of operation.' },
    labourCostPerHour: { ...numOrNull, description: 'From the cost inputs; null without them.' },
    fixedCostPerHour: numOrNull,
    costPerHour: numOrNull,
    costPerUnit: { ...numOrNull, description: 'Mean over the seeds of cost over units finished.' },
    costPerUnitLow: numOrNull,
    costPerUnitHigh: numOrNull,
    keepsUp: { type: 'boolean', description: 'Throughput at least keepUp × volume.' },
    meetsService: { type: 'boolean', description: 'Service level at least the target.' },
    feasible: { type: 'boolean', description: 'Both.' },
    envelope: { type: 'boolean', description: 'The feasible option with the fewest people (then lowest cost) at this volume: the rows a network model reads.' },
    knee: { ...numOrNull, description: 'The option\'s knee: the highest volume it keeps up with.' },
    optionBinding: { ...strOrNull, description: 'The option\'s binding resource: busiest at the first volume past the knee.' },
  },
} as const;

/** JSON Schema of a facility capacity file. */
export const capacityCurveJsonSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'https://davidscotttufts.github.io/openflow3d/schema/capacity-curve-v1.json',
  title: 'openflow3d facility capacity curve',
  description: 'Throughput, service level, lead time, labour and cost of one building over offered volume and staffing, for network-planning tools. See docs/network.md.',
  type: 'object',
  additionalProperties: false,
  required: ['capacityCurve', 'metadata', 'rows', 'bands'],
  properties: {
    $schema: str,
    capacityCurve: { const: 1, description: 'Format version.' },
    metadata: {
      type: 'object',
      additionalProperties: false,
      required: ['engine', 'engineVersion', 'scenarioDigest', 'operationsDigest', 'name', 'unit', 'seeds', 'duration', 'warmup', 'level', 'keepUp', 'targetTime', 'serviceLevel', 'leadTime', 'demand', 'mix', 'staff', 'shifts', 'costs', 'assumptions'],
      properties: {
        engine: { const: 'openflow3d' },
        engineVersion: str,
        scenarioDigest: { ...str, description: 'SHA-256 of the scenario as canonical JSON.' },
        operationsDigest: strOrNull,
        name: strOrNull,
        unit: { ...str, description: 'What is counted: "order", "load", or the name given.' },
        seeds: { type: 'array', items: { type: 'integer', minimum: 0 } },
        duration: num,
        warmup: num,
        level: { enum: [0.9, 0.95, 0.99] },
        keepUp: num,
        targetTime: { ...num, description: 'Seconds a unit should be done within.' },
        serviceLevel: { ...num, description: 'Share within targetTime that counts as meeting service.' },
        leadTime: { type: 'array', items: str },
        demand: {
          type: 'array',
          items: { type: 'object', additionalProperties: false, required: ['id', 'kind', 'baseline', 'scaled'], properties: { id: str, kind: str, baseline: num, scaled: { type: 'boolean' } } },
        },
        bookings: {
          type: 'object',
          additionalProperties: false,
          required: ['trucks', 'orders', 'scaled'],
          description: "The operations file's booked trucks and listed orders, and whether they were scaled with the volume. Only when it has some.",
          properties: { trucks: { type: 'integer', minimum: 0 }, orders: { type: 'integer', minimum: 0 }, scaled: { type: 'boolean' } },
        },
        mix: { type: ['object', 'null'], additionalProperties: num },
        staff: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'type'], properties: { id: str, type: { enum: ['crew', 'station'] } } } },
        shifts: {
          type: ['array', 'null'],
          items: { type: 'object', additionalProperties: false, required: ['name', 'shifts'], properties: { name: str, shifts: { type: 'array', items: { type: 'array', items: num } } } },
        },
        costs: {
          type: ['object', 'null'],
          additionalProperties: false,
          required: ['labourPerHour', 'source'],
          description: 'Cost inputs as the user gave them: not figures of the model.',
          properties: { labourPerHour: { type: ['number', 'object'], additionalProperties: num }, fixedPerHour: num, currency: str, source: { const: 'input' } },
        },
        assumptions: { type: 'array', items: str },
      },
    },
    rows: { type: 'array', items: row },
    bands: {
      type: 'array',
      description: 'Piecewise-linear capacity and cost per unit by volume band, from the envelope rows: in (volumeFrom, volumeTo] staff as `option`.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['volumeFrom', 'volumeTo', 'option', 'headcount', 'throughputTo', 'costPerUnitFrom', 'costPerUnitTo', 'labourHoursPerHour'],
        properties: { volumeFrom: num, volumeTo: num, option: str, headcount: { type: 'integer' }, throughputTo: num, costPerUnitFrom: numOrNull, costPerUnitTo: numOrNull, labourHoursPerHour: num },
      },
    },
  },
} as const;

type Schema = { type?: string | readonly string[]; const?: unknown; enum?: readonly unknown[]; required?: readonly string[]; properties?: Record<string, Schema>; additionalProperties?: boolean | Schema; items?: Schema; minimum?: number; maximum?: number; exclusiveMinimum?: number };

const typeOf = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' ? (Number.isInteger(v) ? 'integer' : 'number') : typeof v);

/** Problems of `value` against the parts of JSON Schema this file uses, each with its path. */
export function schemaIssues(schema: Schema, value: unknown, path = '$'): string[] {
  const out: string[] = [];
  if (schema.const !== undefined && value !== schema.const) out.push(`${path}: must be ${JSON.stringify(schema.const)}, not ${JSON.stringify(value)}`);
  if (schema.enum && !schema.enum.includes(value)) out.push(`${path}: must be one of ${schema.enum.map((x) => JSON.stringify(x)).join(', ')}, not ${JSON.stringify(value)}`);
  if (schema.type) {
    const types = typeof schema.type === 'string' ? [schema.type] : schema.type;
    const t = typeOf(value);
    if (!types.includes(t) && !(t === 'integer' && types.includes('number'))) {
      out.push(`${path}: must be ${types.join(' or ')}, not ${t === 'integer' ? 'number' : t}${t === 'number' && types.includes('integer') ? ` (${String(value)} is not whole)` : ''}`);
      return out;
    }
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) out.push(`${path}: must be a finite number`);
    if (schema.minimum !== undefined && value < schema.minimum) out.push(`${path}: must be at least ${schema.minimum}, not ${value}`);
    if (schema.maximum !== undefined && value > schema.maximum) out.push(`${path}: must be at most ${schema.maximum}, not ${value}`);
    if (schema.exclusiveMinimum !== undefined && !(value > schema.exclusiveMinimum)) out.push(`${path}: must be more than ${schema.exclusiveMinimum}, not ${value}`);
  }
  if (Array.isArray(value) && schema.items) value.forEach((v, i) => out.push(...schemaIssues(schema.items!, v, `${path}[${i}]`)));
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const o = value as Record<string, unknown>;
    for (const k of schema.required ?? []) if (!(k in o)) out.push(`${path}: ${k} is missing`);
    for (const [k, v] of Object.entries(o)) {
      const p = schema.properties?.[k];
      if (p) out.push(...schemaIssues(p, v, `${path}.${k}`));
      else if (schema.additionalProperties === false) out.push(`${path}: unknown key "${k}"`);
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') out.push(...schemaIssues(schema.additionalProperties, v, `${path}.${k}`));
    }
  }
  return out;
}
