// openflow3d/cosim: co-simulation (docs/cosim.md). A step interface modelled
// on FMI 3.0 Co-Simulation so other tools can drive openflow3d and openflow3d
// can drive them; Jacobi and Gauss-Seidel masters with event-aware stepping;
// line-delimited JSON-RPC so a participant in any language can join; an FMI
// 3.0 modelDescription.xml writer and an FMU modelDescription.xml reader
// (binary FMUs run through openflow3d/cosim/node). Physics stays out of the flow engine: the
// topple check runs beside it as a participant. Experimental (v1.x).
import '../core/aisle-stages.js';
export {
  BIND_FIELDS,
  COSIM_CAUSALITIES,
  COSIM_LIMITS,
  COSIM_TYPES,
  COSIM_VARIABILITIES,
  CosimModelError,
  assertCosimModel,
  checkValue,
  validateCosimModel,
  valueReferenceOf,
  variabilityOf,
  type CosimBind,
  type CosimCapabilities,
  type CosimCausality,
  type CosimIssue,
  type CosimModel,
  type CosimType,
  type CosimValue,
  type CosimVariability,
  type CosimVariable,
} from './model.js';
export {
  CosimError,
  ParticipantBase,
  assertInstanceName,
  sameTime,
  stepDone,
  type CosimParticipant,
  type CosimPhase,
  type CosimStepOptions,
  type CosimStepResult,
} from './participant.js';
export { SimParticipant, trackBendRadius, type SimBuild, type SimParticipantOptions } from './sim-participant.js';
export { CoSimulation, type CoSimulationOptions, type CosimConnection, type CosimRow } from './master.js';
export {
  COSIM_METHODS,
  COSIM_RPC_LIMITS,
  LineDecoder,
  RPC_ERRORS,
  RemoteParticipant,
  linePair,
  remoteParticipant,
  serveParticipant,
  type LineChannel,
  type RemoteOptions,
  type ServeOptions,
} from './rpc.js';
export { modelDescriptionXml, type ModelDescriptionXmlOptions } from './fmi.js';
export {
  FmuError,
  cosimTypeOf,
  fmuCosimModel,
  fmuPlatform,
  parseFmuModelDescription,
  type FmiVersion,
  type FmuCoSimulation,
  type FmuCosimModel,
  type FmuDescription,
  type FmuPlatform,
  type FmuVariable,
  type FmuVariableBinding,
  type FmuVariableType,
} from './fmu-description.js';
export { cosimModelJsonSchema } from './schema.js';
export { TankParticipant, tankModel } from './tank.js';
export { GRAVITY, ToppleCheck, toppleCheck, toppleModel, type ToppleCheckOptions, type ToppleInput, type TopplePlace, type ToppleVerdict } from './topple.js';
