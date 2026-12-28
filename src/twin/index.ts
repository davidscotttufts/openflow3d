/**
 * openflow3d/twin: the twin artifact, the payload an OpenWOP host stores for
 * the artifact kind `community.openflow3d.canvas.twin3d` (legacy id
 * `canvas.twin3d`) and openwop-viewer.js shows: its type ids, its JSON Schema
 * (`schema/twin-artifact-v1.json`) and a validator with paths. Importing it
 * registers openflow3d/equipment-extra's node kinds, so scenarios with stacker
 * cranes, cube-grid storage or tugger trains validate. No DOM, no three.js
 * (docs/twin.md). Experimental (v1.x).
 */
import '../core/aisle-stages.js';
import '../equipment-extra/index.js';

export { TWIN_ARTIFACT_TYPES, TWIN_ARTIFACT_TYPE, isTwinArtifactType, type TwinArtifactType } from './types.js';
export { validateTwinArtifact, type TwinArtifact, type TwinArtifactIssue, type TwinArtifactModel, type ValidateTwinArtifactOptions } from './validate.js';
export { twinArtifactJsonSchema } from './schema.js';
