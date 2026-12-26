// Aisles' front lanes at several heights: registered on import (the Node entry and openflow3d.js have them, and
// worker.js imports them itself; the pages, live-worker.js and worker-extra.js leave them out).
import '../core/equipment/storage-front.js';
// Shuttles that serve several levels: likewise, in Node only (openflow3d.js leaves them out, scripts/build-standalone.mjs;
// the worker scripts and pages never import them).
import '../core/equipment/storage-bands.js';
// Racks more than two deep, placement and rehandleTo: likewise, in Node only.
import '../core/equipment/storage-deep.js';
// Lifts that share traffic (`liftGroups`): registered on import, likewise.
import '../core/lift-groups.js';
export type * from './spec.js';
export { validateScenario, assertScenario, ScenarioError, SCENARIO_LIMITS, type ScenarioIssue } from './validate.js';
export { buildScenario, buildPath, kpiDef, scenarioTimeline, runScenario, type BuiltScenario, type BuildOptions } from './build.js';
export { compareScenarios, type Variant, type Comparison, type CompareOptions } from './compare.js';
export { summarize, tCritical, replicateScenario, pairedComparison, summarizeResults, pairResults, type Summary, type ReplicateOptions, type Replication, type PairedDifference } from './replicate.js';
export { capacitySweep, type SweepOptions, type SweepSample, type SweepPoint, type SweepResult, type Spread } from './sweep.js';
export { scenarioJsonSchema } from './schema.js';
export { registerNodeKind, registerNodeSchema, registeredNodeSchemas, nodeKind, type NodeKind, type NodeKindCheck, type NodeKindBuild, type NodeKindLive } from './kinds.js';
export { validateKpis } from './kpicheck.js';
export { layoutToScenario, dxfToLayout, dxfLayers, parseDxf, checkDxfSignature, DxfFormatError, type Layout, type LayoutOptions, type DxfOptions, type DxfLayer, type DxfLayerRole, type DxfImportReport, type ImportWarning, type ImportWarningCode } from './layout.js';
export { conveyorGraph, graphToScenario, type ConveyorGraph, type ConveyorGraphInput, type ConveyorGraphOptions, type ConveyorRun, type GraphSegment, type GraphScenarioOptions } from './graph.js';
export { staticChecks, type StaticCheck } from './static-checks.js';
export { sha256Hex, canonicalJson, scenarioDigest, runFingerprint, runState, type RunState } from './fingerprint.js';
