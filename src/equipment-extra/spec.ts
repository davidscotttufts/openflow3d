// Scenario JSON of the openflow3d/equipment-extra nodes. They are not in the
// core's NodeSpec union (the scenario format is frozen until 1.0): a scenario
// lists them like any node once the entry is imported.
import type { Dist } from '../core/dist.js';
import type { LoadSpec, Point } from '../scenario/spec.js';

/** A unit-load stacker crane in one aisle (experimental). */
export interface StackerSpec {
  type: 'stacker';
  id: string;
  /** The aisle end, where the pickup/drop-off station is; the aisle runs along local +x. */
  position: Point;
  /** Degrees. */
  yaw?: number;
  /** Bays along the aisle, each side. Default 40. */
  bays?: number;
  /** Levels. Default 10. */
  levels?: number;
  /** Metres. Default 1.4. */
  bayPitch?: number;
  /** Metres. Default 1.5. */
  levelHeight?: number;
  /** Height of the P/D station, metres. Default 0.5. */
  pdHeight?: number;
  /** m/s along the aisle. Default 3. */
  travelSpeed?: number;
  /** m/s up and down. Default 1. */
  liftSpeed?: number;
  /** Seconds to pick up or set down a load. Default 5. */
  handlingTime?: number;
  /** "random" (default), "closest" or "class" (by `data.class` A, B or C). */
  assignment?: 'random' | 'closest' | 'class';
  /** Shares of locations for classes A and B, closest first. Default [0.2, 0.3]. */
  classShares?: [number, number];
  /** Shares of retrievals asking for classes A and B. Default [0.7, 0.2]. */
  classDemand?: [number, number];
  /** Combine a store and a retrieval into one dual-command cycle. Default true. */
  dual?: boolean;
  /** Seconds between retrieval requests. Leave out for none. */
  retrieveInterval?: Dist;
  /** Where retrieved loads go; without one they leave. */
  output?: string;
  /** Default 2. */
  inputCapacity?: number;
  /** Default 2. */
  outputCapacity?: number;
  /** Stock at the start: `count` loads, or a `share` of the locations. With assignment "class", classes A, B and C in the proportions of `classShares`. */
  fill?: { count?: number; share?: number; load?: LoadSpec };
}

/** A port of a cube grid, where bins are picked from. */
export interface CubePortSpec {
  /** Its cell [column, row], just outside the grid. */
  at: [number, number];
  /** Seconds to pick from a bin. Default 20. */
  pickTime?: Dist;
  /** Where each pick goes, as an "item" load. */
  output?: string;
  /** Bins it holds at once. Default 2. */
  capacity?: number;
}

/** Cube-grid storage: stacked bins under a grid, robots on top, ports at the edge (experimental). */
export interface CubeGridSpec {
  type: 'cubegrid';
  id: string;
  /** The grid's corner at floor level; columns along local +x, rows along +z. */
  position: Point;
  /** Degrees. */
  yaw?: number;
  /** Default 10. */
  columns?: number;
  /** Default 8. */
  rows?: number;
  /** Bins a stack holds. Default 8. */
  depth?: number;
  /** Metres. Default 0.7. */
  cellSize?: number;
  /** Metres. Default 0.33. */
  binHeight?: number;
  /** Default 4. */
  robots?: number;
  /** m/s. Default 3. */
  speed?: number;
  /** Seconds to lift or lower one bin. Default 4. */
  handleTime?: number;
  /** Share of places filled at the start, below 1. Default 0.85. */
  fill?: number;
  /** Zipf exponent of bin popularity. Default 1. */
  zipf?: number;
  /** Where a picked bin goes back on top: "random" (default) or "port". */
  placement?: 'port' | 'random';
  /** Seconds between requests for a bin. */
  requestInterval?: Dist;
  /** Default: one port at [−1, 0]. */
  ports?: CubePortSpec[];
}

/** A station on a tugger route. */
export interface TuggerStopSpec {
  /** Unique on the route; loads with data.stop set to it are dropped here. Default "stop<k>". */
  id?: string;
  /** The route point it stands at (1 or more; 0 is the depot). */
  at: number;
  /** Share of the loads without a stop that are for it. Default 1. */
  share?: number;
  /** Where dropped loads go. */
  output?: string;
  /** Seconds between loads waiting here to go back. */
  pickInterval?: Dist;
  /** Default 20. */
  pickCapacity?: number;
}

/** Tugger (milk-run) trains on a closed route (experimental). */
export interface TuggerSpec {
  type: 'tugger';
  id: string;
  /** [x, z] points in metres, closed back to the first, which is the depot. */
  route: [number, number][];
  /** m/s. Default 1.5. */
  speed?: number;
  /** Default 1. */
  trains?: number;
  /** Default 3. */
  trailers?: number;
  /** Default 4. */
  trailerCapacity?: number;
  /** Seconds at each stop. Default 30. */
  dwell?: Dist;
  /** "timetable" (default) or "full". */
  departure?: 'timetable' | 'full';
  /** Seconds. Default 600. */
  interval?: number;
  /** Default 50. */
  depotCapacity?: number;
  /** Where loads brought back go. */
  returnTo?: string;
  stops: TuggerStopSpec[];
}
