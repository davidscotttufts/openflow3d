// OpenUSD layout import (openflow3d/usd/import): the strict USDA parser, the
// transform stack, units and axes, composition (references, payloads,
// sublayers, variants) only inside what the caller passed, the limits, USDZ and
// USDC handling, and the round trip from exportAnimatedUSD back to scenario
// nodes, with their kinds and positions.
import { describe, expect, it, vi } from 'vitest';
import { backdropGlb } from '../src/ifc/index.js';
import { exportAnimatedUSD, packUSDZ } from '../src/usd/index.js';
import { USD_IMPORT_LIMITS, UsdImportError, importUsd, type UsdImport } from '../src/usd/import/index.js';
import { nodeAnchor } from '../src/usd/tags.js';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';
import { breathe, runScenarioYielding } from './helpers/yielding.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync, writeFileSync, mkdtempSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');

vi.setConfig({ testTimeout: 60_000 });

const scenario = (f: string) => JSON.parse(readFileSync(new URL(`../examples/scenarios/${f}.json`, import.meta.url), 'utf8'));
const GTP = scenario('goods-to-person'); // an aisle, conveyors, stations
const DC = scenario('distribution-centre'); // a fleet, docks, a sorter

/** A stage around some prims, in metres and Y up unless said. */
const stage = (body: string, meta = 'metersPerUnit = 1\n    upAxis = "Y"') => `#usda 1.0\n(\n    ${meta}\n)\n\n${body}\n`;
const node = (id: string, at = '(0, 0, 0)', extra = '') => `def Xform "${id}" ${extra}{\n    custom string openflow3d:node = "${id}"\n    custom double3 openflow3d:position = ${at}\n}\n`;
const posOf = (r: UsdImport, id: string) => r.layout.nodes.find((n) => n.id === id)?.position;
const close = (a: number[] | undefined, b: number[], eps = 1e-9) => {
  expect(a, 'position').toBeDefined();
  a!.forEach((v, i) => expect(Math.abs(v - b[i]!), `component ${i}: ${v} vs ${b[i]}`).toBeLessThanOrEqual(eps));
};
const cube = (name: string, xform = '', extra = '') => `def Cube "${name}"\n{\n    double size = 2\n${xform}${extra}}\n`;

describe('importUsd: the USDA parser is strict', () => {
  it('reads a layer with comments, strings, dictionaries and every value kind', () => {
    const r = importUsd(
      stage(
        `# a comment
def Xform "World" (
    kind = "assembly"
    customData = { string note = "a \\"quoted\\" word"  dictionary inner = { int n = 3 } double[] list = [1, 2.5e1, -inf] }
    doc = """two
lines"""
)
{
    rel material:binding = </World/Mat>
    token[] names = ["a", 'b']
    asset file = @@@weird@name@@@
    ${node('pick', '(1, 2, 3)').replace(/\n/g, '\n    ')}
}`,
      ),
    );
    expect(r.problems).toEqual([]);
    close(posOf(r, 'pick'), [1, 2, 3]);
  });

  it('names the line and column of what it cannot read', () => {
    const bad = (t: string) => {
      try {
        importUsd(t);
      } catch (e) {
        expect(e).toBeInstanceOf(UsdImportError);
        return `${(e as UsdImportError).code}: ${(e as Error).message}`;
      }
      return 'read';
    };
    expect(bad(stage('def Xform "A"\n{\n    double3 xformOp:translate = (1, 2\n}'))).toMatch(/^syntax: .*line 10, column 1: expected "," or "\)", found "\}"/);
    expect(bad(stage('def Xform "A"\n{\n'))).toMatch(/syntax: .*prim \/A is never closed/);
    expect(bad(stage('def Xform "1A"\n{\n}'))).toMatch(/not a valid prim name/);
    expect(bad(stage('def Xform "A"\n{\n    double x = $\n}'))).toMatch(/unexpected character "\$"/);
    expect(bad(stage('def Xform "A"\n{\n    double x.spline = {}\n}'))).toMatch(/spline animation is not read/);
    expect(bad(stage('oops'))).toMatch(/expected a prim \(def, over or class\)/);
    expect(bad('def Xform "A" {}')).toMatch(/^format: .*starts with "#usda 1.0"/);
    expect(bad('#usda 2.0\ndef Xform "A"\n{\n}\n')).toMatch(/^version: .*version 2.0; version 1.x is read/);
    expect(bad('')).toMatch(/^format: .*empty/);
    expect(bad('ISO-10303-21;\nHEADER;')).toMatch(/IFC .*importIfc/);
  });

  it('refuses keys that could reach an object prototype', () => {
    expect(() => importUsd(stage('def Xform "A" (\n    customData = { string __proto__ = "x" }\n)\n{\n}'))).toThrow(/the key "__proto__" is not allowed/);
    expect(() => importUsd(stage('def Xform "A"\n{\n    custom string constructor = "x"\n}'))).toThrow(/property name "constructor" is not allowed/);
    expect(() => importUsd(stage('def Xform "A"\n{\n}'), { layers: JSON.parse('{"__proto__": "x"}') })).toThrow(/layers: the key "__proto__" is not allowed/);
    // In the JSON a stage carries, as in a scenario file.
    const spec = JSON.stringify(JSON.stringify({ id: 'a', type: 'sink' })).replace('{', '{\\"__proto__\\": {\\"polluted\\": 1}, ');
    const r = importUsd(stage(`def Xform "a"\n{\n    custom string openflow3d:node = "a"\n    custom string openflow3d:spec = ${spec}\n}`));
    expect(r.problems).toContainEqual(expect.objectContaining({ path: '/a', severity: 'error', message: expect.stringMatching(/"__proto__" is not allowed/) }));
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('keeps to its limits: bytes, prims, depth', () => {
    const many = Array.from({ length: 30 }, (_, i) => `def Xform "p${i}"\n{\n}\n`).join('');
    expect(() => importUsd(stage(many), { maxPrims: 20 })).toThrow(expect.objectContaining({ code: 'limit', message: expect.stringMatching(/more than 20 prims \(maxPrims\)/) }));
    const deep = `${'def Xform "d"\n{\n'.repeat(12)}${'}\n'.repeat(12)}`;
    expect(() => importUsd(stage(deep), { maxDepth: 8 })).toThrow(expect.objectContaining({ code: 'limit', message: expect.stringMatching(/nested more than 8 levels deep/) }));
    expect(() => importUsd(stage(`def Xform "A"\n{\n    double[] x = ${'['.repeat(40)}${']'.repeat(40)}\n}`), { maxDepth: 16 })).toThrow(/nested more than 16/);
    expect(() => importUsd(stage(many), { maxBytes: 100 })).toThrow(expect.objectContaining({ code: 'limit', message: expect.stringMatching(/larger than maxBytes/) }));
    expect(USD_IMPORT_LIMITS.maxBytes).toBe(256 * 1024 * 1024);
    expect(() => importUsd(stage(many), { maxPrim: 3 } as never)).toThrow(/unknown option "maxPrim" \(did you mean "maxPrims"\?\)/);
    expect(() => importUsd(5 as never)).toThrow(/give the file as text, a Uint8Array or an ArrayBuffer/);
  });
});

describe('importUsd: transforms, units and axes', () => {
  it('applies xformOps in xformOpOrder, the last first', () => {
    const r = importUsd(
      stage(`def Xform "Parent"
{
    double3 xformOp:translate = (10, 0, 0)
    float xformOp:rotateY = 90
    double3 xformOp:scale = (2, 2, 2)
    uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:rotateY", "xformOp:scale"]
    ${node('a', '(1, 0, 0)')}
}
def Xform "XYZ"
{
    double3 xformOp:rotateXYZ = (90, 0, 90)
    uniform token[] xformOpOrder = ["xformOp:rotateXYZ"]
    ${node('b', '(1, 0, 0)')}
}
def Xform "ZYX"
{
    double3 xformOp:rotateZYX = (90, 0, 90)
    uniform token[] xformOpOrder = ["xformOp:rotateZYX"]
    ${node('c', '(1, 0, 0)')}
}
def Xform "Q"
{
    quatd xformOp:orient = (0.7071067811865476, 0, 0.7071067811865476, 0)
    uniform token[] xformOpOrder = ["xformOp:orient"]
    ${node('d', '(1, 0, 0)')}
}
def Xform "M"
{
    matrix4d xformOp:transform = ( (1, 0, 0, 0), (0, 1, 0, 0), (0, 0, 1, 0), (5, 6, 7, 1) )
    double3 xformOp:translate:pivot = (1, 0, 0)
    uniform token[] xformOpOrder = ["xformOp:transform", "xformOp:translate:pivot", "!invert!xformOp:translate:pivot"]
    ${node('e', '(1, 0, 0)')}
    def Xform "Reset"
    {
        double3 xformOp:translate = (0, 3, 0)
        uniform token[] xformOpOrder = ["!resetXformStack!", "xformOp:translate"]
        ${node('f')}
    }
}`),
    );
    expect(r.problems.filter((p) => !/nested/.test(p.message))).toEqual([]);
    // (1,0,0) scaled to (2,0,0), turned 90° about +y to (0,0,-2), moved to (10,0,-2).
    close(posOf(r, 'a'), [10, 0, -2]);
    // rotateXYZ: about x first (no change), then z: (0,1,0). rotateZYX: about z first (0,1,0), then x: (0,0,1).
    close(posOf(r, 'b'), [0, 1, 0]);
    close(posOf(r, 'c'), [0, 0, 1]);
    // A quaternion is (real, i, j, k): 90° about +y.
    close(posOf(r, 'd'), [0, 0, -1]);
    // A matrix4d is in USD's row-vector form: translation in its last row; a pivot and its inverse cancel.
    close(posOf(r, 'e'), [6, 6, 7]);
    // !resetXformStack! drops the parents' transforms.
    close(posOf(r, 'f'), [0, 3, 0]);
  });

  it('reports ops it cannot apply, and ops without an xformOpOrder', () => {
    const r = importUsd(
      stage(`def Xform "A"
{
    double3 xformOp:translate = (1, 0, 0)
    uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:rotateY"]
}
def Xform "B"
{
    double3 xformOp:translate = (1, 0, 0)
}
def Xform "C"
{
    double3 xformOp:shear = (1, 0, 0)
    uniform token[] xformOpOrder = ["xformOp:shear"]
}`),
    );
    expect(r.problems).toEqual([
      { path: '/A', severity: 'error', message: 'xformOpOrder names xformOp:rotateY, which has no value; it is left out' },
      { path: '/B', severity: 'warning', message: 'has xformOp attributes but no xformOpOrder, so (as in USD) they are not applied' },
      { path: '/C', severity: 'error', message: 'xformOp:shear (double3) is not an xformOp that is read, or its value has the wrong shape; it is left out' },
    ]);
  });

  it('turns a Z-up stage in centimetres into metres, y up, with the plan kept', () => {
    const r = importUsd(stage(node('a', '(100, 200, 50)'), 'metersPerUnit = 0.01\n    upAxis = "Z"'));
    expect(r.stage).toMatchObject({ upAxis: 'Z', metersPerUnit: 0.01, format: 'usda', version: '1.0' });
    // USD (x, y, z) z-up → world (x, z, −y); plan [x, −z] = USD [x, y].
    close(posOf(r, 'a'), [1, 0.5, -2]);
    expect(r.layout.nodes[0]!.plan).toEqual([1, 2]);
    const unset = importUsd(`#usda 1.0\n${node('a', '(100, 0, 0)')}`);
    expect(unset.stage.metersPerUnit).toBe(0.01);
    expect(unset.problems[0]!.message).toMatch(/doesn't set metersPerUnit: read in centimetres/);
    close(posOf(unset, 'a'), [1, 0, 0]);
  });
});

describe('importUsd: composition, only inside what was passed', () => {
  const shapeClass = `class "Protos"\n{\n    def Xform "box"\n    {\n        def Mesh "mesh"\n        {\n            int[] faceVertexCounts = [3, 3]\n            int[] faceVertexIndices = [0, 1, 2, 0, 2, 3]\n            point3f[] points = [(0, 0, 0), (1, 0, 0), (1, 0, 1), (0, 0, 1)]\n        }\n    }\n}\n`;
  const placed = (i: number, x: number) => `    def Xform "rack_${i}" (\n        instanceable = true\n        prepend references = </Protos/box>\n    )\n    {\n        double3 xformOp:translate = (${x}, 0, 0)\n        uniform token[] xformOpOrder = ["xformOp:translate"]\n        color3f[] primvars:displayColor = [(1, 0, 0)]\n    }\n`;

  it('follows internal references and keeps a shape used many times as instances', () => {
    const text = stage(`${shapeClass}def Xform "World"\n{\n${[0, 1, 2].map((i) => placed(i, i * 2)).join('')}}`);
    const r = importUsd(text);
    expect(r.problems).toEqual([]);
    expect(r.references.filter((x) => x.followed)).toHaveLength(3);
    const m = r.backdrop!.meshes;
    expect(m).toHaveLength(1);
    expect(m[0]!.instances!.length).toBe(3 * 16);
    expect(m[0]!.kind).toBe('rack');
    expect(m[0]!.color).toEqual([1, 0, 0]);
    expect(r.counts).toMatchObject({ meshes: 3, triangles: 6 });
    expect(r.backdrop!.bounds).toEqual({ min: [0, 0, 0], max: [5, 0, 1] });
    // Racks are plan obstacles: their footprints.
    expect(r.layout.building.obstacles.map((o) => o.outlines[0])).toEqual([
      [[0, -1], [1, -1], [1, 0], [0, 0]],
      [[2, -1], [3, -1], [3, 0], [2, 0]],
      [[4, -1], [5, -1], [5, 0], [4, 0]],
    ]);
    // Merged instead when asked.
    const flat = importUsd(text, { instancing: false });
    expect(flat.backdrop!.meshes).toHaveLength(1);
    expect(flat.backdrop!.meshes[0]!.instances).toBeUndefined();
    expect(flat.backdrop!.meshes[0]!.positions.length).toBe(6 * 9);
    // backdropGlb from openflow3d/ifc writes it.
    expect(new TextDecoder().decode(backdropGlb(r.backdrop!).subarray(0, 4))).toBe('glTF');
  });

  it('reports references to other files and follows them only when passed', () => {
    const text = stage(`def Xform "World"\n{\n    def "ShelfPart" (\n        references = @parts.usda@</Shelf>\n    )\n    {\n    }\n    def Xform "Web" (\n        payload = @https://example.invalid/x.usda@\n    )\n    {\n    }\n}`);
    const r = importUsd(text);
    expect(r.references).toEqual([
      { prim: '/World/ShelfPart', kind: 'reference', asset: 'parts.usda', target: '/Shelf', followed: false, why: 'not passed in layers; no other file is opened' },
      { prim: '/World/Web', kind: 'payload', asset: 'https://example.invalid/x.usda', followed: false, why: 'a URL or resolver path; nothing is fetched' },
    ]);
    expect(r.problems.map((p) => p.path)).toEqual(['/World/ShelfPart', '/World/Web']);
    expect(r.backdrop!.meshes).toEqual([]);
    const parts = stage(cube('Shelf'));
    const passed = importUsd(text, { layers: { 'parts.usda': parts } });
    expect(passed.references[0]!.followed).toBe(true);
    expect(passed.stage.layers).toEqual(['root.usda', 'layers:parts.usda']);
    expect(passed.backdrop!.meshes[0]!.kind).toBe('rack');
    expect(passed.counts.triangles).toBe(12);
  });

  it('reads sublayers and references inside a USDZ package, and refuses names that leave it', () => {
    const rootLayer = stage(`def Xform "World" (\n    references = @parts/shelf.usda@\n)\n{\n}`, 'metersPerUnit = 1\n    subLayers = [@walls.usda@]');
    const walls = stage(`def Xform "Walls"\n{\n    ${cube('wall_north', '    double3 xformOp:translate = (0, 1, 0)\n    uniform token[] xformOpOrder = ["xformOp:translate"]\n')}}`);
    const shelf = `#usda 1.0\n(\n    defaultPrim = "Shelf"\n)\ndef Xform "Shelf"\n{\n${cube('rack')}}\n${cube('Unused')}`;
    const pkg = packUSDZ([
      ['scene.usda', rootLayer],
      ['walls.usda', walls],
      ['parts/shelf.usda', shelf],
    ]);
    const r = importUsd(pkg);
    expect(r.stage.format).toBe('usdz');
    expect(r.stage.layers).toEqual(['scene.usda', 'walls.usda', 'parts/shelf.usda']);
    expect(r.references.map((x) => [x.kind, x.followed])).toEqual([
      ['subLayer', true],
      ['reference', true],
    ]);
    expect(r.layout.building.obstacles.map((o) => [o.id, o.kind, o.bottom, o.top])).toEqual([
      ['/World/rack', 'rack', -1, 1],
      ['/Walls/wall_north', 'wall', 0, 2],
    ]);
    // A name with .. in a package is refused before anything is read.
    const evil = packUSDZ([['scene.usda', rootLayer]]);
    const at = new TextDecoder('latin1').decode(evil).lastIndexOf('scene.usda');
    evil.set(new TextEncoder().encode('../ne.usda'), at);
    expect(() => importUsd(evil)).toThrow(expect.objectContaining({ code: 'package', message: expect.stringMatching(/would leave the package/) }));
    // A reference that climbs out of the package is not followed.
    const climb = importUsd(packUSDZ([['a/scene.usda', stage('def Xform "X" (\n    references = @../../etc/x.usda@\n)\n{\n}')]]));
    expect(climb.references[0]).toMatchObject({ followed: false, why: 'not in the package or in layers' });
  });

  it('stops cycles, and applies the selected variant', () => {
    const r = importUsd(
      stage(`def Xform "A" (
    references = </B>
)
{
}
def Xform "B" (
    references = </A>
)
{
}
def Xform "Shelf" (
    variants = { string size = "tall" }
    prepend variantSets = "size"
)
{
    variantSet "size" = {
        "short" {
            ${cube('rack', '', '    double xformOp:translate = 1\n')}
        }
        "tall" {
            ${cube('rack')}
        }
    }
}`),
    );
    expect(r.problems.filter((p) => /cycle/.test(p.message)).length).toBeGreaterThan(0);
    expect(r.backdrop!.meshes).toHaveLength(1);
    expect(r.counts.triangles).toBe(12);
  });
});

describe('importUsd: meshes, loads and what is left out', () => {
  it('reports a broken mesh with its path and leaves it out', () => {
    const r = importUsd(stage(`def Mesh "bad"\n{\n    int[] faceVertexCounts = [3]\n    int[] faceVertexIndices = [0, 1, 7]\n    point3f[] points = [(0, 0, 0), (1, 0, 0), (1, 1, 0)]\n}\ndef Mesh "short"\n{\n    int[] faceVertexCounts = [4]\n    int[] faceVertexIndices = [0, 1, 2]\n    point3f[] points = [(0, 0, 0), (1, 0, 0), (1, 1, 0)]\n}`));
    expect(r.problems).toEqual([
      { path: '/bad', severity: 'error', message: 'faceVertexIndices has 7, outside the 3 points: mesh left out' },
      { path: '/short', severity: 'error', message: 'faceVertexCounts add up to 4 but there are 3 faceVertexIndices: mesh left out' },
    ]);
    expect(r.backdrop!.meshes).toEqual([]);
  });

  it('leaves out loads, animated meshes, invisible prims and guides; keeps to the triangle budget', () => {
    const r = importUsd(
      stage(`def Xform "World"
{
    def Cube "load_1"
    {
        custom int openflow3d:id = 1
    }
    def Cube "moving"
    {
        double3 xformOp:translate.timeSamples = { 0: (0, 0, 0), 10: (5, 0, 0) }
        uniform token[] xformOpOrder = ["xformOp:translate"]
    }
    def Cube "parked"
    {
        double3 xformOp:translate.timeSamples = { 0: (3, 0, 0) }
        uniform token[] xformOpOrder = ["xformOp:translate"]
    }
    def Cube "hidden"
    {
        token visibility = "invisible"
    }
    def Cube "helper"
    {
        uniform token purpose = "guide"
    }
    def Cube "off" (
        active = false
    )
    {
    }
}`),
    );
    expect(r.counts).toMatchObject({ loads: 1, animated: 1, triangles: 12 });
    expect(r.backdrop!.bounds).toEqual({ min: [2, -1, -1], max: [4, 1, 1] });
    const tight = importUsd(stage(`${cube('a')}${cube('b')}`), { maxTriangles: 20 });
    expect(tight.counts.triangles).toBe(12);
    expect(tight.problems).toContainEqual({ path: '/', severity: 'error', message: '1 mesh left out of the backdrop: over maxTriangles (20)' });
    expect(importUsd(stage(cube('a')), { backdrop: false }).backdrop).toBeUndefined();
  });
});

describe('importUsd: USDZ and USDC', () => {
  it('refuses binary USDC with the usdcat command that converts it', () => {
    const crate = new TextEncoder().encode('PXR-USDC\0\0\0\0\0\0\0\0');
    expect(() => importUsd(crate)).toThrow(expect.objectContaining({ code: 'usdc', message: expect.stringMatching(/usdcat in\.usdc -o out\.usda/) }));
    expect(() => importUsd(packUSDZ([['scene.usdc', crate]]))).toThrow(expect.objectContaining({ code: 'usdc', message: expect.stringMatching(/usdcat --flatten in\.usdz -o out\.usda/) }));
    expect(() => importUsd(packUSDZ([['scene.usd', new Uint8Array([1, 2, 3])]]))).toThrow(expect.objectContaining({ code: 'format', message: expect.stringMatching(/not a USDA layer/) }));
  });

  it('refuses a damaged or compressed package', () => {
    const pkg = packUSDZ([['scene.usda', stage(cube('a'))]]);
    // Cut short: no directory at the end.
    expect(() => importUsd(pkg.subarray(0, 40))).toThrow(expect.objectContaining({ code: 'package' }));
    const flip = pkg.slice();
    flip[150] = flip[150]! ^ 1; // a byte of the stage: its checksum fails
    expect(() => importUsd(flip)).toThrow(/fails its checksum/);
    const deflated = pkg.slice();
    // Mark the entry deflated (method 8) in the central directory.
    const dv = new DataView(deflated.buffer);
    let cd = 0;
    for (let i = deflated.length - 22; i >= 0; i--) if (dv.getUint32(i, true) === 0x06054b50) cd = dv.getUint32(i + 16, true);
    dv.setUint16(cd + 10, 8, true);
    expect(() => importUsd(deflated)).toThrow(/compressed \(USDZ files are stored uncompressed\)/);
  });
});

describe('importUsd: the round trip from exportAnimatedUSD', () => {
  const kpis = async (spec: object) => {
    const { sim, built } = await runScenarioYielding(spec, { duration: 600 });
    return built.kpis.map((k) => [k.name, k.value(sim)]);
  };

  for (const [name, spec] of [
    ['goods-to-person', GTP],
    ['distribution-centre', DC],
  ] as const) {
    it(`${name}: scenario: true gives the scenario back, node for node, with the same results`, async () => {
      const film = exportAnimatedUSD(spec, { end: 3, fps: 2, scenario: true });
      await breathe();
      const r = importUsd(film.usda);
      expect(r.problems).toEqual([]);
      expect(r.stage.generator).toBe('openflow3d animated export');
      expect(r.scenario).toEqual(spec);
      expect(r.scenario!.nodes.map((n) => n.id)).toEqual(spec.nodes.map((n: { id: string }) => n.id));
      expect(await kpis(r.scenario!)).toEqual(await kpis(spec));
      // Every node, with its type and where it stands.
      expect(r.layout.nodes.map((n) => n.id).sort()).toEqual(spec.nodes.map((n: { id: string }) => n.id).sort());
      for (const n of spec.nodes) {
        const got = r.layout.nodes.find((x) => x.id === n.id)!;
        expect(got.type).toBe(n.type);
        const at = nodeAnchor(n);
        if (at) close(got.position, at, 0);
      }
      // The geometry the scenario redraws is not in the backdrop as well.
      expect(r.backdrop!.meshes).toEqual([]);
      // As a USDZ package too.
      expect(importUsd(packUSDZ([['scene.usda', film.usda]])).scenario).toEqual(spec);
    });

    it(`${name}: the default export gives every drawn node's type and position, within the precision`, () => {
      const film = exportAnimatedUSD(spec, { end: 3, fps: 2, precision: 3 });
      const r = importUsd(film.usda);
      expect(r.scenario).toBeUndefined();
      expect(r.layout.nodes.length).toBeGreaterThan(10);
      for (const got of r.layout.nodes) {
        const n = spec.nodes.find((x: { id: string }) => x.id === got.id);
        expect(got.type).toBe(n.type);
        const at = nodeAnchor(n);
        if (!at) continue;
        expect(got.from).toBe('position');
        close(got.position, at, 0.0005);
      }
      // The still layout is the backdrop; moving parts are left out.
      expect(r.counts.triangles).toBeGreaterThan(1000);
      expect(r.counts.animated).toBeGreaterThan(0);
    });
  }

  it('a node moved and turned in a USD tool moves in the scenario', () => {
    const film = exportAnimatedUSD(GTP, { end: 1, fps: 1, scenario: true });
    // Move the station prim 2 m along x and turn it a quarter about +y, as a USD editor would.
    const moved = film.usda.replace(
      /(def Xform "pick1"\n {8}\{\n)/,
      '$1        double3 xformOp:translate = (2, 0, 0)\n        float xformOp:rotateY = 90\n        uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:rotateY"]\n',
    );
    expect(moved).not.toBe(film.usda);
    const r = importUsd(moved);
    const before = GTP.nodes.find((n: { id: string }) => n.id === 'pick1');
    const after = r.scenario!.nodes.find((n) => n.id === 'pick1') as typeof before;
    // +90° about +y takes +x to −z: (x, y, z) → (z, y, −x), then 2 m along x. compose's turn is the other way round (−90).
    const [x, y, z] = before.position;
    expect(after.position).toEqual([z + 2, y, -x]);
    expect(after.yaw).toBe((before.yaw ?? 0) - 90);
    expect(r.layout.nodes.find((n) => n.id === 'pick1')!.position).toEqual([z + 2, y, -x]);
    expect(r.layout.stations.find((s) => s.id === 'pick1')!.at).toEqual([z + 2, x]);
    // Everything else is as it was.
    expect(r.scenario!.nodes.filter((n) => n.id !== 'pick1')).toEqual(GTP.nodes.filter((n: { id: string }) => n.id !== 'pick1'));
    // A tilt is reported, and only the floor part applied.
    const tilted = film.usda.replace(/(def Xform "pick1"\n {8}\{\n)/, '$1        float xformOp:rotateX = 30\n        uniform token[] xformOpOrder = ["xformOp:rotateX"]\n');
    const t = importUsd(tilted);
    expect(t.problems).toContainEqual(expect.objectContaining({ path: '/World/Layout/pick1', message: expect.stringMatching(/tilted or scaled/) }));
    expect((t.scenario!.nodes.find((n) => n.id === 'pick1') as typeof before).position).toEqual(before.position);
  });

  it('the exporter carries the scenario of a Timeline from scenarioTimeline, refuses other Timelines, and checks the option', async () => {
    const { Simulation, Timeline, scenarioTimeline } = await import('../src/core/index.js');
    expect(importUsd(exportAnimatedUSD(scenarioTimeline(GTP), { end: 1, fps: 1, scenario: true }).usda).scenario).toEqual(GTP);
    const bare = new Timeline((sim: InstanceType<typeof Simulation>) => sim);
    expect(() => exportAnimatedUSD(bare, { end: 1, scenario: true })).toThrow(/scenario: true needs the scenario: give the scenario itself, or a Timeline from scenarioTimeline/);
    expect(() => exportAnimatedUSD(GTP, { end: 1, scenario: 'yes' as never })).toThrow(/scenario must be true or false/);
    // Without it the stage holds no specs.
    expect(exportAnimatedUSD(GTP, { end: 1, fps: 1 }).usda).not.toMatch(/openflow3d:spec|openflow3dScenario/);
  });
});

describe.skipIf(!distFresh())('openflow3d import-usd', () => {
  const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
  const gtp = new URL('../examples/scenarios/goods-to-person.json', import.meta.url).pathname;
  const dir: string = mkdtempSync(join(tmpdir(), 'of3d-usdimp-'));
  const cli = (...a: string[]) => runNode([bin, ...a], { timeout: 55_000 });

  it('usd --embed-scenario, then import-usd --scenario gives the scenario back', async () => {
    const usdz = join(dir, 'gtp.usdz');
    expect((await cli('usd', gtp, '--animate', '--end', '2', '--fps', '2', '--embed-scenario', '-o', usdz)).code).toBe(0);
    const r = await cli('import-usd', usdz, '-o', join(dir, 'layout.json'), '--scenario', join(dir, 's.json'), '--backdrop', join(dir, 'b.glb'));
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/layout\.json: USDZ, Y-up, 1 m per unit; 18 nodes \(18 placed\), 14 conveyors, 3 stations, 0 obstacles/);
    expect(JSON.parse(readFileSync(join(dir, 's.json'), 'utf8'))).toEqual(GTP);
    // The layout runs through import (its conveyors and stations).
    const s2 = await cli('import', join(dir, 'layout.json'), '-o', join(dir, 's2.json'));
    expect(s2.code, s2.err).toBe(0);
  });

  it('says how to convert a binary file, and when there is no scenario', async () => {
    const crate = join(dir, 'x.usdc');
    writeFileSync(crate, 'PXR-USDC\0\0\0\0');
    const c = await cli('import-usd', crate, '-o', join(dir, 'x.json'));
    expect(c.code).toBe(1);
    expect(c.err).toMatch(/usdcat in\.usdc -o out\.usda/);
    const plain = join(dir, 'plain.usda');
    expect((await cli('usd', gtp, '--animate', '--end', '1', '--fps', '1', '-o', plain)).code).toBe(0);
    const p = await cli('import-usd', plain, '-o', join(dir, 'p.json'), '--scenario', join(dir, 'ps.json'));
    expect(p.code).toBe(1);
    expect(p.err).toMatch(/carries no scenario \(export it with .*--embed-scenario/);
    expect((await cli('import-usd', join(dir, 'x.step'), '-o', join(dir, 'y.json'))).err).toMatch(/not a \.usda, \.usdz or \.usd file/);
  });
});
