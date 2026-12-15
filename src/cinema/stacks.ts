// Pallets a palletizer built, drawn as what is on them: each case where it was
// put, on a wooden pallet, instead of one box or a stock model.
import { BoxGeometry, Euler, InstancedMesh, type Material, Matrix4, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { PalletStack } from '../core/equipment/palletizer.js';
import type { Load } from '../core/load.js';
import type { PreparedModel } from '../three/models.js';
import type { FlowView } from '../three/view.js';
import { cartonsTexture } from './signs.js';

export interface PalletStacks {
  update(t: number): void;
  dispose(): void;
}

const stackOf = (l: Load): PalletStack | null => {
  const s = (l.data as { stack?: PalletStack } | undefined)?.stack;
  return s && s.cases > 0 && Array.isArray(s.size) ? s : null;
};

/** Draw the view's built pallets case by case. `model` is the case's model, if there is one; `offsetOf` says how far a load is drawn from where the simulation has it. */
export function palletStacks(view: FlowView, o: { model?: PreparedModel | null; offsetOf?: (id: number) => Matrix4 | null } = {}): PalletStacks {
  const before = view.loads.skip;
  view.loads.skip = (l) => !!stackOf(l) || !!before?.(l);
  const own = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const card = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.88, map: cartonsTexture(1, 1, 6) });
  const wood = new MeshStandardMaterial({ color: 0xb08a5a, roughness: 0.92 });
  const plank = (w: number, h: number, d: number, x: number, y: number, z: number) => new BoxGeometry(w, h, d).translate(x, y, z);
  // A 1 × 1 pallet, 1 high, scaled to each load's deck.
  const deck = mergeGeometries([
    ...[-0.44, 0, 0.44].map((z) => plank(1, 0.16, 0.12, 0, 0.08, z)),
    ...[-0.45, 0, 0.45].flatMap((x) => [-0.44, 0, 0.44].map((z) => plank(0.1, 0.55, 0.12, x, 0.43, z))),
    ...[-0.42, -0.21, 0, 0.21, 0.42].map((z) => plank(1, 0.16, 0.16, 0, 0.8, z)),
    ...[-0.45, 0, 0.45].map((x) => plank(0.1, 0.14, 1, x, 0.65, 0)),
  ])!;
  const size = o.model?.size;
  // A model may not quite fill its load's box: cases on a pallet touch, so stretch it to.
  const fill = new Matrix4().makeScale(1 / (size?.x || 1), 1 / (size?.y || 1), 1 / (size?.z || 1));
  const parts = o.model?.parts.map((p) => ({ ...p, matrix: new Matrix4().multiplyMatrices(fill, p.matrix) })) ?? [{ geometry: own, material: card as Material, matrix: new Matrix4() }];
  const make = (g: (typeof parts)[number]['geometry'], m: Material, n: number) => {
    const x = new InstancedMesh(g, m, n);
    x.name = 'pallet-stacks';
    x.castShadow = x.receiveShadow = true;
    x.frustumCulled = false;
    view.scene.add(x);
    return x;
  };
  let cases = parts.map((p) => make(p.geometry, p.material, 256));
  let decks = make(deck, wood, 32);
  const M = new Matrix4();
  const S = new Matrix4();
  const at = new Vector3();
  const q = new Quaternion();
  const e = new Euler();
  const scale = new Vector3();
  return {
    update() {
      const all = [...view.sim.loads].filter(stackOf);
      const need = all.reduce((n, l) => n + stackOf(l)!.cases, 0);
      if (need > cases[0]!.instanceMatrix.count) {
        const n = Math.ceil(need * 1.5);
        for (const c of cases) c.removeFromParent(), c.dispose();
        cases = parts.map((p) => make(p.geometry, p.material, n));
      }
      if (all.length > decks.instanceMatrix.count) {
        decks.removeFromParent();
        decks.dispose();
        decks = make(deck, wood, all.length * 2);
      }
      let n = 0;
      let d = 0;
      for (const l of all) {
        const p = view.sim.poseOf(l);
        if (!p) continue;
        const s = stackOf(l)!;
        M.compose(at.set(p.x, p.y, p.z), q.setFromEuler(e.set(0, -p.yaw, 0)), scale.set(1, 1, 1));
        const off = o.offsetOf?.(l.id);
        if (off) M.premultiply(off);
        const high = s.deck || 0.15;
        decks.setMatrixAt(d++, S.multiplyMatrices(M, new Matrix4().makeScale(l.length, high, l.width)));
        const per = Math.max(1, s.cols * s.rows);
        for (let i = 0; i < s.cases; i++) {
          const k = i % per;
          const x = ((k % s.cols) - (s.cols - 1) / 2) * (l.length / s.cols);
          const z = (Math.floor(k / s.cols) - (s.rows - 1) / 2) * (l.width / s.rows);
          const local = new Matrix4().compose(at.set(x, high + Math.floor(i / per) * s.size[2], z), q.setFromEuler(e.set(0, s.turned ? -Math.PI / 2 : 0, 0)), scale.set(s.size[0] * 0.96, s.size[2], s.size[1]));
          local.premultiply(M);
          cases.forEach((c, j) => c.setMatrixAt(n, S.multiplyMatrices(local, parts[j]!.matrix)));
          n++;
        }
      }
      for (const c of cases) (c.count = n), (c.visible = n > 0), (c.instanceMatrix.needsUpdate = true);
      decks.count = d;
      decks.visible = d > 0;
      decks.instanceMatrix.needsUpdate = true;
    },
    dispose() {
      view.loads.skip = before;
      for (const c of [...cases, decks]) c.removeFromParent(), c.dispose();
      for (const x of [own, deck, card, wood]) x.dispose();
    },
  };
}
