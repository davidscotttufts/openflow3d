// JSON Schemas of warehouse events and of their mapping file
// (schema/wms-events-v1.json, schema/wms-map-v1.json, written by
// `npm run scenarios`). checkWmsEvent and validateWmsMap check the same and
// more (names in the site, kinds' needs); keep the three in step.
import { WMS_EVENT_KINDS, WMS_FIELDS, WMS_LIMITS, WMS_NEEDS } from './wms-events.js';
import { WMS_CODE_LISTS } from './wms-map.js';

const id = { type: 'string', minLength: 1, maxLength: WMS_LIMITS.idLength };
const count = { type: 'integer', minimum: 0, maximum: WMS_LIMITS.quantity };

const FIELDS: Record<string, unknown> = {
  source: { ...id, description: 'The system that sent it. Sequence numbers are per source.' },
  seq: { type: 'integer', minimum: 0, description: 'Rises by at least 1 per event from the source. A repeat is a duplicate; a lower one is late, unless it fell by more than 1000 (a restart).' },
  t: { description: 'When it happened: seconds of simulated time, or with a start (mapping or options) Unix seconds or a date and time.', oneOf: [{ type: 'number' }, { type: 'string', minLength: 1, maxLength: 40 }] },
  truck: { ...id, description: 'The booked truck, by its name in the operations file.' },
  at: { ...id, description: 'The dock or yard the truck is booked at, where two have a truck of that name.' },
  door: { ...id, description: 'The dock door.' },
  unloaded: { ...count, description: 'Loads taken off the truck so far.' },
  loaded: { ...count, description: 'Loads put on the truck so far.' },
  order: { ...id, description: "The order's id." },
  task: { ...id, description: "The task's id." },
  person: { ...id, description: 'The person.' },
  vehicle: { ...id, description: 'The vehicle.' },
  crew: { ...id, description: "The scenario's crew, for a whole crew at once." },
  what: { ...id, description: 'What the task is.' },
  item: { ...id, description: 'The item.' },
  qty: { ...count, minimum: 1, description: 'How many loads of it. Default 1.' },
  from: { ...id, description: 'The place it was taken from; missing for stock that came in.' },
  to: { ...id, description: 'The place it went to; missing for stock that went out.' },
  load: { ...id, description: "The load's id (a licence plate)." },
  info: { type: 'object', maxProperties: WMS_LIMITS.infoKeys, description: 'Anything else; kept, not read.' },
};

const DESCRIPTIONS: Record<string, string> = {
  'truck.arrived': 'A booked truck reached the site (the gate or the yard).',
  'truck.at-door': 'A truck is at a dock door, ready to be unloaded or loaded.',
  'truck.progress': 'Loads taken off and put on a truck at a door so far.',
  'truck.departed': 'A truck left its door.',
  'truck.cancelled': 'A booked truck will not come.',
  'order.released': 'An order was released for picking.',
  'order.picked': 'An order was picked.',
  'order.packed': 'An order was packed.',
  'order.loaded': 'An order was loaded on a truck.',
  'order.shipped': 'An order left the site.',
  'task.started': 'A person or vehicle began a task.',
  'task.finished': 'A person or vehicle finished a task.',
  'stock.moved': 'Loads of an item moved from one place to another, came in or went out.',
  'shift.started': 'A person or a crew began a shift.',
  'shift.ended': 'A person or a crew ended a shift.',
};

const event = {
  oneOf: WMS_EVENT_KINDS.map((kind) => {
    const { needs, allows } = WMS_NEEDS[kind];
    const props = ['source', 'seq', 't', ...needs, ...allows, 'info'];
    const any = kind === 'truck.progress' ? ['unloaded', 'loaded'] : kind.startsWith('task.') ? ['person', 'vehicle'] : kind === 'stock.moved' ? ['from', 'to'] : undefined;
    return {
      description: DESCRIPTIONS[kind],
      type: 'object',
      additionalProperties: false,
      required: ['source', 'seq', 't', 'kind', ...needs],
      ...(any && { anyOf: any.map((k) => ({ required: [k] })) }),
      ...(kind.startsWith('shift.') && { oneOf: [{ required: ['person'] }, { required: ['crew'] }] }),
      properties: { kind: { const: kind }, ...Object.fromEntries(props.map((p) => [p, FIELDS[p]])) },
    };
  }),
};

export const wmsEventsJsonSchema: Record<string, unknown> = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/davidscotttufts/openflow3d/schema/wms-events-v1.json',
  title: 'openflow3d warehouse event',
  description: `What a warehouse, yard or labour system sends to keep a LiveSite current (docs/live-site.md): one event, or a list of at most ${WMS_LIMITS.batch}. JSON text is at most ${WMS_LIMITS.textLength} characters. Kinds: ${WMS_EVENT_KINDS.join(', ')}.`,
  oneOf: [event, { type: 'array', maxItems: WMS_LIMITS.batch, items: event }],
};

const codes = { type: 'object', propertyNames: { minLength: 1, maxLength: WMS_LIMITS.idLength }, additionalProperties: id };

export const wmsMapJsonSchema: Record<string, unknown> = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/davidscotttufts/openflow3d/schema/wms-map-v1.json',
  title: 'openflow3d warehouse event mapping',
  description: "A site's own field names, event codes and names of trucks, doors, places and people, turned into those of the warehouse event format and the operations file (docs/live-site.md).",
  type: 'object',
  additionalProperties: false,
  required: ['version'],
  properties: {
    $schema: { type: 'string' },
    version: { const: 1 },
    name: { type: 'string' },
    start: { description: 'The moment of simulated time 0: a date and time such as 2026-03-02T06:00:00Z, or Unix seconds.', oneOf: [{ type: 'string', minLength: 1 }, { type: 'number', minimum: 0 }] },
    fields: {
      type: 'object',
      description: "The site's name for each field, where it differs.",
      additionalProperties: false,
      properties: Object.fromEntries(WMS_FIELDS.map((f) => [f, id])),
    },
    kinds: { type: 'object', description: "The site's event codes → kinds.", propertyNames: { minLength: 1, maxLength: WMS_LIMITS.idLength }, additionalProperties: { enum: [...WMS_EVENT_KINDS] } },
    codes: {
      type: 'object',
      description: "The site's codes → names here, by list. place is for from and to.",
      additionalProperties: false,
      properties: Object.fromEntries(WMS_CODE_LISTS.map((l) => [l, codes])),
    },
  },
};
