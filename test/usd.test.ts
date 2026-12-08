import { BoxGeometry, Color, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import { flattenForExport } from '../src/three/usd.js';

describe('USD export', () => {
  it('expands instances into placed copies in world space, skips hidden ones, makes materials PBR', () => {
    const root = new Group();
    root.position.set(10, 0, 0);
    const box = new BoxGeometry(1, 1, 1);
    const inst = new InstancedMesh(box, new MeshStandardMaterial({ color: 0xffffff }), 3);
    inst.setMatrixAt(0, new Matrix4().makeTranslation(1, 0, 0));
    inst.setMatrixAt(1, new Matrix4().makeScale(0, 0, 0)); // hidden
    inst.setMatrixAt(2, new Matrix4().makeTranslation(0, 0, 2));
    inst.setColorAt(0, new Color(0xff0000));
    inst.setColorAt(2, new Color(0x00ff00));
    root.add(inst);
    root.add(new Mesh(box, new MeshBasicMaterial({ color: 0x0000ff })));
    const hidden = new Mesh(box, new MeshStandardMaterial());
    hidden.visible = false;
    root.add(hidden);
    const flat = flattenForExport(root);
    expect(flat.children).toHaveLength(3);
    const [a, b, c] = flat.children as Mesh[];
    expect(a!.position.toArray()).toEqual([11, 0, 0]);
    expect(b!.position.toArray()).toEqual([10, 0, 2]);
    expect((a!.material as MeshStandardMaterial).color.getHex()).toBe(0xff0000);
    expect((b!.material as MeshStandardMaterial).color.getHex()).toBe(0x00ff00);
    expect(a!.geometry).toBe(box); // geometry is shared, not copied
    expect(c!.material).toBeInstanceOf(MeshStandardMaterial);
    expect((c!.material as MeshStandardMaterial).color.getHex()).toBe(0x0000ff);
  });
});

describe('exportUSDZ (headless)', () => {
  it('writes a zip holding a .usda with the expected prims', async () => {
    const { exportUSDZ } = await import('../src/three/usd.js');
    const { unzipSync, strFromU8 } = await import('three/examples/jsm/libs/fflate.module.js');
    const root = new Group();
    const box = new BoxGeometry(1, 1, 1);
    const inst = new InstancedMesh(box, new MeshStandardMaterial({ color: 0xff0000 }), 2);
    inst.name = 'loads';
    inst.setMatrixAt(0, new Matrix4());
    inst.setMatrixAt(1, new Matrix4().makeTranslation(2, 0, 0));
    const plain = new Mesh(box, new MeshBasicMaterial({ color: 0x00ff00 }));
    plain.name = 'conveyor';
    root.add(inst, plain);
    const bytes = await exportUSDZ(root);
    expect(String.fromCharCode(bytes[0]!, bytes[1]!)).toBe('PK');
    const files = unzipSync(bytes);
    const usda = Object.keys(files).find((f) => f.endsWith('.usda'))!;
    expect(usda).toBeTruthy();
    const text = strFromU8(files[usda]!);
    expect(text).toMatch(/^#usda 1\.0/);
    expect(text).toMatch(/def Xform "loads_0[^"]*"/);
    expect(text).toMatch(/def Xform "loads_1[^"]*"/);
    expect(text).toMatch(/def Xform "conveyor[^"]*"/);
    expect(text).toContain('UsdPreviewSurface');
    expect(Object.keys(files).some((f) => f.endsWith('.usd') || f.endsWith('.usda'))).toBe(true);
  }, 60_000);

  it('warns when an instanced mesh has more instances than maxInstances', async () => {
    const { vi } = await import('vitest');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const inst = new InstancedMesh(new BoxGeometry(), new MeshStandardMaterial(), 5);
    inst.name = 'rollers';
    for (let i = 0; i < 5; i++) inst.setMatrixAt(i, new Matrix4().makeTranslation(i, 0, 0));
    const flat = flattenForExport(inst, { maxInstances: 3 });
    expect(flat.children).toHaveLength(3);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/"rollers" has 5 instances; only the first 3/));
    warn.mockRestore();
  });
});
