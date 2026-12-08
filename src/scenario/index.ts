export type * from './spec.js';
export { validateScenario, assertScenario, ScenarioError, type ScenarioIssue } from './validate.js';
export { buildScenario, buildPath, kpiDef, scenarioTimeline, runScenario, type BuiltScenario, type BuildOptions } from './build.js';
export { compareScenarios, type Variant, type Comparison, type CompareOptions } from './compare.js';
export { summarize, tCritical, replicateScenario, pairedComparison, summarizeResults, pairResults, type Summary, type ReplicateOptions, type Replication, type PairedDifference } from './replicate.js';
export { capacitySweep, type SweepOptions, type SweepSample, type SweepPoint, type SweepResult, type Spread } from './sweep.js';
export { scenarioJsonSchema } from './schema.js';
export { layoutToScenario, dxfToLayout, parseDxf, type Layout, type LayoutOptions, type DxfOptions } from './layout.js';
export { conveyorGraph, graphToScenario, type ConveyorGraph, type ConveyorGraphInput, type ConveyorGraphOptions, type ConveyorRun, type GraphSegment, type GraphScenarioOptions } from './graph.js';
