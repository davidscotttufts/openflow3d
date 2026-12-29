import { BAND_SHAPES } from './limits.js';
/** An id or a name: not empty, as the validator has it. Its type leaves `minLength` out, so the exported type of the schema stays as released. */
export const filled = { type: 'string', minLength: 1 } as { readonly type: 'string' };
/** The distribution forms added in v1.z (gamma, Weibull, beta, Erlang, empirical): see `AnyDist`. */
const moreDists = [
  { type: 'object', required: ['gamma'], properties: { gamma: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: '[shape, scale]' } }, additionalProperties: false },
  { type: 'object', required: ['weibull'], properties: { weibull: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: '[shape, scale]' } }, additionalProperties: false },
  { type: 'object', required: ['beta'], properties: { beta: { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4, description: '[alpha, beta, min, max]' } }, additionalProperties: false },
  { type: 'object', required: ['erlang'], properties: { erlang: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: '[k (integer ≥ 1), mean]' } }, additionalProperties: false },
  {
    type: 'object',
    required: ['empirical'],
    properties: { empirical: { type: 'array', items: { type: 'number' }, minItems: 1, description: 'Values to resample' }, smooth: { type: 'boolean', description: 'Linear between sorted values' } },
    additionalProperties: false,
  },
];
/** JSON Schema (2020-12) for scenario files, for editor completion and checks. */
export const dist = {
  description: 'Seconds or a count: a number or a distribution.',
  oneOf: [
    { type: 'number', minimum: 0 },
    { type: 'object', required: ['const'], properties: { const: { type: 'number', minimum: 0 } as { type: string } }, additionalProperties: false },
    { type: 'object', required: ['uniform'], properties: { uniform: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } }, additionalProperties: false },
    { type: 'object', required: ['exp'], properties: { exp: { type: 'number', minimum: 0 } }, additionalProperties: false },
    { type: 'object', required: ['normal'], properties: { normal: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } }, additionalProperties: false },
    { type: 'object', required: ['triangular'], properties: { triangular: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 } }, additionalProperties: false },
    { type: 'object', required: ['lognormal'], properties: { lognormal: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } }, additionalProperties: false },
    { type: 'object', required: ['choice'], properties: { choice: { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } } }, additionalProperties: false },
    // The v1.z forms; typed as nothing, so the exported type of the schema stays as released.
    ...(moreDists as unknown as []),
  ],
};
const policy = {
  description: 'Rule name (e.g. "fleet.nearestLoad") or { name, params }; omitted: built-in.',
  oneOf: [{ type: 'string' }, { type: 'object', required: ['name'], additionalProperties: false, properties: { name: { type: 'string' }, params: { type: 'object' } } }],
};
/** A description kept out of the exported type: a new literal property would change the public signature of scenarioJsonSchema. */
const note = (description: string): object => ({ description });

export const point = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '[x,y,z] m, y up' };
export const rate = {
  description: 'Per hour: a number, or daily [hour 0–24, per hour] points, linear between and wrapping at midnight: [[0, 60], [12, 180]] goes 60 → 180 at noon → 60. For a step repeat the hour: [[0, 60], [12, 60], [12, 180], [24, 180]].',
  oneOf: [{ type: 'number', minimum: 0 }, { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }, minItems: 1 }],
};
export const load = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string' },
    length: { type: 'number', exclusiveMinimum: 0 },
    width: { type: 'number', exclusiveMinimum: 0 },
    height: { type: 'number', exclusiveMinimum: 0 },
    dest: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, minItems: 1 }], description: 'Node id; a list: one at random per load.' },
    color: { oneOf: [{ type: 'string', pattern: '^#[0-9a-fA-F]{6}$' }, { type: 'number' }] },
    data: { type: 'object' },
  },
};
const handler = { type: 'object', additionalProperties: false, properties: { speed: { type: 'number' }, accel: { type: 'number' }, handlingTime: { type: 'number' } } };
/**
 * Field detail kept out of the compact schema (`JSON.stringify(scenarioJsonSchema)`, what assistants get when the
 * described one is too long) and served per node type (`scenario_schema` with `type`): the keys stay on the object,
 * not enumerable, so JSON.stringify skips them and `fullSchema` puts them back where they were.
 */
const detail = <const T extends object>(o: T, ...keys: string[]): T => {
  for (const k of keys) Object.defineProperty(o, k, { enumerable: false });
  return o;
};
/** `o` with `extra`'s fields added as field detail (not enumerable, see `detail`), after its own. */
const withDetail = <const T extends object>(o: T, extra: object): T => {
  for (const [k, v] of Object.entries(extra)) Object.defineProperty(o, k, { value: v, enumerable: false });
  return o;
};
/** An aisle's shuttle (v1.4): the handler, with the band fields (levels, bands, change, ..., changeLift) as field detail. */
const aisleShuttle = { type: 'object', additionalProperties: false, properties: /* @__PURE__ */ withDetail({ ...handler.properties }, BAND_SHAPES) } as unknown as typeof handler;
/** An aisle's depth: 1 or 2 in the compact schema and the exported type; up to 8 since v1.4 (`$full`, see `fullSchema`). */
const aisleDepth = /* @__PURE__ */ withDetail({ enum: [1, 2] }, { $full: { type: 'integer', minimum: 1, maximum: 8 } }) as { readonly enum: readonly [1, 2] };
/** An aisle's deep-rack fields (v1.4), as field detail: `depth` up to 8 is `aisleDepth`'s full form. */
const aisleDeep = { placement: { enum: ['front-first', 'by-class', 'same-sku'] }, rehandleTo: { enum: ['first', 'nearest'] }, liftRoles: { enum: ['split', 'both'] } };
const num = { type: 'number' };
/** The aisle's feed fields (v1.4) and front lanes (v1.4); their descriptions are in schema-help.ts. */
const aisleFeed = {
  inSide: { enum: [1, -1] },
  feedX: { type: 'number' },
  frontCrosswise: { type: 'boolean' },
  bufferBeside: { type: 'number', minimum: 0, maximum: 10 },
  feedBeside: { type: 'boolean' },
  front: /* @__PURE__ */ detail(
    {
      type: 'array',
      $comment: 'Lanes F1.. { height, role: in|out|both, lift?, inSide?, distance?, queueCapacity?, output? }: scenario_schema type "aisle"',
      minItems: 1,
      items: {
        type: 'object',
        required: ['height', 'role'],
        additionalProperties: false,
        properties: { height: num, role: { enum: ['in', 'out', 'both'] }, lift: { type: 'integer', minimum: 0 }, inSide: { enum: [1, -1] }, distance: num, queueCapacity: { type: 'integer', minimum: 1 }, output: { type: 'string' } },
      },
    },
    'minItems',
    'items',
  ),
};
/** A vertical lift between conveyor levels (v1.4). */
const liftNode = {
  type: 'object',
  $comment: 'Fields: scenario_schema type "lift"',
  required: ['type', 'id', 'position', 'levels'],
  additionalProperties: false,
  properties: {
    type: { const: 'lift' },
    id: filled,
    position: point,
    yaw: num,
    levels: /* @__PURE__ */ detail({ type: 'array', minItems: 1, items: { type: 'object', required: ['height'], additionalProperties: false, properties: { height: num, output: { type: 'string' }, to: { type: 'string' } } } }, 'minItems', 'items'),
    carriage: /* @__PURE__ */ detail({ type: 'object', additionalProperties: false, properties: { loads: { enum: [1, 2, 3] }, pitch: num } }, 'additionalProperties', 'properties'),
    speed: num,
    accel: num,
    transferTime: num,
    queueCapacity: { type: 'integer' },
    boardingWait: num,
  },
};
const segment = {
  oneOf: [
    { type: 'object', required: ['straight'], properties: { straight: { type: 'number', exclusiveMinimum: 0 } }, additionalProperties: false },
    { type: 'object', required: ['arc'], properties: { arc: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 3, description: '[radius, degrees] or [radius, degrees, rise] for a spiral' } }, additionalProperties: false },
    { type: 'object', required: ['climb'], properties: { climb: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: '[length, rise]' } }, additionalProperties: false },
    { type: 'object', required: ['to'], properties: { to: point }, additionalProperties: false },
  ],
};

const path = { type: 'object', required: ['start', 'segments'], additionalProperties: false, properties: { start: point, heading: { type: 'number' }, segments: { type: 'array', items: segment, minItems: 1 } } };

export const scenarioJsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/davidscotttufts/openflow3d/schema/scenario-v1.json',
  title: 'openflow3d scenario',
  type: 'object',
  required: ['version', 'nodes'],
  additionalProperties: false,
  properties: {
    $schema: { type: 'string' },
    version: { const: 1 },
    name: { type: 'string' },
    description: { type: 'string' },
    // Bounds as SCENARIO_LIMITS (validate.ts).
    seed: { type: 'integer', minimum: 0, maximum: 4294967295 },
    dt: { type: 'number', minimum: 0.0001, maximum: 10 },
    duration: { type: 'number', exclusiveMinimum: 0, maximum: 2592000 },
    warmup: { type: 'number', minimum: 0, description: 'Seconds run before a view\'s first frame.' },
    streams: { enum: ['shared', 'separate'], description: '"separate" (default: demand and failures on own streams, for common random numbers) or "shared".' },
    nodes: {
      type: 'array',
      minItems: 1,
      items: {
        oneOf: [
          {
            type: 'object',
            required: ['type', 'id', 'path'],
            additionalProperties: false,
            properties: {
              type: { const: 'track' },
              id: filled,
              path,
              speed: { type: 'number', exclusiveMinimum: 0 },
              spacing: { type: 'number', minimum: 0, maximum: 100, description: 'Gap in metres between queued loads. Default 0.05.' },
              curveSpacing: { type: 'boolean', description: 'Spacing as a clear gap on bends too. Default true; false: along the belt only.' },
              width: { type: 'number', exclusiveMinimum: 0 },
              policy: { enum: ['wait', 'recirculate'] },
              exits: { type: 'array', items: { type: 'string' } },
              style: { enum: ['roller', 'belt'] },
              supports: { enum: ['legs', 'hangers', 'none'], description: 'How a raised conveyor is held up. Default "legs".' },
              mergePolicy: { enum: ['first-come', 'alternate', 'priority'], description: 'Who goes first when tracks leading into this one both have loads waiting: "alternate" (default) turns by mergeWeight; "first-come" the earlier arrival; "priority" the higher mergePriority. At its exits a load waits for the exit its destination needs and holds up every load behind it, even when another exit is free; a load with no destination takes the first exit that is up, full or not. To share work between stations, give each station its own short spur (a few metres) off the main track.' },
              mergeWeight: { type: 'number', exclusiveMinimum: 0, description: 'Share of turns at an "alternate" merge it leads into. Default 1.' },
              mergePriority: { type: 'number', description: 'Rank at a "priority" merge it leads into; higher first. Default 0.' },
              mergeClearance: { type: 'number', minimum: 0, maximum: 1, description: 'As a merge: extra clear gap (m) around loads in its zone. Default 0. Changes timing.' },
              mergeSweep: { type: 'boolean', description: 'As a merge: clear loads by their diagonal (turning sweep). Default false. Changes timing.' },
              transferTime: { type: 'number', minimum: 0, maximum: 600, description: 'Right-angle transfer at the end: seconds each load stops to be turned. Changes timing.' },
              transferAccel: { type: 'number', exclusiveMinimum: 0, maximum: 50, description: 'Braking into and out of the transfer, m/s². Changes timing.' },
              handoverTime: { anyOf: [{ type: 'number', minimum: 0, maximum: 600 }, { const: 'length' }], description: 'Seconds to roll off onto the next node, both held; "length": length at the slower speed. Changes timing.' },
            },
          },
          {
            type: 'object',
            required: ['type', 'id', 'position', 'processTime'],
            additionalProperties: false,
            properties: {
              type: { const: 'station' },
              id: filled,
              position: point,
              yaw: { type: 'number' },
              capacity: { type: 'integer', minimum: 1, ...note('Loads worked on at once (people or machine places), not room to wait. Default 1.') },
              processTime: dist,
              output: { type: 'string' },
              slotPitch: { type: 'number', exclusiveMinimum: 0 },
              columns: { type: 'integer', minimum: 1, description: 'Load positions across; the rest go in rows. Default 1.' },
              operator: { enum: ['human', 'none'], description: '"none" for a machine. Default "human".' },
              operatorAt: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
              crew: { type: 'string', description: 'Id of the crew whose people walk here to work.' },
              crewPriority: { type: 'number', description: 'Priority for the crew (higher first). Default 0.' },
              crewSkill: { type: 'string', description: 'Skill a crew member needs to work here.' },
              entryTime: { type: 'number', minimum: 0, maximum: 600, description: 'Seconds a load takes to move into place before work. Changes timing.' },
              entrySpeed: { type: 'number', exclusiveMinimum: 0, maximum: 10, description: 'm/s a load moves into place at (length / entrySpeed s before work). Changes timing.' },
            },
          },
          {
            type: 'object',
            required: ['type', 'id', 'home'],
            additionalProperties: false,
            description: 'People who walk to the stations naming it as their crew.',
            properties: {
              type: { const: 'crew' },
              id: filled,
              home: point,
              size: { type: 'integer', minimum: 1, maximum: 2000 },
              speed: { type: 'number', exclusiveMinimum: 0, description: 'Walking speed in m/s. Default 1.2.' },
              route: { enum: ['manhattan', 'straight'] },
              returnHome: { type: 'boolean' },
              shifts: { type: 'array', items: { type: 'array', items: { type: 'number', minimum: 0, maximum: 86400 }, minItems: 2, maxItems: 2 }, description: 'Shifts as [start, end] seconds of the day.' },
              breaks: { type: 'object', required: ['after', 'length'], additionalProperties: false, properties: { after: { type: 'number', exclusiveMinimum: 0 }, length: { type: 'number', minimum: 0 } } },
              fatigue: { type: 'number', minimum: 0, maximum: 1, description: 'Work slows by this share per hour since the last break.' },
              learning: { type: 'object', required: ['first', 'halfLife'], additionalProperties: false, properties: { first: { type: 'number', minimum: 1, maximum: 10 }, halfLife: { type: 'number', exclusiveMinimum: 0 } } },
              skills: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
              walkGraph: { type: 'object', required: ['waypoints', 'lanes'], additionalProperties: false, properties: { waypoints: { type: 'object', additionalProperties: point }, lanes: { type: 'array', items: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 2 } } } },
              policy,
            },
          },
          {
            type: 'object',
            required: ['type', 'id', 'position'],
            additionalProperties: false,
            properties: /* @__PURE__ */ withDetail({
              type: { const: 'aisle' },
              id: filled,
              position: point,
              yaw: { type: 'number' },
              levels: { type: 'integer', minimum: 1, maximum: 200 },
              bays: { type: 'integer', minimum: 1, maximum: 5000 },
              depth: aisleDepth,
              lifts: { enum: [1, 2] },
              liftLoads: /* @__PURE__ */ detail({ type: 'integer', minimum: 1, description: 'Loads per lift trip (handling devices × loads each). Default 1.' }, 'description'),
              bayPitch: { type: 'number' },
              levelHeight: { type: 'number' },
              firstLevel: { type: 'number' },
              transferHeight: { type: 'number' },
              slotDepth: /* @__PURE__ */ detail({ type: 'number', exclusiveMinimum: 0, description: 'Rack depth per position in metres. Default 0.65.' }, 'description'),
              frontLength: /* @__PURE__ */ detail({ type: 'number', minimum: 0, description: 'Metres from the lift to the first bay. Default 3 (more if buffers need it).' }, 'description'),
              bufferCapacity: /* @__PURE__ */ detail({ type: 'integer', minimum: 1, description: 'In-rack buffer places per level, each direction. Default 2.' }, 'description'),
              queueCapacity: /* @__PURE__ */ detail({ type: 'integer', minimum: 1, description: 'Infeed and outfeed queue places at the front. Default 3.' }, 'description'),
              shuttle: aisleShuttle,
              lift: handler,
              output: { type: 'string' },
              fill: { type: 'object', additionalProperties: false, properties: { count: { type: 'integer', minimum: 0 }, share: { type: 'number', minimum: 0, maximum: 1 }, skus: { type: 'integer', minimum: 1 }, load } },
              policy,
              // Since v1.4, last: kept out of the exported type (it stays as released).
              ...(aisleFeed as {}),
            }, aisleDeep),
          },
          {
            type: 'object',
            required: ['type', 'id', 'output'],
            additionalProperties: false,
            properties: { type: { const: 'source' }, id: filled, output: { type: 'string' }, interval: dist, rate, limit: { type: 'integer', minimum: 1 }, load },
          },
          { type: 'object', required: ['type', 'id'], additionalProperties: false, properties: { type: { const: 'sink' }, id: filled, position: point } },
          {
            type: 'object',
            description: 'Closed-loop tilt-tray or cross-belt sorter. Inducts: node ids tracks lead into.',
            required: ['type', 'id', 'path', 'inducts', 'chutes'],
            additionalProperties: false,
            properties: {
              type: { const: 'sorter' },
              id: filled,
              path,
              carriers: { type: 'integer', minimum: 1, maximum: 20000 },
              pitch: { type: 'number', exclusiveMinimum: 0 },
              speed: { type: 'number', exclusiveMinimum: 0 },
              style: { enum: ['tilt-tray', 'cross-belt'] },
              maxLaps: { type: 'integer', minimum: 1 },
              inducts: { type: 'array', minItems: 1, items: { type: 'object', required: ['id', 'at'], additionalProperties: false, properties: { id: filled, at: { type: 'number', minimum: 0 }, capacity: { type: 'integer', minimum: 1 }, place: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } } } },
              chutes: { type: 'array', minItems: 1, items: { type: 'object', required: ['at', 'to'], additionalProperties: false, properties: { at: { type: 'number', minimum: 0 }, to: { type: 'string' }, reject: { type: 'boolean' } } } },
              policy,
            },
          },
          {
            type: 'object',
            description: 'Goods-to-person workstation. Tracks lead into "<id>.source" and "<id>.order".',
            required: ['type', 'id', 'position'],
            additionalProperties: false,
            properties: {
              type: { const: 'workstation' },
              id: filled,
              position: point,
              yaw: { type: 'number' },
              orderPorts: { type: 'integer', minimum: 1 },
              holdSource: { type: 'boolean', description: 'Keep a source load while an order needing its SKU is on its way. Default false.' },
              maxHold: { type: 'number', exclusiveMinimum: 0, description: 'Longest a source is held for an inbound order, s. Default 120.' },
              sourcePorts: { type: 'integer', minimum: 1 },
              pickTime: dist,
              sourceOutput: { type: 'string' },
              orderOutput: { type: 'string' },
              operator: { enum: ['human', 'robot'] },
              operatorAt: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
            },
          },
          {
            type: 'object',
            description: 'Mobile robots on a waypoint graph. Pickups: node ids tracks lead into. A vehicle reserves the next waypoint before driving, so a lane holds one vehicle at a time: on shared lanes put waypoints every few metres, and homes off the through lanes. Lanes are two-way unless marked [from, to, "one-way"]; opposite ways on a two-way lane meet head-on, so for passing use a loop of one-way lanes.',
            required: ['type', 'id', 'vehicles', 'waypoints', 'lanes', 'pickups', 'dropoffs'],
            additionalProperties: false,
            properties: {
              type: { const: 'fleet' },
              id: filled,
              kind: { enum: ['amr', 'agv', 'forklift'] },
              vehicles: { type: 'integer', minimum: 1, maximum: 2000 },
              speed: { type: 'number', exclusiveMinimum: 0 },
              handlingTime: { type: 'number', minimum: 0 },
              patience: { type: 'number', minimum: 0 },
              traffic: { enum: ['reserve', 'pibt'] },
              waypoints: { type: 'object', additionalProperties: point },
              lanes: { type: 'array', minItems: 1, items: { type: 'array', minItems: 2, maxItems: 3, prefixItems: [{ type: 'string' }, { type: 'string' }, { const: 'one-way' }] } },
              homes: { type: 'array', items: { type: 'string' } },
              pickups: { type: 'array', minItems: 1, items: { type: 'object', required: ['id', 'at'], additionalProperties: false, properties: { id: filled, at: { type: 'string' }, capacity: { type: 'integer', minimum: 1 }, place: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }, queueHeading: { type: 'number' } } } },
              dropoffs: { type: 'array', minItems: 1, items: { type: 'object', required: ['id', 'at', 'output'], additionalProperties: false, properties: { id: filled, at: { type: 'string' }, output: { type: 'string' }, place: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } } } },
              carry: { type: 'object', additionalProperties: false, properties: { ahead: { type: 'number' }, height: { type: 'number' } } },
              policy,
            },
          },
          {
            type: 'object',
            required: ['type', 'id', 'position'],
            additionalProperties: false,
            properties: { type: { const: 'palletizer' }, id: filled, position: point, yaw: { type: 'number' }, perLayer: { type: 'integer', minimum: 1 }, layers: { type: 'integer', minimum: 1 }, cycleTime: { type: 'number', minimum: 0 }, output: { type: 'string' }, pallet: load, overhang: { enum: ['warn', 'refuse'], description: 'Case bigger than the pallet: stack with a warning (default) or refuse.' } },
          },
          {
            type: 'object',
            required: ['type', 'id', 'position'],
            additionalProperties: false,
            properties: { type: { const: 'depalletizer' }, id: filled, position: point, yaw: { type: 'number' }, cycleTime: { type: 'number', minimum: 0 }, cases: { type: 'integer', minimum: 1 }, case: load, output: { type: 'string' }, palletOutput: { type: 'string' } },
          },
          {
            type: 'object',
            description: 'Truck dock door: inbound trucks unload onto output; outbound trucks take loads.',
            required: ['type', 'id', 'position', 'mode', 'interval'],
            additionalProperties: false,
            properties: {
              type: { const: 'dock' },
              id: filled,
              position: point,
              yaw: { type: 'number' },
              mode: { enum: ['inbound', 'outbound'] },
              interval: dist,
              firstAt: { type: 'number', minimum: 0 },
              capacity: { type: 'integer', minimum: 1 },
              trailer: { type: 'object', additionalProperties: false, properties: { length: { type: 'number', exclusiveMinimum: 0 }, width: { type: 'number', exclusiveMinimum: 0 }, height: { type: 'number', exclusiveMinimum: 0 } } },
              handlingTime: { type: 'number', minimum: 0 },
              load,
              output: { type: 'string' },
              maxDwell: { type: 'number', minimum: 0 },
              maneuverTime: { type: 'number', minimum: 0 },
              unloadTo: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
            },
          },
          // Since v1.4; typed as nothing, so the exported type of the schema stays as released.
          ...([liftNode] as unknown as []),
        ],
      },
    },
    demand: {
      type: 'array',
      items: {
        type: 'object',
        required: ['type', 'rate', 'skus', 'release'],
        additionalProperties: false,
        properties: {
          type: { const: 'orders' },
          id: filled,
          rate,
          lines: dist,
          skus: { type: 'object', required: ['count'], additionalProperties: false, properties: { count: { type: 'integer', minimum: 1 }, zipf: { type: 'number', minimum: 0 } } },
          release: {
            type: 'object',
            required: ['from', 'to'],
            additionalProperties: false,
            properties: { from: { type: 'array', items: { type: 'string' }, minItems: 1 }, to: { type: 'array', items: { type: 'string' }, minItems: 1 }, wip: { type: 'integer', minimum: 1 }, returnTo: { enum: ['any', 'origin'] }, aisleChoice: { enum: ['first', 'rotate'] }, policy },
          },
        },
      },
    },
    failures: {
      type: 'array',
      items: {
        type: 'object',
        required: ['target'],
        additionalProperties: false,
        properties: { target: { type: 'string', description: '"<node>", "<aisle>/shuttle/<level>", "<aisle>/lift/<i>", "<sorter>/chute/<i>" or "<fleet>/vehicle/<i>"' }, at: { type: 'number', minimum: 0 }, duration: { type: 'number', exclusiveMinimum: 0 }, mtbf: dist, mttr: dist },
      },
    },
    equipment: {
      type: 'array',
      description: 'Records node values came from (by `openflow3d equip`); not read by the build.',
      items: {
        type: 'object',
        required: ['node', 'id', 'version', 'digest'],
        additionalProperties: false,
        properties: { node: { type: 'string', minLength: 1, description: 'A node id.' } as { readonly type: 'string'; readonly description: 'A node id.' }, id: { type: 'string', minLength: 1, description: 'The equipment record id.' } as { readonly type: 'string'; readonly description: 'The equipment record id.' }, version: filled, digest: { type: 'string', description: 'SHA-256 of the record.' } },
      },
    },
    kpis: {
      ...note('Each: a name and exactly one of count, rate, mean, utilisation: one figure per KPI.'),
      type: 'array',
      items: {
        type: 'object',
        required: ['name'],
        additionalProperties: false,
        properties: { name: filled, count: { type: 'string' }, rate: { type: 'string' }, mean: { type: 'string' }, utilisation: { type: 'string' } },
      },
    },
  },
} as const;


/**
 * @internal A deep copy of a schema with its field detail (the keys `JSON.stringify` skips) and without the compact
 * schema's `$comment` pointers: what schema/scenario-v1.json, `describeScenarioSchema` and `scenario_schema` with a
 * `type` give. Keys keep their order.
 */
export function fullSchema<T>(s: T): T {
  if (Array.isArray(s)) return s.map(fullSchema) as T;
  if (s === null || typeof s !== 'object') return s;
  // A field whose full form differs from its compact one (an aisle's depth).
  if (Object.hasOwn(s, '$full')) return fullSchema((s as unknown as { $full: T }).$full);
  const out: Record<string, unknown> = {};
  for (const k of Object.getOwnPropertyNames(s)) if (k !== '$comment') out[k] = fullSchema((s as Record<string, unknown>)[k]);
  return out as T;
}
