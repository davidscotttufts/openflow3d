// The JSON Schema of a co-simulation model description
// (schema/cosim-model-v1.json, written by `npm run scenarios`).
// `validateCosimModel` checks more than a schema can (type and causality
// together, unique names and value references, bind fields); keep the two in step.
import { BIND_FIELDS, COSIM_CAUSALITIES, COSIM_LIMITS, COSIM_TYPES, COSIM_VARIABILITIES } from './model.js';

const value = { oneOf: [{ type: 'number' }, { type: 'boolean' }, { type: 'string', maxLength: COSIM_LIMITS.maxString }] };
const kinds = Object.keys(BIND_FIELDS);
const fields = [...new Set(kinds.flatMap((k) => Object.keys(BIND_FIELDS[k] as object)).filter((f) => f))];

export const cosimModelJsonSchema: Record<string, unknown> = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/davidscotttufts/openflow3d/schema/cosim-model-v1.json',
  title: 'openflow3d co-simulation model description',
  description: 'A co-simulation participant\'s variables, laid out as in FMI 3.0 Co-Simulation; for openflow3d participants each variable says what it reads or sets in the model (`bind`). Experimental (v1.x). Times in seconds, distances in metres.',
  type: 'object',
  required: ['cosim', 'name', 'variables'],
  additionalProperties: false,
  properties: {
    $schema: { type: 'string' },
    cosim: { const: 1 },
    name: { type: 'string', minLength: 1, maxLength: COSIM_LIMITS.maxName },
    description: { type: 'string', maxLength: COSIM_LIMITS.maxDescription },
    stepSize: { type: 'number', exclusiveMinimum: 0, description: 'Suggested communication step, seconds.' },
    capabilities: {
      type: 'object',
      additionalProperties: false,
      properties: {
        canGetAndSetState: { type: 'boolean' },
        mightReturnEarly: { type: 'boolean' },
        fixedInternalStepSize: { type: 'number', exclusiveMinimum: 0 },
      },
    },
    variables: {
      type: 'array',
      maxItems: COSIM_LIMITS.maxVariables,
      items: {
        type: 'object',
        required: ['name', 'type', 'causality'],
        additionalProperties: false,
        properties: {
          name: { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_.\\-\\[\\]]*$', maxLength: COSIM_LIMITS.maxName },
          type: { enum: COSIM_TYPES },
          causality: { enum: COSIM_CAUSALITIES },
          variability: { enum: COSIM_VARIABILITIES, description: 'Default: continuous for a Float64 input or output, discrete for other inputs and outputs, fixed for parameters.' },
          unit: { type: 'string', minLength: 1, maxLength: 64 },
          start: { ...value, description: 'Required for inputs and parameters.' },
          description: { type: 'string', maxLength: COSIM_LIMITS.maxDescription },
          valueReference: { type: 'integer', minimum: 0, maximum: 4294967295 },
          earlyReturn: { type: 'boolean', description: 'Outputs only: a change may end a step early.' },
          bind: {
            type: 'object',
            description: 'openflow3d participants only: exactly one of track, equipment, source, station, counter, kpi.',
            additionalProperties: false,
            minProperties: 1,
            properties: {
              ...Object.fromEntries(kinds.map((k) => [k, { type: 'string', minLength: 1 }])),
              field: { enum: fields },
              at: { type: 'number', minimum: 0, description: 'For "occupied": metres along the track.' },
              zone: { type: 'number', minimum: 0, description: 'For "occupied": zone length, metres.' },
            },
          },
        },
      },
    },
  },
};
