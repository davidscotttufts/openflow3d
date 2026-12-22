// openflow3d/sd (experimental): system dynamics. A small stock-and-flow model
// in a file of its own (schema/sd-v1.json), solved with Euler or fourth-order
// Runge–Kutta on a fixed step, on its own or beside a simulation on the same
// clock: a model variable can set a source's arrival rate or a crew's
// headcount, and the simulation's measures feed the model's inputs. No
// expression is ever run as code. Not part of openflow3d.js or any page bundle.
export { SD_FUNCTIONS, SD_KEYWORDS, SdExpressionError, badSdName, parseSdExpression, type SdNode } from './expr.js';
export {
  SD_TIME_UNITS,
  SdModelError,
  SdRuntimeError,
  compileSd,
  validateSdModel,
  type CompiledSd,
  type SdConstantSpec,
  type SdEquationSpec,
  type SdIssue,
  type SdKind,
  type SdLookupSpec,
  type SdMethod,
  type SdModelSpec,
  type SdStockSpec,
  type SdTimeUnit,
} from './model.js';
export { SdSolver, runSd, sdCsv, type RunSdOptions, type SdResult, type SdSolverOptions } from './solver.js';
export { attachSd, type AttachSdOptions, type SdCrewDrive, type SdCustomDrive, type SdDrive, type SdLink, type SdMeasure, type SdSourceDrive } from './couple.js';
export { sdJsonSchema } from './schema.js';
