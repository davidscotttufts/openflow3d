// The JSON Schema of an operations file. `validateOperations` (validate.ts)
// checks more than a schema can (ids in the scenario, trucks no door can
// take); keep the two in step.
import { dist, filled, load, point, rate } from '../scenario/schema.js';

const seconds = { type: 'number', minimum: 0 };
const count = { type: 'integer', minimum: 1 };
const share = { type: 'number', minimum: 0, maximum: 1 };
const metres = { type: 'number', exclusiveMinimum: 0 };
const ids = { type: 'array', minItems: 1, items: filled };
const closed = (required: string[], properties: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ type: 'object', required, additionalProperties: false, ...more, properties });
const list = (items: unknown, description: string) => ({ type: 'array', items, description });

const away = (who: string, description: string) => list(closed([who, 'from'], { [who]: { type: 'integer', minimum: 0, description: 'Counted from 0.' }, from: seconds, to: { ...seconds, description: 'Default: to the end.' }, reason: { type: 'string' } }), description);

const appointment = {
  id: filled,
  at: { ...seconds, description: 'Booked arrival.' },
  late: { description: 'Seconds it arrives after `at`: 0 or more, or a distribution (uniform, triangular and choice may draw below 0, which is early).', oneOf: dist.oneOf },
  noShow: { type: 'number', minimum: 0, maximum: 1, description: 'Chance that it never comes.' },
  delay: { ...seconds, description: 'Seconds it comes after it would have, on top of `late`: a known hold-up. Its booking and `leaveBy` stay, so it can leave late.' },
  loads: { ...count, description: 'Loads it brings (inbound) or leaves with (outbound).' },
  takes: { ...count, description: 'At a "both" door: loads it leaves with once unloaded.' },
  direction: { enum: ['inbound', 'outbound', 'both'] },
  load,
  leaveBy: { ...seconds, description: 'When it has to have left.' },
};

export const operationsJsonSchema: Record<string, unknown> = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/davidscotttufts/openflow3d/schema/operations-v1.json',
  title: 'openflow3d operations',
  description: 'How a scenario\'s site is run: booked trucks, yards and people picking. Kept beside the scenario. Experimental (v1.x). Times are in seconds.',
  ...closed(['operations'], {
    $schema: { type: 'string' },
    operations: { const: 1 },
    name: { type: 'string' },
    description: { type: 'string' },
    docks: {
      type: 'object',
      description: 'By the id of a dock in the scenario.',
      additionalProperties: closed([], {
        mode: { const: 'both', description: 'Each truck is unloaded and then loaded again.' },
        appointments: list(closed(['at'], appointment), 'Trucks booked to come to this door.'),
        closures: list(closed(['from', 'to'], { from: seconds, to: metres, reason: { type: 'string' } }), 'Times the door takes no new truck.'),
        staging: {
          ...closed(['capacity'], {
            capacity: { ...count, maximum: 100_000, description: 'Loads it holds.' },
            loadTime: { ...seconds, description: 'Seconds to move one load onto the truck. Default 10.' },
            at: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: '[x, z] offset of its first place from the door. Default [3, 0].' },
            columns: { ...count, maximum: 100_000 },
            pitch: metres,
            pallets: { ...closed(['orders'], { orders: { ...count, description: 'Orders that make a pallet full.' }, length: metres, width: metres }), description: 'Put the orders for one truck together on pallets; a pallet is one load of the truck. Needs a shipping plan. Default: each order is a load.' },
          }),
          description: 'A floor area inside a door that loads trucks, where loads wait for theirs.',
        },
        interval: { ...dist, description: 'Seconds between trucks that aren\'t booked. Default: none with appointments or in a yard, else the dock\'s own.' },
      }),
    },
    fleets: {
      type: 'object',
      description: 'By the id of a fleet in the scenario.',
      additionalProperties: closed([], {
        drivers: {
          ...closed(['crew'], {
            crew: { type: 'string', description: 'Id of the scenario\'s crew that drives.' },
            crewSkill: { type: 'string' },
            crewPriority: { type: 'number' },
            boardTime: { ...seconds, description: 'Seconds to get on and be ready to drive. Default 10.' },
          }),
          description: 'Each vehicle needs a person aboard to move loads.',
        },
        battery: closed(['runtime', 'chargeTime', 'chargers'], {
          runtime: { ...metres, description: 'Seconds of driving and handling on a full battery.' },
          chargeTime: { ...metres, description: 'Seconds to charge an empty battery to full.' },
          chargers: { ...ids, description: 'Waypoints with a charger, each for one vehicle.' },
          low: { ...share, description: 'Share of a full battery at which a vehicle goes to charge. Default 0.2.' },
          resume: { ...share, description: 'Share at which it may be given work again. Default 0.8.' },
          start: { description: 'Share each vehicle starts with; a list repeats. Default 1.', oneOf: [share, { type: 'array', minItems: 1, items: share }] },
          swap: { ...closed(['time'], { time: { ...metres, description: 'Seconds to change one.' }, spares: { ...count, description: 'Batteries beyond those in the vehicles, charged at the start. Default 1.' } }), description: 'Change the battery at a charger instead of charging it in the vehicle.' },
        }),
        away: away('vehicle', 'Times a vehicle isn\'t used: maintenance, a daily check, or before it is hired.'),
      }),
    },
    crews: {
      type: 'object',
      description: 'By the id of a crew in the scenario.',
      additionalProperties: closed([], { hours: list(closed(['person', 'shifts'], { person: { type: 'integer', minimum: 0, description: 'From 0.' }, shifts: { type: 'array', minItems: 1, items: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'number', minimum: 0, maximum: 86400 } }, description: '[start, end] seconds of the day.' } }), 'Shifts of one person, in place of the crew\'s.'), away: away('person', 'Times one person isn\'t there, on top of the crew\'s shifts.') }),
    },
    stock: {
      type: 'object',
      description: 'By the id of a storage aisle in the scenario.',
      additionalProperties: closed(['hold'], {
        hold: list(
          closed(['reason'], { reason: filled, share: { type: 'number', minimum: 0, maximum: 1, description: 'Share of the loads in stock at the start, drawn at random.' }, skus: { type: 'array', minItems: 1, items: filled, description: 'Or all loads of these items.' }, until: { ...seconds, description: 'When they can be picked again. Default: never.' } }, { anyOf: [{ required: ['share'] }, { required: ['skus'] }] }),
          'Stock that isn\'t to be picked, such as damaged loads.',
        ),
      }),
    },
    yards: list(
      closed(
        ['id', 'doors'],
        {
          id: filled,
          doors: { ...ids, description: 'Ids of docks in the scenario.' },
          appointments: list(closed(['at'], { ...appointment, doors: ids }), 'Trucks booked to come.'),
          interval: dist,
          firstAt: seconds,
          serve: { enum: ['arrival', 'leaveBy'] },
          doorChoice: { enum: ['listed', 'idle'] },
        },
        { anyOf: [{ required: ['interval'] }, { required: ['appointments'] }] },
      ),
      'One queue of trucks for several docks.',
    ),
    pickAreas: list(
      closed(['id', 'position', 'aisles', 'bays', 'crew'], {
        id: filled,
        position: point,
        yaw: { type: 'number', description: 'Degrees.' },
        aisles: count,
        bays: count,
        levels: count,
        bayPitch: metres,
        aislePitch: metres,
        crossAisle: metres,
        crew: { type: 'string', description: 'Id of the scenario\'s crew that picks.' },
        crewPriority: { type: 'number' },
        crewSkill: { type: 'string' },
        pickTime: dist,
        setupTime: seconds,
        dropTime: seconds,
        desk: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: '[x, z] offset where tours start and end; x at 0 or below. Default [-2, 0].' },
        batch: { ...count, description: 'Orders on one tour, at most. Default 1.' },
        batchWait: { ...seconds, description: 'Seconds to wait for a full batch before a picker is called, from when the oldest order not on a tour came. Default 0: at once.' },
        route: { enum: ['serpentine', 'return', 'short'] },
        slotting: { enum: ['spread', 'near'] },
        output: { type: 'string', description: 'Id of the scenario\'s node each picked order goes to.' },
        load,
      }),
      'Rack aisles that people walk with a pick list.',
    ),
    shipping: list(
      closed(['id', 'doors', 'services'], {
        id: filled,
        doors: { ...ids, description: 'Docks that load trucks, each with staging and booked trucks with a leaveBy.' },
        services: {
          type: 'array',
          minItems: 1,
          items: closed(['name', 'lead'], { name: filled, share: seconds, lead: { ...seconds, description: 'Seconds an order needs, at least, before its truck\'s leaveBy.' }, doors: ids }),
        },
        waves: { ...closed(['every', 'ahead'], { every: metres, ahead: metres }), description: 'Release orders together every `every` seconds: those due to leave within `ahead` seconds.' },
        hold: { type: 'boolean', description: 'Trucks wait for all their orders instead of leaving at leaveBy.' },
      }),
      'Plans orders onto booked trucks.',
    ),
    orders: list(
      closed(['area'], { id: filled, list: list(closed(['at', 'skus'], { id: filled, at: seconds, skus: { type: 'array', minItems: 1, items: filled }, truck: { type: 'string', description: 'Id of the booked truck it goes on.' } }), 'The orders themselves, in place of rate, lines and skus.'), rate, lines: dist, skus: closed(['count'], { count, zipf: seconds }), area: { type: 'string', description: 'Id of the pick area.' }, shipping: { type: 'string', description: 'Id of the shipping plan that puts them on trucks.' } }, { anyOf: [{ required: ['rate', 'skus'] }, { required: ['list'] }] }),
      'Orders picked in a pick area.',
    ),
    kpis: list(
      closed(['name'], { name: { type: 'string' }, count: { type: 'string' }, rate: { type: 'string' }, mean: { type: 'string' }, utilisation: { type: 'string' } }),
      'Added to the scenario\'s own KPIs.',
    ),
  }),
};
