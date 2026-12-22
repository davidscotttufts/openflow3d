// An invented site for the openflow3d/cameras tests: one storage aisle (its
// racks block the view), a conveyor and a pick station, two AMRs, and
// cameras of each kind. Nothing here comes from a real site.
import type { CamerasFile } from '../../src/cameras/spec.js';
import type { ScenarioSpec } from '../../src/scenario/spec.js';

export function siteScenario(): ScenarioSpec {
  return {
    version: 1,
    name: 'Camera test site',
    seed: 1,
    duration: 600,
    nodes: [
      { type: 'aisle', id: 'A1', position: [0, 0, 0], levels: 6, bays: 12, lifts: 2, output: 'out', fill: { share: 0.5, skus: 10, load: { kind: 'tote', length: 0.6, width: 0.4, height: 0.32 } } },
      { type: 'track', id: 'out', path: { start: [-2.6, 0.8, 0.4], heading: 180, segments: [{ straight: 4 }] }, speed: 1, exits: ['pick'] },
      { type: 'station', id: 'pick', position: [-7.2, 0.8, 0], yaw: 0, processTime: { uniform: [8, 14] }, output: 'back' },
      { type: 'track', id: 'back', path: { start: [-7.2, 0.8, -0.4], heading: 0, segments: [{ straight: 4.6 }] }, speed: 1, exits: ['A1'] },
      {
        type: 'fleet',
        id: 'amr',
        kind: 'amr',
        vehicles: 2,
        speed: 1.5,
        handlingTime: 4,
        waypoints: { a: [-6, 0, 6], b: [6, 0, 6], c: [6, 0, 9], d: [-6, 0, 9] },
        lanes: [['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'a']],
        homes: ['d', 'c'],
        pickups: [{ id: 'pu', at: 'a' }],
        dropoffs: [{ id: 'drop', at: 'b', output: 'done' }],
      },
      { type: 'sink', id: 'done' },
    ],
    demand: [{ type: 'orders', rate: 100, lines: 1, skus: { count: 10 }, release: { from: ['A1'], to: ['pick'], wip: 3 } }],
  } as unknown as ScenarioSpec;
}

/**
 * Cameras: a security camera south of the aisle looking north across it
 * (the floor just north of the racks is hidden from it: the known blind
 * spot), a tracking camera over the aisle front, an inspection camera on the
 * pick station, and one carried by AMR 0.
 */
export function siteCameras(): CamerasFile {
  return {
    cameras: 1,
    scenario: 'Camera test site',
    zones: [
      { id: 'north', name: 'North of the aisle', polygon: [[3, -6], [12, -6], [12, -1.5], [3, -1.5]] },
      { id: 'south', name: 'South of the aisle', polygon: [[3, 1.5], [12, 1.5], [12, 5], [3, 5]] },
    ],
    list: [
      { id: 'sec-south', name: 'South wall', kind: 'security', position: [7.5, 2.5, 6], target: [7.5, 0, -4], lens: { fov: 60 }, range: 30, zone: 'south' },
      { id: 'trk-front', name: 'Aisle front', kind: 'tracking', position: [-1.5, 5, 0], target: [1, 0, 0], lens: { fx: 900, fy: 900, cx: 960, cy: 540, width: 1920, height: 1080 } },
      { id: 'insp-pick', name: 'Pick station', kind: 'inspection', position: [-7.2, 3, 2], target: [-7.2, 0.8, 0], lens: { fov: 50, distortion: { model: 'brown', k1: -0.12, k2: 0.03 } } },
      { id: 'amr-cam', name: 'AMR 0', kind: 'other', mount: { type: 'attached', to: 'amr/0', offset: [0.3, 1.2, 0] }, tilt: -15 },
    ],
  };
}
