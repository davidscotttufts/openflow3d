// The cinema demo: a small, generic distribution centre (pick stations along a
// belt, a palletizer, a stretch wrapper, AGVs to the dock) and the film of it:
// a truck arrives and reverses onto a dock, the building opens like a
// dollhouse, pickers work, pallets are built, wrapped and carried to the
// trailer, and the truck leaves. Generated to distribution-centre.json and
// distribution-centre-film.json (npm run scenarios).
import type { NodeSpec, Point, ScenarioSpec } from '../../src/scenario/spec.js';
import type { CinemaScript } from '../../src/cinema/script.js';

export interface FilmCentreOptions {
  /** Cartons an hour into the pick line. Default 780. */
  rate?: number;
  /** Seconds a picker spends on a carton, on average. Default 10. */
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
/** The dock wall, and the two doors in it. */
export const DOCK_Z = 22;
export const DOORS = { 'out-1': 3, 'out-2': -8 } as const;

/** The scenario: cartons → pick stations → palletizer → wrapper → AGVs → an outbound truck (and a second dock door). */
export function filmCentreSpec(opts: FilmCentreOptions = {}): ScenarioSpec {
  const n = Math.max(1, Math.min(STATION_X.length, Math.floor(opts.stations ?? 3)));
  const xs = STATION_X.slice(0, n);
  const pick = opts.pickTime ?? 10;
  const nodes: NodeSpec[] = [];
  const P = (x: number, y: number, z: number): Point => [x, y, z];
  nodes.push({ type: 'source', id: 'receiving', output: 'belt-1', rate: opts.rate ?? 780, load: { kind: 'case', length: 0.5, width: 0.35, height: 0.3, dest: xs.map((_, i) => `pick-${i + 1}`) } });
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
  nodes.push(
    { type: 'palletizer', id: 'palletizer', position: P(2.7, 0, COLLECT_Z), perLayer: 4, layers: 2, cycleTime: 3, output: 'pallet-belt', pallet: { kind: 'pallet', length: 1.2, width: 0.8, height: 0.75 } },
    { type: 'track', id: 'pallet-belt', path: { start: P(4.0, 0.45, COLLECT_Z), segments: [{ to: P(5.8, 0.45, COLLECT_Z) }] }, speed: 0.3, style: 'roller', spacing: 0.3, width: 1, exits: ['wrapper'] },
    { type: 'station', id: 'wrapper', position: P(6.7, 0, COLLECT_Z), yaw: 0, capacity: 1, processTime: { const: 22 }, output: 'staging', operator: 'none' },
    {
      type: 'fleet',
      id: 'agvs',
      kind: 'agv',
      vehicles: opts.agvs ?? 2,
      speed: 1.4,
      handlingTime: 6,
      waypoints: { p0: P(10.8, 0, COLLECT_Z), p1: P(10.8, 0, 16), p2: P(3, 0, 16), p3: P(3, 0, 20), p4: P(-2, 0, 16), p5: P(-2, 0, 20) },
      lanes: [['p0', 'p1'], ['p1', 'p2'], ['p2', 'p3'], ['p2', 'p4'], ['p4', 'p5'], ['p3', 'p5']],
      homes: ['p4', 'p5'],
      pickups: [{ id: 'staging', at: 'p0', capacity: 2, place: [-1.5, 0] }],
      dropoffs: [{ id: 'dock-drop', at: 'p3', output: 'out-1' }],
    },
    { type: 'dock', id: 'out-1', position: P(DOORS['out-1'], 0, DOCK_Z), yaw: -90, mode: 'outbound', interval: 100000, firstAt: 10, capacity: 4, maneuverTime: 75, handlingTime: 10 },
    { type: 'dock', id: 'out-2', position: P(DOORS['out-2'], 0, DOCK_Z), yaw: -90, mode: 'outbound', interval: 100000, firstAt: 70, capacity: 26, maneuverTime: 75 },
  );
  return {
    version: 1,
    name: 'A distribution centre, filmed',
    description: 'Cartons are picked at stations along a belt, palletized, stretch wrapped and carried by AGVs into an outbound truck. Every figure is invented.',
    seed: 7,
    dt: 0.02,
    duration: 375,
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

/** The film of that scenario: the camera, the sky, the trucks and the building opening. */
export function filmCentreScript(): CinemaScript {
  return {
    cinema: 1,
    title: 'A distribution centre, from the yard to the trailer',
    quality: 'standard',
    speed: 3,
    trucks: true,
    wrappers: ['wrapper'],
    building: {
      x0: -33,
      x1: 14,
      z0: 0,
      z1: DOCK_Z,
      height: 9,
      wallColor: 0xe3e6e8,
      roofColor: 0xb9c0c6,
      yardColor: 0x7b8087,
      storeys: 1,
      openings: [
        { wall: 'z1', at: DOORS['out-1'], width: 3.2, height: 4.2 },
        { wall: 'z1', at: DOORS['out-2'], width: 3.2, height: 4.2 },
        { wall: 'x0', at: 4, width: 4, height: 4.5 },
      ],
    },
    cutaway: { open: [[95, 0], [125, 1], [330, 1], [352, 0]], lift: 14, stagger: 0.2, fade: 0.75 },
    fadeWalls: { min: 0.1, margin: 2, amount: [[95, 0], [115, 1], [330, 1], [352, 0]] },
    sky: { hour: [[0, 7.2], [375, 10.5]], latitude: 48, day: 140, north: 310, seed: 7, weather: { cloud: [[0, 0.15], [375, 0.35]], fog: [[0, 0.25], [160, 0.05]] } },
    camera: {
      shots: [
        { kind: 'orbit', start: 0, end: 30, around: [-9, 0, 18], radius: 62, height: 26, from: 52, to: 84, title: 'Morning at the distribution centre', caption: 'The first truck is on its way in.' },
        { kind: 'follow', start: 30, end: 62, target: 'truck:out-1', back: -21, up: 6, side: 9, ahead: 1, smooth: 2, transition: { blend: 5, arc: 4 }, title: 'A truck arrives', fallback: [3, 0, 60] },
        { kind: 'crane', start: 62, end: 98, target: [3, 1, 33], distance: 30, azimuth: 28, fromHeight: 5, toHeight: 17, transition: { blend: 6, arc: 3 }, title: 'Reversing onto the dock', caption: 'The trailer follows its tractor, steered along a path planned once and read by time.' },
        { kind: 'orbit', start: 98, end: 140, around: [-8, 0, 12], radius: 36, height: 34, from: 60, to: 20, transition: { blend: 8, ease: 'in-out' }, title: 'Opening the building', caption: 'The roof lifts away, and the whole operation shows.' },
        {
          kind: 'keys',
          start: 140,
          end: 200,
          ease: 'in-out',
          keys: [
            { at: 0, position: [-28, 4.2, 14.5], target: [-22, 1, 7] },
            { at: 24, position: [-18.5, 2.7, 11.2], target: [-15.5, 1.1, 7] },
            { at: 42, position: [-7, 3, 14], target: [-1, 1, 9.5] },
            { at: 60, position: [2.5, 4.2, 17.5], target: [4, 0.9, 11] },
          ],
          transition: { blend: 12, ease: 'in-out' },
          title: 'Picking',
          caption: 'Pickers take cartons from the belt and send them on.',
        },
        { kind: 'orbit', start: 200, end: 244, around: [5, 0.6, 11.2], radius: 7.5, height: 3.6, from: 110, to: 40, transition: { blend: 5 }, title: 'Palletizing and wrapping', caption: 'Eight cartons to a pallet, then a stretch wrap.' },
        { kind: 'follow', start: 244, end: 267, target: 'vehicle:agvs/0', back: 6.5, up: 3.6, azimuth: 125, ahead: 0.5, smooth: 3, transition: { blend: 5, arc: 1 }, title: 'An AGV takes the pallet to the dock' },
        { kind: 'orbit', start: 267, end: 291, around: [3, 0.8, 28], radius: 14, height: 8, from: 150, to: 110, transition: { blend: 4, ease: 'in-out', arc: 2 }, title: 'Into the trailer', caption: 'The trailer is drawn see-through, so the load builds up in view.' },
        { kind: 'orbit', start: 291, end: 375, around: [-9, 0, 16], radius: 50, height: 24, from: 110, to: 60, transition: { blend: 10, ease: 'in-out', arc: 6 }, title: 'Away', caption: 'The building closes, and the next truck can come.' },
      ],
    },
  };
}
