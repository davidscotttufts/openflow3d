import type { NodeSpec, Point, ScenarioSpec } from '../../src/scenario/spec.js';

export interface DistributionCentreOptions {
  /** Outbound lanes (each a chute, a palletizer and a dock door). Default 3. */
  lanes?: number;
  /** Forklifts carrying pallets from palletizers to the docks. Default 2. */
  forklifts?: number;
  /** Seconds between inbound trucks. Default 1800. */
  inboundEvery?: number;
  /** Sorter speed in m/s. Default 2. */
  sorterSpeed?: number;
  failures?: ScenarioSpec['failures'];
}

/**
 * A small distribution centre: inbound trucks are unloaded, pallets are
 * broken into cases, a tilt-tray sorter sends each case to the palletizer of
 * its outbound lane, and forklifts carry finished pallets to the outbound
 * trucks.
 *
 * Layout (metres, y up): inbound dock at the west end, the sorter loop from
 * x = 25 to 60, palletizers on its north side, then the forklift aisle and
 * the outbound dock doors on the north wall (z = 20).
 */
export function distributionCentreSpec(opts: DistributionCentreOptions = {}): ScenarioSpec {
  const lanes = opts.lanes ?? 3;
  const nodes: NodeSpec[] = [];

  // Inbound: trucks every half hour with 20 pallets of 12 cases.
  nodes.push(
    { type: 'dock', id: 'in-dock', position: [0, 0, -4], mode: 'inbound', interval: opts.inboundEvery ?? 1800, capacity: 20, handlingTime: 45, output: 'depal' },
    {
      type: 'depalletizer',
      id: 'depal',
      position: [2.5, 0, -4],
      cycleTime: 5,
      cases: 12,
      case: { kind: 'case', length: 0.5, width: 0.4, height: 0.3, dest: Array.from({ length: lanes }, (_, i) => `pal-${i + 1}`) },
      output: 'in-belt',
    },
    { type: 'track', id: 'in-belt', path: { start: [4, 0.8, -4], segments: [{ straight: 21.4 }] }, speed: 1, style: 'belt', exits: ['induct'] },
  );

  // Sorter: a 35 m × 10 m oval; carriers 1.2 m apart.
  const straight = 35;
  const r = 5;
  const half = Math.PI * r;
  const loop = 2 * straight + 2 * half;
  const chuteAt = (i: number) => straight + half + 6 + i * 8; // along the north straight, heading west
  const chuteX = (at: number) => 25 + straight - (at - straight - half);
  nodes.push({
    type: 'sorter',
    id: 'sorter',
    path: { start: [25, 0.8, -4], heading: 0, segments: [{ straight }, { arc: [r, 180] }, { straight }, { arc: [r, 180] }] },
    pitch: 1.2,
    speed: opts.sorterSpeed ?? 2,
    style: 'tilt-tray',
    maxLaps: 3,
    inducts: [{ id: 'induct', at: 1, capacity: 2 }],
    chutes: [
      ...Array.from({ length: lanes }, (_, i) => ({ at: chuteAt(i), to: `chute-${i + 1}` })),
      { at: loop - half - 2, to: 'chute-reject', reject: true },
    ],
  });

  // Outbound lanes: chute → palletizer → forklift pickup; dock door on the north wall.
  const waypoints: Record<string, Point> = {};
  const fleetLanes: [string, string][] = [];
  const xs: number[] = [];
  for (let i = 0; i < lanes; i++) {
    const x = Math.round(chuteX(chuteAt(i)) * 10) / 10;
    xs.push(x);
    nodes.push(
      { type: 'track', id: `chute-${i + 1}`, path: { start: [x, 0.8, 6.6], segments: [{ to: [x, 0.5, 10] }] }, speed: 0.8, exits: [`pal-${i + 1}`] },
      { type: 'palletizer', id: `pal-${i + 1}`, position: [x, 0, 11], perLayer: 4, layers: 3, cycleTime: 4, output: `pick-${i + 1}`, pallet: { dest: `out-${i + 1}` } },
      { type: 'dock', id: `out-${i + 1}`, position: [x, 0, 20], yaw: -90, mode: 'outbound', interval: 2700, firstAt: 300 * i, capacity: 26, maxDwell: 2400 },
    );
  }
  nodes.push({ type: 'track', id: 'chute-reject', path: { start: [chuteX(loop - half - 2), 0.8, 6.6], segments: [{ to: [chuteX(loop - half - 2), 0.5, 9] }] }, exits: ['reject'] }, { type: 'sink', id: 'reject' });

  // Forklift aisle: two rows of waypoints, pickups by the palletizers, drop-offs at the doors.
  const cols = [xs[xs.length - 1]! - 6, ...[...xs].reverse()];
  cols.forEach((x, c) => {
    waypoints[`a${c}`] = [x, 0, 13.5];
    waypoints[`b${c}`] = [x, 0, 18];
    fleetLanes.push([`a${c}`, `b${c}`]);
    if (c > 0) fleetLanes.push([`a${c - 1}`, `a${c}`], [`b${c - 1}`, `b${c}`]);
  });
  const col = (i: number) => lanes - i; // lane i's column (columns run west to east)
  nodes.push({
    type: 'fleet',
    id: 'forklifts',
    kind: 'forklift',
    vehicles: opts.forklifts ?? 2,
    speed: 2,
    handlingTime: 8,
    waypoints,
    lanes: fleetLanes,
    homes: ['a0', 'b0'],
    // Finished pallets wait between the cell and the aisle, a fork's reach south of the stop,
    // so the forklift stops short and forks them; a second one waits beside the first.
    pickups: Array.from({ length: lanes }, (_, i) => ({ id: `pick-${i + 1}`, at: `a${col(i)}`, capacity: 2, place: [0, -1.1] as [number, number] })),
    dropoffs: Array.from({ length: lanes }, (_, i) => ({ id: `drop-${i + 1}`, at: `b${col(i)}`, output: `out-${i + 1}` })),
  });

  return {
    version: 1,
    name: 'Distribution centre',
    description: 'Inbound trucks → depalletizer → tilt-tray sorter → palletizers → forklifts → outbound trucks.',
    seed: 11,
    duration: 4 * 3600,
    nodes,
    failures: opts.failures,
    kpis: [
      { name: 'Cases sorted / h', rate: 'sorter.sorted' },
      { name: 'Recirculations', count: 'sorter.recirculated' },
      { name: 'Sorter loaded', utilisation: 'sorter' },
      { name: 'Pallets built', count: 'pal-1.pallets' },
      { name: 'Inbound trucks unloaded', count: 'in-dock.trucks' },
      { name: 'Outbound trucks shipped', count: 'out-1.trucks' },
      { name: 'Forklifts busy', utilisation: 'forklifts' },
      { name: 'Depalletizer busy', utilisation: 'depal' },
    ],
  };
}
