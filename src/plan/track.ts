// The recorded plan of a running plant (`PlanTrack`): plain data and typed arrays, no engine objects, so it can be
// drawn, described, cached and sent anywhere. Made by recordPlan (record.ts), read by draw.ts and describe.ts.

/** A node of the plan: a box, a point or lines on the floor, by its scenario id. Floor points are [x, z] in metres. */
export interface PlanNode {
  /** The scenario node id. */
  id: string;
  /** The scenario node type ("station", "aisle", "fleet", …). */
  type: string;
  /** A rectangle on the floor: [centre x, centre z, length along its heading, width across it, heading in degrees from +x toward +z]. */
  box?: [x: number, z: number, length: number, width: number, heading: number];
  /** A point (a sink with a position, a crew's home). */
  at?: [x: number, z: number];
  /** Polylines as flat [x0, z0, x1, z1, …] lists (a sorter's loop, a fleet's lanes). */
  lines?: number[][];
  /** Whether the node has states over time (`PlanTrack.states`); false for nodes drawn only as layout. */
  live: boolean;
}

/** How a load looks: its kind, its scenario colour (0xRRGGBB) or null for the palette's, and its size in metres. */
export interface PlanStyle {
  kind: string;
  color: number | null;
  length: number;
  width: number;
}

/** Node states in `PlanTrack.states`. */
export const PLAN_STATES = ['idle', 'busy', 'blocked', 'down'] as const;
/** A node's state at a sample: `idle` (or starved), `busy`, `blocked` (done but can't hand on) or `down` (failed). */
export type PlanState = (typeof PLAN_STATES)[number];

/**
 * A recorded run, from `recordPlan`. Sample k was taken at simulation time `times[k]`
 * (`from + k × sampleEvery`, to the nearest step); its loads are entries `offsets[k]` to
 * `offsets[k + 1] − 1` of the per-load arrays, in load id order.
 */
export interface PlanTrack {
  planTrack: 1;
  /** The scenario's name, or "". */
  name: string;
  /** The seed the run used. */
  seed: number;
  from: number;
  to: number;
  sampleEvery: number;
  /** Simulation time of each sample (K values). */
  times: Float64Array;
  /** K + 1 offsets into the per-load arrays. */
  offsets: Uint32Array;
  /** Per load and sample: the load's id. */
  ids: Uint32Array;
  /** Per load and sample: x and z in metres. */
  xz: Float32Array;
  /** Per load and sample: heading, 256 steps to a turn (0 is +x, 64 is +z). */
  yaw: Uint8Array;
  /** Per load and sample: index into `styles`. */
  style: Uint16Array;
  styles: PlanStyle[];
  /** The kinds of load, in order of first appearance: a style's palette colour is by its kind's index here. */
  kinds: string[];
  /** Conveyor polylines, flat [x0, z0, x1, z1, …], with their ids in `trackIds`. */
  tracks: Float32Array[];
  trackIds: string[];
  nodes: PlanNode[];
  /** States of the live nodes (those with `live: true`, in `nodes` order): K × N codes, index into PLAN_STATES. */
  states: Uint8Array;
  /** Busy seconds so far of the live nodes, per part (a two-shuttle aisle busy all the time adds 1 a second): K × N. */
  busy: Float32Array;
  /** Loads that left the system by each sample (K values). */
  done: Uint32Array;
}

/** Number of samples. */
export const sampleCount = (t: PlanTrack): number => t.times.length;

/** Index of the sample nearest to time `t`, clamped to the recording. */
export function nearestSample(track: PlanTrack, t: number): number {
  const k = Math.round((t - track.from) / track.sampleEvery);
  return k < 0 || k !== k ? 0 : Math.min(k, track.times.length - 1);
}

/** The sample at or before `t` and the share of the way to the next one, clamped to the recording. */
export function sampleSpan(track: PlanTrack, t: number): { k: number; f: number } {
  const last = track.times.length - 1;
  const u = (t - track.from) / track.sampleEvery;
  if (!(u > 0)) return { k: 0, f: 0 };
  if (u >= last) return { k: last, f: 0 };
  const k = Math.floor(u);
  return { k, f: u - k };
}

/** The live nodes, in the order of the state and busy columns. */
export const liveNodes = (track: PlanTrack): PlanNode[] => track.nodes.filter((n) => n.live);
