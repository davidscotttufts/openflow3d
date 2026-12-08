import type { NodeSpec, Point, ScenarioSpec, TrackSpec } from '../../src/scenario/spec.js';
import { distributionCentreSpec } from './distribution-centre.js';

export interface FulfilmentCentreOptions {
  /** Shuttle aisles on the loop. Default 8. */
  aisles?: number;
  /** Rack levels per aisle (one shuttle each). Default 12. */
  levels?: number;
  /** Bays per aisle side. Default 40. */
  bays?: number;
  /** Goods-to-person pick stations. Default 10. */
  stations?: number;
  /** Orders per hour (constant) or a daily profile. Default 1200. */
  ordersPerHour?: number | [number, number][];
  /** Include the case-handling hall (inbound docks, sorter, palletizers, forklifts, outbound docks). Default true. */
  caseHall?: boolean;
  seed?: number;
}

const H = 0.8; // conveyor height
const OUT_X = -5; // outbound side of the loop (heading +z)
const RET_X = -8; // return side (heading −z)
const SPEED = 1.5;

/**
 * A generic fulfilment centre, built only from openflow3d's own equipment:
 *
 * - a shuttle storage system: N aisles, one shuttle per level and two lifts each,
 *   on one conveyor loop that runs past every aisle and every pick station;
 * - goods-to-person picking: order lines are released to the station with the least
 *   work, and a picked tote goes back to the aisle it came from;
 * - a case-handling hall: inbound trucks, a depalletizer, a tilt-tray sorter,
 *   palletizers, a forklift fleet and outbound trucks.
 *
 * Everything is a plain scenario (JSON), so it runs in the 3D view, from the CLI,
 * in Web Workers and in capacity sweeps alike.
 */
export function fulfilmentCentreSpec(opts: FulfilmentCentreOptions = {}): ScenarioSpec {
  const A = opts.aisles ?? 8;
  const n = opts.stations ?? 10;
  const S = 3.6; // metres between aisle centre lines
  const pitch = 3; // metres between pick stations
  const T = (id: string, start: Point, heading: number, segments: TrackSpec['path']['segments'], exits: string[], policy?: 'recirculate'): TrackSpec => ({
    type: 'track',
    id,
    speed: SPEED,
    path: { start, heading, segments },
    exits,
    ...(policy ? { policy } : {}),
  });
  const nodes: NodeSpec[] = [];
  const aisleIds = Array.from({ length: A }, (_, k) => `aisle${k + 1}`);
  const stationIds = Array.from({ length: n }, (_, i) => `pick${i + 1}`);
  const z = (k: number) => k * S;
  // Every aisle stocks every SKU (at least one tote each), so any aisle can serve any line.
  const skus = Math.min(700, Math.floor(2 * (opts.levels ?? 12) * (opts.bays ?? 40) * 0.8));

  // Where the loop turns from the return side onto the outbound side.
  const zU = z(0) - 1.4 - 1.5;
  const top = z(A - 1) + 1.4 + 2; // first station's divert
  const last = top + (n - 1) * pitch;

  // Storage: each aisle takes totes in at z − 0.4 and sends them out at z + 0.4.
  for (let k = 0; k < A; k++) {
    const zk = z(k);
    nodes.push({
      type: 'aisle',
      id: aisleIds[k]!,
      position: [0, 0, zk],
      levels: opts.levels ?? 12,
      bays: opts.bays ?? 40,
      lifts: 2,
      lift: { speed: 5, accel: 4, handlingTime: 0.8 },
      shuttle: { speed: 4, accel: 2, handlingTime: 1.5 },
      output: `o${k + 1}`,
      fill: { share: 0.8, skus, load: { kind: 'tote', length: 0.6, width: 0.4, height: 0.32 } },
    });
    const next = k + 1 < A ? `a${k + 2}` : 'lead';
    // Outbound side, in front of the aisle: divert into it, carry on, and merge its output.
    const from = k === 0 ? zU : z(k - 1) + 1.4;
    nodes.push(
      T(`a${k + 1}`, [OUT_X, H, from], 90, [{ straight: zk - 1.4 - from }], [`in${k + 1}`, `b${k + 1}`], 'recirculate'),
      T(`in${k + 1}`, [OUT_X, H, zk - 1.4], 90, [{ arc: [1, -90] }, { straight: 1.4 }], [aisleIds[k]!]),
      T(`b${k + 1}`, [OUT_X, H, zk - 1.4], 90, [{ straight: 2.8 }], [next]),
      T(`o${k + 1}`, [-2.6, H, zk + 0.4], 180, [{ straight: 1.4 }, { arc: [1, -90] }], [next]),
    );
  }

  // Pick stations, each on its own spur between the two sides of the loop.
  nodes.push(T('lead', [OUT_X, H, z(A - 1) + 1.4], 90, [{ straight: top - (z(A - 1) + 1.4) }], ['spur1', n > 1 ? 'main2' : 'tail'], 'recirculate'));
  const retIds = ['ret0', ...Array.from({ length: n - 1 }, (_, k) => `ret${k + 1}`), 'home'];
  for (let i = 1; i < n; i++) {
    nodes.push(T(`main${i + 1}`, [OUT_X, H, top + (i - 1) * pitch], 90, [{ straight: pitch }], [`spur${i + 1}`, i + 1 < n ? `main${i + 2}` : 'tail'], 'recirculate'));
  }
  nodes.push(T('tail', [OUT_X, H, last], 90, [{ straight: 1.5 }, { arc: [1.5, 180] }], ['ret0']));
  nodes.push(T('ret0', [RET_X, H, last + 1.5], 270, [{ straight: 1.5 }], [retIds[1]!]));
  for (let i = n - 1; i >= 1; i--) {
    const k = n - i;
    nodes.push(T(`ret${k}`, [RET_X, H, top + i * pitch], 270, [{ straight: pitch }], [retIds[k + 1]!]));
  }
  // Back down the return side, past the aisles, and round onto the outbound side.
  nodes.push(T('home', [RET_X, H, top], 270, [{ straight: top - zU }, { arc: [1.5, 180] }], ['a1']));
  for (let i = 0; i < n; i++) {
    const zs = top + i * pitch;
    // The spur ends half a metre short of the station and the exit starts half a metre past
    // it, so the next tote waits beside the one being picked, not on top of it.
    nodes.push(T(`spur${i + 1}`, [OUT_X, H, zs], 90, [{ arc: [1, 90] }], [stationIds[i]!]));
    nodes.push({ type: 'station', id: stationIds[i]!, position: [-6.5, H, zs + 1], yaw: 90, processTime: { uniform: [5, 9] }, output: `exit${i + 1}` });
    nodes.push(T(`exit${i + 1}`, [-7, H, zs + 1], 180, [{ arc: [1, 90] }], [retIds[n - i]!]));
  }

  // The case-handling hall, beside the storage system.
  if (opts.caseHall ?? true) {
    const hall = distributionCentreSpec({ lanes: 4, forklifts: 3, inboundEvery: 1200 });
    for (const node of hall.nodes) nodes.push(shift(node, -12, last + 16));
  }

  return {
    version: 1,
    name: 'Fulfilment centre',
    description: `${A} shuttle aisles and ${n} goods-to-person stations on one loop, plus a case hall with trucks, a sorter, palletizers and forklifts.`,
    seed: opts.seed ?? 3,
    duration: 4 * 3600,
    warmup: 600,
    nodes,
    demand: [
      {
        type: 'orders',
        rate: opts.ordersPerHour ?? 1200,
        lines: { choice: [[1, 5], [2, 3], [3, 2]] },
        skus: { count: skus, zipf: 0.8 },
        release: { from: aisleIds, to: stationIds, wip: 4, returnTo: 'origin' },
      },
    ],
    kpis: [
      { name: 'Order lines / h', rate: 'release.lines' },
      { name: 'Orders completed', count: 'orders.completed' },
      { name: 'Order cycle time (s)', mean: 'orders.cycleTime' },
      ...stationIds.map((id) => ({ name: `${id} busy`, utilisation: id })),
      ...aisleIds.map((id) => ({ name: `${id} lift out busy`, utilisation: `${id}/lift/1` })),
      ...(opts.caseHall ?? true
        ? [
            { name: 'Cases sorted / h', rate: 'sorter.sorted' },
            { name: 'Sorter loaded', utilisation: 'sorter' },
            { name: 'Forklifts busy', utilisation: 'forklifts' },
          ]
        : []),
    ],
  };
}

/** Move a node by (dx, dz) metres. */
function shift<T extends NodeSpec>(node: T, dx: number, dz: number): T {
  const p = (q: Point): Point => [q[0] + dx, q[1], q[2] + dz];
  const n = structuredClone(node) as NodeSpec;
  if ('position' in n && n.position) n.position = p(n.position);
  if ('path' in n && n.path) {
    n.path.start = p(n.path.start);
    n.path.segments = n.path.segments.map((s) => ('to' in s ? { to: p(s.to) } : s));
  }
  if (n.type === 'fleet') for (const k of Object.keys(n.waypoints)) n.waypoints[k] = p(n.waypoints[k]!);
  if (n.type === 'crew') n.home = p(n.home);
  return n as T;
}
