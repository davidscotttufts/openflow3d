// openflow3d/rig (experimental): the rig file, which says which named parts
// of a model move and what drives them. Node and browser, no DOM, no
// three.js; in no page bundle. Putting a pose on three.js objects is
// openflow3d/rig/three.
export { RIG_DRIVER_TYPES, RIG_FIELDS, RIG_JOINT_FIELDS, RIG_JOINT_TYPES, RIG_LIMITS } from './spec.js';
export type { Rig, RigConstantDriver, RigDriver, RigIssue, RigJoint, RigJointType, RigKeysDriver, RigLimits, RigPathDriver, RigQuat, RigSignalDriver, RigVec3 } from './spec.js';
export { RigError, assertRig, rigWarnings, validateRig } from './validate.js';
export { checkRig, partLabel, partPath, resolvePart, sanitizePartName } from './parts.js';
export type { PartName, RigPartIssue } from './parts.js';
export { driverValue, keysValue, pathLength, pathPoint, signalValue } from './driver.js';
export type { RigSignals } from './driver.js';
export { clampedJoints, evaluateRig, jointValues } from './evaluate.js';
export type { EvaluateRigOptions, RigClamp, RigJointPose, RigPose } from './evaluate.js';
export { axisAngle, composeTransforms, mulQuat, rotate } from './math.js';
export type { RigTransform } from './math.js';
export { RIG_EQUIPMENT_SIGNALS, RIG_ESTIMATED_SIGNALS, type PoseSignals, equipmentSignals, estimatedSignals, poseSignals, simulationSignals } from './signals.js';
export { rigJsonSchema } from './schema.js';
