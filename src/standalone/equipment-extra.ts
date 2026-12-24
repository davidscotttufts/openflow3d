// openflow3d-equipment-extra.js: stacker cranes, cube-grid storage and tugger
// trains (openflow3d/equipment-extra, experimental) for a page that uses the
// openflow3d.js global. Load it after openflow3d.js; it registers the three
// node types (with their checks) and their renderers with the global's library,
// so OpenFlow3D.buildScenario and FlowView take them, and openflow3d.js stays
// as small as it was. Its own classes are on the OpenFlow3DExtra global. (The
// node types' JSON Schemas are in openflow3d/equipment-extra, not here.)
import { registerNodeKind } from '../scenario/kinds.js';
import { registerRenderer } from '../three/equipment.js';
import { equipmentExtraRenderers } from '../equipment-extra/three.js';
import { cubeGridKind, stackerKind, tuggerKind } from '../equipment-extra/kinds.js';
import { EXTRA_PALETTE_KINDS } from '../equipment-extra/editor.js';
import type { ExtraPaletteKind } from '../editor/palette.js';

/** The node types this script adds. */
export const EXTRA_TYPES: readonly string[] = ['stacker', 'cubegrid', 'tugger'];

/** Register the node types and their renderers with the global. Loading the script already does it. */
export function registerEquipmentExtra(): void {
  registerNodeKind(stackerKind);
  registerNodeKind(cubeGridKind);
  registerNodeKind(tuggerKind);
  for (const r of equipmentExtraRenderers) registerRenderer(r);
}

registerEquipmentExtra();
// With openflow3d-editor.js loaded first, their palette items join its palette (loaded after, it takes them itself).
(globalThis as { OpenFlow3DEditor?: { registerPaletteKind?: (...k: readonly ExtraPaletteKind[]) => void } }).OpenFlow3DEditor?.registerPaletteKind?.(...EXTRA_PALETTE_KINDS);

export { EXTRA_PALETTE_KINDS };
export { StackerCrane, bozerWhite } from '../equipment-extra/stacker.js';
export { CubeGrid } from '../equipment-extra/cubegrid.js';
export { TuggerTrain, tuggerLoad } from '../equipment-extra/tugger.js';
