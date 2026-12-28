// The JSON Schema of a compose file (schema/compose-v1.json): a site or a
// fragment. `validateComposeFile` and `composeScenario` (compose.ts) check
// more than a schema can (fragments named, ports that meet); keep them in step.
import { point } from '../scenario/schema.js';

const name = { type: 'string', pattern: '^[A-Za-z0-9_-]+$' };
const portRef = { type: 'string', pattern: '^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$', description: '"<instance>.<port>"' };
/** The scenario parts, as the scenario schema has them (resolved against this schema\'s $id). */
const part = (k: string) => ({ $ref: `scenario-v1.json#/properties/${k}` });
const parts = {
  nodes: { ...part('nodes'), description: 'Scenario nodes, as in a scenario. Their ids may not contain ":".' },
  demand: part('demand'),
  failures: part('failures'),
  kpis: { ...part('kpis'), description: 'KPIs, as in a scenario. A placed fragment\'s KPI names get "<instance>: " in front.' },
  equipment: part('equipment'),
  liftGroups: {
    ...part('liftGroups'),
    description: 'Lifts that share traffic, as in a scenario. A placed fragment\'s group ids and members get "<instance>:" in front; a fragment\'s member may name an in end of the whole site as "/" and its composed id ("/cell:vl.L2.in").',
  },
  use: {
    type: 'array',
    description: 'Fragments placed here.',
    items: {
      type: 'object',
      required: ['id', 'fragment'],
      additionalProperties: false,
      properties: {
        id: { ...name, description: 'The prefix of every id from the fragment: "<id>:<node>".' },
        fragment: { type: 'string', minLength: 1, description: 'A name in the site\'s fragments.' },
        at: { ...point, description: 'Where the fragment\'s origin goes, [x, y, z] in metres. Default [0, 0, 0].' },
        rotate: { type: 'number', description: 'Turn about the vertical axis through the fragment\'s origin, degrees from +x toward +z. Default 0.' },
      },
    },
  },
  connect: {
    type: 'array',
    description: 'Ports joined here: the out port\'s track leads into the in port\'s track. Their ends must meet.',
    items: { type: 'object', required: ['from', 'to'], additionalProperties: false, properties: { from: { ...portRef, description: 'An out port, "<instance>.<port>".' }, to: { ...portRef, description: 'An in port, "<instance>.<port>".' } } },
  },
};
const header = { $schema: { type: 'string' }, compose: { const: 1 }, name: { type: 'string' }, description: { type: 'string' } };

export const composeJsonSchema: Record<string, unknown> = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/davidscotttufts/openflow3d/schema/compose-v1.json',
  title: 'openflow3d compose file',
  description: 'A scenario fragment with named ports, or a site that places fragments and joins their ports. `openflow3d compose` makes one ordinary scenario of a site. Experimental (v1.x). Metres and degrees.',
  oneOf: [
    {
      title: 'site',
      type: 'object',
      required: ['compose', 'kind'],
      additionalProperties: false,
      properties: {
        ...header,
        kind: { const: 'site' },
        seed: { type: 'integer', minimum: 0 },
        dt: { type: 'number', exclusiveMinimum: 0 },
        duration: { type: 'number', exclusiveMinimum: 0 },
        warmup: { type: 'number', minimum: 0 },
        streams: { enum: ['shared', 'separate'] },
        fragments: {
          type: 'object',
          description: 'The fragments this site and its fragments can place, by name: the fragment itself, or the name of its .json file (beside the site file).',
          propertyNames: name,
          additionalProperties: { oneOf: [{ type: 'string', pattern: '\\.[jJ][sS][oO][nN]$' }, { $ref: '#/oneOf/1' }] },
        },
        tolerance: {
          type: 'object',
          additionalProperties: false,
          description: 'How far joined ports may be apart.',
          properties: { gap: { type: 'number', minimum: 0, maximum: 10, description: 'Metres. Default 0.01.' }, angle: { type: 'number', minimum: 0, maximum: 180, description: 'Degrees. Default 1.' } },
        },
        ...parts,
      },
    },
    {
      title: 'fragment',
      type: 'object',
      required: ['compose', 'kind'],
      additionalProperties: false,
      properties: {
        ...header,
        kind: { const: 'fragment' },
        ports: {
          type: 'object',
          description: 'Track ends that other fragments join to, by name.',
          propertyNames: name,
          additionalProperties: {
            type: 'object',
            required: ['direction', 'track'],
            additionalProperties: false,
            properties: {
              direction: { enum: ['in', 'out'], description: '"in": loads enter at the start of the track; "out": they leave at its end.' },
              track: { type: 'string', minLength: 1, description: 'A track of the fragment ("<instance>:<id>" for one in a fragment it places), or a lift level\'s end, "<lift>.L<k>.in" or "<lift>.L<k>.out", or an aisle front lane\'s, "<aisle>.F<k>.in" or "<aisle>.F<k>.out" (only heights are matched there).' },
              position: { ...point, description: 'Where the track end is, in the fragment\'s frame. Optional; checked against the track.' },
              heading: { type: 'number', description: 'Direction of travel there, degrees. Optional; checked against the track.' },
            },
          },
        },
        ...parts,
      },
    },
  ],
};
