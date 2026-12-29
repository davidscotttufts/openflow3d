// openflow3d/cinema (experimental): cinematic scenes as pure functions of
// simulation time. Camera paths and tours, vehicle kinematics (a tractor and
// trailer docking, a forklift loading a trailer), a procedural see-through
// truck, IK people, dollhouse cutaways and fading walls, sky and weather, and
// render quality presets, put on a FlowView with `attachCinema` or from a JSON
// cinema script. Not part of openflow3d.js; pages built with --cinema use
// scene-cinema.js.
// recordTargets and the dock loader build scenarios: the aisle's stages and lift groups register on import.
import '../core/aisle-stages.js';
export {
  CameraPath,
  tour,
  shotIssues,
  shotWarnings,
  SHOT_KINDS,
  type Shot,
  type KeysShot,
  type OrbitShot,
  type DollyShot,
  type CraneShot,
  type FollowShot,
  type HoldShot,
  type Transition,
  type Aim,
  type Point3,
  type TargetPose,
  type TargetResolver,
  type CameraPose,
  type CameraPathOptions,
  type CameraAtOptions,
  type PointOfInterest,
  type TourOptions,
  type ShotIssue,
} from './camera.js';
export { ease, EASES, keyedAt, splinePoint, type Ease, type Keyed, type Vec3 } from './math.js';
export {
  LENS_BLUR,
  PHYSICAL_FIELDS,
  PHYSICAL_RANGES,
  SENSOR_FORMATS,
  SENSOR_NAMES,
  type PhysicalCamera,
  type PhysicalIssue,
  type PhysicalState,
  type Sensor,
  type SensorFormat,
  angleOfView,
  blurCircle,
  circleOfConfusion,
  depthOfFieldLook,
  exposureTime,
  focalLengthFor,
  horizontalFov,
  hyperfocal,
  physicalAt,
  physicalIssues,
  physicalWarnings,
  physicalLook,
  rollUp,
  sensorArea,
  sensorSize,
  sharpLimits,
  verticalFov,
} from './physical.js';
export {
  planLeg,
  planDocking,
  planDeparture,
  vehiclePoseAt,
  vehicleTarget,
  tractorPose,
  headingOf,
  headingDir,
  offsetRight,
  resample,
  RoadGraph,
  TRACTOR_TRAILER,
  BOX_TRUCK,
  type VehicleGeometry,
  type VehiclePose,
  type VehicleTrajectory,
  type BodyPose,
  type Pt,
  type PlanLegInput,
  type DockingInput,
} from './vehicles.js';
export { forkRun, vehicleAt, type ForkRun, type ForkPose, type ForkRunInput, type FlatPose } from './forklift.js';
export { makeTruck, tractorFrom, type TruckModel, type TruckOptions, type TractorModel, type TractorSpec } from './truck.js';
export { dockTrucks, type DockTrucks, type DockTrucksOptions } from './docks.js';
export { Rig, carryPose, pushPose, liftPose, type RigPose, type HoldTarget } from './rig.js';
export { makePerson, placeCarried, lifter, makeCrowd, type Crowd, type PersonSpec, type Person, type PersonOptions, type PersonAction } from './people.js';
export { stretchWrapper, type StretchWrapper, type StretchWrapperOptions } from './wrapper.js';
export { recordTargets, simTarget, shotTargets, type RecordOptions } from './targets.js';
export { Dollhouse, WallFader, buildingShell, yardSurface, type DollhouseOptions, type WallFaderOptions, type BuildingShell, type BuildingShellOptions, type WallOpening } from './cutaway.js';
export { sunPosition, weatherAt, skyAt, mixColor, lampPoints, type LampsSpec, type EnvironmentSpec, type WeatherSpec, type WeatherState, type SkyState, type SunPosition } from './environment.js';
export { CinemaSky, skyLights, type SkyOptions } from './sky.js';
export { QUALITY_PRESETS, QUALITY_NAMES, pickQuality, applyQuality, qualityPixelRatio, type QualityName, type QualityPreset } from './quality.js';
export { Cinema, attachCinema, type CinemaOptions, type CinemaActor } from './director.js';
export { validateCinema, cinemaWarnings, assertCinema, scriptShots, CINEMA_FIELDS, type CinemaScript, type CinemaModelSpec, type CinemaIssue } from './script.js';
export { cinemaJsonSchema } from './schema.js';
export { applyCinemaScript, type ApplyCinemaOptions, type AppliedScript } from './apply.js';
export { type CinemaTheme, type ThemeColors, type ThemeColor, type SurfaceSpec, type SurfaceName, type LogoSpec, DEFAULT_COLORS, SURFACE_NAMES, themeColors, parseColor } from './theme.js';
export { SurfaceMaterial, surfaceMaterial, proceduralTexture, type SurfaceOptions, type TextureKind } from './surface.js';
export { lookAt, filmEdit, LOOKS, LOOK_NAMES, LOOK_RANGES, type LookSpec, type LookState, type LookName, type EditClip, type FilmEdit } from './look.js';
export { Lens } from './lens.js';
export { SkyLight } from './light.js';
export { dressFacade, type FacadeOptions } from './facade.js';
export { makeYard, type Yard, type YardOptions, type YardLook } from './yard.js';
export { makeInterior, type Interior, type InteriorOptions, type InteriorLook, type RackBlock, type FloorZone } from './interior.js';
export { dockLoader, type DockLoader, type DockLoaderOptions, type DockRun } from './loader.js';
export { makeForklift, makeAgv, makeFigure, makeCarton, makePalletLoad } from './machines.js';
export { cinemaFiles, needsAssets, modelCredit, PEOPLE_FILES } from './script.js';
export { playEdit } from './playback.js';
export { loadCinemaAssets, type CinemaAssets, type CinemaAssetOptions, type ModelCredit, type TrailerModel } from './assets.js';
export { dressMachines, type Dressing } from './dress.js';
export { FloorMirror, type MirrorState } from './mirror.js';
export { palletStacks, type PalletStacks } from './stacks.js';
