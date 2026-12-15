// openflow3d-tools.js: the authoring tools that openflow3d.js leaves out (the
// scenario JSON Schema, DXF and layout import, conveyor graphs, static checks,
// KPI wiring checks, USDZ export, glTF inspection, the GLB writer and the resource-state recorder). Load it after openflow3d.js: it uses that
// script's library and three.js (scripts/standalone-tools.mjs makes every other
// import come from the OpenFlow3D global) and registers the tools where
// openflow3d.js's stubs look, so `OpenFlow3D.dxfToLayout(...)` works.
import { validateKpis } from '../scenario/kpicheck.js';
import { conveyorGraph, graphToScenario } from '../scenario/graph.js';
import { dxfLayers, dxfToLayout, layoutToScenario, parseDxf } from '../scenario/layout.js';
import { scenarioJsonSchema } from '../scenario/schema.js';
import { staticChecks } from '../scenario/static-checks.js';
import { exportUSDZ, flattenForExport } from '../three/usd.js';
import { formatReport, inspectGltf } from '../assets/inspect.js';
import { boxMesh, writeGlb } from '../assets/glb.js';
import { recordStates, stateSummaryCSV, statesCSV, summarizeStates } from '../core/state-recorder.js';
import type { OpenFlow3DToolsRegistry } from './registry.js';

const registry: OpenFlow3DToolsRegistry = { scenarioJsonSchema, layoutToScenario, dxfToLayout, dxfLayers, parseDxf, conveyorGraph, graphToScenario, staticChecks, validateKpis, exportUSDZ, flattenForExport, inspectGltf, formatReport, writeGlb, boxMesh, recordStates, summarizeStates, statesCSV, stateSummaryCSV };
if (!(globalThis as { OpenFlow3D?: unknown }).OpenFlow3D) throw new Error('openflow3d-tools.js needs openflow3d.js: load <script src="openflow3d.js"> first');
globalThis.OpenFlow3DTools = registry;
