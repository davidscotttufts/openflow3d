// JSON Schemas of controller state messages and of the mapping file
// (schema/controller-states-v1.json, schema/controller-map-v1.json, written by
// `npm run scenarios`). checkControllerMessage and validateControllerMap check
// the same and more (ids in the model); keep the three in step.
import { CONTROLLER_LIMITS, EQUIPMENT_STATES, MESSAGE_KINDS, STATION_STATES } from './messages.js';

const id = { type: 'string', minLength: 1, maxLength: CONTROLLER_LIMITS.idLength };
const code = { oneOf: [id, { type: 'number' }] };
const metres = { type: 'number', minimum: 0 };
const states = [...new Set<string>([...EQUIPMENT_STATES, ...STATION_STATES])];

const envelope = {
  source: { ...id, description: 'The gateway or PLC that sent it. Sequence numbers are per source.' },
  seq: { type: 'integer', minimum: 0, description: 'Rises by at least 1 per message from the source. A repeat is a duplicate; a lower one is out of order, unless it fell by more than 1000 (a restart).' },
  t: { type: 'number', description: 'When it happened, seconds: Unix time, or another clock that does not go back when the gateway restarts.' },
  tag: { ...id, description: 'A gateway tag, looked up in the mapping file.' },
  node: { ...id, description: 'A scenario id (track, station, or failure target such as "aisle-1/lift/0"), when no mapping is used.' },
  info: { type: 'object', maxProperties: CONTROLLER_LIMITS.infoKeys, description: 'Anything else; kept, not read.' },
};

const kind = (name: string, description: string, required: string[], properties: Record<string, unknown>, address = ['tag', 'node']) => ({
  description,
  type: 'object',
  additionalProperties: false,
  required: ['source', 'seq', 't', 'kind', ...required],
  oneOf: address.map((a) => ({ required: [a] })),
  properties: {
    ...envelope,
    ...(address.includes('counter') ? { counter: { ...id, description: 'A counter name, when no tag is used.' } } : {}),
    ...(address.includes('analog') ? { analog: { ...id, description: "An analog value's name, when no tag is used." } } : {}),
    kind: { const: name },
    ...properties,
  },
});

const message = {
  oneOf: [
    kind('state', 'A conveyor or machine running, stopped, faulted or blocked.', ['state'], {
      state: { description: `One of ${EQUIPMENT_STATES.join(', ')}, or a code in the tag's "states".`, ...code },
      reason: { description: 'Why it stopped or faulted: text, or a code in the tag\'s "reasons".', oneOf: [{ type: 'string', minLength: 1, maxLength: CONTROLLER_LIMITS.reasonLength }, { type: 'number' }] },
    }),
    kind('occupancy', 'A photo-eye or zone along a track sees a load, or nothing.', ['occupied'], {
      occupied: { type: 'boolean' },
      at: { ...metres, description: 'Metres along the track, when the tag gives none.' },
      load: { ...code, description: "The load's id in the plant, if known." },
    }),
    kind('scan', 'A load scanned at a point along a track.', ['load'], {
      load: { ...code, description: "The load's id in the plant (barcode, licence plate)." },
      at: { ...metres, description: 'Metres along the track, when the tag gives none.' },
      dest: { ...id, description: 'Where it is going: a scenario id, or a code in the mapping\'s "destinations".' },
    }),
    kind('decision', 'A diverter or sorter sent a load one way.', ['load', 'exit'], {
      load: code,
      exit: { ...code, description: 'The exit taken: a scenario id, or a code in the tag\'s "exits".' },
    }),
    kind('station', "A station's state.", ['state'], {
      state: { description: `One of ${STATION_STATES.join(', ')}, or a code in the tag's "states".`, ...code },
      reason: { oneOf: [{ type: 'string', minLength: 1, maxLength: CONTROLLER_LIMITS.reasonLength }, { type: 'number' }] },
      load: code,
    }),
    kind('counter', "A counter's running total.", ['value'], { value: { type: 'number' } }, ['tag', 'counter']),
    kind(
      'analog',
      'An analog value (a speed, a power, a temperature): any finite number, signed or scaled; recorded like a counter but never checked as one.',
      ['value'],
      { value: { type: 'number' }, unit: { type: 'string', minLength: 1, maxLength: CONTROLLER_LIMITS.unitLength, description: 'The unit ("m/s", "kW"); shown, not converted.' } },
      ['tag', 'analog'],
    ),
  ],
};

export const controllerStatesJsonSchema: Record<string, unknown> = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/davidscotttufts/openflow3d/schema/controller-states-v1.json',
  title: 'openflow3d controller state message',
  description: `What a PLC gateway or MQTT bridge publishes for LiveConveyor (docs/live-conveyor.md): one message, or a list of at most ${CONTROLLER_LIMITS.batch}. JSON text is at most ${CONTROLLER_LIMITS.textLength} characters. Kinds: ${MESSAGE_KINDS.join(', ')}.`,
  oneOf: [message, { type: 'array', maxItems: CONTROLLER_LIMITS.batch, items: message }],
};

const codes = (value: unknown, description: string) => ({ type: 'object', description, propertyNames: { minLength: 1, maxLength: CONTROLLER_LIMITS.idLength }, additionalProperties: value });

export const controllerMapJsonSchema: Record<string, unknown> = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/davidscotttufts/openflow3d/schema/controller-map-v1.json',
  title: 'openflow3d controller mapping',
  description: 'Ties gateway tag names to scenario ids and positions, so a site need not rename its tags (docs/live-conveyor.md).',
  type: 'object',
  additionalProperties: false,
  required: ['version', 'tags'],
  properties: {
    $schema: { type: 'string' },
    version: { const: 1 },
    name: { type: 'string' },
    tags: {
      type: 'object',
      maxProperties: CONTROLLER_LIMITS.tags,
      propertyNames: { minLength: 1, maxLength: CONTROLLER_LIMITS.idLength },
      additionalProperties: {
        type: 'object',
        additionalProperties: false,
        oneOf: [{ required: ['node'] }, { required: ['counter'] }, { required: ['analog'] }],
        properties: {
          node: { ...id, description: 'A scenario id: track, station or other node, or a failure target.' },
          counter: { ...id, description: 'A counter name, for counter messages.' },
          analog: { ...id, description: "An analog value's name, for analog messages." },
          unit: { type: 'string', minLength: 1, maxLength: CONTROLLER_LIMITS.unitLength, description: 'For an analog tag: the unit, used when the message gives none.' },
          at: { ...metres, description: 'Photo-eye, zone or scanner: metres from the track start.' },
          zone: { ...metres, description: 'Zone length in metres (0 for a photo-eye). Needs at.' },
          exits: codes(id, "Diverter or sorter: the gateway's exit codes → scenario ids of the exits."),
          states: codes({ enum: states }, "The gateway's state codes → states."),
          reasons: codes({ type: 'string', maxLength: CONTROLLER_LIMITS.reasonLength }, "The gateway's fault codes → text."),
        },
      },
    },
    destinations: codes(id, 'Destination codes sent in scans → scenario ids.'),
  },
};
