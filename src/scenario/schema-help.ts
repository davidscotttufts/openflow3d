// Descriptions, with units, for the scenario JSON Schema's properties: what
// schema/scenario-v1.json, the MCP `scenario_schema` tool, the in-page
// assistant and `openflow3d schema` give, for people and models writing a
// scenario. They live here, not in schema.ts, so that the exported type of
// `scenarioJsonSchema` stays as released and the no-bundler tools script
// (which carries the bare schema for the editor) stays small.

import { fullSchema } from './schema.js';

const SECONDS_DIST = 'a number, or a distribution object ({ exp: mean }, { uniform: [min, max] }, …)';

/** Top-level properties. */
const TOP: Record<string, string> = {
  $schema: 'Path or URL of this JSON Schema, for editors. Ignored by the engine.',
  version: 'Scenario format version: always 1.',
  name: 'A name for people, shown in reports and pages.',
  description: 'Free text for people.',
  seed: 'Seed of the random numbers: a whole number from 0 to 4294967295. The same scenario, seed and duration always give the same run. Default 1.',
  dt: 'Fixed simulation time step in seconds (0.0001 to 10). Default 0.02 (50 steps a simulated second). Coarser steps run faster; a step much longer than the shortest process or travel time distorts results (check_scenario warns).',
  duration: 'Default run length in seconds of simulated time (at most 2592000, 30 days), for the CLI, the tools and comparisons. Default 3600.',
  nodes: 'The equipment and flow points, each with a unique id and a "type". Coordinates are metres, x and z on the floor and y up; headings and yaws are degrees from +x toward +z (0 = +x, 90 = +z).',
  demand: 'Order streams for goods-to-person picking: orders at a rate, each with lines of SKUs, released as tote retrievals from aisles to stations.',
  failures: 'Planned (at, duration) or random (mtbf, mttr) breakdowns of nodes or their parts.',
};

const ID = 'Unique id of this node; other nodes name it in output, exits, to and at.';
const OUTPUT = 'Id of the node that finished loads go to (usually a track). Without one they are removed from the simulation.';
const POSITION = '[x, y, z] in metres, y up: where it stands.';
const YAW = 'Heading in degrees from +x toward +z (0 = facing +x, 90 = +z). Default 0.';

/** Properties of a `path` (tracks and sorters). */
const PATH: Record<string, string> = {
  start: '[x, y, z] in metres, y up: where the path begins (y is the conveyor height, e.g. 0.8).',
  heading: 'Initial direction in degrees, in the floor plane, from +x toward +z: 0 = +x, 90 = +z, 180 = −x, 270 (or −90) = −z. Default 0.',
  segments: 'Pieces in order: { straight: metres }, { arc: [radius m, degrees, rise m?] } (positive degrees turn toward +z from +x, i.e. clockwise seen from above), { climb: [length m, rise m] } or { to: [x, y, z] }.',
  'segments[].straight': 'Length in metres, straight ahead.',
};

/** Properties of a load description (`load`, `pallet`, `case`, `fill.load`). */
const LOAD: Record<string, string> = {
  kind: 'Free-form category, e.g. "tote", "carton", "pallet". Default "load".',
  length: 'Length along the direction of travel, in metres. Default 0.6.',
  width: 'Width across the direction of travel, in metres. Default 0.4.',
  height: 'Height in metres. Default 0.3.',
  color: '"#rrggbb", or a number 0xRRGGBB.',
  data: 'Free-form data carried by each load (e.g. { sku: "A1" }), copied to every load made.',
};

/** Properties of a shuttle or lift (`shuttle`, `lift` of an aisle). */
const HANDLER = (speed: number, accel: number, handling: number): Record<string, string> => ({
  speed: `Top speed in m/s. Default ${speed}.`,
  accel: `Acceleration and deceleration in m/s². Default ${accel}.`,
  handlingTime: `Seconds to take or set down a load. Default ${handling}.`,
});

/** The shapes of an aisle shuttle's band fields (v1.4), which the compact schema leaves out. */
const BAND_SHAPES = {
  levels: { type: 'integer', minimum: 1, maximum: 200 },
  bands: { type: 'array', minItems: 1, items: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'integer', minimum: 0 } } },
  change: { enum: ['lift', 'climb'] },
  changeTime: { type: 'number', minimum: 0, maximum: 3600 },
  climbSpeed: { type: 'number', exclusiveMinimum: 0, maximum: 20 },
  climbAccel: { type: 'number', exclusiveMinimum: 0, maximum: 50 },
  perBand: { type: 'integer', minimum: 1, maximum: 200 },
  deepTime: { type: 'number', minimum: 0, maximum: 3600 },
};
/** The shapes of an aisle's deep-rack fields (v1.4), which the compact schema leaves out (its `depth` stays 1 or 2). */
const DEEP_SHAPES = {
  depth: { type: 'integer', minimum: 1, maximum: 8 },
  placement: { enum: ['front-first', 'by-class', 'same-sku'] },
  rehandleTo: { enum: ['first', 'nearest'] },
};
/** An aisle shuttle's bands (v1.4): docs/equipment.md, "Shuttles that serve several levels". */
const BANDS: Record<string, string> = {
  levels: 'Levels each shuttle serves, adjacent, from the bottom (the top band may be shorter). Default 1: a shuttle per level.',
  bands: 'Or the bands as inclusive level ranges, e.g. [[0, 3], [4, 7]], covering every level once.',
  change: '"lift": a shuttle changes level by riding the aisle\'s lift, which loads also use; "climb": it climbs the rack where it stands (climbSpeed, climbAccel). Default "lift".',
  changeTime: 'Seconds to get on or off the lift, or (climb) to latch onto the level climbed to. Default 5.',
  climbSpeed: 'With change "climb": climbing top speed in m/s. Default 1.',
  climbAccel: 'With change "climb": climbing acceleration and deceleration in m/s². Default 1.',
  perBand: 'Shuttles in each band, at most the levels of the smallest band; never two on one level (each locks its level, a climbing one every level it passes). Default 1.',
  deepTime: 'Extra seconds per position deeper, at each end of a move to or from a slot (the telescope reaching in). Default 0.',
};

/** The forms of a distribution (`dist`). */
const DIST: Record<string, string> = {
  const: 'Always this value.',
  uniform: '[min, max]: any value between, equally likely.',
  exp: 'Mean of an exponential distribution (memoryless; exponential gaps give Poisson arrivals).',
  normal: '[mean, sd]; draws below 0 become 0.',
  triangular: '[min, mode, max].',
  lognormal: '[mean, sd] of the value itself (not of its log); mean > 0.',
  choice: '[[value, weight], …]: one of the values, with chances in proportion to the weights.',
};

/** Node properties by node type. Paths with "." go into objects, "[]." into each item of a list. */
const NODES: Record<string, Record<string, string>> = {
  track: {
    type: 'A conveyor along a path.',
    id: ID,
    path: 'Where the conveyor runs: a start point, an initial heading and segments.',
    speed: 'Conveyor speed in m/s. Default 0.8.',
    width: 'Conveyor width in metres (for display and clearances). Default 0.56.',
    policy: 'When the exit a load wants is full: "wait" (default) holds it at the end of the track until that exit can take it; "recirculate" takes another exit that still leads to its destination, if one can take it now (e.g. round a loop to try again).',
    exits: 'Ids of the nodes loads can go to at the end of the track (tracks, stations, sinks, inducts, pickups…), in order of preference; a load whose dest is set goes the way that leads there. Without exits, loads stop at the end of the track.',
    style: 'How it looks: "roller" (default) or "belt".',
  },
  station: {
    type: 'A place where loads are worked on for a process time (picking, packing, a machine).',
    id: ID,
    position: POSITION,
    yaw: YAW,
    processTime: `Seconds per load: ${SECONDS_DIST}.`,
    output: OUTPUT,
    slotPitch: 'Spacing between load positions at the station, in metres. Default 0.7.',
    operatorAt: "Where the operator stands, [x, z] in metres in the station's own frame. Default: just behind the table, on +x.",
  },
  crew: {
    type: 'A pool of people who walk to the stations that name it as their crew.',
    id: ID,
    home: '[x, y, z] in metres: where the crew starts and waits.',
    size: 'Number of people: a whole number, 1 to 2000. Default 1.',
    route: 'How walking distance is measured: "manhattan" (along aisles, |dx| + |dz|, default) or "straight".',
    returnHome: 'Walk home when idle (true), or wait where the last task ended (false, the default).',
    breaks: 'A break of length seconds once a person has worked after seconds since the last one (taken between tasks).',
    'breaks.after': 'Seconds of work before a break.',
    'breaks.length': 'Length of the break in seconds.',
    learning: 'Learning curve: the first task takes first times as long, and the extra halves every halfLife tasks a person does.',
    'learning.first': 'How many times as long the first task takes: 1 to 10.',
    'learning.halfLife': 'Tasks after which the extra time has halved.',
    skills: 'Skills of each person, by index: [["pick"], ["pick", "pack"]]. The list repeats if shorter than the crew. A station with crewSkill only gets people who have it.',
    walkGraph: 'Walk only along these waypoints and lanes (instead of straight or manhattan lines).',
    'walkGraph.waypoints': 'Waypoints by id: { "a": [x, y, z], … } in metres.',
    'walkGraph.lanes': 'Lanes as [from id, to id], walkable both ways.',
  },
  aisle: {
    type: 'An automated storage aisle: racks on both sides, a shuttle per level and a lift at the front.',
    id: ID,
    position: '[x, y, z] in metres: the front centre of the aisle at floor level. The aisle runs along its local +x (turned by yaw).',
    yaw: YAW,
    levels: 'Storage levels: 1 to 200. Default 8. Each has its own shuttle, unless shuttle.levels or shuttle.bands give a shuttle several.',
    bays: 'Bays along the aisle, per side: 1 to 5000. Default 20.',
    depth: 'Loads per bay per side: 1 (single-deep), 2 (double-deep), up to 8 (racks more than two deep run in Node: the CLI and the npm package). Default 1.',
    placement: 'Where a new load goes, as deep into a lane (bay side) as the shuttle reaches: "front-first" (the first lane from the front with room), "by-class" (by the load\'s data.class: A in front positions near the lift, C in rear positions, B as front-first) or "same-sku" (a lane holding the load\'s data.sku only, else an empty one). Default "front-first".',
    rehandleTo: 'Where a load in front of a deeper one being retrieved is moved: "first" (the first free place on the level from the front) or "nearest" (the nearest free place). Default "first".',
    lifts: '1 lift serving both directions, or 2 (one inbound, one outbound). Default 1.',
    bayPitch: 'Bay length along the aisle in metres. Default 0.75.',
    levelHeight: 'Vertical distance between levels in metres. Default 0.5.',
    firstLevel: 'Height of level 0 in metres. Default 0.6.',
    transferHeight: 'Height of the infeed and outfeed conveyors at the front, in metres. Default 0.8.',
    inSide: 'Side (1 or -1, local z) of the in-feed, in-buffers and in-lift; the out ones are opposite. Default -1.',
    feedX: "Metres from the aisle's start to the feeds' first place (later ones queue towards the start); the lifts stand there too. Default -0.8.",
    frontCrosswise: 'true: a load that fits a bay only crosswise stays crosswise in the feeds and on the lifts. Default false.',
    front: 'Front lanes F1, F2, … at several heights, in place of the one in- and out-feed at transferHeight (no lane is needed there). Tracks feed lane k through the node "<aisle id>.F<k>.in"; the aisle\'s own lifts reach every lane. Default: one lane F1 at transferHeight, both ways.',
    'front[].height': 'Height of the lane in metres, as transferHeight (the aisle\'s own y): from 0 to the top of the rack.',
    'front[].role': '"in": loads enter here; "out": they leave here; "both": either.',
    'front[].lift': 'The aisle lift that serves it, from 0 (with lifts 2, 0 is the in lift and 1 the out lift). Default: by role.',
    'front[].inSide': 'Side (1 or -1, local z) of the lane; for "both", of its in-feed (its out-feed is opposite). Default: the side of its lift.',
    'front[].distance': 'Metres along the aisle from the lift to the lane\'s first place. Default: as feedX gives (0.8 without it).',
    'front[].queueCapacity': 'Queue places on the lane, each way. Default: the aisle\'s queueCapacity.',
    'front[].output': 'Id of the node loads leaving at this lane go to. Default: the aisle\'s output.',
    shuttle: 'Shuttle motion and handling, and the levels each shuttle serves (levels or bands; one each by default).',
    lift: 'Lift motion and handling.',
    output: 'Id of the node retrieved loads go to (usually a track).',
    fill: 'Stock at the start: count loads, or a share of the storage positions, spread over skus SKUs.',
    'fill.count': 'Loads to store at the start.',
    'fill.share': 'Share of the storage positions to fill at the start, 0 to 1.',
    'fill.skus': 'Number of SKUs the stock is spread over, each one at least once before any twice; each load gets data.sku. Default: one SKU per load.',
    'fill.load': 'What the stored loads look like. Default kind "tote".',
  },
  lift: {
    type: 'A vertical lift: a carriage between conveyor levels. Tracks feed level k (from 1) through the node "<lift id>.L<k>.in"; loads leave at a level\'s output.',
    id: ID,
    position: '[x, y, z] in metres: the foot of the mast. Loads pass along its local x.',
    yaw: YAW,
    levels: 'The levels, L1 first, each at its own height (any order).',
    'levels[].height': 'Height of the level in metres (world y).',
    'levels[].output': 'Id of the node loads leaving here go to. None: loads only board here.',
    'levels[].to': 'Level ("L3") loads boarding here leave at when their dest does not decide. Default: the first other level with an output.',
    carriage: 'Loads the carriage takes at once, and their pitch.',
    'carriage.loads': '1 to 3, when they leave at the same level. Default 1.',
    'carriage.pitch': 'Metres between loads on the carriage. Default 0.7.',
    speed: 'Carriage top speed in m/s. Default 2.',
    accel: 'Carriage acceleration and deceleration in m/s². Default 2.',
    transferTime: 'Seconds to move one load onto or off the carriage. Default 1.5.',
    queueCapacity: 'Loads that may wait at each level\'s inlet. Default 2.',
    boardingWait: 'With room left on the carriage, wait up to this many seconds for the next load at its level. Default: none.',
  },
  source: {
    type: 'Makes new loads and puts them on its output.',
    id: ID,
    output: 'Id of the node new loads are put on (usually the start of a track). Required.',
    interval: `Seconds between arrivals: ${SECONDS_DIST}. Give this or rate.`,
    limit: 'Stop after this many loads: a whole number, 1 or more. Default: no limit.',
    load: 'What the loads look like and where they go (dest).',
  },
  sink: {
    type: 'Takes loads out of the system and counts them (<id>.consumed, time in system <id>.timeInSystem).',
    id: ID,
    position: '[x, y, z] in metres, for display. Default [0, 0, 0].',
  },
  sorter: {
    type: 'A closed-loop sorter.',
    id: ID,
    path: "The loop the carriers run on; its end must meet its start. Distances along it (inducts' and chutes' at) are measured from its start.",
    carriers: 'Number of carriers (trays or cross-belt cells), evenly spaced, at least 0.3 m apart. Default: one per pitch metres.',
    pitch: 'Carrier spacing in metres when carriers is not given. Default 1.0.',
    speed: 'Loop speed in m/s. Default 2.0.',
    style: 'How carriers look and discharge: "tilt-tray" (default) or "cross-belt".',
    maxLaps: 'Laps a load may make before it goes to the reject chute (if there is one). Default 3.',
    inducts: 'Where loads are put onto carriers. Each induct is a node id that a track leads into.',
    'inducts[].id': 'Node id of the induct, for the track that feeds it.',
    'inducts[].at': 'Distance along the loop, in metres from its start.',
    'inducts[].capacity': 'Loads that can wait at the induct. Default 1.',
    'inducts[].place': '[dx, dz] offset in metres from the induct point where waiting loads stand (e.g. the end of the feed track). Default: on the loop.',
    chutes: 'Where loads leave the loop.',
    'chutes[].at': 'Distance along the loop, in metres from its start.',
    'chutes[].to': 'Id of the node discharged loads go to (usually a short track leading away).',
    'chutes[].reject': 'Loads that make maxLaps laps, or have no reachable chute, go here. Default false.',
  },
  workstation: {
    type: 'A goods-to-person workstation: source totes and order totes meet; units are picked from one to the other.',
    id: ID,
    position: POSITION,
    yaw: YAW,
    orderPorts: 'Order positions (a put wall holds several). Default 1.',
    sourcePorts: 'Source loads that can wait at the station, including the one being picked from. Default 1.',
    pickTime: `Seconds per unit picked: ${SECONDS_DIST}. Default 4.`,
    sourceOutput: 'Id of the node source loads go to when nothing more is picked from them. Without one they are removed.',
    orderOutput: 'Id of the node complete order loads go to. Without one they are removed.',
    operator: 'Who picks, for display: "human" (default) or "robot".',
    operatorAt: "Where the operator (or robot) stands, [x, z] in metres in the station's own frame. Default [0.95, 0] ([0.75, 0] for a robot).",
  },
  fleet: {
    type: 'A fleet of vehicles (AMRs, AGVs, forklifts) that carry loads from pickups to dropoffs.',
    id: ID,
    kind: 'How vehicles look: "amr" (default), "agv" or "forklift".',
    vehicles: 'Number of vehicles: 1 to 2000.',
    speed: 'Travel speed in m/s. Default 1.5.',
    handlingTime: 'Seconds to pick up or set down a load. Default 4.',
    patience: 'Seconds a vehicle waits for a blocked waypoint before it tries another route. Default 8.',
    traffic: 'Traffic control: "reserve" (default; each vehicle reserves its next waypoint) or "pibt" (a central planner, for dense fleets on grids).',
    waypoints: 'Waypoints by id: { "a": [x, y, z], … } in metres. Vehicles drive between them along lanes.',
    lanes: '[from id, to id] usable both ways, or [from id, to id, "one-way"].',
    homes: 'Waypoint ids where vehicles start (each on its own waypoint: the homes first, then the others) and park when idle. Default: the first waypoints, one per vehicle.',
    pickups: 'Where vehicles collect loads. Each pickup is a node id that a track leads into.',
    'pickups[].id': 'Node id of the pickup, for the track that feeds it.',
    'pickups[].at': 'Waypoint id where vehicles collect loads.',
    'pickups[].capacity': 'Loads that can wait here. Default 4.',
    'pickups[].place': '[dx, dz] offset in metres from the waypoint where the first waiting load stands. Default [0, 0].',
    'pickups[].queueHeading': 'Direction in degrees in the floor plane (0 = +x, 90 = +z) in which further waiting loads queue away from place. Default: along −x.',
    dropoffs: 'Where vehicles set loads down, and where the loads go from there.',
    'dropoffs[].id': 'Id of the dropoff.',
    'dropoffs[].at': 'Waypoint id where vehicles set loads down.',
    'dropoffs[].output': 'Id of the node loads go to from here.',
    'dropoffs[].place': '[dx, dz] offset in metres from the waypoint where loads are set down. Default [0, 0].',
    carry: 'Where a carried load sits on the vehicle.',
    'carry.ahead': 'Metres in front of the vehicle position. Default 1.1 for a forklift, else 0.',
    'carry.height': 'Metres above the floor. Default 0.15 for a forklift, else 0.38.',
  },
  palletizer: {
    type: 'Stacks cases into pallets.',
    id: ID,
    position: POSITION,
    yaw: YAW,
    perLayer: 'Cases per layer: a whole number, 1 or more. Default 4.',
    layers: 'Layers per pallet: a whole number, 1 or more. Default 3.',
    cycleTime: 'Seconds to place one case. Default 6.',
    output: 'Id of the node finished pallets go to. Without one they are removed.',
    pallet: 'What the pallet looks like. Default: kind "pallet", 1.2 × 0.8 m.',
  },
  depalletizer: {
    type: 'Takes cases off pallets.',
    id: ID,
    position: POSITION,
    yaw: YAW,
    cycleTime: 'Seconds to take off one case. Default 5.',
    cases: "Cases per pallet when the pallet doesn't say (data.cases). Default 12.",
    case: 'What the cases look like. Default: kind "case", 0.4 × 0.3 × 0.25 m.',
    output: 'Id of the node cases go to. Without one they are removed.',
    palletOutput: 'Id of the node empty pallets go to. Without one they are removed.',
  },
  dock: {
    type: 'A truck dock door.',
    id: ID,
    position: '[x, y, z] in metres: the dock door at hall floor level. Trucks back up to it along its local −x.',
    yaw: YAW,
    mode: '"inbound": trucks arrive full and are unloaded onto output; "outbound": trucks arrive empty and are loaded.',
    interval: `Seconds between truck arrivals: ${SECONDS_DIST}.`,
    firstAt: 'Time of the first truck, in seconds from the start. Default 0.',
    capacity: 'Loads per truck. Default 26 (pallets in a 13.6 m trailer); never more than fit in the trailer.',
    trailer: 'Inside of the trailer in metres. Default 13.6 × 2.45 × 2.6.',
    'trailer.length': 'Inside length in metres. Default 13.6.',
    'trailer.width': 'Inside width in metres. Default 2.45.',
    'trailer.height': 'Inside height in metres. Default 2.6.',
    handlingTime: 'Inbound: seconds to unload one load. Default 60.',
    load: 'Inbound: what the unloaded loads look like. Default a pallet, 1.2 × 0.8 × 1.2 m.',
    output: 'Inbound: id of the node unloaded loads go to.',
    maxDwell: 'Outbound: seconds a truck waits at the door before it leaves part-full. Default: until full.',
    maneuverTime: 'Seconds to dock or pull away. Default 60.',
    unloadTo: "Inbound: [x, z] offset in metres from the door, in the dock's own frame (+x into the hall), where unloaded loads are shown arriving. Default [1.4, 0].",
  },
};

/** Properties of an order stream (`demand[]`). */
const ORDERS: Record<string, string> = {
  id: 'Id of the order stream (for its counters and for operations files).',
  lines: 'Lines (SKUs) per order: a number, or a distribution object; drawn values are rounded to a whole number, at least 1. Default 1.',
  skus: 'The SKU mix orders draw from.',
  'skus.count': 'Number of SKUs: a whole number, 1 or more.',
  'skus.zipf': 'Zipf exponent of SKU popularity: 0 = all equally popular, 1 = classic long tail. Default 1.',
  release: 'Goods-to-person release: totes with the SKUs an order needs are retrieved from the from aisles and sent to the to stations.',
  'release.from': 'Ids of the aisles totes are retrieved from.',
  'release.to': 'Ids of the stations totes are sent to.',
  'release.wip': 'Totes sent to a station and not yet picked (on the way or there), at most. Default 3.',
  'release.returnTo': 'Where a picked tote goes: "any" (default; the first open way back) or "origin" (the aisle it came from, needed with several aisles on one loop).',
  'release.aisleChoice': '"rotate" (default) spreads retrievals over aisles whose queues are equally short; "first" takes aisles in from order.',
};

/** Properties of a failure (`failures[]`). */
const FAILURE: Record<string, string> = {
  at: 'A planned failure: when it starts, in seconds from the start of the run.',
  duration: 'A planned failure: how long it lasts, in seconds. Without it, the target stays down.',
  mtbf: `Random failures: mean time between failures in seconds, ${SECONDS_DIST}. Give with mttr.`,
  mttr: `Random failures: time to repair in seconds, ${SECONDS_DIST}. Give with mtbf.`,
};

/** Properties of a KPI (`kpis[]`). */
const KPI: Record<string, string> = {
  name: 'Name of the KPI, as reported.',
  count: 'A counter\'s value at the end, e.g. "out.consumed".',
  rate: 'A counter per hour over the run, e.g. "out.consumed".',
  mean: 'The mean of a statistic, e.g. "orders.cycleTime" or "out.timeInSystem" (seconds).',
  utilisation: 'Busy share (0 to 1) of a station, workstation, sorter, palletizer, dock or fleet, or one part: "<fleet>/vehicle/<i>", "<aisle>/shuttle/<level>", "<aisle>/lift/<i>".',
};

/** Properties of an equipment note (`equipment[]`). */
const EQUIPMENT: Record<string, string> = { version: "The record's version." };

type Schema = { description?: string; properties?: Record<string, Schema>; items?: Schema; oneOf?: Schema[]; const?: unknown };

/** The generic text of `dist`: replaced where a property says what it measures. */
const GENERIC_DIST = 'Seconds or a count: a number or a distribution.';

/** Set a description, unless the schema has one of its own (other than the generic distribution text). */
function describe(s: Schema | undefined, text: string): void {
  if (!s) return;
  if (s.description === undefined || s.description === GENERIC_DIST) s.description = text;
}

/** The schema at a path of property names, with "[]" for the items of a list. */
function at(s: Schema | undefined, path: string): Schema | undefined {
  for (const part of path.split('.')) {
    if (!s) return undefined;
    const list = part.endsWith('[]');
    const key = list ? part.slice(0, -2) : part;
    // In a list of alternatives ({ straight } or { arc } …), the one that has the property.
    s = s.properties?.[key] ?? s.oneOf?.find((f) => f.properties?.[key])?.properties?.[key];
    if (list) s = s?.items;
  }
  return s;
}

function describeAll(s: Schema | undefined, table: Record<string, string>): void {
  for (const [path, text] of Object.entries(table)) {
    const i = path.lastIndexOf('[]');
    if (i >= 0 && i === path.length - 2) describe(at(s, path.slice(0, -2))?.items, text);
    else describe(at(s, path), text);
  }
}

/** Describe the forms of a distribution-valued property. */
function describeDist(s: Schema | undefined): void {
  for (const form of s?.oneOf ?? []) for (const [k, text] of Object.entries(DIST)) describe(form.properties?.[k], text);
}

/** The object form of a `policy`. */
const POLICY: Record<string, string> = {
  name: 'Name of a decision rule, e.g. "fleet.nearestLoad" (list_policies, docs/policies.md).',
  params: "The rule's parameters, as docs/policies.md gives them.",
};

/** Describe a load object, a path, distributions and a policy where a node has them. */
function describeParts(s: Schema): void {
  const type = s.properties?.type?.const;
  if (typeof type === 'string') describe(s.properties!.type, `"${type}".`);
  for (const form of s.properties?.policy?.oneOf ?? []) describeAll(form, POLICY);
  for (const form of s.properties?.release?.properties?.policy?.oneOf ?? []) describeAll(form, POLICY);
  for (const k of ['load', 'pallet', 'case']) if (s.properties?.[k]) describeAll(s.properties[k], LOAD);
  if (s.properties?.fill?.properties?.load) describeAll(s.properties.fill.properties.load, LOAD);
  if (s.properties?.path) describeAll(s.properties.path, PATH);
  for (const v of Object.values(s.properties ?? {})) if (v.oneOf?.some((f) => f.properties?.exp)) describeDist(v);
}

/**
 * A copy of the scenario JSON Schema with a description, with units and
 * defaults, on its properties: the schema to give people and models writing
 * a scenario. The schema it is given is not changed; its own descriptions
 * are kept.
 */
export function describeScenarioSchema<T extends object>(schema: T): T {
  const s = fullSchema(schema) as Schema;
  describeAll(s, TOP);
  for (const node of s.properties?.nodes?.items?.oneOf ?? []) {
    const type = node.properties?.type?.const;
    if (typeof type !== 'string') continue;
    // `type` describes the node itself; the property is its own const.
    const { type: what, ...props } = NODES[type] ?? {};
    if (what) describe(node, what);
    // An aisle's deep-rack fields (v1.4), like the shuttle's band fields below, are left out of the compact schema.
    if (type === 'aisle') Object.assign(node.properties!, DEEP_SHAPES);
    describeAll(node, props);
    describeParts(node);
    if (type === 'aisle') {
      // The shuttle's band fields (v1.4) are left out of the compact schema (schema.ts, the scenario_schema answer
      // when the described one is too long, and openflow3d-tools.js's, whose scripts can't run them): they come here,
      // so schema/scenario-v1.json and scenario_schema with type "aisle" have them.
      Object.assign(node.properties!.shuttle!.properties!, BAND_SHAPES);
      describeAll(node.properties?.shuttle, { ...HANDLER(2, 2, 3), ...BANDS });
      describeAll(node.properties?.lift, HANDLER(3, 2, 1.5));
    }
  }
  const orders = s.properties?.demand?.items;
  describeAll(orders, ORDERS);
  if (orders) describeParts(orders);
  describeDist(orders?.properties?.lines);
  const failure = s.properties?.failures?.items;
  describeAll(failure, FAILURE);
  if (failure) describeParts(failure);
  describeAll(s.properties?.kpis?.items, KPI);
  describeAll(s.properties?.equipment?.items, EQUIPMENT);
  return s as T;
}

/**
 * @internal One node type's part of a described scenario schema (`scenario_schema` with `type`): every field with
 * its detail and description, as schema/scenario-v1.json has it. Throws naming the types for one it doesn't have.
 */
export function nodeTypeSchema(described: object, type: unknown): object {
  const list = ((described as Schema).properties?.nodes?.items?.oneOf ?? []) as Schema[];
  const types = list.map((n) => n.properties?.type?.const).filter((t): t is string => typeof t === 'string');
  const node = list.find((n) => n.properties?.type?.const === type);
  if (!node) throw new Error(`type must be a node type: ${types.join(', ')} (got ${JSON.stringify(type)})`);
  return node;
}
