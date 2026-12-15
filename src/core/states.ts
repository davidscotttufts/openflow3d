// Resource states: the types and state list. The recorder is in state-recorder.ts
// (an authoring tool in the no-bundler scripts, so openflow3d.js stays small).
import type { Simulation } from './simulation.js';

/**
 * What a resource is doing:
 * - `busy`: working (processing, handling, loading).
 * - `travel`: a vehicle or person moving (empty or loaded).
 * - `blocked`: done but can't hand the load on (a station), or waiting for traffic (a vehicle).
 * - `starved`: a station waiting for its next load.
 * - `idle`: a vehicle, person, lift or shuttle with nothing to do.
 * - `off`: outside a shift, on a break, or a station closed.
 * - `down`: failed.
 */
export type ResourceState = 'busy' | 'travel' | 'blocked' | 'starved' | 'idle' | 'off' | 'down';

/** Every state, in the order charts and summaries list them. */
export const RESOURCE_STATES: readonly ResourceState[] = ['busy', 'blocked', 'travel', 'starved', 'off', 'idle', 'down'];

/** One stretch of time a resource spent in one state, `from` to `to` seconds. */
export interface StateSegment {
  resource: string;
  state: ResourceState;
  from: number;
  to: number;
}

/** Time and share of the recorded period a resource spent in each state. */
export interface StateSummary {
  resource: string;
  /** Seconds in each state; they add up to the recorded period. */
  time: Record<ResourceState, number>;
  /** Share of the recorded period in each state, 0–1; they add up to 1. */
  share: Record<ResourceState, number>;
}

/** What `StateRecorder.log()` returns. Plain data: `JSON.stringify` it as it is. */
export interface StateLog {
  /** Start and end of the recorded period, in seconds. */
  from: number;
  to: number;
  /** Resource keys, in build order (failure-target spelling: "pick1", "aisle/lift/0", "amr/vehicle/2"). */
  resources: string[];
  /** Segments by resource (in `resources` order), then time. Adjacent segments always differ in state. */
  segments: StateSegment[];
  /** Oldest segments dropped to keep within `maxSegments` (0 when the log is whole). */
  dropped: number;
  /** Per resource, from running totals: whole even when segments were dropped. */
  summary: StateSummary[];
}

export interface RecordStatesOptions {
  /** Only these node ids: a station, an aisle (its shuttles and lifts), a fleet (its vehicles), a crew (its people). Default: all. */
  nodes?: readonly string[];
  /** Record from this time on (seconds). Default: now. */
  since?: number;
  /** Most segments kept; beyond it the oldest are dropped and counted in `dropped`. Default 100,000. */
  maxSegments?: number;
}

/** Watches a simulation and keeps each resource's states; from `recordStates`. */
export interface StateRecorder {
  readonly sim: Simulation;
  /** Start of the recorded period. */
  readonly since: number;
  readonly maxSegments: number;
  /** Oldest segments dropped so far to keep within `maxSegments`. */
  readonly dropped: number;
  /** True once `stop()` has been called. */
  readonly stopped: boolean;
  /** The segments and summary so far. A fresh copy each call. */
  log(): StateLog;
  /** Stop recording: the log keeps what it has, ending now. */
  stop(): void;
}
