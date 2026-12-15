// Moves loads the view has drawn: the simulation says where a load is for its
// own purposes, and the film may show it on a forklift or in a moving trailer
// instead. The view's own placement is put back before each change.
import { type InstancedMesh, Matrix4 } from 'three';
import type { FlowView } from '../three/view.js';

/** Places drawn loads somewhere else for a frame. */
export class LoadMover {
  private readonly moved: { mesh: InstancedMesh; i: number; from: Matrix4; to: Matrix4 }[] = [];
  private readonly by: ((id: number) => Matrix4 | null)[] = [];
  private readonly m = new Matrix4();

  constructor(private readonly view: FlowView) {}

  /** Put every load back where the view drew it. */
  restore(): void {
    for (const e of this.moved) {
      // Only if the view hasn't redrawn the instance since (it rewrites them every step).
      e.mesh.getMatrixAt(e.i, this.m);
      if (this.m.equals(e.to)) {
        e.mesh.setMatrixAt(e.i, e.from);
        e.mesh.instanceMatrix.needsUpdate = true;
      }
    }
    this.moved.length = 0;
    this.by.length = 0;
  }

  /** The transform this mover gave a load this frame, or null. */
  offsetOf(id: number): Matrix4 | null {
    for (const by of this.by) {
      const m = by(id);
      if (m) return m;
    }
    return null;
  }

  /** Apply a world transform to each drawn load by id (`by(id)` gives it, or null to leave the load). */
  move(by: (id: number) => Matrix4 | null): void {
    this.by.push(by);
    const { loads } = this.view;
    for (const c of loads.object.children) {
      const mesh = c as InstancedMesh;
      if (!mesh.isInstancedMesh || !mesh.visible) continue;
      let touched = false;
      for (let i = 0; i < mesh.count; i++) {
        const id = loads.idOf(mesh, i);
        const move = id === null ? null : by(id);
        if (!move) continue;
        const from = new Matrix4();
        mesh.getMatrixAt(i, from);
        mesh.setMatrixAt(i, new Matrix4().multiplyMatrices(move, from));
        // The instance stores 32-bit floats: compare with what it holds, not with the 64-bit product.
        const to = new Matrix4();
        mesh.getMatrixAt(i, to);
        this.moved.push({ mesh, i, from, to });
        touched = true;
      }
      if (touched) mesh.instanceMatrix.needsUpdate = true;
    }
  }
}
