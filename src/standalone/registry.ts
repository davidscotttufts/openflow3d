// Internal types shared by the two no-bundler scripts (not part of the API).
// openflow3d.js exposes `_three` for openflow3d-tools.js, and
// openflow3d-tools.js fills `globalThis.OpenFlow3DTools`, which
// openflow3d.js's stubs call through to (scripts/standalone-tools.mjs).
import type * as THREE from 'three';
import type { conveyorGraph, graphToScenario } from '../scenario/graph.js';
import type { validateKpis } from '../scenario/kpicheck.js';
import type { dxfLayers, dxfToLayout, layoutToScenario, parseDxf } from '../scenario/layout.js';
import type { scenarioJsonSchema } from '../scenario/schema.js';
import type { staticChecks } from '../scenario/static-checks.js';
import type { exportUSDZ, flattenForExport } from '../three/usd.js';
import type { formatReport, inspectGltf } from '../assets/inspect.js';
import type { boxMesh, writeGlb } from '../assets/glb.js';
import type { recordStates, stateSummaryCSV, statesCSV, summarizeStates } from '../core/state-recorder.js';

/** The three.js classes and constants openflow3d.js shares as `OpenFlow3D._three` (what USDZ export and the layout editor use). */
export interface SharedThree {
  BufferAttribute: typeof THREE.BufferAttribute;
  Color: typeof THREE.Color;
  /** USDZ export reads a texture's transfer (three 0.188 and later). */
  ColorManagement: typeof THREE.ColorManagement;
  DoubleSide: typeof THREE.DoubleSide;
  Group: typeof THREE.Group;
  InstancedMesh: typeof THREE.InstancedMesh;
  Matrix4: typeof THREE.Matrix4;
  Mesh: typeof THREE.Mesh;
  MeshStandardMaterial: typeof THREE.MeshStandardMaterial;
  /** Used by the USDZ exporter up to three 0.187; kept so an openflow3d-tools.js from 1.6 or earlier still finds it. */
  NoColorSpace: typeof THREE.NoColorSpace;
  PropertyBinding: typeof THREE.PropertyBinding;
  SkinnedMesh: typeof THREE.SkinnedMesh;
  SRGBTransfer: typeof THREE.SRGBTransfer;
  Vector3: typeof THREE.Vector3;
  Vector4: typeof THREE.Vector4;
  /** For openflow3d-editor.js. */
  WebGLRenderer: typeof THREE.WebGLRenderer;
}

/** What openflow3d-tools.js puts in `globalThis.OpenFlow3DTools`: one entry per name in TOOLS_OUT. */
export interface OpenFlow3DToolsRegistry {
  scenarioJsonSchema: typeof scenarioJsonSchema;
  layoutToScenario: typeof layoutToScenario;
  dxfToLayout: typeof dxfToLayout;
  dxfLayers: typeof dxfLayers;
  parseDxf: typeof parseDxf;
  conveyorGraph: typeof conveyorGraph;
  graphToScenario: typeof graphToScenario;
  staticChecks: typeof staticChecks;
  validateKpis: typeof validateKpis;
  exportUSDZ: typeof exportUSDZ;
  flattenForExport: typeof flattenForExport;
  inspectGltf: typeof inspectGltf;
  formatReport: typeof formatReport;
  writeGlb: typeof writeGlb;
  boxMesh: typeof boxMesh;
  recordStates: typeof recordStates;
  summarizeStates: typeof summarizeStates;
  statesCSV: typeof statesCSV;
  stateSummaryCSV: typeof stateSummaryCSV;
}

declare global {
  /** Set by openflow3d-tools.js; read by openflow3d.js's stubs. */
  var OpenFlow3DTools: OpenFlow3DToolsRegistry | undefined;
}
