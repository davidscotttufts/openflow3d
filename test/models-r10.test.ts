// Round 10, tools findings 5 and 6: `models add` wrote an offset for slots whose model is fitted to a
// unit box, which moved it off its place, and worked out the offset without a rotateY the slot kept.
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const mod = (m: string) => import(m) as Promise<any>;
const { mkdtempSync, writeFileSync, readFileSync } = await mod('node:fs');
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

describe.skipIf(!distFresh())('models add places the model where it is drawn', () => {
  const dir: string = mkdtempSync(join(tmpdir(), 'of3d-r10m-'));
  const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
  // A model off its own origin: x 0 to 1.2 m, z -0.8 to 0 m, base at y 0.
  const off = join(dir, 'off.glb');
  writeFileSync(off, glb(base([0, 0, -0.8], [1.2, 0.5, 0])));
  const add = (slot: string, models: string) => runNode([bin, 'models', 'add', slot, off, '--models', models, '--units', 'm']);

  it('gives no offset to a slot fitted to a unit box, which is recentred anyway', async () => {
    const m = join(dir, 'unit.json');
    for (const slot of ['load:tote', 'aisle.shuttle']) expect((await add(slot, m)).code).toBe(0);
    const written = JSON.parse(readFileSync(m, 'utf8'));
    expect(written['load:tote'].offset).toBeUndefined();
    expect(written['aisle.shuttle'].offset).toBeUndefined();
  });

  it('centres a model on the slot with the rotateY it keeps', async () => {
    const m = join(dir, 'turned.json');
    writeFileSync(m, JSON.stringify({ station: { src: 'old.glb', rotateY: 90 } }));
    expect((await add('station', m)).code).toBe(0);
    const s = JSON.parse(readFileSync(m, 'utf8')).station;
    expect(s.rotateY).toBe(90);
    // Turned 90°, x runs from -0.8 to 0 and z from -1.2 to 0: the offset moves its centre to 0, 0.
    expect(s.offset).toEqual([0.4, 0, 0.6]);
  });

  it('without a turn, the offset is as before', async () => {
    const m = join(dir, 'plain.json');
    expect((await add('station', m)).code).toBe(0);
    expect(JSON.parse(readFileSync(m, 'utf8')).station.offset).toEqual([-0.6, 0, 0.4]);
  });
});
