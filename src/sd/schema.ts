// The JSON Schema of a stock-and-flow model file (schema/sd-v1.json, written by
// `npm run scenarios`). `validateSdModel` checks more than a schema can (names
// in expressions, loops, flows of stocks); keep the two in step.

const name = '^[A-Za-z_][A-Za-z0-9_]*$';
const num = { type: 'number' };
const text = { type: 'string' };
const expression = { type: 'string', minLength: 1, description: 'An expression: numbers, names, + - * / ^, comparisons, and, or, not, if … then … else …, and the functions min, max, abs, exp, ln, sqrt, floor, ceil, pulse, step, ramp, delay1, smooth and the lookups. See docs/system-dynamics.md.' };
const equation = {
  oneOf: [expression, { type: 'object', required: ['equation'], additionalProperties: false, properties: { equation: expression, description: text, unit: text } }],
};
const named = (value: unknown, description: string) => ({ type: 'object', description, propertyNames: { pattern: name }, additionalProperties: value });
const points = { type: 'array', minItems: 1, items: { type: 'array', minItems: 2, maxItems: 2, items: num }, description: 'Points [x, y], x rising. Read by straight lines between them; past the ends, the end value.' };

export const sdJsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/davidscotttufts/openflow3d/schema/sd-v1.json',
  title: 'openflow3d stock-and-flow model',
  description: 'A system dynamics model: stocks, flows, auxiliaries, constants, inputs and lookups, solved on a fixed step (openflow3d/sd).',
  type: 'object',
  required: ['version', 'time'],
  additionalProperties: false,
  properties: {
    $schema: text,
    version: { const: 1 },
    name: text,
    description: text,
    time: {
      type: 'object',
      required: ['dt'],
      additionalProperties: false,
      properties: {
        start: { ...num, description: 'Model time at the start. Default 0.' },
        stop: { ...num, description: 'Model time a run on its own stops at.' },
        dt: { type: 'number', exclusiveMinimum: 0, description: 'The fixed step, in the unit.' },
        unit: { enum: ['second', 'minute', 'hour', 'day', 'week'], description: 'One unit of model time, in simulated seconds when the model runs beside a simulation. Default "hour".' },
      },
    },
    method: { enum: ['euler', 'rk4'], description: 'Euler or fourth-order Runge–Kutta. Default "rk4".' },
    constants: named({ oneOf: [num, { type: 'object', required: ['value'], additionalProperties: false, properties: { value: num, description: text, unit: text } }] }, 'Fixed numbers.'),
    inputs: named(num, 'Values set from outside (a run option, or a simulation measure each sync step); the number is the value until then.'),
    stocks: named(
      {
        type: 'object',
        required: ['initial'],
        additionalProperties: false,
        properties: {
          initial: { oneOf: [num, expression], description: 'Value at the start.' },
          inflows: { type: 'array', items: { type: 'string', pattern: name }, description: 'Flows that fill it.' },
          outflows: { type: 'array', items: { type: 'string', pattern: name }, description: 'Flows that drain it.' },
          description: text,
          unit: text,
        },
      },
      'Amounts that only their flows change.',
    ),
    flows: named(equation, 'Rates that fill or drain stocks, per unit of time.'),
    auxiliaries: named(equation, 'Values worked out from others at each moment.'),
    lookups: named({ oneOf: [points, { type: 'object', required: ['points'], additionalProperties: false, properties: { points, description: text } }] }, 'Tables read by straight lines between their points; call one as name(x).'),
  },
} as const;
