/** JSON Schemas of the tracks files (written to schema/ by scripts/gen-scenarios.mjs). */
import { TAG_KINDS } from './tags.js';
import { TRACK_LIMITS } from './messages.js';

const id = { type: 'string', minLength: 1, maxLength: TRACK_LIMITS.maxIdLength };

export const tagPositionsJsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://davidscotttufts.github.io/openflow3d/schema/tag-positions-v1.json',
  title: 'openflow3d tag positions message',
  description: 'Where tags were, from a location system (docs/tracks.md). omlox hub Location objects are read too, with LiveTracks\' omlox option.',
  type: 'object',
  required: ['positions', 'source', 'tags'],
  additionalProperties: false,
  properties: {
    positions: { const: 1, description: 'The format version.' },
    source: { ...id, description: 'Which system or gateway sent it.' },
    seq: { type: 'integer', minimum: 0, description: 'Counts the source\'s messages: a repeated or lower number is refused.' },
    tags: {
      type: 'array',
      maxItems: TRACK_LIMITS.maxTagsPerMessage,
      items: {
        type: 'object',
        required: ['tag', 't', 'x', 'z'],
        additionalProperties: false,
        properties: {
          tag: id,
          t: { type: 'number', description: 'Seconds on the site\'s clock.' },
          x: { type: 'number', description: 'Metres, on the floor.' },
          z: { type: 'number', description: 'Metres, on the floor.' },
          y: { type: 'number', description: 'Metres above the floor.' },
          heading: { type: 'number', description: 'Degrees, 0 along +x, counter-clockwise seen from above.' },
          speed: { type: 'number', minimum: 0, description: 'm/s.' },
          battery: { type: 'number', minimum: 0, maximum: 1 },
        },
      },
    },
  },
} as const;

export const tagMapJsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://davidscotttufts.github.io/openflow3d/schema/tag-map-v1.json',
  title: 'openflow3d tag map',
  description: 'Who or what each tag is on (docs/tracks.md).',
  type: 'object',
  required: ['tagMap', 'tags'],
  additionalProperties: false,
  properties: {
    $schema: { type: 'string' },
    tagMap: { const: 1 },
    tags: {
      type: 'object',
      additionalProperties: {
        type: 'object',
        required: ['kind'],
        additionalProperties: false,
        properties: {
          kind: { enum: [...TAG_KINDS] },
          name: { type: 'string' },
          color: { type: 'string', description: 'CSS colour.' },
          maxSpeed: { type: 'number', exclusiveMinimum: 0, description: 'm/s; faster moves are jumps.' },
          team: { type: 'string' },
        },
      },
    },
  },
} as const;

export const tracksJsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://davidscotttufts.github.io/openflow3d/schema/tracks-v1.json',
  title: 'openflow3d tracks recording',
  description: 'Per tag, its positions in time order (docs/tracks.md).',
  type: 'object',
  required: ['tracks', 'points'],
  additionalProperties: false,
  properties: {
    $schema: { type: 'string' },
    tracks: { const: 1 },
    name: { type: 'string' },
    source: { type: 'string' },
    tagMap: { $ref: 'tag-map-v1.json' },
    points: {
      type: 'object',
      additionalProperties: { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 4, description: '[t, x, z] or [t, x, z, y]' } },
    },
  },
} as const;
