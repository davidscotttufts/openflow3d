// The JSON Schema of a library file and of a brick file (schema/library-v1.json).
// `validateLibrary` and `validateBrick` check more than a schema can (a `${name}`
// that names no parameter, a pointer that leads nowhere, a port off its track's
// end, the same brick twice); keep them in step.
import { BRICK_BASIS_LIMITS, BRICK_CONFIDENCE, BRICK_FUNCTIONS, BRICK_PARAM_TYPES, LIBRARY_FORMAT, LIBRARY_LIMITS, PORT_KINDS } from './spec.js';

const L = LIBRARY_LIMITS;
const id = { type: 'string', minLength: 1, maxLength: L.maxId, pattern: '^[a-z0-9][a-z0-9-]*$' };
const title = { type: 'string', maxLength: L.maxTitle };
const longText = { type: 'string', maxLength: L.maxText };
const word = { type: 'string', minLength: 1, maxLength: L.maxId };
const path = {
  type: 'string',
  minLength: 1,
  maxLength: L.maxPath,
  // Not absolute, no backslash, no scheme or drive, no control characters. `..` is checked by validateBrick.
  pattern: '^(?![A-Za-z][A-Za-z0-9+.-]*:)[^%/\\\\\\u0000-\\u001f\\u007f][^%\\\\\\u0000-\\u001f\\u007f]*$',
};
const url = { type: 'string', maxLength: L.maxUrl, pattern: '^[Hh][Tt][Tt][Pp][Ss]?://[^\\s@/?#]+([/?#]\\S*)?$' };
const reference = {
  path: { ...path, description: 'The file, relative to the folder the library file is in, with "/" between folders. It may not leave that folder.' },
  url: { ...url, description: 'The file kept somewhere else: an http or https URL with no user name or password in it. It is named and never fetched.' },
};
const scalar = { type: ['number', 'boolean', 'string'], maxLength: L.maxString };

const B = BRICK_BASIS_LIMITS;
const basis = {
  type: 'object',
  required: ['confidence'],
  additionalProperties: false,
  description: 'Where the figures come from. "source" may be left out only of an estimate.',
  properties: {
    confidence: { enum: [...BRICK_CONFIDENCE], description: 'measured: measured on site. datasheet: from a data sheet. estimate: an estimate. model: read from the 3D model, kept apart from measured.' },
    source: { type: 'string', minLength: 1, maxLength: B.maxSource, description: 'What the figures are taken from.' },
    date: { type: 'string', format: 'date', pattern: '^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$', description: 'When, YYYY-MM-DD.' },
    url: { type: 'string', maxLength: B.maxUrl, pattern: '^[Hh][Tt][Tt][Pp][Ss]://[^\\s@/?#]+([/?#]\\S*)?$', description: 'Where to read the source: an https URL with no user name or password. It is never fetched.' },
    note: { type: 'string', maxLength: B.maxSource, description: 'Wording that must stay with the figures, like "a maximum".' },
  },
  if: { properties: { confidence: { const: 'estimate' } } },
  else: { required: ['source'] },
};

const param = {
  type: 'object',
  required: ['type'],
  additionalProperties: false,
  properties: {
    type: { enum: [...BRICK_PARAM_TYPES] },
    title: { ...title, description: 'A short name to show beside the input.' },
    description: longText,
    default: { ...scalar, description: 'The value when none is given. A parameter without one must be in "required" or be optional. A node parameter has none.' },
    optional: { type: 'boolean', description: 'true: the parameter may be left out, and what would hold its value (a field, an entry of a list) is then left out of the brick. It has no default and is not in "required".' },
    minimum: { type: 'number', description: 'The least a number or integer may be.' },
    maximum: { type: 'number', description: 'The most a number or integer may be.' },
    enum: { type: 'array', minItems: 1, maxItems: L.maxEnum, items: { type: ['number', 'string'], maxLength: L.maxString }, description: 'The values a number, an integer or a text may take.' },
    maxLength: { type: 'integer', minimum: 0, maximum: L.maxString, description: `The longest a text value may be. Default and most: ${L.maxString}.` },
    basis: { ...basis, description: 'Where the parameter\'s numbers come from: its default, minimum, maximum and enum.' },
  },
};

const port = {
  type: 'object',
  required: ['id', 'kind', 'key', 'position', 'heading', 'tolerance'],
  additionalProperties: false,
  properties: {
    id: { type: 'string', minLength: 1, maxLength: L.maxId, pattern: '^[A-Za-z0-9_-]+$', description: 'The port\'s name in the brick.' },
    kind: { enum: [...PORT_KINDS], description: 'flow-in: loads come in. flow-out: loads go out. mount: another brick is fixed here. signal: a signal, for the host to wire.' },
    key: { type: 'string', minLength: 1, maxLength: L.maxId, pattern: '^[A-Za-z0-9][A-Za-z0-9._/:@+-]*$', description: 'What fits: two ports are compatible when their keys are the same and their kinds pair up (flow-out with flow-in, mount with mount, signal with signal).' },
    title,
    position: { type: 'array', minItems: 3, maxItems: 3, items: { type: 'number', minimum: -L.maxExtent, maximum: L.maxExtent }, description: '[x, y, z] in metres in the brick\'s own frame, y up.' },
    heading: { type: 'number', minimum: -36000, maximum: 36000, description: 'Degrees from +x toward +z. A flow port: the direction of travel. A mount or signal port: pointing out of the brick.' },
    tolerance: {
      type: 'object',
      required: ['distance', 'angle'],
      additionalProperties: false,
      description: 'How far the port may be from its track\'s end, and from a port it meets.',
      properties: { distance: { type: 'number', minimum: 0, maximum: L.maxDistance, description: 'Metres.' }, angle: { type: 'number', minimum: 0, maximum: 180, description: 'Degrees.' } },
    },
    port: { type: 'string', minLength: 1, maxLength: L.maxId, description: 'A flow port: the port of the fragment\'s "ports" it stands for. Give this or "track".' },
    track: { type: 'string', minLength: 1, maxLength: L.maxTitle, description: 'A flow port: the track of the fragment it stands for (its start for flow-in, its end for flow-out). Give this or "port".' },
  },
  not: { required: ['port', 'track'] },
};

const brick = {
  title: 'brick',
  type: 'object',
  required: ['id', 'version', 'title', 'fragment', 'params', 'ports', 'models'],
  additionalProperties: false,
  properties: {
    $schema: { type: 'string', maxLength: L.maxUrl },
    id: { ...id, description: 'With "version", it names the brick in a library.' },
    version: { type: 'string', maxLength: L.maxVersion, pattern: '^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(-[0-9A-Za-z][0-9A-Za-z.-]*)?$', description: 'MAJOR.MINOR.PATCH, with an optional "-suffix".' },
    title: { ...title, minLength: 1 },
    description: longText,
    category: { type: 'string', maxLength: L.maxId, description: 'Where a catalogue files it, like "conveyor".' },
    tags: { type: 'array', maxItems: L.maxTags, uniqueItems: true, items: word },
    keywords: { type: 'array', maxItems: L.maxKeywords, uniqueItems: true, items: word, description: 'Words a catalogue search also matches.' },
    fragment: {
      type: 'object',
      required: ['compose', 'kind'],
      description: `A compose fragment (compose-v1.json), before the parameters are put in: a text may hold \${param}, and "bind" replaces whole values. It places no fragments of its own. At most ${L.maxFragmentChars} characters of JSON. With the parameters put in, it must be a fragment compose-v1.json accepts.`,
      properties: { compose: { const: 1 }, kind: { const: 'fragment' }, nodes: { type: 'array', maxItems: L.maxNodes }, use: false, connect: false },
    },
    params: {
      type: 'object',
      required: ['type', 'properties'],
      additionalProperties: false,
      description: 'The brick\'s parameters: a JSON Schema of an object, in this subset.',
      properties: {
        type: { const: 'object' },
        properties: { type: 'object', maxProperties: L.maxParams, propertyNames: { type: 'string', maxLength: L.maxId, pattern: '^[A-Za-z_][A-Za-z0-9_]*$' }, additionalProperties: param },
        required: { type: 'array', maxItems: L.maxParams, uniqueItems: true, items: { type: 'string', maxLength: L.maxId }, description: 'The parameters a value must be given for.' },
        additionalProperties: { const: false },
      },
    },
    bind: {
      type: 'array',
      maxItems: L.maxBind,
      description: 'Values put into the fragment and the ports by JSON pointer.',
      items: {
        type: 'object',
        required: ['pointer'],
        additionalProperties: false,
        oneOf: [{ required: ['param'] }, { required: ['expr'] }],
        not: { required: ['node', 'port'] },
        properties: {
          pointer: {
            type: 'string',
            minLength: 1,
            maxLength: L.maxPointer,
            pattern: '^/',
            description:
              'An RFC 6901 JSON pointer into the brick: "/fragment/nodes/0/speed", "/ports/1/position/0", "/ports/1/heading". With "node" or "port" it starts inside that node or port: "/speed", "/position/0".',
          },
          node: { type: 'string', minLength: 1, maxLength: L.maxTitle, description: 'The id of a node of the fragment that "pointer" starts at. A pointer that starts with "/fragment" must lead into that node.' },
          port: { type: 'string', minLength: 1, maxLength: L.maxId, description: 'The id of a port of the brick that "pointer" starts at. A pointer that starts with "/ports" must lead into that port.' },
          param: { type: 'string', maxLength: L.maxId, description: 'The parameter whose value goes there.' },
          expr: { type: 'string', minLength: 1, maxLength: L.maxExpr, description: `Arithmetic over number parameters whose result goes there: numbers, names, + - * / ^, brackets, ${BRICK_FUNCTIONS.join(', ')}.` },
        },
      },
    },
    ports: { type: 'array', maxItems: L.maxPorts, items: port },
    models: {
      type: 'array',
      maxItems: L.maxModels,
      description: 'The 3D models the brick is drawn with: references, never the files\' bytes.',
      items: {
        type: 'object',
        additionalProperties: false,
        oneOf: [{ required: ['path'] }, { required: ['url'] }],
        properties: {
          ...reference,
          slot: { ...word, description: 'The model slot it fills, as in a models.json.' },
          node: { type: 'string', minLength: 1, maxLength: L.maxTitle, description: 'The node of the fragment it draws, by id.' },
          title,
        },
      },
    },
    thumbnail: { type: 'object', additionalProperties: false, oneOf: [{ required: ['path'] }, { required: ['url'] }], properties: reference, description: 'A picture for a catalogue: a reference, never the file\'s bytes.' },
    figures: {
      type: 'array',
      maxItems: B.maxFigures,
      description: 'Named figures (a speed, a cycle time, a capacity), each with where it comes from.',
      items: {
        type: 'object',
        required: ['id', 'title', 'value', 'basis'],
        additionalProperties: false,
        properties: {
          id: { type: 'string', minLength: 1, maxLength: L.maxId, pattern: '^[A-Za-z0-9_-]+$', description: 'Different for each figure of the brick.' },
          title: { ...title, minLength: 1 },
          value: { type: ['number', 'string'], maxLength: L.maxString },
          unit: { type: 'string', maxLength: L.maxId, description: 'Like "m/s" or "totes/h".' },
          basis,
        },
      },
    },
    signature: {
      type: 'object',
      required: ['keyId', 'sha256'],
      additionalProperties: false,
      description: 'Set by openLibraryBundle once a bundle\'s signature is checked; loadLibrary drops one found in a plain file.',
      properties: { keyId: { type: 'string', pattern: '^[0-9a-f]{16}$' }, sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' } },
    },
  },
};

/** The JSON Schema of a library file, and of a brick file on its own (`schema/library-v1.json`). */
export const libraryJsonSchema: Record<string, unknown> = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/davidscotttufts/openflow3d/schema/library-v1.json',
  title: 'openflow3d library or brick',
  description: 'A library of bricks, or one brick: a compose fragment with parameters, typed ports and model references. Experimental (v1.x). Metres and degrees. See docs/library.md.',
  oneOf: [
    {
      title: 'library',
      type: 'object',
      required: ['format', 'version', 'id', 'title', 'bricks'],
      additionalProperties: false,
      properties: {
        $schema: { type: 'string', maxLength: L.maxUrl },
        format: { const: LIBRARY_FORMAT },
        version: { const: 1, description: 'The library format version.' },
        id,
        title: { ...title, minLength: 1 },
        description: longText,
        bricks: {
          type: 'array',
          maxItems: L.maxBricks,
          description: 'Each brick, or the relative path of its .json file. A brick is there once for each version.',
          items: { oneOf: [{ ...path, pattern: `${path.pattern.slice(0, -1)}\\.[jJ][sS][oO][nN]$` }, { $ref: '#/$defs/brick' }] },
        },
      },
    },
    { $ref: '#/$defs/brick' },
  ],
  $defs: { brick },
};
