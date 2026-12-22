import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

// Node modules through variables: the project has no Node type declarations.
const mod = (m: string) => import(m) as Promise<any>;
const { mkdtempSync, readFileSync, writeFileSync, existsSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');

// The CLI runs the built library (dist/).
const built = distFresh();
const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
const hall = new URL('../examples/ifc/small-hall.ifc', import.meta.url).pathname;
const two = new URL('./fixtures/ifc/two-storey-ifc2x3.ifc', import.meta.url).pathname;
const dir: string = mkdtempSync(join(tmpdir(), 'of3d-ifc-'));
const cli = async (...args: string[]) => {
  const r = await runNode([bin, ...args], { timeout: 55_000 });
  return { code: r.code ?? -1, out: r.out, err: r.err };
};

describe.skipIf(!built)('openflow3d import-ifc', () => {
  it('writes the layout and the backdrop, and import makes a scenario once conveyors are added', async () => {
    const out = join(dir, 'hall.json');
    const glb = join(dir, 'hall.glb');
    const r = await cli('import-ifc', hall, '-o', out, '--backdrop', glb);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/IFC4, millimetres; 1 storey, 8 obstacles, 2 doors \(1 dock door\), 2 zones/);
    expect(r.out).toMatch(/hall\.glb: 5 meshes, 164 triangles/);
    const layout = JSON.parse(readFileSync(out, 'utf8'));
    expect(layout.conveyors).toEqual([]);
    expect(layout.building.zones.map((z: { name: string }) => z.name)).toEqual(['Storage', 'Dispatch']);
    // Points on one line each.
    expect(readFileSync(out, 'utf8')).toMatch(/\[\[7,-0\.1\],\[20,-0\.1\],\[20,0\.1\],\[7,0\.1\]\]/);
    expect(readFileSync(glb).subarray(0, 4).toString()).toBe('glTF');
    // As it is: nothing to simulate yet.
    const empty = await cli('import', out, '-o', join(dir, 's0.json'));
    expect(empty.code).toBe(1);
    expect(empty.err).toMatch(/holds a building from import-ifc; add conveyors and stations/);
    layout.conveyors.push({ points: [[2, 2], [12, 2]] });
    writeFileSync(out, JSON.stringify(layout));
    const made = await cli('import', out, '-o', join(dir, 's.json'));
    expect(made.code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 's.json'), 'utf8')).nodes.some((n: { type: string }) => n.type === 'track')).toBe(true);
  }, 60_000);

  it('moves a model in map coordinates, unless --origin keep', async () => {
    const a = await cli('import-ifc', two, '-o', join(dir, 'two.json'));
    expect(a.code).toBe(0);
    expect(a.out).toMatch(/IFC2X3, metres; 2 storeys, 5 obstacles, 3 doors \(2 dock doors\), 2 zones/);
    expect(a.out).toMatch(/moved by \(-511999, -4099999, 0\) m/);
    expect(existsSync(join(dir, 'two.glb'))).toBe(false);
    const k = await cli('import-ifc', two, '-o', join(dir, 'two-keep.json'), '--origin', 'keep');
    expect(k.code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'two-keep.json'), 'utf8')).building.bounds.min).toEqual([511999.875, 4099999.875]);
  }, 60_000);

  it('refuses bad input with one line naming the problem', async () => {
    expect((await cli('import-ifc', hall)).err).toMatch(/give -o <layout\.json>/);
    expect((await cli('import-ifc', join(dir, 'plan.dxf'), '-o', join(dir, 'x.json'))).err).toMatch(/is not an \.ifc file/);
    expect((await cli('import-ifc', hall, '-o', join(dir, 'x.json'), '--backdrop', join(dir, 'x.gltf'))).err).toMatch(/give a \.glb file/);
    expect((await cli('import-ifc', hall, '-o', join(dir, 'x.json'), '--origin', '1,2')).err).toMatch(/--origin must be auto, keep or x,y,z/);
    expect((await cli('import-ifc', hall, '-o', join(dir, 'x.json'), '--max-triangles', '5')).err).toMatch(/--max-triangles must be a whole number of at least 12/);
    const big = await cli('import-ifc', hall, '-o', join(dir, 'x.json'), '--max-mb', '0.001');
    expect(big.code).toBe(1);
    expect(big.err).toMatch(/over the limit of 0\.0 MiB \(maxBytes\)/);
    expect((await cli('import-ifc', hall, '-o', hall)).err).toMatch(/is the input file/);
    expect((await cli('import', hall, '-o', join(dir, 'x.json'), '--backdrop', 'b.glb')).err).toMatch(/--backdrop does not apply to import/);
  }, 60_000);
});
