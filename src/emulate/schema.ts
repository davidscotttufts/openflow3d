// JSON Schema of emulator test files (schema/emulator-tests-v1.json),
// written by `npm run scenarios`. validateEmulatorTests checks the same and
// more; keep the two in step. The bridge map's `emulate` section is in
// section-schema.ts.
import { CONTROLLER_LIMITS } from '../live/messages.js';
import { EMULATOR_TEST_LIMITS } from './cases.js';

const id = { type: 'string', minLength: 1, maxLength: CONTROLLER_LIMITS.idLength };

const fault = {
  type: 'object',
  required: ['at', 'type'],
  description: 'A fault: at (s) and duration (s, default to the end of the case), and what fails.',
  properties: {
    at: { type: 'number', minimum: 0 },
    duration: { type: 'number', exclusiveMinimum: 0 },
    type: { enum: ['stuck', 'flicker', 'delay', 'jam', 'motor'] },
    sensor: { ...id, description: 'stuck, flicker, delay: an occupancy point (its tag or node).' },
    on: { type: 'boolean', description: 'stuck: true sees a load, false sees none.' },
    period: { type: 'number', exclusiveMinimum: 0, description: 'flicker: seconds on, then off.' },
    delay: { type: 'number', exclusiveMinimum: 0, description: 'delay: seconds late.' },
    node: { ...id, description: 'jam, motor: the track.' },
    position: { type: 'number', minimum: 0, description: 'jam: metres along the track.' },
    reason: { type: 'integer', minimum: 0, maximum: 65535, description: 'motor: the fault code. Default 1.' },
  },
};

/** JSON Schema of an emulator test file (schema/emulator-tests-v1.json). */
export const emulatorTestsJsonSchema: Record<string, unknown> = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/davidscotttufts/openflow3d/schema/emulator-tests-v1.json',
  title: 'openflow3d emulator test cases',
  description: 'Test cases for a controller run against the plant emulator: faults at set times and the responses expected, within deadlines (docs/emulate.md).',
  type: 'object',
  additionalProperties: false,
  required: ['version', 'cases'],
  properties: {
    $schema: { type: 'string' },
    version: { const: 1 },
    name: { type: 'string', minLength: 1, maxLength: 500 },
    cases: {
      type: 'array',
      minItems: 1,
      maxItems: EMULATOR_TEST_LIMITS.cases,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'duration', 'expect'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 500 },
          duration: { type: 'number', exclusiveMinimum: 0, maximum: EMULATOR_TEST_LIMITS.duration },
          seed: { type: 'integer', minimum: 0, maximum: 4294967295 },
          faults: { type: 'array', maxItems: EMULATOR_TEST_LIMITS.faults, items: fault },
          expect: {
            type: 'array',
            minItems: 1,
            maxItems: EMULATOR_TEST_LIMITS.expectations,
            items: {
              oneOf: [
                { type: 'object', additionalProperties: false, required: ['command', 'equals', 'within'], description: 'The command has the value within the deadline after the fault.', properties: { command: id, equals: { type: 'number' }, within: { type: 'number', minimum: 0 }, after: { type: 'integer', minimum: 0, description: 'The fault it counts from. Default 0.' } } },
                { type: 'object', additionalProperties: false, required: ['command', 'never'], description: 'The command never has the value.', properties: { command: id, never: { type: 'number' } } },
                { type: 'object', additionalProperties: false, required: ['counter'], anyOf: [{ required: ['atLeast'] }, { required: ['atMost'] }], description: 'A counter at the end of the case.', properties: { counter: id, atLeast: { type: 'number' }, atMost: { type: 'number' } } },
              ],
            },
          },
        },
      },
    },
  },
};
