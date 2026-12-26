// The rig file (rig: 1): which named parts of a model move, and what drives them.
// Types, names and limits only. No three.js, no DOM.

/** [x, y, z]. */
export type RigVec3 = [number, number, number];
/** A rotation as [x, y, z, w], the order glTF and three.js use. */
export type RigQuat = [number, number, number, number];

/** How a joint moves its part. */
export const RIG_JOINT_TYPES = ['prismatic', 'revolute', 'continuous', 'fixed'] as const;
/** `prismatic` slides along the axis (metres); `revolute` turns about it between limits (degrees); `continuous` turns without limits (degrees); `fixed` does not move, and only rides on its parent. */
export type RigJointType = (typeof RIG_JOINT_TYPES)[number];

/** The kinds of driver. */
export const RIG_DRIVER_TYPES = ['constant', 'keys', 'signal', 'path'] as const;

/** The fields a rig file may have. */
export const RIG_FIELDS = ['$schema', 'rig', 'title', 'model', 'note', 'joints'] as const;
/** The fields a joint may have. */
export const RIG_JOINT_FIELDS = ['id', 'part', 'parent', 'type', 'axis', 'origin', 'limits', 'rest', 'driver', 'note'] as const;

/**
 * The most a rig may hold, so a mistake or a hostile file is an issue rather
 * than a run out of memory: joints, keys in one driver, points on one path,
 * names in one part path, and the characters of a name (an id, a part name,
 * a signal name, a title) or a note. The JSON Schema has the same caps.
 */
export const RIG_LIMITS = {
  maxJoints: 1000,
  maxKeys: 10_000,
  maxPathPoints: 10_000,
  maxPartPath: 32,
  maxName: 200,
  maxText: 10_000,
} as const;

/** Always this value. */
export interface RigConstantDriver {
  type: 'constant';
  value: number;
}

/** A keyframed track: [time in seconds, value] pairs with rising times. Before the first key and after the last, the nearest key's value holds. */
export interface RigKeysDriver {
  type: 'keys';
  keys: [number, number][];
  /** How to go from one key to the next: a straight line (the default) or a step at the next key. */
  curve?: 'linear' | 'step';
  /** Repeat every this many seconds (time is wrapped into 0..loop). */
  loop?: number;
}

/** A named number the caller supplies: `signal × scale + offset`, then kept inside `min`..`max`. */
export interface RigSignalDriver {
  type: 'signal';
  /** The signal's name, like "lift.height". */
  signal: string;
  /** Default 1. */
  scale?: number;
  /** Default 0. Added after the scale. */
  offset?: number;
  /** The least the driver gives. */
  min?: number;
  /** The most the driver gives. */
  max?: number;
}

/**
 * A position along a path, for a prismatic joint: the part moves along the
 * polyline through `points` instead of along the joint's axis. `from` gives
 * the distance along it in metres.
 */
export interface RigPathDriver {
  type: 'path';
  /** At least two points, in the same coordinates as the joint's axis. Only the shape matters: the part moves by the difference from where the rest value is. */
  points: RigVec3[];
  /** What gives the distance along the path. */
  from: RigConstantDriver | RigKeysDriver | RigSignalDriver;
}

/** What gives a joint its value. */
export type RigDriver = RigConstantDriver | RigKeysDriver | RigSignalDriver | RigPathDriver;

/** The range of a joint's value: metres for a prismatic joint, degrees for a revolute one. */
export interface RigLimits {
  min?: number;
  max?: number;
  /** The fastest the joint should move, in metres or degrees a second. Not enforced: `rigWarnings` reports keys that are faster. */
  speed?: number;
}

/** One moving part. */
export interface RigJoint {
  /** Unique in the file. */
  id: string;
  /**
   * The part: the node's name in the model. Where a name repeats, a list of
   * names from an ancestor down to the part (each inside the one before, not
   * necessarily directly).
   */
  part: string | string[];
  /** The joint this part rides on. */
  parent?: string;
  type: RigJointType;
  /** The direction a prismatic joint slides along, or a revolute one turns about (right-handed), in the coordinates of the part's parent node. Any length but zero. Not for a fixed joint. */
  axis?: RigVec3;
  /** A point the axis of a revolute or continuous joint passes through, in the same coordinates. Default [0, 0, 0]. */
  origin?: RigVec3;
  limits?: RigLimits;
  /** The value the joint has in the model as it was made. Default 0. */
  rest?: number;
  driver?: RigDriver;
  note?: string;
}

/** A rig file: the joints of one model. */
export interface Rig {
  $schema?: string;
  /** The format version: 1. */
  rig: 1;
  title?: string;
  /** The model file this rig is for. A note: nothing opens it. */
  model?: string;
  note?: string;
  joints: RigJoint[];
}

/** One problem with a rig, with the path to the field. */
export interface RigIssue {
  /** Where, like "joints[2].limits.max". "$" is the rig itself. */
  path: string;
  message: string;
}
