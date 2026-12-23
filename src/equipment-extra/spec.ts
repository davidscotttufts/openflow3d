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
