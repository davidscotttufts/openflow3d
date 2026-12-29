// The JSON Schema of a project manifest (schema/project-v1.json).
// `validateProject` checks more than a schema can (paths that leave the
// folder, a file named twice, credentials in a URL); keep them in step.
import { PROJECT_FORMATS, PROJECT_KINDS, PROJECT_LIMITS } from './spec.js';

const L = PROJECT_LIMITS;
const title = { type: 'string', maxLength: L.maxTitle };
const path = {
  type: 'string',
  minLength: 1,
  maxLength: L.maxPath,
  // Not absolute, no backslash, no "%", no scheme or drive, no control characters. `..` is checked by validateProject.
  pattern: '^(?![A-Za-z][A-Za-z0-9+.-]*:)[^%/\\\\\\u0000-\\u001f\\u007f][^%\\\\\\u0000-\\u001f\\u007f]*$',
};

/** The JSON Schema of a project manifest (`schema/project-v1.json`). */
export const projectJsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/davidscotttufts/openflow3d/schema/project-v1.json',
  title: 'openflow3d project manifest',
  description: 'The files of one project: the scenario and its side files, each by a path relative to this file and a kind. Each file has its own format and schema; this one only names them. See docs/project.md.',
  type: 'object',
  required: ['project', 'scenario'],
  additionalProperties: false,
  properties: {
    $schema: { type: 'string', maxLength: L.maxUrl },
    project: { const: 1, description: 'The manifest format version.' },
    title: { ...title, description: 'A short name to show.' },
    description: { type: 'string', maxLength: L.maxText, description: 'What the project is, for people.' },
    scenario: { ...path, description: 'The scenario file (schema/scenario-v1.json), relative to the folder this file is in, with "/" between folders. It may not leave that folder.' },
    files: {
      type: 'array',
      maxItems: L.maxFiles,
      description: 'The side files. A file is listed once.',
      items: {
        type: 'object',
        required: ['kind'],
        additionalProperties: false,
        oneOf: [{ required: ['path'] }, { required: ['url'] }],
        properties: {
          kind: {
            enum: [...PROJECT_KINDS],
            description:
              'What the file is: a compose site or fragment, a cinema script, a timeline, an operations file, a cameras file, a models.json, a rig, an equipment library (a record or a list of records), a splat alignment, or anything else ("other", never checked).',
          },
          path: { ...path, description: 'The file, relative to the folder this file is in, with "/" between folders. It may not leave that folder.' },
          url: { type: 'string', maxLength: L.maxUrl, pattern: '^[Hh][Tt][Tt][Pp][Ss]?://[^\\s@/?#]+([/?#]\\S*)?$', description: 'A file kept somewhere else: an http or https URL with no user name or password in it. It is listed and never fetched.' },
          title: { ...title, description: 'A short name to show.' },
          note: { type: 'string', maxLength: L.maxText, description: 'A note for people. Nothing reads it.' },
          format: { enum: [...PROJECT_FORMATS], description: 'For kind "other": a format the engine checks: areas, a tracks recording or a robot arm file.' },
          node: { type: 'string', minLength: 1, maxLength: L.maxTitle, description: 'The scenario node the file is for, such as the equipment a rig or an arm belongs to.' },
        },
      },
    },
  },
} as const;
