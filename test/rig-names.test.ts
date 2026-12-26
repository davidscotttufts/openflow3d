// Part names as a loader leaves them, signals that overflow, and a rest that
// is not on its path. The models are invented.
import { PropertyBinding, type Object3D } from 'three';
import { describe, expect, it } from 'vitest';
import { type Rig, checkRig, driverValue, evaluateRig, keysValue, resolvePart, sanitizePartName, validateRig } from '../src/rig/index.js';
import { applyRig, partPaths, restoreRig } from '../src/rig/three.js';

/** A GLB with nodes only (no meshes), from its JSON. */
function glb(json: unknown): Uint8Array {
  const text = new TextEncoder().encode(JSON.stringify(json));
  const body = new Uint8Array(Math.ceil(text.length / 4) * 4).fill(0x20);
  body.set(text);
  const out = new Uint8Array(20 + body.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, out.length, true);
  dv.setUint32(12, body.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(body, 20);
  return out;
}

async function load(bytes: Uint8Array): Promise<Object3D> {
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
  const gltf: { scene: Object3D } = await new Promise((ok, fail) => new GLTFLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, '', ok as never, fail));
  return gltf.scene;
}

/** An invented truck: names with a dot, a space and a repeat, as a modelling tool exports them. */
const truck = () =>
  glb({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0, 1, 2, 5] }],
    nodes: [
      { name: 'Door.001', translation: [0, 1, 0] },
      { name: 'Lift Carriage', translation: [1, 0, 0] },
      { name: 'Front Axle', children: [3], translation: [0, 0, 1] },
      { name: 'Wheel', translation: [0.5, 0, 0] },
      { name: 'Wheel', translation: [0.5, 0, 0] },
      { name: 'Rear Axle', children: [4], translation: [0, 0, -1] },
    ],
  });

const rigFor = (parts: Rig['joints'][number]['part'][]): Rig => ({
  rig: 1,
  joints: parts.map((part, i) => ({ id: `j${i}`, part, type: 'prismatic', axis: [0, 1, 0], driver: { type: 'constant', value: i + 1 } })),
});

describe('part names after a loader', () => {
  it('sanitizePartName is three.js\'s own rule', () => {
    const names = ['Door.001', 'Lift Carriage', 'a/b:c[0].d', 'tab\there', 'line\nbreak', ' lead and trail ', 'Ünïcode näme', 'plain', '', '....', 'a  b', 'x_1', 'non breaking', '[]:/.'];
    for (const n of names) expect(sanitizePartName(n), JSON.stringify(n)).toBe(PropertyBinding.sanitizeNodeName(n));
    expect(sanitizePartName('Door.001')).toBe('Door001');
    expect(sanitizePartName('Lift Carriage')).toBe('Lift_Carriage');
  });

  it('GLTFLoader renames nodes and keeps the file\'s names in userData.name', async () => {
    const scene = await load(truck());
    const seen: [string, unknown][] = [];
    scene.traverse((o) => {
      if (o !== scene) seen.push([o.name, o.userData.name]);
    });
    // What three.js 0.187 does: this is what the rest of the file relies on.
    expect(seen).toEqual([
      ['Door001', 'Door.001'],
      ['Lift_Carriage', 'Lift Carriage'],
      ['Front_Axle', 'Front Axle'],
      ['Wheel', 'Wheel'],
      ['Rear_Axle', 'Rear Axle'],
      ['Wheel_1', 'Wheel'],
    ]);
    // partPaths gives the file's names back, so both wheels are "Wheel" under their own axle.
    expect(partPaths(scene)).toEqual([['Door.001'], ['Lift Carriage'], ['Front Axle'], ['Front Axle', 'Wheel'], ['Rear Axle'], ['Rear Axle', 'Wheel']]);
  });

  it('a rig with the names as the file has them finds every part, and checkRig agrees with applyRig', async () => {
    const scene = await load(truck());
    const rig = rigFor(['Door.001', 'Lift Carriage', ['Front Axle', 'Wheel'], ['Rear Axle', 'Wheel']]);
    expect(validateRig(rig)).toEqual([]);
    expect(checkRig(rig, partPaths(scene))).toEqual([]);
    expect(applyRig(scene, evaluateRig(rig))).toEqual([]);
    // Each part moved up by its own joint's value, and no other.
    expect(scene.getObjectByName('Door001')!.position.toArray()).toEqual([0, 2, 0]);
    expect(scene.getObjectByName('Lift_Carriage')!.position.toArray()).toEqual([1, 2, 0]);
    expect(scene.getObjectByName('Wheel')!.position.toArray()).toEqual([0.5, 3, 0]);
    expect(scene.getObjectByName('Wheel_1')!.position.toArray()).toEqual([0.5, 4, 0]);
    expect(scene.getObjectByName('Wheel')!.parent!.name).toBe('Front_Axle');
    restoreRig(scene);
    expect(scene.getObjectByName('Wheel_1')!.position.toArray()).toEqual([0.5, 0, 0]);
  });

  it('a rig with the names as three.js shows them finds the same parts', async () => {
    const scene = await load(truck());
    const rig = rigFor(['Door001', 'Lift_Carriage', ['Front_Axle', 'Wheel'], ['Rear_Axle', 'Wheel']]);
    expect(checkRig(rig, partPaths(scene))).toEqual([]);
    expect(applyRig(scene, evaluateRig(rig))).toEqual([]);
    expect(scene.getObjectByName('Door001')!.position.y).toBe(2);
    expect(scene.getObjectByName('Wheel_1')!.position.y).toBe(4);
  });

  it('a repeated name alone is ambiguous in both, and the loader\'s "_1" is not a name', async () => {
    const scene = await load(truck());
    const rig = rigFor(['Wheel', 'Wheel_1', 'Door.001']);
    const issues = checkRig(rig, partPaths(scene));
    expect(issues.map((i) => i.joint)).toEqual(['j0', 'j1']);
    expect(issues[0]!.message).toMatch(/"Wheel" is the name of 2 nodes in the model: give a path of names/);
    expect(issues[1]!.message).toMatch(/the model has no node "Wheel_1" \(did you mean "Wheel"\?\)/);
    // applyRig skips exactly the joints checkRig reports.
    expect(applyRig(scene, evaluateRig(rig))).toEqual(['j0', 'j1']);
    expect(scene.getObjectByName('Wheel')!.position.y).toBe(0);
    expect(scene.getObjectByName('Wheel_1')!.position.y).toBe(0);
    expect(scene.getObjectByName('Door001')!.position.y).toBe(1 + 3);
  });

  it('an exact name wins; two that are equal only as three.js keeps them are ambiguous', async () => {
    const scene = await load(glb({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1, 2] }], nodes: [{ name: 'Door.001' }, { name: 'Door001' }, { name: 'Door:001' }] }));
    // The loader makes them Door001, Door001_1 and Door001_2; the file's names tell them apart.
    const paths = partPaths(scene);
    expect(paths).toEqual([['Door.001'], ['Door001'], ['Door:001']]);
    expect(resolvePart('Door.001', paths)).toEqual([0]);
    expect(resolvePart('Door001', paths)).toEqual([1]);
    expect(resolvePart('Door:001', paths)).toEqual([2]);
    // No node is called "Door/001"; as three.js keeps names it is all three.
    expect(resolvePart('Door/001', paths)).toEqual([0, 1, 2]);
    const rig = rigFor(['Door/001', 'Door001']);
    const issues = checkRig(rig, paths);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.joint).toBe('j0');
    expect(issues[0]!.message).toMatch(/matches 3 nodes in the model whose names differ only in spaces or the characters/);
    expect(applyRig(scene, evaluateRig(rig))).toEqual(['j0']);
    expect(scene.children.map((c) => c.position.y)).toEqual([0, 2, 0]);
  });

  it('names from another source are matched the same way', () => {
    // A host lists names from the glTF JSON, or from objects it named itself.
    expect(resolvePart('Lift Carriage', ['Lift_Carriage', 'Base'])).toEqual([0]);
    expect(resolvePart('Lift_Carriage', ['Lift Carriage', 'Base'])).toEqual([0]);
    expect(resolvePart(['Left.Side', 'Door'], [['Left.Side', 'Door'], ['LeftSide', 'Door']])).toEqual([0]);
    expect(resolvePart(['Left Side', 'Door'], [['Left_Side', 'Door'], ['Right_Side', 'Door']])).toEqual([0]);
    expect(resolvePart('Carriage', ['Lift Carriage'])).toEqual([]);
    const issues = checkRig(rigFor([['Right Side', 'Door.001']]), [['Left_Side', 'Door001']]);
    expect(issues[0]!.message).toBe('the model has a node "Door.001", but not under "Right Side"');
  });
});

describe('a driver gives a finite number or nothing', () => {
  it('a signal scaled past the largest number counts as missing', () => {
    expect(driverValue({ type: 'signal', signal: 'h', scale: 1e308 }, 0, { h: 10 })).toEqual({ value: undefined, missing: 'h' });
    expect(driverValue({ type: 'signal', signal: 'h', scale: -1e308, max: 5 }, 0, { h: 10 })).toEqual({ value: undefined, missing: 'h' });
    expect(driverValue({ type: 'signal', signal: 'h', scale: 1e308, offset: 1e308 }, 0, { h: 1 })).toEqual({ value: undefined, missing: 'h' });
    expect(driverValue({ type: 'signal', signal: 'h', scale: 1e308 }, 0, { h: 1 })).toEqual({ value: 1e308 });
    const rig: Rig = { rig: 1, joints: [{ id: 'a', part: 'A', type: 'prismatic', axis: [0, 1, 0], rest: 0.25, driver: { type: 'signal', signal: 'h', scale: 1e308 } }] };
    expect(validateRig(rig)).toEqual([]);
    const pose = evaluateRig(rig, { signals: { h: 10 } });
    // The joint keeps its rest value, and the pose says which signal it could not use.
    expect(pose.missing).toEqual(['h']);
    expect(pose.joints[0]!.value).toBe(0.25);
    expect(pose.joints[0]!.translation).toEqual([0, 0, 0]);
    // Through a path it is the same.
    const onPath: Rig = { rig: 1, joints: [{ id: 'a', part: 'A', type: 'prismatic', driver: { type: 'path', points: [[0, 0, 0], [2, 0, 0]], from: { type: 'signal', signal: 'h', scale: 1e308 } } }] };
    const p = evaluateRig(onPath, { signals: { h: 10 } });
    expect(p.missing).toEqual(['h']);
    expect(p.joints[0]!.translation.every(Number.isFinite)).toBe(true);
  });

  it('keys between two very large values stay finite', () => {
    const keys: [number, number][] = [[0, -1.5e308], [2, 1.5e308]];
    for (const t of [0, 0.5, 1, 1.5, 2]) expect(Number.isFinite(keysValue({ keys }, t)), `t = ${t}`).toBe(true);
    expect(keysValue({ keys }, 1)).toBe(0);
    expect(keysValue({ keys: [[0, 0], [2, 90]] }, 0.5)).toBe(22.5);
    expect(driverValue({ type: 'keys', keys }, 1.5)).toEqual({ value: 7.5e307 });
  });
});

describe('rest on a path', () => {
  const rig = (rest?: number, points: [number, number, number][] = [[0, 0, 0], [1, 0, 0]]): Rig => ({
    rig: 1,
    joints: [{ id: 'tray', part: 'Tray', type: 'prismatic', ...(rest === undefined ? {} : { rest }), driver: { type: 'path', points, from: { type: 'signal', signal: 'd' } } }],
  });

  it('must be a distance on the path', () => {
    expect(validateRig(rig())).toEqual([]);
    expect(validateRig(rig(0))).toEqual([]);
    expect(validateRig(rig(0.5))).toEqual([]);
    expect(validateRig(rig(1))).toEqual([]);
    expect(validateRig(rig(50))).toEqual([{ path: 'joints[0].rest', message: '50 is not on the path, which is 1 m long: give a distance from 0 to that' }]);
    expect(validateRig(rig(-0.1))).toEqual([{ path: 'joints[0].rest', message: '-0.1 is not on the path, which is 1 m long: give a distance from 0 to that' }]);
    // The length is the whole path's, bends included.
    expect(validateRig(rig(6.5, [[0, 0, 0], [3, 0, 0], [3, 4, 0]]))).toEqual([]);
    expect(validateRig(rig(7.5, [[0, 0, 0], [3, 0, 0], [3, 4, 0]]))[0]!.message).toMatch(/which is 7 m long/);
  });

  it('a path too long to measure is an error', () => {
    expect(validateRig(rig(undefined, [[-1.7e308, 0, 0], [1.7e308, 0, 0]]))).toEqual([{ path: 'joints[0].driver.points', message: 'the path is too long to measure: its points are too far apart' }]);
  });
});
