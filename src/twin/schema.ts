// The JSON Schema of a twin artifact's payload (schema/twin-artifact-v1.json,
// written by scripts/gen-scenarios.mjs). The scenario is a $ref to the
// scenario schemas, so node kinds are listed once, there.
import { TWIN_ARTIFACT_TYPES } from './types.js';

const flag = (description: string) => ({ type: 'boolean', description });

/** JSON Schema of a twin artifact's payload (experimental): `schema/twin-artifact-v1.json`. */
export const twinArtifactJsonSchema: Record<string, unknown> = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/davidscotttufts/openflow3d/schema/twin-artifact-v1.json',
  title: 'openflow3d twin artifact',
  description: `The payload of an OpenWOP artifact of type ${TWIN_ARTIFACT_TYPES.map((t) => `"${t}"`).join(' (current) or ')} (legacy, still accepted): a scene that openwop-viewer.js shows. Experimental (v1.x). Node kinds: every kind the engine has, the core's (scenario-v1.json) and openflow3d/equipment-extra's stacker, cubegrid and tugger (scenario-extra-v1.json). Unknown node kinds are errors, never skipped: validateScenario and validateTwinArtifact report a type that is neither a core type nor registered with registerNodeKind in the checking process at nodes[i].type (scenario.nodes[i].type here); the equipment-extra kinds pass where openflow3d/equipment-extra is imported (openflow3d/twin imports it), and a host's own kinds registered with registerNodeKind pass validateTwinArtifact in that process but not this schema. registerNodeSchema alone describes a kind (scenario_schema) and does not make it valid. Other top-level fields are allowed and ignored.`,
  type: 'object',
  required: ['scenario'],
  properties: {
    scenario: {
      description: 'The scenario: openflow3d scenario JSON, version 1, with any node kind the engine has (core, or openflow3d/equipment-extra).',
      anyOf: [{ $ref: 'scenario-v1.json' }, { $ref: 'scenario-extra-v1.json' }],
    },
    title: { type: 'string', description: "A title for the view. Default: the scenario's name." },
    view: {
      type: 'object',
      additionalProperties: false,
      description: 'View settings at start.',
      properties: {
        lighting: { enum: ['daylight', 'studio', 'warehouse', 'flat'], description: 'Lighting preset. Default daylight.' },
        heat: { enum: ['congestion', 'utilisation', null], description: 'Heat map on the floor, or null for none. Default null.' },
        speed: { type: 'number', exclusiveMinimum: 0, description: 'Times real time. Default 10.' },
        autoplay: flag('Start playing at once. Default true.'),
        view: { enum: ['orbit', 'plan', 'ride', 'walk'], description: "Camera at start; 'ride' rides the first load once there is one. Default orbit." },
        dark: flag('Dark theme. Default false.'),
        bottlenecks: flag('Label the busiest parts in 3D. Default false.'),
      },
    },
    models: {
      type: 'object',
      description: 'Model slots (load, load:<kind>, station, ...): model settings, with src naming an entry of files.',
      additionalProperties: {
        type: 'object',
        required: ['src'],
        properties: {
          src: { type: 'string', minLength: 1, description: 'Name of an entry of files.' },
          lod: {
            type: 'array',
            items: { type: 'object', required: ['distance', 'src'], additionalProperties: false, properties: { distance: { type: 'number', minimum: 0 }, src: { type: ['string', 'null'] } } },
            description: 'Simpler versions for far away: used beyond distance metres; src names an entry of files, or null for nothing.',
          },
        },
      },
    },
    files: { type: 'object', additionalProperties: { type: 'string', pattern: '^[A-Za-z0-9+/]*={0,2}$' }, description: 'Embedded files, base64, by name.' },
    meshopt: flag('Decode meshopt-compressed models (needs WebAssembly). Default false.'),
    type: { enum: [...TWIN_ARTIFACT_TYPES], description: 'The artifact type id, when the payload carries it.' },
  },
};
