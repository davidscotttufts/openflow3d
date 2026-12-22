// openflow3d/cameras: the site's cameras in the twin (experimental). A cameras
// file beside the scenario (the scenario format is unchanged), drawn in a
// FlowView with Camera View, a grid of every camera, coverage and blind
// spots, the camera_coverage tool, editing, XR and USD. Loaded on demand:
// nothing of it is in openflow3d.js. The files without three.js (spec,
// model, validate, schema, coverage, share, edits, tool) also run in Node.
export type { CameraKind, CameraPoint, CameraSpec, CameraZoneSpec, CamerasFile, DistortionSpec, FloorPoint, LensSpec, MountSpec, OccluderSpec } from './spec.js';
export { CAMERA_KINDS } from './spec.js';
export {
  DEFAULT_LENS,
  DEFAULT_RANGE,
  aimAt,
  cameraName,
  cameraPose,
  distort,
  equipmentFrame,
  frustumTangents,
  inPicture,
  intrinsicsFromFov,
  isSensitive,
  lensOf,
  pixelRay,
  poseAxes,
  projectCamera,
  staticPose,
  toCamera,
  undistort,
  verticalFov,
  type CameraAxes,
  type CameraLens,
  type CameraPose,
  type Intrinsics,
} from './model.js';
export { validateCameras, assertCameras } from './validate.js';
export { camerasJsonSchema } from './schema.js';
export {
  SightGrid,
  cameraCoverage,
  cameraSees,
  camerasCounted,
  camerasSeeing,
  equipmentTargets,
  everySeenBy,
  inPolygon,
  placeCameras,
  sceneOccluders,
  visibilityMatrix,
  type BlindSpot,
  type CoverageOptions,
  type CoverageResult,
  type EquipmentTarget,
  type EquipmentVisibility,
  type Occluder,
  type PlacedCamera,
  type VisibilityMatrix,
  type VisibilityOptions,
  type ZoneCoverage,
} from './coverage.js';
export { camerasForExport, exportCameras, sensitiveCount, type CameraExportOptions } from './share.js';
export { CameraEdits } from './edits.js';
export { CAMERA_COVERAGE_TOOL, COVERAGE_GROUPS, cameraCoverageAnswer, checkCoverageArgs, type CameraCoverageAnswer, type CameraCoverageArgs, type CameraCoverageContext } from './tool.js';
export { defaultCameraStrings, type CameraStrings } from './strings.js';
export {
  CAMERA_COLOURS,
  CAMERA_VIEW_KEY,
  CameraLayer,
  cameraObject,
  fitTangents,
  poseQuaternion,
  setProjection,
  type ActiveCameraView,
  type CameraLayerOptions,
  type CameraVisibility,
  type GlideClock,
} from './three.js';
export { attachCameras } from './attach.js';
export { CameraGrid, openCameraGrid, type CameraGridOptions } from './grid.js';
export { attachCameraEditor, defaultCameraEditorStrings, type CameraEditor, type CameraEditorOptions, type CameraEditorStrings } from './editor.js';
export { stepIntoCamera } from './xr.js';
export { animatedCamerasUsda, cameraPrimsUsda, camerasStageUsda, exportUSDZWithCameras, lensAttributesUsd, poseMatrixUsd, type AnimatedCameraUsdOptions, type CameraUsdOptions } from './usd.js';
