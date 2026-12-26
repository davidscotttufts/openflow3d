// openflow3d/library (experimental): bricks, libraries of them, typed ports
// and a placement solver, on top of openflow3d/compose. A brick is a compose
// fragment with parameters; placing bricks edits a compose site, which
// `composeScenario` turns into one ordinary scenario. Node and browser, no
// DOM, no three.js; in no page bundle. It opens no file and no URL: the
// caller gives `loadLibrary` a `read` function.
export {
  BRICK_FIELDS,
  BRICK_FUNCTIONS,
  BRICK_MODEL_FIELDS,
  BRICK_PARAM_FIELDS,
  BRICK_PARAM_KEYS,
  BRICK_PARAM_TYPES,
  BRICK_PORT_FIELDS,
  LIBRARY_FIELDS,
  LIBRARY_FORMAT,
  LIBRARY_LIMITS,
  LIBRARY_VERSION,
  PARAM_TYPES,
  nodeParam,
  PORT_KINDS,
} from './spec.js';
export type {
  Brick,
  BrickBinding,
  BrickInstance,
  BrickModel,
  BrickNodeRef,
  BrickParam,
  BrickParams,
  BrickPort,
  BrickSignature,
  BrickThumbnail,
  BrickTransform,
  BrickValues,
  InstantiatedBrick,
  Library,
  LibraryIssue,
  LoadedLibrary,
  ParamType,
  BrickParamType,
  PlacedBrick,
  Placement,
  PlacementEdits,
  PortKind,
  PortPair,
  PortTolerance,
  Snap,
} from './spec.js';
export { libraryPath, libraryUrl } from './ref.js';
export { LibraryError, brickWarnings, instantiateBrick, validateBrick } from './brick.js';
export { findBrick, libraryWarnings, loadLibrary, validateLibrary, type LibraryRead } from './library.js';
export { applyPlacement, compatiblePorts, joinPorts, meetingPorts, nearestSnap, place, placeAt, placedBricks, portsFit, removeInstance } from './solver.js';
export { composeBricks, nodeRefIssues } from './site.js';
export { LIBRARY_BUNDLE_FILE, brickDigest, bundleLibrary, openLibraryBundle, type OpenedLibrary } from './bundle.js';
export { libraryJsonSchema } from './schema.js';
