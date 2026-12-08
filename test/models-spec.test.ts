import { BoxGeometry, Box3, Mesh, MeshStandardMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import { boxMesh, checkModelOptions, glbProblem, inspectGltf, writeGlb } from '../src/assets/index.js';
import { fitModel, loadModels, modelLibrary } from '../src/three/index.js';

const box = () => new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
const glb = () => writeGlb([boxMesh('b', [0, 0, 0], [1, 1, 1])]);
const ab = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;

describe('model options are checked', () => {
  it.each([
    [{ scale: 'big' }, /scale must be a number > 0 or \[x, y, z\].*got "big"/],
    [{ scale: -2 }, /scale must be a number > 0/],
    [{ scale: [1, 2] }, /scale must be/],
    [{ up: 'x' }, /up must be "y" or "z", got "x"/],
    [{ rotation: [90] }, /rotation must be \[x, y, z\]/],
    [{ offset: ['a', 0, 0] }, /offset must be \[x, y, z\]/],
    [{ rotateY: Number.NaN }, /rotateY must be a finite number/],
    [{ fit: 'cover' }, /fit must be "unit" or "none"/],
    [{ tint: 'yes' }, /tint must be true or false/],
    [{ lod: 'near' }, /lod must be a list/],
    [{ lod: [{ distance: -5, src: null }] }, /lod\[0\]\.distance must be a number of metres >= 0, got -5/],
    [{ animation: { clip: 3 } }, /animation\.clip must be a clip name/],
    [{ scael: 2 }, /unknown option "scael"/],
  ])('fitModel rejects %j instead of drawing nothing', (bad, msg) => {
    expect(() => fitModel(box(), { src: null as never, ...(bad as object) }, 'none')).toThrow(msg);
  });

  it('good options still fit (a z-up model, rotation, per-axis scale, offset)', () => {
    const h = fitModel(box(), { src: null as never, up: 'z', rotation: [0, 90, 0], scale: [2, 1, 1], offset: [0, 1, 0], rotateY: 45 }, 'none');
    const b = new Box3().setFromObject(h);
    expect([b.min.x, b.max.x, b.min.y].every(Number.isFinite)).toBe(true);
    expect(checkModelOptions({ src: 'a.glb', lod: [{ distance: 40, src: null }], animation: { clip: 'walk', states: { idle: 'Idle' } } }, { checkSrc: true })).toEqual([]);
  });

  it('loadModels names the slot for bad options, before loading anything', async () => {
    await expect(loadModels({ conveyor: { src: ab(glb()), scale: 'big' as never } })).rejects.toThrow(/model slot "conveyor": scale must be/);
    await expect(loadModels({ load: 5 as never })).rejects.toThrow(/model slot "load": must be a model .* got 5/);
    await expect(loadModels({ load: { src: '' } })).rejects.toThrow(/model slot "load": src must be a model file/);
    await expect(loadModels({ load: { src: ab(glb()), lod: [{ distance: 10, src: 7 as never }] } })).rejects.toThrow(/lod\[0\]\.src must be a model or null, got 7/);
  });

  it('modelLibrary says src must be a three.js object (not "spec.src.clone is not a function")', () => {
    expect(() => modelLibrary({ load: { src: 'x.glb' as never } })).toThrow(/modelLibrary slot "load": src must be a three\.js Object3D/);
    expect(() => modelLibrary({ load: { src: box(), offset: [0, 0] as never } })).toThrow(/modelLibrary slot "load": offset must be/);
  });
});

describe('damaged model files', () => {
  it('a truncated GLB says so, naming the slot and how many bytes are missing', async () => {
    const whole = glb();
    const cut = whole.slice(0, 40);
    expect(glbProblem(whole)).toBeNull();
    expect(glbProblem(cut)).toBe(`GLB is truncated: its header says ${whole.byteLength} bytes, the file has 40`);
    expect(() => inspectGltf(cut)).toThrow(/GLB is truncated/);
    await expect(loadModels({ load: ab(cut) })).rejects.toThrow(new RegExp(`slot "load" \\(40 bytes\\): GLB is truncated: its header says ${whole.byteLength} bytes`));
    expect(glbProblem(whole.slice(0, 10))).toMatch(/too short for its header/);
  });

  it('a GLB whose JSON is damaged (but whose length adds up) is called corrupt, not "Unterminated string"', async () => {
    const bytes = glb().slice();
    bytes[24] = 0x22; // a stray quote inside the JSON chunk
    bytes[25] = 0x22;
    bytes[26] = 0x22;
    expect(() => inspectGltf(bytes)).toThrow(/GLB: its JSON chunk is not valid JSON/);
    await expect(loadModels({ load: ab(bytes) })).rejects.toThrow(/slot "load" \(\d+ bytes\): not a valid glTF\/GLB file \(truncated or corrupt\?\)/);
  });

  it('glTF 1.0 is refused clearly', () => {
    expect(() => inspectGltf(new TextEncoder().encode('{"asset":{"version":"1.0"}}'))).toThrow(/glTF version 1\.0 is not supported/);
    expect(() => inspectGltf(new TextEncoder().encode('{"asset":{}}'))).toThrow(/glTF version \(missing\)/);
  });
});
