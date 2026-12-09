import type { FailureSpec, NodeSpec, ScenarioSpec, TrackSpec } from '../../src/core/index.js';
import { type BuiltScenario, type Simulation, type Station, type StorageAisle, type Track, buildScenario } from '../../src/core/index.js';

export interface GoodsToPersonOptions {
  levels?: number;
  bays?: number;
  stations?: number;
  /** Totes assigned to each station at most (on the way or being picked). Default 4. */
  perStation?: number;
  /** Seconds per pick at a station: [min, max]. */
  pickTime?: [number, number];
  skus?: number;
  /** Share of slots filled at the start. Default 0.85. */
  fill?: number;
  /** Orders per hour (constant) or a daily profile. Default 700. */
  ordersPerHour?: number | [number, number][];
  failures?: FailureSpec[];
  seed?: number;
}

/**
 * A generic goods-to-person system as a scenario: one storage aisle with two
 * lifts, an outbound line past N pick stations (each on its own spur), and a
 * return line that takes every tote back into storage. Orders arrive over time
 * and their lines are released to the stations.
 */
export function goodsToPersonSpec(opts: GoodsToPersonOptions = {}): ScenarioSpec {
  const n = opts.stations ?? 3;
  const H = 0.8; // conveyor height
  const pitch = 3; // metres between stations
  const top = 2.5; // z of the first station's divert
  const speed = 1.2;
  const last = top + (n - 1) * pitch;
  const T = (id: string, start: [number, number, number], heading: number, segments: TrackSpec['path']['segments'], exits: string[]): TrackSpec => ({
    type: 'track',
    id,
    speed,
    path: { start, heading, segments },
    exits,
  });
  const nodes: NodeSpec[] = [];
  const stationIds = Array.from({ length: n }, (_, i) => `pick${i + 1}`);
  // Return line, from the far end back to the aisle: ret0, ret1..ret(n-1), home.
  const retIds = ['ret0', ...Array.from({ length: n - 1 }, (_, k) => `ret${k + 1}`), 'home'];

  nodes.push({
    type: 'aisle',
    id: 'aisle',
    position: [0, 0, 0],
    levels: opts.levels ?? 8,
    bays: opts.bays ?? 24,
    lifts: 2,
    lift: { speed: 5, accel: 4, handlingTime: 0.8 },
    output: 'out',
    fill: { share: opts.fill ?? 0.85, skus: opts.skus ?? 300, load: { kind: 'tote', length: 0.6, width: 0.4, height: 0.32 } },
  });
  nodes.push(T('out', [-2.6, H, 0.4], 180, [{ straight: 1.4 }, { arc: [1, -90] }, { straight: top - 1.4 }], ['spur1', n > 1 ? 'main2' : 'tail']));
  for (let i = 1; i < n; i++) {
    nodes.push(T(`main${i + 1}`, [-5, H, top + (i - 1) * pitch], 90, [{ straight: pitch }], [`spur${i + 1}`, i + 1 < n ? `main${i + 2}` : 'tail']));
  }
  nodes.push(T('tail', [-5, H, last], 90, [{ straight: 1.5 }, { arc: [1.5, 180] }], ['ret0']));
  nodes.push(T('ret0', [-8, H, last + 1.5], 270, [{ straight: 1.5 }], [retIds[1]!]));
  for (let i = n - 1; i >= 1; i--) {
    const k = n - i;
    nodes.push(T(`ret${k}`, [-8, H, top + i * pitch], 270, [{ straight: pitch }], [retIds[k + 1]!]));
  }
  nodes.push(T('home', [-8, H, top], 270, [{ straight: top - 0.6 }, { arc: [1, 90] }, { straight: 4.4 }], ['aisle']));

  const [pMin, pMax] = opts.pickTime ?? [6, 10];
  for (let i = 0; i < n; i++) {
    const z = top + i * pitch;
    // Spur: from the divert, turn west. It ends half a metre short of the pick position at (-6.5, z + 1)
    // and the exit starts half a metre past it, so the next tote waits beside the one being picked, not on top of it.
    nodes.push(T(`spur${i + 1}`, [-5, H, z], 90, [{ arc: [1, 90] }], [stationIds[i]!]));
    nodes.push({ type: 'station', id: stationIds[i]!, position: [-6.5, H, z + 1], yaw: 90, processTime: { uniform: [pMin, pMax] }, output: `exit${i + 1}` });
    // Exit: turn north onto the return segment that starts at this station's merge.
    nodes.push(T(`exit${i + 1}`, [-7, H, z + 1], 180, [{ arc: [1, 90] }], [retIds[n - i]!]));
  }

  return {
    version: 1,
    name: `Goods-to-person, ${n} stations`,
    seed: opts.seed ?? 7,
    duration: 3600,
    nodes,
    demand: [
      {
        type: 'orders',
        rate: opts.ordersPerHour ?? 700,
        lines: { choice: [[1, 5], [2, 3], [3, 2]] },
        skus: { count: opts.skus ?? 300, zipf: 0.8 },
        release: { from: ['aisle'], to: stationIds, wip: opts.perStation ?? 4 },
      },
    ],
    failures: opts.failures,
    kpis: [
      { name: 'Lines picked / h', rate: 'release.lines' },
      { name: 'Orders completed', count: 'orders.completed' },
      { name: 'Order cycle time (s)', mean: 'orders.cycleTime' },
      ...stationIds.map((id) => ({ name: `${id} busy`, utilisation: id })),
      { name: 'Lift in busy', utilisation: 'aisle/lift/0' },
      { name: 'Lift out busy', utilisation: 'aisle/lift/1' },
    ],
  };
}

export interface GoodsToPerson {
  aisle: StorageAisle;
  stations: Station[];
  tracks: Track[];
  built: BuiltScenario;
}

/** Build the goods-to-person scenario into a simulation. */
export function goodsToPerson(sim: Simulation, opts: GoodsToPersonOptions = {}): GoodsToPerson {
  const built = buildScenario(sim, goodsToPersonSpec(opts));
  return { aisle: built.aisles[0]!, stations: built.stations, tracks: built.tracks, built };
}
