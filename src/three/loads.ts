import {
  BoxGeometry,
  BufferGeometry,
  Color,
  DynamicDrawUsage,
  Euler,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  type Raycaster,
  Vector3,
} from 'three';
import type { Load } from '../core/load.js';
import type { Pose } from '../core/math.js';
import type { Simulation } from '../core/simulation.js';
import type { Theme } from './theme.js';

/** Geometry for a load: an open-top tote with walls, base at y = 0, 1 × 1 × 1 before scaling. */
export function toteGeometry(): BufferGeometry {
  // A box is cheap and reads well at a distance; v0.5 swaps in real models.
  const g = new BoxGeometry(1, 1, 1);
  g.translate(0, 0.5, 0);
  return g;
}

const _m = new Matrix4();
const _p = new Vector3();
const _q = new Quaternion();
const _s = new Vector3();
const _e = new Euler(0, 0, 0, 'YZX');
const _c = new Color();

/**
 * Draws every placed load as one instance of a single InstancedMesh, so thousands
 * of loads cost one draw call. Keeps a map from instance index to load id for picking.
 */
export class LoadLayer {
  mesh: InstancedMesh;
  private ids: Int32Array;
  private readonly geometry: BufferGeometry;
  private readonly material: MeshStandardMaterial;
  /** Optional colour rule; return a colour, or undefined for the default. */
  colorOf: ((load: Load) => number | undefined) | undefined;
  selectedId: number | null = null;
  hoveredId: number | null = null;
  /** Number of loads drawn in the last sync. */
  count = 0;

  constructor(
    private theme: Theme,
    capacity = 1024,
  ) {
    this.geometry = toteGeometry();
    this.material = new MeshStandardMaterial({ roughness: 0.55, metalness: 0.05 });
    this.ids = new Int32Array(capacity);
    this.mesh = this.makeMesh(capacity);
  }

  setTheme(theme: Theme): void {
    this.theme = theme;
  }

  private makeMesh(capacity: number): InstancedMesh {
    const mesh = new InstancedMesh(this.geometry, this.material, capacity);
    mesh.name = 'loads';
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.castShadow = this.theme.shadows;
    mesh.receiveShadow = false;
    mesh.frustumCulled = false;
    mesh.count = 0;
    // Allocate the colour buffer up front.
    mesh.setColorAt(0, _c.setHex(this.theme.load));
    return mesh;
  }

  /** Grow capacity; returns the old mesh so the caller can swap it in the scene. */
  private grow(min: number): InstancedMesh | null {
    let cap = this.ids.length;
    if (min <= cap) return null;
    while (cap < min) cap *= 2;
    const old = this.mesh;
    this.ids = new Int32Array(cap);
    this.mesh = this.makeMesh(cap);
    return old;
  }

  /**
   * Write every placed load's pose into the instance buffers.
   * Returns the previous mesh if it had to grow (replace it in the scene), else null.
   */
  sync(sim: Simulation): InstancedMesh | null {
    const replaced = this.grow(sim.loadCount);
    const mesh = this.mesh;
    const ids = this.ids;
    const theme = this.theme;
    let i = 0;
    sim.forEachLoad((load, pose) => {
      writeMatrix(load, pose, _m);
      mesh.setMatrixAt(i, _m);
      let color: number;
      if (load.id === this.selectedId) color = theme.highlight;
      else if (load.id === this.hoveredId) color = theme.hover;
      else color = this.colorOf?.(load) ?? load.color ?? theme.load;
      mesh.setColorAt(i, _c.setHex(color));
      ids[i] = load.id;
      i++;
    });
    mesh.count = i;
    this.count = i;
    // Loads moved: let the next raycast recompute bounds (three caches them).
    mesh.boundingSphere = null;
    mesh.boundingBox = null;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    return replaced;
  }

  /** Load id drawn by instance `i` in the last sync, or null. */
  idAt(i: number | undefined): number | null {
    return i !== undefined && i >= 0 && i < this.count ? this.ids[i]! : null;
  }

  /** Id of the load under the ray, or null. */
  pick(raycaster: Raycaster): number | null {
    if (!this.count) return null;
    const hits = raycaster.intersectObject(this.mesh, false);
    for (const h of hits) {
      if (h.instanceId !== undefined && h.instanceId < this.count) return this.ids[h.instanceId]!;
    }
    return null;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.mesh.dispose();
  }
}

/** Matrix placing a load at a pose: base on the surface, length along the heading. */
export function writeMatrix(load: Load, pose: Pose, out: Matrix4): Matrix4 {
  _p.set(pose.x, pose.y, pose.z);
  _e.set(0, -pose.yaw, pose.pitch, 'YZX');
  _q.setFromEuler(_e);
  _s.set(load.length * 0.96, load.height, load.width);
  return out.compose(_p, _q, _s);
}
