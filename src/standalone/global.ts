// Everything in one global, `OpenFlow3D`, for pages without a bundler.
import { BufferAttribute, Color, ColorManagement, DoubleSide, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, NoColorSpace, PropertyBinding, SkinnedMesh, SRGBTransfer, Vector3, Vector4, WebGLRenderer } from 'three';
import type { SharedThree } from './registry.js';

export * from '../core/index.js';
export * from '../three/index.js';
export * from '../assets/index.js';
export * from '../embed/index.js';
export { ScenarioPool } from '../worker/index.js';
/** Internal: what openflow3d-equipment-extra.js takes from the global besides the public library (not part of the API). */
export { loadInit } from '../scenario/assemble.js';
export { instanced, shadow } from '../three/handling.js';
/** Internal: the aisle shuttle's band field shapes, which openflow3d-tools.js and openflow3d-editor.js read through the scenario schema (not part of the API). */
export { BAND_SHAPES } from '../scenario/limits.js';

/**
 * Internal: the three.js classes openflow3d-tools.js (USDZ export) and
 * openflow3d-editor.js (its renderer) use, so they share this script's copy
 * of three (one copy, and `instanceof` holds) instead of bundling their own.
 * Not part of the API.
 */
export const _three: SharedThree = { BufferAttribute, Color, ColorManagement, DoubleSide, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, NoColorSpace, PropertyBinding, SkinnedMesh, SRGBTransfer, Vector3, Vector4, WebGLRenderer };
