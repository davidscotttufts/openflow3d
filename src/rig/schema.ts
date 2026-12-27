// The JSON Schema of a rig file (schema/rig-v1.json). `validateRig` checks
// more than a schema can (unique ids, parents, rings, one joint to a part,
// what each joint type allows); keep them in step.
import { RIG_JOINT_TYPES, RIG_LIMITS } from './spec.js';

const L = RIG_LIMITS;
const num = { type: 'number' };
const vec3 = { type: 'array', items: num, minItems: 3, maxItems: 3 };
const name = { type: 'string', minLength: 1, maxLength: L.maxName };
const note = { type: 'string', maxLength: L.maxText };

const constant = {
  type: 'object',
  required: ['type', 'value'],
  additionalProperties: false,
  properties: { type: { const: 'constant' }, value: { ...num, description: 'Always this value.' } },
};
const keys = {
  type: 'object',
  required: ['type', 'keys'],
  additionalProperties: false,
  properties: {
    type: { const: 'keys' },
    keys: { type: 'array', minItems: 1, maxItems: L.maxKeys, items: { type: 'array', items: num, minItems: 2, maxItems: 2 }, description: '[time in seconds, value] pairs, with rising times. The nearest key holds outside them.' },
    curve: { enum: ['linear', 'step'], description: 'From one key to the next: a straight line (default) or a step at the next key.' },
    loop: { type: 'number', exclusiveMinimum: 0, description: 'Repeat every this many seconds.' },
  },
};
const signal = {
  type: 'object',
  required: ['type', 'signal'],
  additionalProperties: false,
  properties: {
    type: { const: 'signal' },
    signal: { ...name, description: 'The name of a number the caller supplies, like "lift.height".' },
    scale: { ...num, description: 'Default 1.' },
    offset: { ...num, description: 'Added after the scale. Default 0.' },
    min: { ...num, description: 'The least the driver gives.' },
    max: { ...num, description: 'The most the driver gives.' },
  },
};
const path = {
  type: 'object',
  required: ['type', 'points', 'from'],
  additionalProperties: false,
  properties: {
    type: { const: 'path' },
    points: { type: 'array', minItems: 2, maxItems: L.maxPathPoints, items: vec3, description: 'The polyline a prismatic joint\'s part moves along, in the coordinates of the part\'s parent node, metres.' },
    from: { oneOf: [constant, keys, signal], description: 'What gives the distance along the path, in metres.' },
  },
};

/** The JSON Schema of a rig file (`schema/rig-v1.json`). */
export const rigJsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/davidscotttufts/openflow3d/schema/rig-v1.json',
  title: 'openflow3d rig',
  description: 'Which named parts of a model move, and what drives them. Metres and degrees. See docs/rig.md.',
  type: 'object',
  required: ['rig', 'joints'],
  additionalProperties: false,
  properties: {
    $schema: { type: 'string', maxLength: L.maxText },
    rig: { const: 1, description: 'The rig format version.' },
    title: { type: 'string', maxLength: L.maxName },
    model: { type: 'string', maxLength: L.maxText, description: 'The model file this rig is for. A note: nothing opens it.' },
    note,
    joints: {
      type: 'array',
      maxItems: L.maxJoints,
      items: {
        type: 'object',
        required: ['id', 'part', 'type'],
        additionalProperties: false,
        properties: {
          id: { ...name, pattern: '^[A-Za-z0-9_-]+$', description: 'Unique in the file.' },
          part: {
            oneOf: [name, { type: 'array', minItems: 1, maxItems: L.maxPartPath, items: name }],
            description: 'The node\'s name in the model, or, where a name repeats, names from an ancestor down to the part. One joint to a part.',
          },
          parent: { ...name, description: 'The id of the joint this part rides on.' },
          type: { enum: [...RIG_JOINT_TYPES], description: 'prismatic slides along the axis (metres); revolute turns about it between limits (degrees); continuous turns without limits (degrees); fixed does not move.' },
          axis: { ...vec3, description: 'The direction to slide along or turn about (right-handed), in the coordinates of the part\'s parent node. Any length but zero.' },
          origin: { ...vec3, description: 'A point the axis of a revolute or continuous joint passes through. Default [0, 0, 0].' },
          limits: {
            type: 'object',
            additionalProperties: false,
            properties: {
              min: num,
              max: num,
              speed: { type: 'number', exclusiveMinimum: 0, description: 'The fastest the joint should move, metres or degrees a second. Not enforced: rigWarnings reports keys that are faster.' },
            },
          },
          rest: { ...num, description: 'The value the joint has in the model as it was made. Default 0.' },
          driver: { oneOf: [constant, keys, signal, path], description: 'What gives the joint its value. Without one the joint stays at rest unless the caller gives a value.' },
          note,
        },
      },
    },
  },
} as const;
