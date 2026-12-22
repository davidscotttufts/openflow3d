// openflow3d/kinematics (experimental): six-axis robot arms. Forward and
// inverse kinematics with joint limits, timed joint and straight-line moves,
// pick-and-place cycles, trajectories as CSV, an arm file, and task times for
// the robot pick cell. Node and browser, no DOM. Not part of openflow3d.js or
// any page bundle.
export {
  type ArmGeometry,
  type DhGeometry,
  type DhLink,
  type InverseOptions,
  type JointLimits,
  KinematicArm,
  type KinematicArmOptions,
  KinematicsError,
  type KinematicsReason,
  type SphericalWristGeometry,
} from './arm.js';
export { type ArmPose, type Mat3, type Vec3, quaternionOf, rotationFromRpy, rotationOfQuaternion, rpyOf, toolDown } from './math.js';
export { Profile, type ProfileKind, type ProfileLimits, type ProfileState } from './profile.js';
export {
  type JointMoveOptions,
  type LinearMoveOptions,
  type Motion,
  type MotionPhase,
  type MotionSample,
  type PickAndPlaceOptions,
  type ToolTarget,
  dwell,
  joinMotions,
  motionAt,
  moveJoints,
  moveLinear,
  moveTo,
  pickAndPlace,
} from './motion.js';
export { type TrajectoryCsvOptions, trajectoryCsv } from './csv.js';
export { type ArmFile, type ArmFileJoint, armJsonSchema, armToFile, loadArm, validateArmFile } from './schema.js';
export { type ArmPickTimeOptions, type CycleOptions, type CycleTime, type PickTask, armPickTime, cycleTime, taskTimes, timesAsDist } from './cell.js';
