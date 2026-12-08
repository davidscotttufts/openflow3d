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

describe('USD export: options, skinned meshes, structure', () => {
  it('a /g exclude regex leaves out every match (not every other one), and does not touch the caller\'s regex', () => {
    const g = new Group();
    for (let i = 0; i < 6; i++) {
      const m = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
      m.name = `heat${i}`;
      g.add(m);
    }
    const keep = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
    keep.name = 'conveyor';
    g.add(keep);
    const re = /^heat/g;
    expect(flattenForExport(g, { exclude: re }).children.map((c) => c.name)).toEqual(['conveyor']);
    expect(flattenForExport(g, { exclude: /^HEAT/iy }).children.map((c) => c.name)).toEqual(['conveyor']);
    expect(re.lastIndex).toBe(0);
  });

  it('checks maxInstances, onlyVisible and exclude', () => {
    const g = new Group();
    expect(() => flattenForExport(g, { maxInstances: -1 })).toThrow(/maxInstances must be a whole number >= 0, got -1/);
    expect(() => flattenForExport(g, { maxInstances: Number.NaN })).toThrow(RangeError);
    expect(() => flattenForExport(g, { maxInstances: 2.5 })).toThrow(RangeError);
    expect(() => flattenForExport(g, { onlyVisible: 'no' as unknown as boolean })).toThrow(/onlyVisible must be true or false/);
    expect(() => flattenForExport(g, { exclude: '^heat' as unknown as RegExp })).toThrow(/exclude must be a RegExp/);
    expect(flattenForExport(g, { maxInstances: 0 }).children).toHaveLength(0);
  });

  it('writes a skinned mesh in its current pose, not its bind pose', async () => {
    const { Bone, Box3, Float32BufferAttribute, Skeleton, SkinnedMesh, Uint16BufferAttribute } = await import('three');
    const geo = new BoxGeometry(1, 1, 1);
    const n = geo.attributes.position!.count;
    geo.setAttribute('skinIndex', new Uint16BufferAttribute(new Array(n * 4).fill(0), 4));
    geo.setAttribute('skinWeight', new Float32BufferAttribute(Array.from({ length: n * 4 }, (_, i) => (i % 4 === 0 ? 1 : 0)), 4));
    const bone = new Bone();
    const sk = new SkinnedMesh(geo, new MeshStandardMaterial());
    sk.add(bone);
    sk.bind(new Skeleton([bone]));
    bone.position.set(5, 0, 0);
    bone.rotation.z = Math.PI / 2;
    const root = new Group();
    root.position.set(0, 0, 3);
    root.add(sk);
    root.updateMatrixWorld(true);
    const posed = new Box3().setFromObject(sk, true);
    const flat = flattenForExport(root);
    const out = flat.children[0] as Mesh;
    expect(out.type).toBe('Mesh');
    expect(out.geometry.getAttribute('skinIndex')).toBeUndefined();
    expect(sk.geometry.getAttribute('position')!.getX(0)).toBe(0.5); // the source is untouched
    const exported = new Box3().setFromObject(out);
    expect(exported.min.distanceTo(posed.min)).toBeLessThan(1e-6);
    expect(exported.max.distanceTo(posed.max)).toBeLessThan(1e-6);
    expect(exported.min.x).toBeCloseTo(4.5);
    expect(exported.min.z).toBeCloseTo(2.5);
    // Normals follow the bone's rotation: +x faces now point along +y.
    const nrm = out.geometry.getAttribute('normal')!;
    expect([nrm.getX(0), nrm.getY(0)].map((v) => Math.round(v))).toEqual([0, 1]);
  });

  it('the bundled robot, mid-animation, exports in its pose and as a structurally valid USDZ (and passes usdchecker when installed)', async () => {
    const mod = (m: string) => import(m) as Promise<any>;
    const { readFileSync, writeFileSync, mkdtempSync } = await mod('node:fs');
    const { execFileSync, execSync } = await mod('node:child_process');
    const { tmpdir } = await mod('node:os');
    const { join } = await mod('node:path');
    const { AnimationMixer, Box3 } = await import('three');
    const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
    const { MeshoptDecoder } = await import('three/examples/jsm/libs/meshopt_decoder.module.js');
    const { exportUSDZ } = await import('../src/three/usd.js');
    const { checkUsdz } = await import('./helpers/usdz-check.js');
    const buf = readFileSync(new URL('../examples/assets/robot.glb', import.meta.url));
    const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer, '');
    const robot = gltf.scene;
    robot.name = 'robot 1'; // a name USD can't use as-is
    const bindBox = new Box3();
    robot.updateMatrixWorld(true);
    robot.traverse((o) => (o as Mesh).isMesh && bindBox.union(new Box3().setFromObject(o, true)));
    const mixer = new AnimationMixer(robot);
    mixer.clipAction(gltf.animations.find((a) => a.name === 'Work') ?? gltf.animations[0]!).play();
    mixer.update(0.8);
    robot.updateMatrixWorld(true);
    const posedSk = new Box3();
    robot.traverse((o) => (o as Mesh).isMesh && posedSk.union(new Box3().setFromObject(o, true)));
    const flat = flattenForExport(robot);
    const exported = new Box3().setFromObject(flat);
    expect(exported.min.distanceTo(posedSk.min) + exported.max.distanceTo(posedSk.max)).toBeLessThan(1e-3);
    // …and the pose really differs from the bind pose, so this test can tell them apart.
    expect(bindBox.min.distanceTo(posedSk.min) + bindBox.max.distanceTo(posedSk.max)).toBeGreaterThan(0.01);

    const bytes = await exportUSDZ(robot);
    expect(checkUsdz(bytes)).toEqual([]);
    let hasChecker = false;
    try {
      execSync('which usdchecker', { stdio: 'ignore' });
      hasChecker = true;
    } catch {
      /* not installed: the structural check above stands in for it */
    }
    if (hasChecker) {
      const file = join(mkdtempSync(join(tmpdir(), 'of3d-usd-')), 'robot.usdz');
      writeFileSync(file, bytes);
      const out = execFileSync('usdchecker', [file], { encoding: 'utf8' });
      expect(out).toMatch(/Success/);
    }
  }, 60_000);

  it('the structural check catches broken packages', async () => {
    const { checkUsdz: check } = await import('./helpers/usdz-check.js');
    const { zipSync, strToU8 } = await import('three/examples/jsm/libs/fflate.module.js');
    const layer = (body: string) => strToU8(`#usda 1.0\n(\n\tdefaultPrim = "Root"\n)\n\n${body}\n`);
    const mesh = (pts: string, idx = '0, 1, 2') =>
      `def Xform "Root"\n{\n\tdef Mesh "m"\n\t{\n\t\tint[] faceVertexCounts = [3]\n\t\tint[] faceVertexIndices = [${idx}]\n\t\tpoint3f[] points = [${pts}]\n\t}\n}`;
    const ok = '(0, 0, 0), (1, 0, 0), (0, 1, 0)';
    // fflate does not pad entries to 64 bytes (three's exporter does): check that, then set it aside.
    expect(check(zipSync({ 'a.usda': layer(mesh(ok)) }, { level: 0 }))).toEqual(['a.usda: data must start on a 64-byte boundary (offset 36)']);
    const checkUsdz = (b: Uint8Array) => check(b).filter((p) => !/64-byte/.test(p));
    expect(checkUsdz(zipSync({ 'a.usda': layer(mesh(ok)) }, { level: 0 }))).toEqual([]);
    expect(checkUsdz(zipSync({ 'a.usda': layer(mesh('(NaN, 0, 0), (1, 0, 0), (0, 1, 0)')) }, { level: 0 }))).toEqual([expect.stringMatching(/points must be finite/)]);
    expect(checkUsdz(zipSync({ 'a.usda': layer(mesh(ok, '0, 1, 7')) }, { level: 0 }))).toEqual([expect.stringMatching(/face index 7 out of range/)]);
    expect(checkUsdz(zipSync({ 'a.usda': layer(mesh(ok).replace('"m"', '"bad name"')) }, { level: 0 }))).toEqual([expect.stringMatching(/not a valid identifier/)]);
    expect(checkUsdz(zipSync({ 'a.usda': layer(mesh(ok).replace('"Root"', '"Other"')) }, { level: 0 }))).toEqual([expect.stringMatching(/defaultPrim "Root" is not a root prim/)]);
    expect(checkUsdz(zipSync({ 'a.usda': layer(mesh(ok).replace('}\n}', '}\n\tdef Mesh "m"\n\t{\n\t\tpoint3f[] points = [(0, 0, 0)]\n\t}\n}')) }, { level: 0 })).join()).toMatch(/two prims at \/Root\/m/);
    expect(checkUsdz(zipSync({ 'a.usda': layer(mesh(ok) + '\ndef "R" (\n\tprepend references = @./missing.usda@</G>\n)\n{\n}') }, { level: 0 }))).toEqual([expect.stringMatching(/@\.\/missing\.usda@ is not in the package/)]);
    expect(checkUsdz(zipSync({ 'a.usda': layer(mesh(ok) + '\ndef "X"\n{\n\trel material:binding = </Nope>\n}') }, { level: 0 }))).toEqual([expect.stringMatching(/<\/Nope> does not resolve/)]);
    expect(checkUsdz(zipSync({ 'a.usda': layer(mesh(ok).slice(0, -2)) }, { level: 0 })).join()).toMatch(/unclosed/);
    expect(checkUsdz(zipSync({ 'a.usda': layer(mesh(ok)) }, { level: 6 })).join()).toMatch(/uncompressed/);
  });
});

describe('USD export: bad geometry (round 3)', () => {
  it('a NaN vertex, NaN transform or NaN instance placement is a RangeError naming the mesh, not an invalid file', async () => {
    const { exportUSDZ } = await import('../src/three/usd.js');
    const { BufferGeometry, Scene } = await import('three');
    const bad = new BoxGeometry(1, 1, 1);
    (bad.attributes.position!.array as Float32Array)[3] = Number.NaN;
    const s1 = new Scene();
    const m1 = new Mesh(bad, new MeshStandardMaterial());
    m1.name = 'rack-7';
    s1.add(m1);
    await expect(exportUSDZ(s1)).rejects.toThrow(/exportUSDZ: mesh "rack-7" has a non-finite vertex \(index 1: NaN, /);
    // An unnamed mesh is named by its nearest named parent.
    const s2 = new Scene();
    const g = new Group();
    g.name = 'aisle-3';
    g.add(new Mesh(bad, new MeshStandardMaterial()));
    s2.add(g);
    expect(() => flattenForExport(s2)).toThrow(/an unnamed Mesh in "aisle-3" has a non-finite vertex/);
    // excluding it is the way out
    expect(flattenForExport(s2, { exclude: /^aisle/ }).children).toHaveLength(0);
    const s3 = new Scene();
    const m3 = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    m3.name = 'lift';
    m3.position.x = Number.NaN;
    s3.add(m3);
    expect(() => flattenForExport(s3)).toThrow(/mesh "lift" has a non-finite \(NaN or infinite\) position, rotation or scale/);
    const s4 = new Scene();
    const im = new InstancedMesh(new BoxGeometry(), new MeshStandardMaterial(), 2);
    im.name = 'totes';
    im.setMatrixAt(1, new Matrix4().makeTranslation(Number.NaN, 0, 0));
    s4.add(im);
    expect(() => flattenForExport(s4)).toThrow(/instance 1 of mesh "totes" has a non-finite \(NaN or infinite\) placement/);
    void BufferGeometry;
  });

  it('empty geometry is skipped (the file stays valid); a null root or options is a TypeError', async () => {
    const { exportUSDZ } = await import('../src/three/usd.js');
    const { checkUsdz } = await import('./helpers/usdz-check.js');
    const { BufferGeometry, Scene } = await import('three');
    const s = new Scene();
    s.add(new Mesh(new BufferGeometry(), new MeshStandardMaterial()));
    s.add(new InstancedMesh(new BufferGeometry(), new MeshStandardMaterial(), 3));
    const ok = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    ok.name = 'box';
    s.add(ok);
    expect(flattenForExport(s).children.map((c) => c.name)).toEqual(['box']);
    const bytes = await exportUSDZ(s);
    expect(checkUsdz(bytes)).toEqual([]);
    await expect(exportUSDZ(null as never)).rejects.toThrow(/exportUSDZ: root must be a three.js object \(a Scene, Group or Mesh, such as view.scene\), got null/);
    expect(() => flattenForExport(new Scene(), null as never)).toThrow(/options must be an object, got null/);
  });
});
