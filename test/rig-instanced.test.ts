// A rig on a model drawn as instances (openflow3d/rig/three): each copy posed
// from its own signals, into its own instance, the same every time.
import { BoxGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { evaluateRig } from '../src/rig/index.js';
import { applyRig, applyRigInstance, instancedParts } from '../src/rig/three.js';

const rig = {
  rig: 1 as const,
  joints: [
    { id: 'mast', part: 'Mast', type: 'prismatic' as const, axis: [0, 1, 0] as [number, number, number], limits: { min: 0, max: 5 }, driver: { type: 'signal' as const, signal: 'trucks.x' } },
    { id: 'fork', part: 'Fork', parent: 'mast', type: 'prismatic' as const, axis: [1, 0, 0] as [number, number, number], limits: { min: 0, max: 1 }, driver: { type: 'signal' as const, signal: 'trucks.reach' } },
  ],
};

function template() {
  const g = new Group();
  const body = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
  body.name = 'Body';
  const mast = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
  mast.name = 'Mast';
  mast.position.set(0.5, 1, 0);
  const fork = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
  fork.name = 'Fork';
  fork.position.set(0.2, 0, 0);
  mast.add(fork);
  g.add(body, mast);
  return g;
}
const at = (mesh: InstancedMesh, i: number) => new Vector3().setFromMatrixPosition(new Matrix4().fromArray(mesh.instanceMatrix.array as Float32Array, i * 16));

describe('a rig on instanced copies', () => {
  it('the gap: applyRig finds no part in an instanced mesh, applyRigInstance poses each copy', () => {
    const flat = new Group().add(new InstancedMesh(new BoxGeometry(), new MeshBasicMaterial(), 3));
    expect(applyRig(flat, evaluateRig(rig, { t: 0, signals: { 'trucks.x': 1, 'trucks.reach': 0 } }))).toEqual(['mast', 'fork']);

    const t = template();
    const parts = instancedParts(t, 3);
    expect(parts.map((p) => p.mesh.name)).toEqual(['Body', 'Mast', 'Fork']);
    const pose = (i: number) => evaluateRig(rig, { t: 0, signals: { 'trucks.x': i, 'trucks.reach': i / 4 } });
    for (let i = 0; i < 3; i++) expect(applyRigInstance(t, pose(i), parts, i, new Matrix4().makeTranslation(10 * i, 0, 0))).toEqual([]);
    const [body, mast, fork] = parts.map((p) => p.mesh) as [InstancedMesh, InstancedMesh, InstancedMesh];
    for (let i = 0; i < 3; i++) {
      expect(at(body, i).toArray()).toEqual([10 * i, 0, 0]);
      expect(at(mast, i).toArray().map((v) => +v.toFixed(4))).toEqual([10 * i + 0.5, 1 + i, 0]);
      // The fork rides on the mast, and reaches out of it.
      expect(at(fork, i).toArray().map((v) => +v.toFixed(4))).toEqual([10 * i + 0.5 + 0.2 + i / 4, 1 + i, 0]);
    }
  });

  it('is a pure function of the pose: the same pose again, in any order, gives the same matrices', () => {
    const t = template();
    const parts = instancedParts(t, 2);
    const p1 = evaluateRig(rig, { t: 0, signals: { 'trucks.x': 2, 'trucks.reach': 1 } });
    const p0 = evaluateRig(rig, { t: 0, signals: { 'trucks.x': 0, 'trucks.reach': 0 } });
    applyRigInstance(t, p1, parts, 0);
    const first = [...parts[2]!.mesh.instanceMatrix.array.slice(0, 16)];
    applyRigInstance(t, p0, parts, 1);
    applyRigInstance(t, p1, parts, 0);
    applyRigInstance(t, p1, parts, 0);
    expect([...parts[2]!.mesh.instanceMatrix.array.slice(0, 16)]).toEqual(first);
  });

  it('says what is wrong with its arguments', () => {
    const t = template();
    const parts = instancedParts(t, 2);
    const pose = evaluateRig(rig, { t: 0, signals: {} });
    expect(() => applyRigInstance(t, pose, parts, 2)).toThrow(/index must be a copy of mesh "Body" \(0 to 1\), got 2/);
    expect(() => applyRigInstance(template(), pose, parts, 0)).toThrow(/is not inside the template/);
    expect(() => instancedParts(t, 0)).toThrow(RangeError);
  });
});
