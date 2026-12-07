/** JSON Schema (2020-12) for scenario files, for editor completion and checks. */
const dist = {
  description: 'Seconds (or a count): a number, or a distribution object.',
  oneOf: [
    { type: 'number', minimum: 0 },
    { type: 'object', required: ['const'], properties: { const: { type: 'number' } }, additionalProperties: false },
    { type: 'object', required: ['uniform'], properties: { uniform: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } }, additionalProperties: false },
    { type: 'object', required: ['exp'], properties: { exp: { type: 'number', minimum: 0 } }, additionalProperties: false },
    { type: 'object', required: ['normal'], properties: { normal: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } }, additionalProperties: false },
    { type: 'object', required: ['triangular'], properties: { triangular: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 } }, additionalProperties: false },
    { type: 'object', required: ['lognormal'], properties: { lognormal: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } }, additionalProperties: false },
    { type: 'object', required: ['choice'], properties: { choice: { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } } }, additionalProperties: false },
  ],
};
const point = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '[x, y, z] in metres, y up' };
const rate = {
  description: 'Per hour: a number, or a daily profile of [hour, per hour] points.',
  oneOf: [{ type: 'number', minimum: 0 }, { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }, minItems: 1 }],
};
const load = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string' },
    length: { type: 'number', exclusiveMinimum: 0 },
    width: { type: 'number', exclusiveMinimum: 0 },
    height: { type: 'number', exclusiveMinimum: 0 },
    dest: { type: 'string' },
    color: { oneOf: [{ type: 'string', pattern: '^#[0-9a-fA-F]{6}$' }, { type: 'number' }] },
    data: { type: 'object' },
  },
};
const handler = { type: 'object', additionalProperties: false, properties: { speed: { type: 'number' }, accel: { type: 'number' }, handlingTime: { type: 'number' } } };
const segment = {
  oneOf: [
    { type: 'object', required: ['straight'], properties: { straight: { type: 'number', exclusiveMinimum: 0 } }, additionalProperties: false },
    { type: 'object', required: ['arc'], properties: { arc: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: '[radius, degrees]' } }, additionalProperties: false },
    { type: 'object', required: ['climb'], properties: { climb: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: '[length, rise]' } }, additionalProperties: false },
    { type: 'object', required: ['to'], properties: { to: point }, additionalProperties: false },
  ],
};

export const scenarioJsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/davidscotttufts/openflow3d/schema/scenario-v1.json',
  title: 'openflow3d scenario',
  type: 'object',
  required: ['version', 'nodes'],
  additionalProperties: false,
  properties: {
    $schema: { type: 'string' },
    version: { const: 1 },
    name: { type: 'string' },
    description: { type: 'string' },
    seed: { type: 'integer' },
    dt: { type: 'number', exclusiveMinimum: 0 },
    duration: { type: 'number', exclusiveMinimum: 0 },
    nodes: {
      type: 'array',
      minItems: 1,
      items: {
        oneOf: [
          {
            type: 'object',
            required: ['type', 'id', 'path'],
            additionalProperties: false,
            properties: {
              type: { const: 'track' },
              id: { type: 'string' },
              path: { type: 'object', required: ['start', 'segments'], additionalProperties: false, properties: { start: point, heading: { type: 'number' }, segments: { type: 'array', items: segment, minItems: 1 } } },
              speed: { type: 'number', exclusiveMinimum: 0 },
              spacing: { type: 'number', minimum: 0 },
              width: { type: 'number', exclusiveMinimum: 0 },
              policy: { enum: ['wait', 'recirculate'] },
              exits: { type: 'array', items: { type: 'string' } },
            },
          },
          {
            type: 'object',
            required: ['type', 'id', 'position', 'processTime'],
            additionalProperties: false,
            properties: { type: { const: 'station' }, id: { type: 'string' }, position: point, yaw: { type: 'number' }, capacity: { type: 'integer', minimum: 1 }, processTime: dist, output: { type: 'string' } },
          },
          {
            type: 'object',
            required: ['type', 'id', 'position'],
            additionalProperties: false,
            properties: {
              type: { const: 'aisle' },
              id: { type: 'string' },
              position: point,
              yaw: { type: 'number' },
              levels: { type: 'integer', minimum: 1 },
              bays: { type: 'integer', minimum: 1 },
              depth: { enum: [1, 2] },
              lifts: { enum: [1, 2] },
              bayPitch: { type: 'number' },
              levelHeight: { type: 'number' },
              firstLevel: { type: 'number' },
              transferHeight: { type: 'number' },
              shuttle: handler,
              lift: handler,
              output: { type: 'string' },
              fill: { type: 'object', additionalProperties: false, properties: { count: { type: 'integer', minimum: 0 }, share: { type: 'number', minimum: 0, maximum: 1 }, skus: { type: 'integer', minimum: 1 }, load } },
            },
          },
          {
            type: 'object',
            required: ['type', 'id', 'output'],
            additionalProperties: false,
            properties: { type: { const: 'source' }, id: { type: 'string' }, output: { type: 'string' }, interval: dist, rate, limit: { type: 'integer', minimum: 1 }, load },
          },
          { type: 'object', required: ['type', 'id'], additionalProperties: false, properties: { type: { const: 'sink' }, id: { type: 'string' }, position: point } },
        ],
      },
    },
    demand: {
      type: 'array',
      items: {
        type: 'object',
        required: ['type', 'rate', 'skus', 'release'],
        additionalProperties: false,
        properties: {
          type: { const: 'orders' },
          id: { type: 'string' },
          rate,
          lines: dist,
          skus: { type: 'object', required: ['count'], additionalProperties: false, properties: { count: { type: 'integer', minimum: 1 }, zipf: { type: 'number', minimum: 0 } } },
          release: {
            type: 'object',
            required: ['from', 'to'],
            additionalProperties: false,
            properties: { from: { type: 'array', items: { type: 'string' }, minItems: 1 }, to: { type: 'array', items: { type: 'string' }, minItems: 1 }, wip: { type: 'integer', minimum: 1 } },
          },
        },
      },
    },
    failures: {
      type: 'array',
      items: {
        type: 'object',
        required: ['target'],
        additionalProperties: false,
        properties: { target: { type: 'string', description: '"<node>", "<aisle>/shuttle/<level>" or "<aisle>/lift/<i>"' }, at: { type: 'number', minimum: 0 }, duration: { type: 'number', exclusiveMinimum: 0 }, mtbf: dist, mttr: dist },
      },
    },
    kpis: {
      type: 'array',
      items: {
        type: 'object',
        required: ['name'],
        additionalProperties: false,
        properties: { name: { type: 'string' }, count: { type: 'string' }, rate: { type: 'string' }, mean: { type: 'string' }, utilisation: { type: 'string' } },
      },
    },
  },
} as const;
