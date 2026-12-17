// The cinema demo: a small, generic distribution centre (pick stations along a
// belt, a palletizer, a stretch wrapper, AGVs to the dock) and the film of it:
// a truck arrives and reverses onto a dock, the building opens like a
// dollhouse, pickers work, pallets are built, wrapped and carried to the
// trailer, and the truck leaves. Generated to distribution-centre.json and
// distribution-centre-film.json (npm run scenarios).
import type { NodeSpec, Point, ScenarioSpec } from '../../src/scenario/spec.js';
import type { CinemaScript } from '../../src/cinema/script.js';

export interface FilmCentreOptions {
  /** Cartons an hour into the pick line. Default 900. */
  rate?: number;
  /** Seconds a picker spends on a carton, on average. Default 12. */
  pickTime?: number;
  /** AGVs carrying pallets from the wrapper to the dock. Default 2. */
  agvs?: number;
  /** Pick stations along the belt. Default 3. */
  stations?: number;
}

/** Where the pick stations stand along the belt (x). */
const STATION_X = [-24, -17, -10, -3];
const BELT_Z = 4;
const COLLECT_Z = 11;
/** The lane where pallets are set down for the dock forklifts. */
const DROP_Z = 14.4;
/** The dock wall, the doors in it that the simulation uses, and every door's place. */
export const DOCK_Z = 22;
export const DOORS = { 'out-1': 3, 'out-2': 14 } as const;
const ALL_DOORS = [-30, -24.5, -19, -13.5, -8, -2.5, 3, 8.5, 14, 19.5, 25];
const PARKED_AT = [-30, -19, -13.5, -2.5, 19.5];
export const DURATION = 900;

/** The scenario: cartons → pick stations → palletizer → wrapper → AGVs → an outbound truck, with forklifts bringing stock from the racks to a second one. */
export function filmCentreSpec(opts: FilmCentreOptions = {}): ScenarioSpec {
  const n = Math.max(1, Math.min(STATION_X.length, Math.floor(opts.stations ?? 3)));
  const xs = STATION_X.slice(0, n);
  const pick = opts.pickTime ?? 12;
  const nodes: NodeSpec[] = [];
  const P = (x: number, y: number, z: number): Point => [x, y, z];
  nodes.push({ type: 'source', id: 'receiving', output: 'belt-1', rate: opts.rate ?? 900, load: { kind: 'case', length: 0.5, width: 0.35, height: 0.3, dest: xs.map((_, i) => `pick-${i + 1}`) } });
  xs.forEach((x, i) => {
    const from = i === 0 ? x - 7 : xs[i - 1]!;
    const last = i === xs.length - 1;
    nodes.push(
      // The belt, cut at each station; each piece's exits are the station's spur and the next piece.
      { type: 'track', id: `belt-${i + 1}`, path: { start: P(from, 0.8, BELT_Z), segments: [{ to: P(x, 0.8, BELT_Z) }] }, speed: 1, style: 'belt', exits: last ? [`spur-${i + 1}`] : [`spur-${i + 1}`, `belt-${i + 2}`] },
      { type: 'track', id: `spur-${i + 1}`, path: { start: P(x, 0.8, BELT_Z), segments: [{ to: P(x + 0.4, 0.8, BELT_Z + 0.6) }, { to: P(x + 0.4, 0.8, 6.4) }] }, speed: 0.6, style: 'roller', exits: [`pick-${i + 1}`] },
      { type: 'station', id: `pick-${i + 1}`, position: P(x + 0.4, 0.8, 7), yaw: 90, capacity: 1, processTime: { triangular: [pick * 0.6, pick * 0.95, pick * 1.6] }, output: `take-${i + 1}`, operatorAt: [0, -0.9] },
      { type: 'track', id: `take-${i + 1}`, path: { start: P(x + 0.4, 0.8, 7.6), segments: [{ to: P(x + 0.4, 0.8, COLLECT_Z) }] }, speed: 0.6, style: 'roller', exits: [`collect-${i + 1}`] },
    );
  });
  // The take-away belt along the back, a piece per station, to the palletizer.
  xs.forEach((x, i) => {
    const to = i === xs.length - 1 ? 1.5 : xs[i + 1]! + 0.4;
    nodes.push({ type: 'track', id: `collect-${i + 1}`, path: { start: P(x + 0.4, 0.8, COLLECT_Z), segments: [{ to: P(to, 0.8, COLLECT_Z) }] }, speed: 0.8, style: 'belt', exits: [i === xs.length - 1 ? 'palletizer' : `collect-${i + 2}`], mergePolicy: 'alternate' });
  });
  const pallet = { kind: 'pallet', length: 1.2, width: 0.8, height: 1.15 };
  nodes.push(
    { type: 'palletizer', id: 'palletizer', position: P(2.7, 0, COLLECT_Z), perLayer: 4, layers: 2, cycleTime: 2.6, output: 'pallet-belt', pallet: { kind: 'built', length: 1.2, width: 0.8, height: 0.75 } },
    { type: 'track', id: 'pallet-belt', path: { start: P(4.0, 0.45, COLLECT_Z), segments: [{ to: P(5.8, 0.45, COLLECT_Z) }] }, speed: 0.3, style: 'roller', spacing: 0.3, width: 1, exits: ['wrapper'] },
    { type: 'station', id: 'wrapper', position: P(6.7, 0, COLLECT_Z), yaw: 0, capacity: 1, processTime: { const: 18 }, output: 'staging', operator: 'none' },
    {
      type: 'fleet',
      id: 'agvs',
      kind: 'agv',
      vehicles: opts.agvs ?? 2,
      speed: 1.3,
      handlingTime: 5,
      waypoints: { p0: P(10.8, 0, COLLECT_Z), p1: P(10.8, 0, DROP_Z), p2: P(3, 0, DROP_Z), p3: P(-1, 0, DROP_Z), p4: P(-4, 0, DROP_Z), p5: P(-6, 0, DROP_Z) },
      lanes: [['p0', 'p1'], ['p1', 'p2'], ['p2', 'p3'], ['p3', 'p4'], ['p4', 'p5']],
      homes: ['p4', 'p5'],
      pickups: [{ id: 'staging', at: 'p0', capacity: 2, place: [-1.5, 0] }],
      dropoffs: [{ id: 'dock-drop', at: 'p2', output: 'out-1' }],
    },
    // Full pallets straight from the racks to the second door, and stock moving between the aisles.
    { type: 'source', id: 'reserve', output: 'reserve-face', rate: 110, load: pallet },
    { type: 'source', id: 'replenish', output: 'replenish-face', rate: 100, load: pallet },
    {
      type: 'fleet',
      id: 'forklifts',
      kind: 'forklift',
      vehicles: 2,
      speed: 2.2,
      handlingTime: 7,
      carry: { ahead: 0.98, height: 0.1 },
      waypoints: { a1: P(16.6, 0, -17), a2: P(16.6, 0, -2.2), a3: P(18.2, 0, -2.2), a4: P(18.2, 0, DROP_Z), a5: P(14.6, 0, DROP_Z), a6: P(22.2, 0, -2.2), a7: P(22.2, 0, -9) },
      lanes: [['a1', 'a2'], ['a2', 'a3'], ['a3', 'a4'], ['a4', 'a5'], ['a3', 'a6'], ['a6', 'a7']],
      homes: ['a6', 'a7'],
      pickups: [{ id: 'reserve-face', at: 'a1', capacity: 1, place: [0, -1.4] }],
      dropoffs: [{ id: 'reserve-drop', at: 'a5', output: 'out-2' }],
    },
    {
      type: 'fleet',
      id: 'reach',
      kind: 'forklift',
      vehicles: 3,
      speed: 2.2,
      handlingTime: 7,
      carry: { ahead: 0.98, height: 0.1 },
      waypoints: { r1: P(5.4, 0, -20), r2: P(5.4, 0, -2.2), r3: P(-0.2, 0, -2.2), r4: P(-5.8, 0, -2.2), r5: P(-5.8, 0, -15), r6: P(-11.4, 0, -2.2), r7: P(-11.4, 0, -10), r8: P(-17, 0, -2.2) },
      lanes: [['r1', 'r2'], ['r2', 'r3'], ['r3', 'r4'], ['r4', 'r5'], ['r4', 'r6'], ['r6', 'r7'], ['r6', 'r8']],
      homes: ['r3', 'r7', 'r8'],
      pickups: [{ id: 'replenish-face', at: 'r1', capacity: 1, place: [0, -1.4] }],
      dropoffs: [{ id: 'put-away', at: 'r5', output: 'stored' }],
    },
    { type: 'sink', id: 'stored' },
    { type: 'dock', id: 'out-1', position: P(DOORS['out-1'], 0, DOCK_Z), yaw: -90, mode: 'outbound', interval: 100000, firstAt: 40, capacity: 18, maneuverTime: 75, maxDwell: 640 },
    { type: 'dock', id: 'out-2', position: P(DOORS['out-2'], 0, DOCK_Z), yaw: -90, mode: 'outbound', interval: 100000, firstAt: 0, capacity: 26, maneuverTime: 75 },
  );
  return {
    version: 1,
    name: 'A distribution centre, filmed',
    description: 'Cartons are picked at stations along a belt, palletized, stretch wrapped and carried by AGVs to a dock, where a forklift loads the truck; other forklifts bring full pallets from the racks. Every figure is invented.',
    seed: 7,
    streams: 'shared', // the shots are cut to this run, filmed when this was the default
    dt: 0.02,
    duration: DURATION,
    nodes,
    kpis: [
      { name: 'Cartons palletized / h', rate: 'palletizer.cases' },
      { name: 'Pallets built', count: 'palletizer.pallets' },
      { name: 'Wrapper busy', utilisation: 'wrapper' },
      { name: 'AGVs busy', utilisation: 'agvs' },
      { name: 'Pallets in the truck', count: 'out-1.loads' },
    ],
  };
}

/** The film of that scenario: the site, its light, the people and the camera. */
export function filmCentreScript(): CinemaScript {
  // Pallets waiting behind the other doors, in pairs of rows; some places empty.
  const lanes = [-30, -24.5, -19, -13.5, -8, 19.5, 25];
  const stock = lanes.flatMap((x, i) => [0, 1, 2, 3].flatMap((r) => [-0.72, 0.72].filter((_, k) => (i * 7 + r * 3 + k * 5) % 6 < 4).map((dx) => ({ x: x + dx, z: 14.6 + r * 1.35, yaw: 0 }))));
  return {
    cinema: 1,
    title: 'A distribution centre, from the yard to the trailer',
    quality: 'standard',
    captions: 'always',
    speed: 2,
    trucks: true,
    wrappers: ['wrapper'],
    loaders: ['out-1', 'out-2'],
    models: {
      tractor: { src: 'semi-truck.glb', node: 'tractor', rotateY: 180, hitch: 12.5, steer: ['front_left_tire', 'front_right_tire'], wheels: ['rear_wheel_set_1_L', 'rear_wheel_set_1_R', 'rear_wheel_set_2_L', 'rear_wheel_set_2_R'] },
      forklift: { src: 'forklift.glb', reach: 1.05, forks: 0.465 },
      person: './',
      pallet: 'pallet-load.glb',
      case: 'case.glb',
    },
    building: {
      x0: -36,
      x1: 30,
      z0: -34,
      z1: DOCK_Z,
      height: 11,
      style: 'warehouse',
      office: true,
      sign: { at: -24 },
      openings: ALL_DOORS.map((at) => ({ wall: 'z1' as const, at, width: 3.2, height: 3.4, kind: 'dock' as const, ...(PARKED_AT.includes(at) ? { trailer: true } : {}) })),
    },
    theme: { logo: { src: 'demo-logo.svg', width: 11 } },
    yard: { parked: 9, seed: 4 },
    interior: {
      racks: [{ x0: -34, x1: 28, z0: -33, z1: -4.6, along: 'z' }],
      columns: [11, 15.5],
      clear: [[8, 12.5], [-25, 12.5]],
      zones: [
        ...ALL_DOORS.filter((x) => x !== 3 && x !== 14).map((x) => ({ kind: 'staging' as const, x0: x - 1.6, x1: x + 1.6, z0: 13.8, z1: 19.6 })),
        ...ALL_DOORS.map((x) => ({ kind: 'hatch' as const, x0: x - 1.5, x1: x + 1.5, z0: 20, z1: 21.5 })),
        { kind: 'walkway', x0: -35, x1: 12, z0: 0.1, z1: 1.5 },
        { kind: 'walkway', x0: -35, x1: -33.6, z0: 1.5, z1: 21 },
      ],
      stock,
      rails: [
        { from: [-33, 2.2], to: [-12, 2.2] },
        { from: [-9, 2.2], to: [9, 2.2] },
        { from: [12.6, 3], to: [12.6, 12] },
      ],
      seed: 4,
    },
    people: [
      { action: 'carry', path: [[-31, 0.8], [-4, 0.8]], start: -10 },
      { action: 'push', path: [[8, 0.8], [-20, 0.8]], start: -6, speed: 1.1 },
      { action: 'walk', path: [[-34.3, 20], [-34.3, 0.8], [-12, 0.8]], start: -30 },
      { action: 'lift', path: [[-28, 9.2]], facing: 180 },
      { action: 'stand', path: [[0.2, 8.6]], facing: 40 },
      { action: 'stand', path: [[8.9, 8.4]], facing: 130 },
      { action: 'stand', path: [[6.2, 18.6]], facing: 150 },
    ],
    // The roof lifts for one shot from the air, and is back in place when the film cuts inside.
    cutaway: { open: [[118, 0], [127, 1], [132.9, 1], [133, 0]], lift: 34, fade: 0, ease: 'smooth' },
    // See-through only while the camera watches the trailer fill from outside.
    xray: [[655, 0], [655, 1], [688, 1], [688, 0]],
    look: {
      preset: 'golden',
      interior: [[118, 0], [127, 0.55], [133, 0.55], [133, 1], [655, 1], [655, 0]],
      exposure: [[118, 1], [127, 0.86], [133, 0.86], [133, 0.74], [655, 0.74], [655, 1]],
      warmth: [[118, 0.26], [127, 0.1], [133, 0.1], [133, 0.04], [655, 0.04], [655, 0.26]],
      blur: [[133, 0], [160, 0], [160, 0.5], [244, 0.5], [244, 0.35], [325, 0.35], [325, 0]],
    },
    // A low morning sun across the dock wall.
    sky: { hour: 5.75, latitude: 48, day: 150, north: 197, seed: 7, weather: { cloud: 0.3, fog: 0.12 } },
    camera: {
      shots: [
        { kind: 'keys', start: 40, end: 57, title: 'Arrival', caption: 'A truck turns into the yard for door 7.', fov: 34, keys: [{ at: 0, position: [-27, 0.0, 61], target: 'truck:out-1' }, { at: 17, position: [-24, 0.5, 58], target: 'truck:out-1' }] },
        { kind: 'keys', start: 84, end: 110, title: 'Backing on', caption: 'It reverses onto the dock, between the parked trailers.', fov: 42, keys: [{ at: 0, position: [9.6, 0.4, 27], target: [-4, 1.5, 48] }, { at: 14, position: [10.4, 0.7, 29], target: [2, 1.2, 44] }, { at: 26, position: [12.2, 1.6, 41], target: [4, 1.2, 31] }] },
        { kind: 'keys', start: 116, end: 133, title: 'Inside the building', caption: 'Racks, picking, palletizing and docks under one roof.', fov: 40, keys: [{ at: 0, position: [-40, 20, 60], target: [-3, 3, 10] }, { at: 10, position: [-31, 40, 45], target: [-4, 0, 1] }, { at: 17, position: [-27, 41, 40], target: [-4, 0, 1] }] },
        { kind: 'keys', start: 133, end: 144, title: 'The floor', caption: 'Cartons run along the belt to each picker.', fov: 48, keys: [{ at: 0, position: [-28.6, 2.9, 13], target: [-8, 1.0, 5] }, { at: 11, position: [-24.4, 4.3, 13], target: [-3, 0.6, 5] }] },
        { kind: 'keys', start: 144, end: 160, title: 'Reserve stock', caption: 'Forklifts bring full pallets out of the racks.', fov: 40, keys: [{ at: 0, position: [14.3, 0.8, 1.2], target: 'vehicle:forklifts/0' }, { at: 16, position: [14.1, 1.1, 6.5], target: 'vehicle:forklifts/0' }] },
        { kind: 'keys', start: 162, end: 176, title: 'Picking', caption: 'Each order is picked by hand at a numbered station.', fov: 34, keys: [{ at: 0, position: [-12.6, 1.7, 10.0], target: [-16.4, 1.15, 7] }, { at: 14, position: [-13.5, 1.5, 9.4], target: [-16.4, 1.15, 7] }] },
        { kind: 'keys', start: 196, end: 220, title: 'Palletizing', caption: 'A robot builds each pallet, case by case.', fov: 40, keys: [{ at: 0, position: [5.4, 1.5, 14.2], target: [2.4, 1.0, 10.7] }, { at: 24, position: [2.4, 1.15, 14.6], target: [2.5, 1.0, 10.6] }] },
        { kind: 'keys', start: 226, end: 244, title: 'Wrapping', caption: 'The arm winds stretch film round the pallet.', fov: 38, keys: [{ at: 0, position: [10.0, 1.2, 13.2], target: [6.6, 0.95, 11] }, { at: 18, position: [9.2, 1.7, 14.0], target: [6.6, 0.95, 11] }] },
        { kind: 'keys', start: 258, end: 271, title: 'To the dock', caption: 'An automated vehicle takes it to the dock lane.', fov: 42, keys: [{ at: 0, position: [6.2, 0.45, 17.6], target: 'vehicle:agvs/0' }, { at: 13, position: [0.6, 0.6, 17.9], target: 'vehicle:agvs/0' }] },
        { kind: 'keys', start: 290, end: 303, title: 'Loading', caption: 'An automated forklift lifts the pallet and drives it into the trailer.', fov: 46, keys: [{ at: 0, position: [7.6, 1.3, 13.0], target: 'loader:out-1' }, { at: 13, position: [5.6, 1.2, 15.2], target: 'loader:out-1' }] },
        { kind: 'keys', start: 303, end: 316, title: 'Into the trailer', caption: 'It sets each pallet down in its place.', fov: 52, keys: [{ at: 0, position: [2.0, 1.8, 34.8], target: 'loader:out-1' }, { at: 13, position: [2.05, 1.7, 35.3], target: 'loader:out-1' }] },
        { kind: 'keys', start: 655, end: 688, title: 'Filling up', caption: 'Pallet by pallet, the trailer fills.', fov: 36, keys: [{ at: 0, position: [13.5, 3.2, 43], target: [3.2, 0.8, 29] }, { at: 33, position: [9.0, 2.0, 42], target: [3.0, 0.6, 29] }] },
        { kind: 'keys', start: 757, end: 790, title: 'Departure', caption: 'Doors closed, the load is on its way.', fov: 38, keys: [{ at: 0, position: [-13, 0.2, 66], target: [2, 1.6, 34] }, { at: 14, position: [-14.5, 0.5, 68], target: [1, 1.4, 42] }, { at: 33, position: [-21, 1.2, 75], target: 'truck:out-1' }] },
        { kind: 'keys', start: 790, end: 816, title: 'The site', caption: 'The whole run, from the yard to the trailer, comes from one simulation.', fov: 38, keys: [{ at: 0, position: [-47, 5, 58], target: [-6, 3.5, 24] }, { at: 26, position: [-58, 17, 66], target: [-6, 2, 20] }] },
      ],
    },
    // The finished cut: people walk at a walking pace, and the waiting between shots is left out.
    edit: [
      { from: 46.5, to: 55.5, rate: 1.5 },
      { from: 85, to: 110, rate: 2.5 },
      { from: 117, to: 133, rate: 2 },
      { from: 133, to: 141, rate: 1.25 },
      { from: 146, to: 159, rate: 1.6 },
      { from: 163, to: 171, rate: 1.25 },
      { from: 198, to: 212, rate: 1.75 },
      { from: 226.5, to: 240, rate: 2 },
      { from: 260, to: 270, rate: 1.6 },
      { from: 291, to: 303, rate: 1.75 },
      { from: 304.5, to: 312.4, rate: 1.6 },
      { from: 656, to: 687, rate: 4 },
      { from: 759, to: 787.5, rate: 3.5 },
      { from: 791, to: 815, rate: 2.75 },
    ],
  };
}
