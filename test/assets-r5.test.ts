// Model tools from the fifth regrade: inspectGltf walks a node tree of any depth
// without recursion and refuses a cycle; a model with no size, or bigger than
// any plant, is flagged by `assets inspect` and refused by `models add`; a
// model whose positions give no bounds says its size is unknown.
import { describe, expect, it } from 'vitest';
import { inspectGltf } from '../src/assets/index.js';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const mod = (m: string) => import(m) as Promise<any>;
const { mkdtempSync, writeFileSync, existsSync, readFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');

/** A GLB of one JSON chunk and a 36-byte BIN chunk. */
function glb(json: object): Uint8Array {
  const enc = new TextEncoder();
  let j = enc.encode(JSON.stringify(json));
  const pad = (4 - (j.length % 4)) % 4;
  if (pad) j = new Uint8Array([...j, ...enc.encode(' '.repeat(pad))]);
  const bin = new Uint8Array(36);
  const out = new Uint8Array(12 + 8 + j.length + 8 + bin.length);
  const dv = new DataView(out.buffer);
  out.set(enc.encode('glTF'), 0);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, out.length, true);
  dv.setUint32(12, j.length, true);
  out.set(enc.encode('JSON'), 16);
  out.set(j, 20);
  dv.setUint32(20 + j.length, bin.length, true);
  out.set(enc.encode('BIN\0'), 24 + j.length);
  out.set(bin, 28 + j.length);
  return out;
}
const base = (min?: number[], max?: number[], nodes: object[] = [{ mesh: 0 }]) => ({
  asset: { version: '2.0' },
  scenes: [{ nodes: [0] }],
  nodes,
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  accessors: [{ componentType: 5126, type: 'VEC3', count: 3, min, max, bufferView: 0 }],
  bufferViews: [{ buffer: 0, byteLength: 36 }],
  buffers: [{ byteLength: 36 }],
});
const deep = glb(base([0, 0, 0], [1, 1, 1], Array.from({ length: 50_000 }, (_, i) => (i < 49_999 ? { children: [i + 1], translation: [0, 1e-5, 0] } : { mesh: 0 }))));
const cycle = glb(base([0, 0, 0], [1, 1, 1], [{ children: [1] }, { children: [0], mesh: 0 }]));
const shared = glb(base([0, 0, 0], [1, 1, 1], [{ children: [1, 2] }, { children: [2] }, { mesh: 0 }]));
const zero = glb(base([0, 0, 0], [1, 1, 1], [{ mesh: 0, scale: [0, 0, 0] }]));
const huge = glb(base([-1e30, 0, 0], [1e30, 1, 1]));
const nominmax = glb(base());

describe('inspectGltf (regrade 5)', () => {
  it('walks a 50,000-deep node chain without a stack overflow, with the transforms applied', () => {
    const r = inspectGltf(deep);
    expect(r.bounds!.min[1]).toBeCloseTo(49_999 * 1e-5, 6);
    expect(r.placement!.size).toEqual([1, 1, 1]);
  });

  it('refuses a cycle in the node tree, naming the node; a node with two parents is placed once, with a note', () => {
    expect(() => inspectGltf(cycle)).toThrow(/glTF node 0 is its own ancestor \(a cycle in the node tree\)/);
    const r = inspectGltf(shared);
    expect(r.advice).toContainEqual(expect.stringMatching(/1 glTF node has more than one parent/));
    expect(r.placement!.size).toEqual([1, 1, 1]);
  });

  it('flags a model with no size, one bigger than any plant, and one with no bounds', () => {
    const z = inspectGltf(zero);
    expect(z.placement!.unitsReason).toMatch(/it has no size/);
    expect(z.placement!.unitsReason).not.toMatch(/plausible/);
    expect(z.advice).toContainEqual(expect.stringMatching(/It has no size \(0 × 0 × 0\)/));
    const h = inspectGltf(huge);
    expect(h.placement!.unitsReason).toMatch(/too big for any plant/);
    expect(h.advice).toContainEqual(expect.stringMatching(/km across in mm/));
    const n = inspectGltf(nominmax);
    expect(n.placement).toBeUndefined();
    expect(n.advice).toContainEqual(expect.stringMatching(/Its size is unknown/));
  });
});

describe.skipIf(!distFresh())('models add (regrade 5)', () => {
  const dir: string = mkdtempSync(join(tmpdir(), 'of3d-r5a-'));
  const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
  const file = (name: string, bytes: Uint8Array) => {
    const p = join(dir, name);
    writeFileSync(p, bytes);
    return p;
  };
  it('refuses a model with no size or an absurd one, and writes nothing; a deep chain is fine', async () => {
    const models = join(dir, 'models.json');
    const z = await runNode([bin, 'models', 'add', 'load:tote', file('zero.glb', zero), '--models', models]);
    expect(z.code).toBe(1);
    expect(z.err).toMatch(/zero\.glb: it has no size \(0 × 0 × 0 m\).*models\.json is unchanged/);
    expect(z.out).not.toMatch(/plausible/);
    expect(existsSync(models)).toBe(false);
    const h = await runNode([bin, 'models', 'add', 'load:tote', file('huge.glb', huge), '--models', models]);
    expect(h.code).toBe(1);
    expect(h.err).toMatch(/huge\.glb: .* is bigger than any plant \(100 km at most\)/);
    expect(existsSync(models)).toBe(false);
    const d = await runNode([bin, 'models', 'add', 'load:tote', file('deep.glb', deep), '--models', models]);
    expect(d.err).not.toMatch(/Maximum call stack/);
    expect(d.code).toBe(0);
    expect(JSON.parse(readFileSync(models, 'utf8'))['load:tote'].src).toBe('deep.glb');
    const c = await runNode([bin, 'assets', 'inspect', file('cycle.glb', cycle)]);
    expect(c.code).toBe(1);
    expect(c.err).toMatch(/cycle in the node tree/);
  }, 60_000);
});

describe('checkModelOptions (regrade 5)', async () => {
  const { checkModelOptions } = await import('../src/assets/index.js');
  it('checks a src, lod src and variants whenever given, and misspelt nested keys', () => {
    expect(checkModelOptions({ src: '' })).toEqual([expect.stringMatching(/^src must be a model file/)]);
    expect(checkModelOptions({ src: 5 })).toEqual([expect.stringMatching(/^src must be a model file .*got 5/)]);
    expect(checkModelOptions({ src: 'a.glb', variants: [5] })).toEqual([expect.stringMatching(/^variants\[0\] must be a model, got 5/)]);
    expect(checkModelOptions({ src: 'a.glb', animation: { clp: 'walk' } })).toEqual(['animation: unknown option "clp" (options: clip, drive, states)']);
    expect(checkModelOptions({ src: 'a.glb', lod: [{ distance: 5, scr: 'b.glb' }] })).toEqual(['lod[0]: unknown option "scr" (options: distance, src)']);
    // No src at all is fine where the caller supplies the object (fitModel); checkSrc makes it required.
    expect(checkModelOptions({ scale: 2 })).toEqual([]);
    expect(checkModelOptions({}, { checkSrc: true })).toEqual([expect.stringMatching(/^src must be a model file/)]);
    expect(checkModelOptions({ src: 'a.glb', lod: [{ distance: 5, src: null }], animation: { clip: 'run' } })).toEqual([]);
  });
});
