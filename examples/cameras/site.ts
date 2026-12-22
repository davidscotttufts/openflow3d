// An invented site with cameras of each kind, for examples/browser/cameras.html,
// docs/cameras.md and the tests' smoke checks. Nothing here is from a real site:
// the layout, the camera places and the lenses are made up.
import type { CamerasFile } from '../../src/cameras/spec.js';
import type { ScenarioSpec } from '../../src/scenario/spec.js';

/** Two storage aisles feeding two pick stations, and two AMRs taking finished totes to the dock. */
export function cameraSiteScenario(): ScenarioSpec {
  const load = { kind: 'tote', length: 0.6, width: 0.4, height: 0.32 };
  return {
    version: 1,
    name: 'Example camera site',
    seed: 7,
    duration: 3600,
    nodes: [
      { type: 'aisle', id: 'A1', position: [0, 0, -3], levels: 6, bays: 14, lifts: 1, output: 'outA', fill: { share: 0.6, skus: 40, load } },
      { type: 'aisle', id: 'A2', position: [0, 0, 3], levels: 6, bays: 14, lifts: 1, output: 'outB', fill: { share: 0.6, skus: 40, load } },
      { type: 'track', id: 'outA', path: { start: [-2.6, 0.8, -2.6], heading: 180, segments: [{ straight: 4 }] }, speed: 1, exits: ['pick1'] },
      { type: 'track', id: 'outB', path: { start: [-2.6, 0.8, 3.4], heading: 180, segments: [{ straight: 4 }] }, speed: 1, exits: ['pick2'] },
      { type: 'station', id: 'pick1', position: [-7.2, 0.8, -3], yaw: 0, processTime: { uniform: [8, 14] }, output: 'backA' },
      { type: 'station', id: 'pick2', position: [-7.2, 0.8, 3], yaw: 0, processTime: { uniform: [8, 14] }, output: 'backB' },
      { type: 'track', id: 'backA', path: { start: [-7.2, 0.8, -3.4], heading: 0, segments: [{ straight: 4.6 }] }, speed: 1, exits: ['A1'] },
      { type: 'track', id: 'backB', path: { start: [-7.2, 0.8, 2.6], heading: 0, segments: [{ straight: 4.6 }] }, speed: 1, exits: ['A2'] },
      {
        type: 'fleet',
        id: 'amr',
        kind: 'amr',
        vehicles: 2,
        speed: 1.4,
        handlingTime: 4,
        waypoints: { a: [-10, 0, -8], b: [14, 0, -8], c: [14, 0, 8], d: [-10, 0, 8] },
        lanes: [['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'a']],
        homes: ['a', 'c'],
        pickups: [{ id: 'pu', at: 'a' }],
        dropoffs: [{ id: 'drop', at: 'c', output: 'dock' }],
      },
      { type: 'sink', id: 'dock' },
    ],
    demand: [
      { type: 'orders', rate: 120, lines: 1, skus: { count: 40, zipf: 0.8 }, release: { from: ['A1'], to: ['pick1'], wip: 3 } },
      { type: 'orders', rate: 120, lines: 1, skus: { count: 40, zipf: 0.8 }, release: { from: ['A2'], to: ['pick2'], wip: 3 } },
    ],
    kpis: [{ name: 'Lines picked / h', rate: 'release.lines' }],
  } as unknown as ScenarioSpec;
}

/** Cameras of each kind; the security ones are sensitive by default. */
export function cameraSiteCameras(): CamerasFile {
  return {
    cameras: 1,
    scenario: 'Example camera site',
    zones: [
      { id: 'picking', name: 'Picking', polygon: [[-11, -7], [-3, -7], [-3, 7], [-11, 7]] },
      { id: 'storage', name: 'Storage', polygon: [[-3, -7], [13, -7], [13, 7], [-3, 7]] },
      { id: 'dock', name: 'Dock lane', polygon: [[13, -9], [17, -9], [17, 9], [13, 9]] },
    ],
    occluders: [{ type: 'wall', from: [-11, 9.5], to: [17, 9.5], height: 6 }],
    list: [
      { id: 'sec-west', name: 'West door', kind: 'security', position: [-11, 4, -8.5], target: [-4, 0, 0], lens: { fov: 70 } },
      { id: 'sec-dock', name: 'Dock', kind: 'security', position: [16.5, 5, 9], target: [12, 0, -4], lens: { fx: 640, fy: 640, cx: 960, cy: 540, width: 1920, height: 1080, distortion: { model: 'fisheye', k1: 0.02, k2: -0.004 } } },
      { id: 'trk-aisles', name: 'Aisle fronts', kind: 'tracking', position: [-2, 6, 0], target: [1, 0, 0], lens: { fov: 80 }, mount: { type: 'ptz', pan: [-60, 60], tilt: [-80, -10], zoom: [1, 6] }, zone: 'storage' },
      { id: 'trk-loop', name: 'AMR loop', kind: 'tracking', position: [2, 7, -9], target: [2, 0, 4], lens: { fov: 90 } },
      { id: 'ins-pick1', name: 'Pick station 1', kind: 'inspection', position: [-7.2, 2.6, -1.4], target: [-7.2, 0.8, -3], lens: { fov: 45, distortion: { model: 'brown', k1: -0.1, k2: 0.02 } }, zone: 'picking' },
      { id: 'ins-pick2', name: 'Pick station 2', kind: 'inspection', position: [-7.2, 2.6, 4.6], target: [-7.2, 0.8, 3], lens: { fov: 45 }, zone: 'picking' },
      { id: 'amr0-front', name: 'AMR 1 front', kind: 'other', mount: { type: 'attached', to: 'amr/0', offset: [0.4, 1.1, 0] }, tilt: -10, lens: { fov: 100 } },
    ],
  };
}
