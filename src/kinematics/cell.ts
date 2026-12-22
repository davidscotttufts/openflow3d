// Task times for the robot pick cell (a workstation with operator "robot")
// from a kinematic arm: the workstation's `pickTime` takes a number, a
// function of the source and order loads, or (in scenario JSON) a
// distribution; these helpers give each.
import type { Dist } from '../core/dist.js';
import type { Load } from '../core/load.js';
import { type KinematicArm, KinematicsError } from './arm.js';
import type { ArmPose } from './math.js';
import { type LinearMoveOptions, type Motion, type ToolTarget, pickAndPlace, targetPose } from './motion.js';
import type { ProfileKind } from './profile.js';

/** How the arm does one pick: the timing options of `pickAndPlace`. */
export interface CycleOptions {
  /** Height above the points where the straight moves start, metres. Default 0.1. */
  approach?: number;
  /** Seconds to grip. Default 0.3. */
  gripTime?: number;
  /** Seconds to let go. Default 0.2. */
  releaseTime?: number;
  /** The shape of the joint moves. Default "trapezoid". */
  profile?: ProfileKind;
  /** The straight-line moves up and down. */
  linear?: Omit<LinearMoveOptions, 'name'>;
}

/** One pick task: where the unit is picked and where it is placed. */
export interface PickTask {
  pick: ToolTarget;
  place: ToolTarget;
}

/** A cycle's time and its motion. */
export interface CycleTime {
  /** Seconds for one unit: from above the place point, to the pick, and back to above the place point. */
  time: number;
  motion: Motion;
}

/**
 * The repeating cycle time of one pick task: the arm starts above the place
 * point (where the cycle before left it, at the joint angles nearest its
 * home), does `pickAndPlace` and ends above the place point again.
 */
export function cycleTime(arm: KinematicArm, task: PickTask, opts: CycleOptions = {}): CycleTime {
  if (!task || typeof task !== 'object') throw new KinematicsError('cycleTime: task must be { pick, place }', 'invalid');
  const pick = targetPose('cycleTime: pick', task.pick);
  const place = targetPose('cycleTime: place', task.place);
  const h = opts.approach ?? 0.1;
  const above: ArmPose = { position: [place.position[0], place.position[1], place.position[2] + h], rotation: place.rotation };
  const from = arm.inverse(above, { near: arm.home });
  const motion = pickAndPlace(arm, { ...opts, from, pick, place });
  return { time: motion.duration, motion };
}

/** The cycle time of each task, in order (see `cycleTime`). Tasks with the same points are worked out once. */
export function taskTimes(arm: KinematicArm, tasks: readonly PickTask[], opts: CycleOptions = {}): number[] {
  if (!Array.isArray(tasks)) throw new KinematicsError('taskTimes: tasks must be an array of { pick, place }', 'invalid');
  const cache = new Map<string, number>();
  return tasks.map((t, i) => {
    if (!t || typeof t !== 'object') throw new KinematicsError(`taskTimes: tasks[${i}] must be { pick, place }`, 'invalid');
    const key = JSON.stringify([t.pick, t.place]);
    let v = cache.get(key);
    if (v === undefined) {
      try {
        v = cycleTime(arm, t, opts).time;
      } catch (e) {
        if (e instanceof KinematicsError) throw new KinematicsError(`taskTimes: tasks[${i}]: ${e.message}`, e.reason);
        throw e;
      }
      cache.set(key, v);
    }
    return v;
  });
}

/**
 * Task times as a distribution for a scenario's `pickTime`: a plain number
 * when every time is the same, else `{ choice: [[seconds, weight], …] }` with
 * each distinct time (rounded to `digits` decimals, default 3) weighted by how
 * often it comes up, shortest first.
 */
export function timesAsDist(times: readonly number[], digits = 3): Dist {
  if (!Array.isArray(times) || !times.length) throw new KinematicsError('timesAsDist: give at least one time', 'invalid');
  const k = 10 ** digits;
  const counts = new Map<number, number>();
  times.forEach((t, i) => {
    if (!(typeof t === 'number' && Number.isFinite(t) && t >= 0)) throw new KinematicsError(`timesAsDist: times[${i}] must be a number of seconds, 0 or more, got ${t}`, 'invalid');
    const r = Math.round(t * k) / k;
    counts.set(r, (counts.get(r) ?? 0) + 1);
  });
  const list = [...counts].sort((a, b) => a[0] - b[0]);
  if (list.length === 1) return list[0]![0];
  return { choice: list };
}

/** Options of `armPickTime`. */
export interface ArmPickTimeOptions extends CycleOptions {
  /** Where the arm picks: a point (the tool straight down), a pose, or one for each pair of loads. */
  pick: ToolTarget | ((source: Load, order: Load) => ToolTarget);
  /** Where the arm places: a point, a pose, or one for each pair of loads. */
  place: ToolTarget | ((source: Load, order: Load) => ToolTarget);
}

/**
 * A `pickTime` for a robot pick cell (`new Workstation(sim, { operator:
 * "robot", pickTime: armPickTime(arm, { pick, place }) })`): the seconds per
 * unit for each source and order load, from the arm's `cycleTime` between
 * their pick and place points. The same points are worked out once. The
 * workstation itself is unchanged; without this it keeps its own `pickTime`.
 */
export function armPickTime(arm: KinematicArm, opts: ArmPickTimeOptions): (source: Load, order: Load) => number {
  if (!opts || typeof opts !== 'object') throw new KinematicsError('armPickTime: options must be an object with pick and place', 'invalid');
  const { pick, place, ...cycle } = opts;
  if (pick === undefined) throw new KinematicsError('armPickTime: pick is missing (a point, a pose or a function of the loads)', 'invalid');
  if (place === undefined) throw new KinematicsError('armPickTime: place is missing (a point, a pose or a function of the loads)', 'invalid');
  // Fixed points are checked now, so a bad one fails when the cell is built.
  if (typeof pick !== 'function') targetPose('armPickTime: pick', pick);
  if (typeof place !== 'function') targetPose('armPickTime: place', place);
  const cache = new Map<string, number>();
  return (source, order) => {
    const task = { pick: typeof pick === 'function' ? pick(source, order) : pick, place: typeof place === 'function' ? place(source, order) : place };
    const key = JSON.stringify([task.pick, task.place]);
    let v = cache.get(key);
    if (v === undefined) {
      v = cycleTime(arm, task, cycle).time;
      cache.set(key, v);
    }
    return v;
  };
}
