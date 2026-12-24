/** JSON Schemas of the areas files (written to schema/ by scripts/gen-scenarios.mjs). */
import { AREA_LIMITS } from './areas.js';
import { MAX_VALUES_PER_MESSAGE } from './live.js';

const id = { type: 'string', minLength: 1, maxLength: AREA_LIMITS.maxIdLength };

export const areasJsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://davidscotttufts.github.io/openflow3d/schema/areas-v1.json',
  title: 'openflow3d areas',
  description: 'Areas on the plan with their figures and thresholds (docs/areas.md).',
  type: 'object',
  required: ['areas', 'list'],
  additionalProperties: false,
  properties: {
    $schema: { type: 'string' },
    areas: { const: 1 },
    name: { type: 'string' },
    list: {
      type: 'array',
      maxItems: AREA_LIMITS.maxAreas,
      items: {
        type: 'object',
        required: ['id', 'polygon'],
        additionalProperties: false,
        properties: {
          id,
          name: { type: 'string' },
          polygon: { type: 'array', minItems: 3, maxItems: AREA_LIMITS.maxCorners, items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: '[x, z] metres' } },
          color: { type: 'string', description: 'CSS colour.' },
          figures: {
            type: 'object',
            maxProperties: AREA_LIMITS.maxFigures,
            additionalProperties: {
              type: 'object',
              additionalProperties: false,
              properties: {
                label: { type: 'string' },
                unit: { type: 'string' },
                better: { enum: ['higher', 'lower'], description: 'Default higher.' },
                good: { type: 'number', description: 'At or past this (the better way) the figure is good.' },
                bad: { type: 'number', description: 'Past this (the worse way) the figure is bad.' },
                staleAfter: { type: 'number', exclusiveMinimum: 0, description: 'Seconds; default 300.' },
              },
            },
          },
        },
      },
    },
  },
} as const;

export const areaFiguresJsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://davidscotttufts.github.io/openflow3d/schema/area-figures-v1.json',
  title: 'openflow3d area figures message',
  description: 'Figures for areas from any feed (docs/areas.md).',
  type: 'object',
  required: ['areaFigures', 'source', 'values'],
  additionalProperties: false,
  properties: {
    areaFigures: { const: 1 },
    source: { type: 'string', minLength: 1 },
    seq: { type: 'integer', minimum: 0 },
    values: {
      type: 'array',
      maxItems: MAX_VALUES_PER_MESSAGE,
      items: { type: 'object', required: ['area', 'figure', 't', 'value'], additionalProperties: false, properties: { area: { type: 'string' }, figure: { type: 'string' }, t: { type: 'number' }, value: { type: 'number' } } },
    },
  },
} as const;
