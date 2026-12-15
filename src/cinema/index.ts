// openflow3d/cinema (experimental): cinematic scenes as pure functions of
// simulation time. Camera paths and tours, vehicle kinematics (a tractor and
// trailer docking, a forklift loading a trailer), a procedural see-through
// truck, IK people, dollhouse cutaways and fading walls, sky and weather, and
// render quality presets, put on a FlowView with `attachCinema` or from a JSON
// cinema script. Not part of openflow3d.js; pages built with --cinema use
// scene-cinema.js.
export {
  CameraPath,
  tour,
  shotIssues,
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
export { makeTruck, type TruckModel, type TruckOptions } from './truck.js';
export { dockTrucks, type DockTrucks, type DockTrucksOptions } from './docks.js';
export { Rig, carryPose, pushPose, liftPose, type RigPose, type HoldTarget } from './rig.js';
export { makePerson, placeCarried, lifter, type Person, type PersonOptions, type PersonAction } from './people.js';
export { stretchWrapper, type StretchWrapper, type StretchWrapperOptions } from './wrapper.js';
export { recordTargets, simTarget, shotTargets, type RecordOptions } from './targets.js';
export { Dollhouse, WallFader, buildingShell, yardSurface, type DollhouseOptions, type WallFaderOptions, type BuildingShell, type BuildingShellOptions, type WallOpening } from './cutaway.js';
export { sunPosition, weatherAt, skyAt, mixColor, type EnvironmentSpec, type WeatherSpec, type WeatherState, type SkyState, type SunPosition } from './environment.js';
export { CinemaSky, skyLights, type SkyOptions } from './sky.js';
export { QUALITY_PRESETS, QUALITY_NAMES, pickQuality, applyQuality, qualityPixelRatio, type QualityName, type QualityPreset } from './quality.js';
export { Cinema, attachCinema, type CinemaOptions, type CinemaActor } from './director.js';
export { validateCinema, assertCinema, scriptShots, CINEMA_FIELDS, type CinemaScript, type CinemaIssue } from './script.js';
export { cinemaJsonSchema } from './schema.js';
export { applyCinemaScript, type AppliedScript } from './apply.js';
