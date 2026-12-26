// JSON Schema of the openflow3d/equipment-extra nodes, and the scenario schema
// with them added (schema/scenario-extra-v1.json, written by `npm run scenarios`).
import { dist, filled, fullSchema, load, point, scenarioJsonSchema } from '../scenario/schema.js';

const num = (description: string, min = 0, exclusive = false) => ({ type: 'number', [exclusive ? 'exclusiveMinimum' : 'minimum']: min, description });
const int = (description: string, min = 1) => ({ type: 'integer', minimum: min, description });
const shares = (description: string) => ({ type: 'array', items: { type: 'number', minimum: 0, maximum: 1 }, minItems: 2, maxItems: 2, description });

/** The "stacker" node: a unit-load stacker crane in one aisle (experimental). */
export const stackerJsonSchema = {
  type: 'object',
  description: 'A unit-load stacker crane (AS/RS) in one aisle: travels and lifts at once, single- and dual-command cycles, a pickup/drop-off station at the aisle end (openflow3d/equipment-extra, experimental).',
  required: ['type', 'id', 'position'],
  additionalProperties: false,
  properties: {
    type: { const: 'stacker' },
    id: filled,
    position: { ...point, description: 'The aisle end, where the P/D station is; the aisle runs along local +x.' },
    yaw: { type: 'number', description: 'Degrees.' },
    bays: int('Bays along the aisle, on each side. Default 40.'),
    levels: int('Levels. Default 10.'),
    bayPitch: num('Metres from one bay to the next. Default 1.4.', 0, true),
    levelHeight: num('Metres from one level to the next. Default 1.5.', 0, true),
    pdHeight: num('Height of the P/D station, metres; level j is (j + ½) levels above it. Default 0.5.'),
    travelSpeed: num('Travel speed along the aisle, m/s. Default 3.', 0, true),
    liftSpeed: num('Lift speed, m/s. Default 1.', 0, true),
    handlingTime: num('Seconds to pick up or set down one load. Default 5.'),
    assignment: { enum: ['random', 'closest', 'class'], description: 'Where loads go: a random open location (default), the closest open one, or by class (data.class A, B or C).' },
    classShares: shares('With assignment "class": shares of locations for classes A and B, closest first (C has the rest). Default [0.2, 0.3].'),
    classDemand: shares('With assignment "class": shares of retrievals asking for classes A and B. Default [0.7, 0.2].'),
    dual: { type: 'boolean', description: 'Combine a waiting store and a waiting retrieval into one dual-command cycle. Default true.' },
    retrieveInterval: { ...dist, description: 'Seconds between retrieval requests. Leave out for none.' },
    output: { type: 'string', description: 'Where retrieved loads go; without one they leave the simulation.' },
    inputCapacity: int('Loads that can wait at the P/D input. Default 2.'),
    outputCapacity: int('Retrieved loads that can wait at the P/D output. Default 2.'),
    fill: {
      type: 'object',
      description: 'Stock at the start: count loads, or a share of the locations.',
      additionalProperties: false,
      properties: { count: int('Loads.', 0), share: { type: 'number', minimum: 0, maximum: 1 }, load },
    },
  },
};

/** The "cubegrid" node: cube-grid storage (experimental). */
export const cubeGridJsonSchema = {
  type: 'object',
  description: 'Cube-grid storage: bins stacked in columns under a grid, robots on top that dig for a bin and lower it into a port at the edge, where it is picked from (openflow3d/equipment-extra, experimental).',
  required: ['type', 'id', 'position'],
  additionalProperties: false,
  properties: {
    type: { const: 'cubegrid' },
    id: filled,
    position: { ...point, description: "The grid's corner at floor level; columns run along local +x, rows along +z." },
    yaw: { type: 'number', description: 'Degrees.' },
    columns: int('Cells along x. Default 10.'),
    rows: int('Cells along z. Default 8.'),
    depth: int('Bins a stack holds. Default 8.'),
    cellSize: num('Metres from one cell to the next. Default 0.7.', 0, true),
    binHeight: num('Metres per bin in a stack. Default 0.33.', 0, true),
    robots: int('Robots on the grid. Default 4.'),
    speed: num('Robot speed on the grid, m/s, along x then z. Default 3.', 0, true),
    handleTime: num('Seconds to lift a bin out of a stack or lower one onto a stack or into a port. Default 4.'),
    fill: { type: 'number', minimum: 0, exclusiveMaximum: 1, description: "Share of the grid's places filled with bins at the start; below 1, to leave room to dig. Default 0.85." },
    zipf: num('Zipf exponent of bin popularity: 0 asks for every bin alike, 1 is a long tail. Default 1.'),
    placement: { enum: ['port', 'random'], description: 'Where a picked bin goes back on top: a random stack with room ("random", default) or the stack with room nearest its port ("port").' },
    requestInterval: { ...dist, description: 'Seconds between requests for a bin. Leave out for none.' },
    ports: {
      type: 'array',
      minItems: 1,
      description: 'Where bins are picked from. Default: one port at [-1, 0].',
      items: {
        type: 'object',
        required: ['at'],
        additionalProperties: false,
        properties: {
          at: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2, description: 'The cell [column, row], just outside the grid beside it.' },
          pickTime: { ...dist, description: 'Seconds to pick from a bin. Default 20.' },
          output: { type: 'string', description: 'Where each pick goes, as an "item" load.' },
          capacity: int('Bins the port holds at once. Default 2.'),
        },
      },
    },
  },
};

/** The "tugger" node: tugger (milk-run) trains (experimental). */
export const tuggerJsonSchema = {
  type: 'object',
  description: 'Tugger (milk-run) trains: tugs pulling trailers round a closed route, leaving the depot (the first route point) on a timetable or when full, standing at every stop to drop the loads for it and pick up what waits there (openflow3d/equipment-extra, experimental). Loads handed to it wait at the depot.',
  required: ['type', 'id', 'route', 'stops'],
  additionalProperties: false,
  properties: {
    type: { const: 'tugger' },
    id: filled,
    route: { type: 'array', minItems: 2, items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }, description: 'The route on the floor, [x, z] points in metres, closed back to the first, which is the depot.' },
    speed: num('m/s. Default 1.5.', 0, true),
    trains: int('Trains on the route. Default 1.'),
    trailers: int('Trailers each tug pulls. Default 3.'),
    trailerCapacity: int('Loads per trailer. Default 4.'),
    dwell: { ...dist, description: 'Seconds a train stands at each stop. Default 30.' },
    departure: { enum: ['timetable', 'full'], description: '"timetable" (default): a train leaves every interval seconds, late if none is back; "full": a train leaves once full, or after interval if it has a load.' },
    interval: num('Seconds between departures (timetable), or the longest a train with loads waits to fill. Default 600.'),
    depotCapacity: int('Loads that can wait at the depot. Default 50.'),
    returnTo: { type: 'string', description: 'Where loads brought back from the stops go, at the depot.' },
    stops: {
      type: 'array',
      minItems: 1,
      description: 'The stations on the route, each at a route point.',
      items: {
        type: 'object',
        required: ['at'],
        additionalProperties: false,
        properties: {
          id: { type: 'string', minLength: 1, description: 'Unique on the route; loads with data.stop set to it are dropped here. Default "stop<k>".' },
          at: int('The route point it stands at, 1 or more (0 is the depot).'),
          share: num('Share of the loads without a stop (or a dest that is a stop output) that are for it. Default 1.'),
          output: { type: 'string', description: 'Where dropped loads go.' },
          pickInterval: { ...dist, description: 'Seconds between loads waiting here to go back. Leave out for none.' },
          pickCapacity: int('Loads that can wait here to go back. Default 20.'),
        },
      },
    },
  },
};

/** The node schemas openflow3d/equipment-extra adds, in order. */
export const equipmentExtraNodeSchemas: object[] = [stackerJsonSchema, cubeGridJsonSchema, tuggerJsonSchema];

/** The scenario schema with the openflow3d/equipment-extra nodes among the node types. */
export function scenarioExtraJsonSchema(): object {
  const s = fullSchema(scenarioJsonSchema) as unknown as { $id: string; title: string; properties: { nodes: { items: { oneOf: object[] } } } };
  s.$id = s.$id.replace('scenario-v1.json', 'scenario-extra-v1.json');
  s.title = 'openflow3d scenario, with openflow3d/equipment-extra nodes (experimental)';
  s.properties.nodes.items.oneOf.push(...JSON.parse(JSON.stringify(equipmentExtraNodeSchemas)));
  return s;
}
