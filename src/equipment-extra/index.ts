// openflow3d/equipment-extra (experimental): stacker cranes, cube-grid storage
// and tugger trains, each checked against textbook cycle-time formulas
// (docs/equipment-extra.md). Importing this entry registers its scenario node
// types with the core, so scenarios can list them; it is not in openflow3d.js.
import { registerNodeKind } from '../scenario/kinds.js';
import { stackerKind } from './kinds.js';

export { StackerCrane, bozerWhite, type StackerCraneOptions, type StackerAssignment } from './stacker.js';
export type { StackerSpec } from './spec.js';
export { stackerJsonSchema, equipmentExtraNodeSchemas, scenarioExtraJsonSchema } from './schema.js';
export { stackerKind };

/** The node types this entry adds. */
export const EXTRA_TYPES: readonly string[] = ['stacker'];

/** Register the node types with the core. Importing this entry already does it; calling it again does no harm. */
export function registerEquipmentExtra(): void {
  registerNodeKind(stackerKind);
}

registerEquipmentExtra();
