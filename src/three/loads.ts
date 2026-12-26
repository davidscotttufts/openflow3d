import {
  BoxGeometry,
  BufferGeometry,
  Color,
  DynamicDrawUsage,
  Euler,
  Group,
  InstancedMesh,
  type Material,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  type Object3D,
  type Raycaster,
  Vector3,
} from 'three';
import type { ModelLibrary, PreparedModel } from './models.js';
import type { Load } from '../core/load.js';
import type { Pose } from '../core/math.js';
import type { Simulation } from '../core/simulation.js';
import type { Theme } from './theme.js';
import type { LoadMotion } from './motion.js';

/** Geometry for a load: a plain box standing in for a tote, base at y = 0, 1 × 1 × 1 before scaling. */
export function toteGeometry(): BufferGeometry {
  // A box is cheap and reads well at a distance. Real models come in through model slots.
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

interface Batch {
  /** null: the built-in box. */
  model: PreparedModel | null;
  meshes: InstancedMesh[];
  ids: Int32Array;
  count: number;
}

const WHITE = 0xffffff;
const _cam = new Vector3();
const _pm = new Matrix4();

/**
 * Draws every placed load with instancing, so thousands of loads cost a few
 * draw calls: one batch for the built-in box, and one per model (each model
 * part is an InstancedMesh). With models that have `lod`, each load uses the
 * version for its distance from the camera. Keeps instance → load id maps for picking.
 */
export class LoadLayer {
  /** Everything the layer draws; add this to the scene once. */
  readonly object = new Group();
  private readonly geometry: BufferGeometry;
  private readonly material: MeshStandardMaterial;
  private readonly batches = new Map<PreparedModel | null, Batch>();
  /** Optional colour rule; return a colour, or undefined for the default. */
  colorOf: ((load: Load) => number | undefined) | undefined;
  /** Loads to leave out, because something else draws them (e.g. pallets drawn with their stacks). */
  skip: ((load: Load) => boolean) | undefined;
  /** Turns each simulated pose into the drawn one (`loadMotion`; a `FlowView` sets it from its `motion` option or `setMotion`); unset or null (the default) draws the simulated pose. */
  declare motion?: LoadMotion | null;
  selectedId: number | null = null;
  hoveredId: number | null = null;
  /** Number of loads drawn in the last sync. */
  count = 0;
  /** Model `lod` distances are multiplied by this (below 1: simpler models nearer the camera). Default 1. */
  lodScale = 1;

  constructor(
    private theme: Theme,
    private readonly capacity = 1024,
    private models: ModelLibrary | null = null,
  ) {
    this.object.name = 'loads';
    this.geometry = toteGeometry();
    this.material = new MeshStandardMaterial({ roughness: 0.55, metalness: 0.05 });
    this.batch(null);
  }

  setTheme(theme: Theme): void {
    this.theme = theme;
  }

  /** Use other models (or none) from the next sync. */
  setModels(models: ModelLibrary | null): void {
    for (const [key, b] of this.batches) {
      if (key === null) continue;
      for (const m of b.meshes) {
        this.object.remove(m);
        m.dispose();
      }
      this.batches.delete(key);
    }
    this.models = models;
  }

  /** The built-in box mesh. */
  get mesh(): InstancedMesh {
    return this.batches.get(null)!.meshes[0]!;
  }

  private batch(model: PreparedModel | null): Batch {
    let b = this.batches.get(model);
    if (!b) {
      b = { model, meshes: [], ids: new Int32Array(0), count: 0 };
      this.batches.set(model, b);
      this.allocate(b, this.capacity);
    }
    return b;
  }

  private allocate(b: Batch, capacity: number): InstancedMesh | null {
    const old = b.meshes[0] ?? null;
    for (const m of b.meshes) {
      this.object.remove(m);
      if (b.model) m.dispose();
    }
    b.ids = new Int32Array(capacity);
    const parts = b.model ? b.model.parts : [{ geometry: this.geometry, material: this.material as Material }];
    b.meshes = parts.map((p, i) => {
      const mesh = new InstancedMesh(p.geometry, p.material, capacity);
      mesh.name = b.model ? `loads:model:${i}` : 'loads';
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.castShadow = this.theme.shadows;
      mesh.receiveShadow = false;
      mesh.frustumCulled = false;
      mesh.count = 0;
      mesh.setColorAt(0, _c.setHex(this.theme.load));
      this.object.add(mesh);
      return mesh;
    });
    return b.model ? null : old;
  }

  /**
   * Write every placed load's pose into the instance buffers. Pass the camera
   * to use level-of-detail models. Returns the old box mesh if it had to grow
   * (already swapped inside `object`), else null.
   */
  sync(sim: Simulation, camera?: Object3D): InstancedMesh | null {
    let replaced: InstancedMesh | null = null;
    for (const b of this.batches.values()) b.count = 0;
    const theme = this.theme;
    const models = this.models;
    if (camera) camera.getWorldPosition(_cam);
    let n = 0;
    let restart = false;
    sim.forEachLoad((load, simPose) => {
      if (restart) return;
      if (this.skip?.(load)) return;
      // A custom motion may return a pose of its own instead of changing the one given.
      const pose = this.motion ? this.motion(load, simPose, sim) : simPose;
      let model: PreparedModel | null = models?.forLoadOf(load) ?? null;
      if (model && model.far.length && camera) {
        const dx = pose.x - _cam.x;
        const dy = pose.y - _cam.y;
        const dz = pose.z - _cam.z;
        model = model.atDistance(Math.sqrt(dx * dx + dy * dy + dz * dz) / this.lodScale);
      }
      const b = this.batch(model);
      if (b.count >= b.ids.length) {
        // Grow: keep what is written so far by re-running this sync with room.
        const r = this.allocate(b, Math.max(b.ids.length * 2, sim.loadCount));
        if (r) replaced = r;
        restart = true;
        return;
      }
      writeMatrix(load, pose, _m);
      let color: number;
      if (load.id === this.selectedId) color = theme.highlight;
      else if (load.id === this.hoveredId) color = theme.hover;
      else color = b.model && !b.model.tint ? WHITE : (this.colorOf?.(load) ?? load.color ?? theme.load);
      _c.setHex(color);
      const i = b.count;
      if (b.model) {
        const parts = b.model.parts;
        for (let k = 0; k < parts.length; k++) {
          const mesh = b.meshes[k]!;
          mesh.setMatrixAt(i, _pm.multiplyMatrices(_m, parts[k]!.matrix));
          mesh.setColorAt(i, _c);
        }
      } else {
        const mesh = b.meshes[0]!;
        mesh.setMatrixAt(i, _m);
        mesh.setColorAt(i, _c);
      }
      b.ids[i] = load.id;
      b.count++;
      n++;
    });
    if (restart) {
      // A batch grew mid-way: write everything again with the new capacity.
      const again = this.sync(sim, camera);
      return replaced ?? again;
    }
    for (const b of this.batches.values()) {
      for (const mesh of b.meshes) {
        mesh.count = b.count;
        mesh.visible = b.count > 0;
        // Loads moved: let the next raycast recompute bounds (three caches them).
        mesh.boundingSphere = null;
        mesh.boundingBox = null;
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    }
    this.count = n;
    return replaced;
  }

  /** Load id drawn by instance `i` of the built-in box mesh in the last sync, or null. */
  idAt(i: number | undefined): number | null {
    const b = this.batches.get(null)!;
    return i !== undefined && i >= 0 && i < b.count ? b.ids[i]! : null;
  }

  /** Load id drawn by instance `i` of any of the layer's meshes, or null. */
  idOf(object: Object3D, i: number | undefined): number | null {
    if (i === undefined) return null;
    for (const b of this.batches.values()) {
      if (b.meshes.includes(object as InstancedMesh)) return i >= 0 && i < b.count ? b.ids[i]! : null;
    }
    return null;
  }

  /** Id of the load under the ray, or null. */
  pick(raycaster: Raycaster): number | null {
    if (!this.count) return null;
    const hits = raycaster.intersectObjects(
      this.object.children.filter((c) => c.visible),
      false,
    );
    for (const h of hits) {
      const id = this.idOf(h.object, h.instanceId);
      if (id !== null) return id;
    }
    return null;
  }

  dispose(): void {
    for (const b of this.batches.values()) for (const m of b.meshes) m.dispose();
    this.batches.clear();
    this.geometry.dispose();
    this.material.dispose();
    this.object.clear().removeFromParent();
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
