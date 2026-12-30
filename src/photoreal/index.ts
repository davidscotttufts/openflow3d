// openflow3d/photoreal (experimental): path-traced stills and films of a
// simulation, with the optional package three-gpu-pathtracer (loaded with
// import() when a render starts). Not part of openflow3d.js or any page
// script. docs/photoreal.md
export {
  renderPhotoreal,
  renderPhotorealFilm,
  fitCamera,
  cameraAspect,
  PhotorealCancelledError,
  PhotorealTimeoutError,
  type PhotorealSource,
  type PhotorealImage,
  type PhotorealFilm,
} from './render.js';
export {
  photorealFrameTimes,
  fitSize,
  type PhotorealCommonOptions,
  type PhotorealStillOptions,
  type PhotorealFilmOptions,
  type PhotorealFrame,
  type PhotorealProgress,
  type PhotorealLightingPreset,
  type PhotorealLightingOptions,
} from './options.js';
export {
  PHOTOREAL_SURFACES,
  PHOTOREAL_THEME_SURFACES,
  SURFACE_KINDS,
  classifySurface,
  physicalMaterial,
  type SurfaceKind,
  type SurfaceSpec,
} from './surfaces.js';
export { PHOTOREAL_LIGHTING } from './lighting.js';
export { TracingScene, type TraceStats, type TraceOptions } from './trace.js';
export { PhotorealUnsupportedError, PhotorealSizeError, PhotorealBlackFrameError, PhotorealGpuError, type PhotorealEngine } from './engine.js';
export {
  PATH_TRACER_VERSION,
  PATH_TRACER_RANGE,
  PathTracerMissingError,
  PathTracerVersionError,
  loadPathTracer,
} from './load.js';
