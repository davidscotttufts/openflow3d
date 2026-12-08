// Pallets drawn as they are: the wooden pallet and exactly the cases on it, laid out in
// the pattern the palletizer used (`pallet.data.stack`). A pallet being emptied at a
// depalletizer gets lower case by case; one being built at a palletizer is drawn by the
// palletizer (its cases are separate loads until it closes).
import { type Load, type PalletStack, type Simulation, palletPattern } from '../../src/core/index.js';
import { Box3, Euler, Group, InstancedMesh, type Material, Matrix4, type Mesh, type Object3D, Quaternion, Vector3 } from 'three';

const MAX_PALLETS = 96;
const MAX_CASES = 2400;

interface Part {
  mesh: InstancedMesh;
  /** The part's own transform, relative to the model's root. */
  local: Matrix4;
}

/** The meshes of a model as instanced parts, `fit` mapping its bounds to what we want. */
function partsOf(root: Object3D, count: number, fit: Matrix4): Part[] {
  root.updateMatrixWorld(true);
  const out: Part[] = [];
  root.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    const mesh = new InstancedMesh(m.geometry, m.material as Material, count);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.count = 0;
    mesh.frustumCulled = false;
    out.push({ mesh, local: fit.clone().multiply(m.matrixWorld) });
  });
  return out;
}

export interface PalletLayer {
  object: Object3D;
  /** Draw every pallet in the simulation with what is on it. */
  update(sim: Simulation): void;
  /** For the view's load layer: pallets are drawn here instead. */
  skip(load: Load): boolean;
}

/**
 * @param pallet the wooden pallet at its real size (1.2 × 0.8 m), top of the deck at `deck`
 * @param carton one case as a model of any size; it is fitted to each stack's case size
 */
export function makePalletLayer(pallet: Object3D, carton: Object3D): PalletLayer {
  const group = new Group();
  group.name = 'pallets';
  // The pallet: centred on its origin, base at y = 0.
  const pb = new Box3().setFromObject(pallet);
  const pc = pb.getCenter(new Vector3());
  const base = partsOf(pallet, MAX_PALLETS, new Matrix4().makeTranslation(-pc.x, -pb.min.y, -pc.z));
  // The carton: fitted to a 1 × 1 × 1 box with its base at y = 0.
  const cb = new Box3().setFromObject(carton);
  const cs = cb.getSize(new Vector3());
  const cc = cb.getCenter(new Vector3());
  const fit = new Matrix4().makeScale(1 / cs.x, 1 / cs.y, 1 / cs.z).multiply(new Matrix4().makeTranslation(-cc.x, -cb.min.y, -cc.z));
  const cases = partsOf(carton, MAX_CASES, fit);
  for (const p of [...base, ...cases]) group.add(p.mesh);

  const frame = new Matrix4();
  const m = new Matrix4();
  const q = new Quaternion();
  const e = new Euler();
  const pos = new Vector3();
  const one = new Vector3(1, 1, 1);
  const cell = new Matrix4();

  /** The stack on a pallet: from the pallet itself, or a guess for one that doesn't say. */
  const stackOf = (load: Load): PalletStack => {
    const s = load.data.stack as PalletStack | undefined;
    if (s) return s;
    const size: [number, number, number] = [0.4, 0.3, 0.25];
    const p = palletPattern(load.length, load.width, { length: size[0], width: size[1] });
    const listed = load.data.cases;
    const layers = Math.max(1, Math.round((load.height - 0.15) / size[2]));
    return { cases: Array.isArray(listed) ? listed.length : layers * p.cols * p.rows, size, cols: p.cols, rows: p.rows, turned: p.turned, deck: 0.15 };
  };

  return {
    object: group,
    skip: (load) => load.kind === 'pallet',
    update(sim) {
      let np = 0;
      let nc = 0;
      sim.forEachLoad((load, pose) => {
        if (load.kind !== 'pallet' || np >= MAX_PALLETS) return;
        e.set(0, -pose.yaw, pose.pitch, 'YZX');
        frame.compose(pos.set(pose.x, pose.y, pose.z), q.setFromEuler(e), one);
        for (const p of base) p.mesh.setMatrixAt(np, m.multiplyMatrices(frame, p.local));
        np++;
        const s = stackOf(load);
        const per = s.cols * s.rows;
        const [cl, cw, ch] = s.size;
        // Along the pallet's length (x) and width (z), each case in its own cell.
        const dx = s.turned ? cw : cl;
        const dz = s.turned ? cl : cw;
        const pl = load.length / s.cols;
        const pw = load.width / s.rows;
        for (let i = 0; i < s.cases && nc < MAX_CASES; i++) {
          const layer = Math.floor(i / per);
          const k = i % per;
          const x = ((k % s.cols) - (s.cols - 1) / 2) * pl;
          const z = (Math.floor(k / s.cols) - (s.rows - 1) / 2) * pw;
          cell.makeScale(dx * 0.97, ch * 0.99, dz * 0.97).setPosition(x, s.deck + layer * ch, z);
          cell.premultiply(frame);
          for (const p of cases) p.mesh.setMatrixAt(nc, m.multiplyMatrices(cell, p.local));
          nc++;
        }
      });
      for (const p of base) {
        p.mesh.count = np;
        p.mesh.instanceMatrix.needsUpdate = true;
      }
      for (const p of cases) {
        p.mesh.count = nc;
        p.mesh.instanceMatrix.needsUpdate = true;
      }
    },
  };
}
