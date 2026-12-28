// openflow3d/compose (experimental): build a scenario from fragments with
// named ports, and merge two people's edits of a scenario. Node and browser,
// no DOM; not part of openflow3d.js or any page bundle. The scenario format is
// unchanged: a composed site is one ordinary scenario.
// Registers the storage aisle's modules and lift groups on import, so a page that uses only this entry reads every
// scenario the engine does (front lanes, shuttle bands, deep racks, liftGroups).
import '../scenario/index.js';
export { composeScenario, validateComposeFile, SEPARATOR, type ComposeOptions } from './compose.js';
export { mergeScenarios, type MergeConflict, type MergeOptions, type MergeResult } from './merge.js';
export { ComposeError, type ComposeIssue } from './error.js';
export { COMPOSE_LIMITS, DEFAULT_TOLERANCE } from './limits.js';
export { composeJsonSchema } from './schema.js';
export type { ComposeTolerance, ConnectionSpec, FragmentSpec, InstanceSpec, PartSpec, PortSpec, SiteSpec } from './spec.js';
