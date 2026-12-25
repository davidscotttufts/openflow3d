// The JSON Schema of a timeline file, in its own file so a page that plays a
// timeline doesn't carry it. `validateTimeline` (validate.ts) checks more than
// a schema can (keys in time order, one track per address, vector sizes,
// values against the track's kind); keep the two in step.
import { TIMELINE_CURVES, TIMELINE_LIMITS, TIMELINE_VALUE_KINDS } from './spec.js';

const num = { type: 'number' };
const L = TIMELINE_LIMITS;
const text = { type: 'string', maxLength: L.maxText };
const name = { type: 'string', minLength: 1, maxLength: L.maxText };
const color = { anyOf: [{ type: 'integer', minimum: 0, maximum: 16777215 }, { type: 'string', pattern: '^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$' }] };
const outside = (description: string) => ({ enum: ['hold', 'none'], description });

const key = {
  type: 'object',
  required: ['t', 'value'],
  additionalProperties: false,
  properties: {
    t: { type: 'number', description: 'Clip-local time, seconds. Keys are in time order, no two at the same time.' },
    value: {
      description: 'A value of the track\'s kind: a number, a list of 2, 3 or 4 numbers, a colour ("#rrggbb", "#rgb" or 0xRRGGBB as a whole number), true or false, or text.',
      anyOf: [num, { type: 'array', items: num, minItems: 2, maxItems: 4 }, { type: 'boolean' }, text],
    },
    curve: {
      description: 'How the value moves from this key to the next. Default "linear"; "step" for boolean and string tracks, which take nothing else. "hold" is "step".',
      anyOf: [
        { enum: [...TIMELINE_CURVES] },
        {
          type: 'object',
          required: ['bezier'],
          additionalProperties: false,
          properties: {
            bezier: {
              type: 'array',
              description: 'Cubic Bézier handles [x1, y1, x2, y2] of a curve from (0, 0) to (1, 1), as CSS cubic-bezier(): x1 and x2 from 0 to 1.',
              prefixItems: [{ type: 'number', minimum: 0, maximum: 1 }, num, { type: 'number', minimum: 0, maximum: 1 }, num],
              items: false,
              minItems: 4,
              maxItems: 4,
            },
          },
        },
      ],
    },
  },
};

const clip = {
  type: 'object',
  required: ['start', 'duration', 'keys'],
  additionalProperties: false,
  properties: {
    name: text,
    start: { type: 'number', description: 'Timeline time the clip starts, seconds.' },
    duration: { type: 'number', exclusiveMinimum: 0, description: 'How long the clip lasts on the timeline, seconds.' },
    offset: { type: 'number', description: 'The clip-local time at the clip\'s start. Default 0.' },
    speed: { type: 'number', exclusiveMinimum: 0, description: 'Clip-local seconds per timeline second. Default 1.' },
    loop: { type: 'number', exclusiveMinimum: 0, description: 'Repeat the keys every this many clip-local seconds.' },
    before: outside('Before the clip starts, when no earlier clip holds: "hold" (default) gives its starting value, "none" nothing.'),
    after: outside('After the clip ends, until another clip starts: "hold" (default) keeps its end value, "none" gives nothing.'),
    keys: { type: 'array', minItems: 1, maxItems: L.maxKeys, items: key },
  },
};

const track = {
  type: 'object',
  required: ['target', 'kind', 'clips'],
  additionalProperties: false,
  properties: {
    target: { ...name, description: 'The address of the property the track animates, for example "camera.position", "node:lift-1.visible", "rig:arm.elbow" or "look.exposure". The format does not read it; the consumer applies the values. One track per address.' },
    kind: { enum: [...TIMELINE_VALUE_KINDS], description: 'What the track\'s values are.' },
    name: text,
    muted: { type: 'boolean', description: 'A muted track gives no value.' },
    clips: { type: 'array', maxItems: L.maxClips, items: clip, description: 'Where two clips overlap, the later one in the list wins.' },
  },
};

const marker = {
  type: 'object',
  required: ['t', 'name'],
  additionalProperties: false,
  properties: {
    t: { type: 'number', minimum: 0, description: 'Timeline time, seconds (0 to the duration).' },
    name,
    duration: { type: 'number', minimum: 0 },
    color,
    note: text,
  },
};

/** The JSON Schema of a timeline file (written to `schema/timeline-v1.json` by `npm run scenarios`). */
export const timelineJsonSchema: Record<string, unknown> = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/davidscotttufts/openflow3d/schema/timeline-v1.json',
  title: 'openflow3d timeline',
  description: 'Keyframed values on tracks for openflow3d/timeline: each track animates one property by an address the consumer understands. Experimental (v1.x). Times are seconds.',
  type: 'object',
  required: ['timeline', 'duration', 'tracks'],
  additionalProperties: false,
  properties: {
    $schema: text,
    timeline: { const: 1 },
    title: text,
    duration: { type: 'number', exclusiveMinimum: 0, description: 'Length, seconds.' },
    fps: { type: 'number', minimum: L.fps[0], maximum: L.fps[1], description: 'Frames per second, for snapping and frame times. Frame k is at k / fps.' },
    tracks: { type: 'array', maxItems: L.maxTracks, items: track },
    markers: { type: 'array', maxItems: L.maxMarkers, items: marker },
  },
};
