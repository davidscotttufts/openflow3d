// openflow3d/splat (experimental): a captured Gaussian splat of the real
// building as a backdrop in a FlowView. It is lined up with the layout from
// point pairs (a similarity transform, solved here), saved in a small sidecar
// file, cropped and capped. Drawing needs the optional peer @sparkjsdev/spark,
// loaded with import() only when a backdrop is loaded. docs/splat.md
export {
  type AlignmentPair,
  type AlignmentSolution,
  type SolveAlignmentOptions,
  type SplatPoint,
  type SplatTransform,
  IDENTITY_TRANSFORM,
  alignmentResiduals,
  applyTransform,
  invertTransform,
  solveAlignment,
  transformMatrix,
} from './align.js';
export {
  type DecodeOptions,
  type SplatData,
  type SplatFormat,
  type SyntheticHall,
  type SyntheticHallOptions,
  SPLAT_FORMATS,
  SplatFileError,
  decodePly,
  decodeSplat,
  encodeSplatFile,
  syntheticHall,
  transformSplats,
} from './data.js';
export { type CropBox, type Selection, type SelectOptions, DEFAULT_MAX_SPLATS, selectSplats } from './select.js';
export { type ReadAlignment, type SplatAlignment, SPLAT_ALIGNMENT_SCHEMA, makeSplatAlignment, readSplatAlignment, splatAlignmentJsonSchema } from './sidecar.js';
export { SPARK_RANGE, SPARK_VERSION, SplatRendererMissingError, SplatRendererVersionError, loadSpark } from './load.js';
export {
  type SplatBackdrop,
  type SplatBackdropOptions,
  type SplatBackdropStats,
  type SplatPlanMode,
  type SplatProgress,
  DEFAULT_MAX_BYTES,
  loadSplatBackdrop,
} from './backdrop.js';
