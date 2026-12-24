/** JSON Schemas of the building files (written to schema/ by scripts/gen-scenarios.mjs). */
import { BUILDING_LIMITS, SENSOR_KINDS } from './model.js';
import { MAX_READINGS_PER_MESSAGE } from './rules.js';

const value = { type: ['number', 'string', 'boolean'] };

export const buildingJsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://davidscotttufts.github.io/openflow3d/schema/building-v1.json',
  title: 'openflow3d building sensors and rules',
  description: 'A building\'s sensors and rules over them (docs/building.md).',
  type: 'object',
  required: ['building', 'sensors', 'rules'],
  additionalProperties: false,
  $defs: {
    condition: {
      oneOf: [
        { type: 'object', required: ['sensor', 'is'], additionalProperties: false, properties: { sensor: { type: 'string' }, is: value } },
        { type: 'object', required: ['sensor', 'above'], additionalProperties: false, properties: { sensor: { type: 'string' }, above: { type: 'number' } } },
        { type: 'object', required: ['sensor', 'below'], additionalProperties: false, properties: { sensor: { type: 'string' }, below: { type: 'number' } } },
        { type: 'object', required: ['all'], additionalProperties: false, properties: { all: { type: 'array', minItems: 1, items: { $ref: '#/$defs/condition' } } } },
        { type: 'object', required: ['any'], additionalProperties: false, properties: { any: { type: 'array', minItems: 1, items: { $ref: '#/$defs/condition' } } } },
        { type: 'object', required: ['not'], additionalProperties: false, properties: { not: { $ref: '#/$defs/condition' } } },
        { type: 'object', required: ['for', 'when'], additionalProperties: false, properties: { for: { type: 'number', exclusiveMinimum: 0, description: 'Seconds the condition must hold without a break.' }, when: { $ref: '#/$defs/condition' } } },
      ],
    },
  },
  properties: {
    $schema: { type: 'string' },
    building: { const: 1 },
    name: { type: 'string' },
    sensors: {
      type: 'object',
      maxProperties: BUILDING_LIMITS.maxSensors,
      additionalProperties: {
        type: 'object',
        required: ['kind'],
        additionalProperties: false,
        properties: {
          kind: { enum: [...SENSOR_KINDS] },
          name: { type: 'string' },
          position: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
          states: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
          unit: { type: 'string' },
        },
      },
    },
    rules: {
      type: 'array',
      maxItems: BUILDING_LIMITS.maxRules,
      items: {
        type: 'object',
        required: ['id', 'when', 'alert'],
        additionalProperties: false,
        properties: {
          id: { type: 'string', minLength: 1, maxLength: BUILDING_LIMITS.maxIdLength },
          name: { type: 'string' },
          when: { $ref: '#/$defs/condition' },
          alert: { type: 'object', required: ['level', 'text'], additionalProperties: false, properties: { level: { enum: ['info', 'warning', 'critical'] }, text: { type: 'string', minLength: 1 } } },
          wasteKW: { type: 'number', minimum: 0, description: 'Power wasted while the alert stands, kW.' },
        },
      },
    },
  },
} as const;

export const buildingReadingsJsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://davidscotttufts.github.io/openflow3d/schema/building-readings-v1.json',
  title: 'openflow3d building readings message',
  description: 'Sensor readings for building rules (docs/building.md).',
  type: 'object',
  required: ['buildingReadings', 'source', 'readings'],
  additionalProperties: false,
  properties: {
    buildingReadings: { const: 1 },
    source: { type: 'string', minLength: 1 },
    seq: { type: 'integer', minimum: 0 },
    readings: { type: 'array', maxItems: MAX_READINGS_PER_MESSAGE, items: { type: 'object', required: ['sensor', 't', 'value'], additionalProperties: false, properties: { sensor: { type: 'string' }, t: { type: 'number' }, value } } },
  },
} as const;
