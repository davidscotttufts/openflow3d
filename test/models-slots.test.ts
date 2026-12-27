import { BoxGeometry, DoubleSide, FrontSide, Group, Mesh, MeshStandardMaterial } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { boxMesh, inspectGltf, writeGlb } from '../src/assets/index.js';
import { Simulation, Workstation } from '../src/core/index.js';
import { type BuildContext, MODEL_SLOTS, isKnownSlot, loadModels, materialCache, modelLibrary, modelRenderer } from '../src/three/index.js';

afterEach(() => vi.restoreAllMocks());

function glb(): ArrayBuffer {
  const b = writeGlb([boxMesh('box', [0, 0, 0], [1, 1, 1])]);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

describe('model slots', () => {
  it('warns about a slot name no renderer looks up, and not about known ones', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const g = new Group();
    g.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial()));
    modelLibrary({ load: { src: g }, 'load:tote': { src: g }, 'node:st1': { src: g }, 'vehicle:agv': { src: g }, 'track.roller': { src: g } });
    expect(warn).not.toHaveBeenCalled();
    modelLibrary({ opertor: { src: g } });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/unknown model slot "opertor".*operator/));
    warn.mockClear();
    await loadModels({ 'aisle.shutle': glb() });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/"aisle\.shutle"/));
    expect(isKnownSlot('node:')).toBe(false);
    expect(MODEL_SLOTS).toContain('aisle.shuttle');
  });

  it('a file that fails to load is named with its slot', async () => {
    await expect(loadModels({ operator: new ArrayBuffer(12) })).rejects.toThrow(/^slot "operator" \(12 bytes\): /);
    await expect(loadModels({ load: { src: glb(), lod: [{ distance: 10, src: new ArrayBuffer(3) }] } })).rejects.toThrow(/^slot "load" \(3 bytes\): /);
  });

  it('splits a multi-material mesh by geometry group, so each triangle is drawn once', () => {
    const geo = new BoxGeometry(1, 1, 1); // 6 groups of 6 indices
    const mats = [0, 1, 2, 3, 4, 5].map((i) => new MeshStandardMaterial({ color: i * 0x202020 }));
    const g = new Group();
    g.add(new Mesh(geo, mats));
    const lib = modelLibrary({ load: { src: g } });
    const parts = lib.get('load')!.parts;
    expect(parts.length).toBe(6);
    expect(parts.map((p) => p.geometry.index!.count)).toEqual([6, 6, 6, 6, 6, 6]); // not 36 each
    expect(parts.map((p) => p.material)).toEqual(mats);
    const total = parts.reduce((t, p) => t + p.geometry.index!.count, 0);
    expect(total).toBe(geo.index!.count);
    // The split geometries are the library's (views must not free them).
    expect(parts.every((p) => lib.owns(p.geometry))).toBe(true);
  });
});

describe('a workstation', () => {
  const ports = () => {
    const sim = new Simulation({ seed: 1 });
    const ws = new Workstation(sim, { id: 'pick', position: { x: 3, y: 0.8, z: 4 }, yaw: Math.PI / 2 });
    return { ws, source: ws.sourcePort, order: ws.orderPort };
  };
  const ctx = (slots: string[]) => ({
    models: modelLibrary(Object.fromEntries(slots.map((s) => { const g = new Group(); g.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial())); return [s, { src: g }]; }))),
  }) as unknown as BuildContext;

  it('is drawn once with the model of node:<its id>, at its position and heading', () => {
    const { source, order } = ports();
    const c = ctx(['node:pick']);
    const drawn = modelRenderer(source, c)!;
    expect(drawn.object.name).toBe('model:pick');
    expect(drawn.object.position.toArray()).toEqual([3, 0.8, 4]);
    expect(Math.abs(drawn.object.rotation.y)).toBeCloseTo(Math.PI / 2);
    expect(modelRenderer(order, c)).toBeNull();
    expect(modelRenderer(source, ctx(['node:other']))).toBeNull();
  });

  it('keeps a model named for its source port, which wins', () => {
    const { source } = ports();
    expect(modelRenderer(source, ctx(['node:pick', 'node:pick.source']))!.object.name).toBe('model:pick.source');
  });
});

describe('inspectGltf', () => {
  it('says clearly when bytes are not a glTF or GLB file', () => {
    expect(() => inspectGltf(new TextEncoder().encode('PK\u0003\u0004 not a model'))).toThrow(/^not a glTF\/GLB file: no GLB header and not JSON \(\d+ bytes, starts 50 4b 03 04\)/);
    expect(() => inspectGltf(new TextEncoder().encode('{"hello": 1}'))).toThrow(/not a glTF\/GLB file: JSON without the "asset" property/);
    expect(() => inspectGltf(new TextEncoder().encode('[1,2]'))).toThrow(/not a glTF\/GLB file/);
    expect(inspectGltf(new Uint8Array(glb())).meshes.length).toBe(1);
    expect(inspectGltf(new TextEncoder().encode('{"asset":{"version":"2.0"}}')).meshes).toEqual([]);
  });
});

describe('materialCache', () => {
  it('passes a real side to three (no "side has value of undefined" warning)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cache = materialCache();
    const front = cache(0xff0000);
    const both = cache(0xff0000, { side: DoubleSide });
    expect(warn).not.toHaveBeenCalled();
    expect(front.side).toBe(FrontSide);
    expect(both.side).toBe(DoubleSide);
    expect(cache(0xff0000, { side: FrontSide })).toBe(front); // same key either way
    cache.dispose();
  });
});
