// Everything in one global, `OpenFlow3D`, for pages without a bundler.
import { BufferAttribute, Color, DoubleSide, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, NoColorSpace, PropertyBinding, SkinnedMesh, Vector3, Vector4 } from 'three';
import type { SharedThree } from './registry.js';

export * from '../core/index.js';
export * from '../three/index.js';
export * from '../assets/index.js';
export * from '../embed/index.js';
export { ScenarioPool } from '../worker/index.js';

/**
 * Internal: the three.js classes openflow3d-tools.js uses (USDZ export), so it
 * shares this script's copy of three (one copy, and `instanceof` holds)
 * instead of bundling its own. Not part of the API.
 */
export const _three: SharedThree = { BufferAttribute, Color, DoubleSide, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, NoColorSpace, PropertyBinding, SkinnedMesh, Vector3, Vector4 };
