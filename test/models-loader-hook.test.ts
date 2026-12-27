// A host supplies Draco and KTX2 decoders by passing its own configured GLTFLoader:
// loadModels then reads every file with it and configures nothing on it (no decoder
// is bundled or fetched by the library).
import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from 'three';
import type { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { describe, expect, it } from 'vitest';
import { boxMesh, writeGlb } from '../src/assets/index.js';
import { loadModels } from '../src/three/index.js';

const glb = () => {
  const b = writeGlb([boxMesh('box', [0, 0, 0], [1, 1, 1])]);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

/** A stand-in for a GLTFLoader the host set up with setDRACOLoader / setKTX2Loader. */
function stubLoader() {
  const calls: string[] = [];
  const scene = () => {
    const g = new Group();
    g.add(new Mesh(new BoxGeometry(2, 1, 1), new MeshStandardMaterial()));
    return { scene: g, animations: [] };
  };
  const loader = {
    loadAsync: async (url: string) => (calls.push(`load ${url}`), scene()),
    parseAsync: async (data: ArrayBuffer) => (calls.push(`parse ${data.byteLength}`), scene()),
    setDRACOLoader: () => calls.push('setDRACOLoader'),
    setKTX2Loader: () => calls.push('setKTX2Loader'),
    setMeshoptDecoder: () => calls.push('setMeshoptDecoder'),
  };
  return { loader: loader as unknown as GLTFLoader, calls };
}

describe('loadModels with the host’s own loader', () => {
  it('reads URLs and bytes with it, once per file, and leaves its decoders as the host set them', async () => {
    const { loader, calls } = stubLoader();
    const bytes = glb();
    const lib = await loadModels(
      { 'node:press': '/models/press-draco.glb', 'node:press2': '/models/press-draco.glb', load: { src: bytes, tint: false } },
      // Ignored with a loader of your own: the host's loader has its decoders already.
      { loader, dracoDecoderPath: '/never/', ktx2: { transcoderPath: '/never/', renderer: {} as never } },
    );
    expect(calls).toEqual(['load /models/press-draco.glb', `parse ${bytes.byteLength}`]);
    expect(lib.get('node:press')!.size.x).toBeCloseTo(2);
    expect(lib.get('load')!.tint).toBe(false);
  });

  it('names the slot and file when the host’s loader fails (a decoder it lacks, say)', async () => {
    const loader = { loadAsync: async () => Promise.reject(new Error('THREE.GLTFLoader: No DRACOLoader instance provided.')) } as unknown as GLTFLoader;
    await expect(loadModels({ 'node:press': '/models/press-draco.glb' }, { loader })).rejects.toThrow(
      'slot "node:press" (/models/press-draco.glb): THREE.GLTFLoader: No DRACOLoader instance provided.',
    );
  });
});
