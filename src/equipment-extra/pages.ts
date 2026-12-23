// What a page made by `openflow3d build` needs of openflow3d/equipment-extra:
// the builders (the page builder has already validated the scenario, so no
// checks) and the renderers. Used by src/standalone/scene-extra.ts.
import { registerNodeKind } from '../scenario/kinds.js';
import { registerRenderer } from '../three/equipment.js';
import { buildCubeGrid, buildStacker, buildTugger, cubeGridMeta, stackerMeta, tuggerMeta } from './build.js';
import { equipmentExtraRenderers } from './three.js';

const unchecked = () => {};

/** Register the builders and renderers, for a page script. */
export function registerEquipmentExtraPages(): void {
  registerNodeKind({ ...stackerMeta, check: unchecked, build: buildStacker });
  registerNodeKind({ ...cubeGridMeta, check: unchecked, build: buildCubeGrid });
  registerNodeKind({ ...tuggerMeta, check: unchecked, build: buildTugger });
  for (const r of equipmentExtraRenderers) registerRenderer(r);
}
