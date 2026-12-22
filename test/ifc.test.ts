import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { backdropGlb, backdropObject, buildingIssues, importIfc, IfcReaderMissingError, WEB_IFC_VERSION, type IfcImport } from '../src/ifc/index.js';
import { setWebIfcImporter } from '../src/ifc/load.js';
import { sliceOutlines, convexHull, polygonArea } from '../src/ifc/outline.js';
import { buildBackdrop, type Piece, type SourceGeometry } from '../src/ifc/backdrop.js';
import { layoutToScenario } from '../src/scenario/layout.js';
import type { ScenarioSpec } from '../src/scenario/spec.js';

// Node modules through variables: the project has no Node type declarations.
const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');

// Two invented models, written by hand: a 20 m x 10 m hall in millimetres (IFC4), and a
// two-storey 30 m x 12 m hall in metres placed in map coordinates (IFC2x3).
const hallText: string = readFileSync(new URL('../examples/ifc/small-hall.ifc', import.meta.url), 'utf8');
const twoText: string = readFileSync(new URL('./fixtures/ifc/two-storey-ifc2x3.ifc', import.meta.url), 'utf8');

const hall = await importIfc(hallText);
const two = await importIfc(twoText);

const byName = <T extends { name?: string }>(list: T[], name: string): T => {
  const x = list.find((i) => i.name === name);
  if (!x) throw new Error(`no ${name} in ${list.map((i) => i.name).join(', ')}`);
  return x;
};
const box = (outline: [number, number][]) => {
  const xs = outline.map((p) => p[0]);
  const ys = outline.map((p) => p[1]);
  return { min: [Math.min(...xs), Math.min(...ys)], max: [Math.max(...xs), Math.max(...ys)] };
};

describe('importIfc: units, axes and geometry', () => {
  it('reads an IFC4 file in millimetres as metres', () => {
    expect(hall.schema).toBe('IFC4');
    expect(hall.unit).toEqual({ name: 'millimetre', metres: 0.001 });
    expect(hall.offset).toEqual([0, 0, 0]);
    const b = hall.layout.building;
    expect(b.bounds).toEqual({ min: [-0.1, -0.1], max: [20.1, 10.1] });
    const col = byName(b.obstacles, 'Column A2');
    expect(col.kind).toBe('column');
    expect(box(col.outlines[0]!)).toEqual({ min: [6.8, 4.8], max: [7.2, 5.2] });
    expect([col.bottom, col.top]).toEqual([0, 6]);
    expect(hall.counts).toEqual({ elements: 11, spaces: 2, doors: 2, triangles: 164 });
  });

  it('keeps the plan as the file has it (IFC is z up): file y is plan y, and up in 3D', () => {
    const b = hall.layout.building;
    // The north wall is at file y = 10 m, the west wall at x = 0.
    expect(box(byName(b.obstacles, 'Wall north').outlines[0]!)).toEqual({ min: [0, 9.9], max: [20, 10.1] });
    expect(box(byName(b.obstacles, 'Wall west').outlines[0]!)).toEqual({ min: [-0.1, 0], max: [0.1, 10] });
    // The backdrop is y up, with the file's y as -z: walls 6 m high, the slab 0.2 m below the floor.
    const bd = hall.backdrop!;
    const r = (v: number[]) => v.map((x) => Math.round(x * 1000) / 1000);
    expect(r(bd.bounds.min)).toEqual([-0.1, -0.2, -10.1]);
    expect(r(bd.bounds.max)).toEqual([20.1, 6, 0.1]);
  });

  it('turns the plan into a scenario the way layoutToScenario turns a layout (plan y to world -z)', () => {
    const north = byName(hall.layout.building.obstacles, 'Wall north');
    const wall = hall.backdrop!.meshes.find((m) => m.kind === 'wall')!;
    // Some wall vertex is at world z = -10.1 (plan y = 10.1), none at +10.1.
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 2; i < wall.positions.length; i += 3) {
      minZ = Math.min(minZ, wall.positions[i]!);
      maxZ = Math.max(maxZ, wall.positions[i]!);
    }
    expect(minZ).toBeCloseTo(-Math.max(...north.outlines[0]!.map((p) => p[1])), 5);
    expect(maxZ).toBeCloseTo(0.1, 5);
  });

  it('reads IFC2x3 in metres, and moves a model in map coordinates near the origin', () => {
    expect(two.schema).toBe('IFC2X3');
    expect(two.unit).toEqual({ name: 'metre', metres: 1 });
    // The site is at (512000, 4100000) and the walls stick out 0.125 m: the origin moves to the metre below.
    expect(two.offset).toEqual([511999, 4099999, 0]);
    expect(two.warnings.some((w) => /km from the file's origin/.test(w))).toBe(true);
    expect(two.layout.building.bounds).toEqual({ min: [0.875, 0.875], max: [31.125, 13.125] });
    expect(two.georeference).toEqual({ latitude: 40.5, longitude: -3.25, elevation: 120 });
    expect(hall.georeference).toMatchObject({ eastings: 500000, northings: 4000000, height: 12.5, rotation: 0, scale: 1, crs: 'Invented grid' });
  });

  it("origin 'keep' and an explicit origin", async () => {
    const keep = await importIfc(twoText, { origin: 'keep', backdrop: false });
    expect(keep.offset).toEqual([0, 0, 0]);
    expect(keep.layout.building.bounds.min).toEqual([511999.875, 4099999.875]);
    // Map coordinates keep their millimetres (the geometry is not squeezed into 32-bit floats).
    expect(box(byName(keep.layout.building.obstacles, 'Shelving unit').outlines[0]!)).toEqual({ min: [512004, 4100008.7], max: [512006, 4100009.3] });
    const at = await importIfc(twoText, { origin: [512000, 4100000, 0], backdrop: false });
    expect(at.layout.building.bounds.min).toEqual([-0.125, -0.125]);
  });

  it('applies the file unit: the same model in millimetres or feet comes out 1000 times or 3.28 times smaller', async () => {
    const mmText = twoText.replace('#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);');
    const small = await importIfc(mmText, { backdrop: false, origin: 'keep' });
    expect(small.unit.metres).toBe(0.001);
    // 4100 km of millimetres is 4.1 km: not far enough to move.
    expect(small.offset).toEqual([0, 0, 0]);
    // 511.999875 m, rounded to the millimetre like every plan coordinate.
    expect(small.layout.building.bounds.min[0]).toBe(512);
    const door = byName(small.layout.building.doors, 'D-101');
    expect(door.width).toBeCloseTo(0.003, 6); // OverallWidth 2.8 mm, rounded to the millimetre
    const ftText = twoText.replace(
      '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      "#2=IFCCONVERSIONBASEDUNIT(#90,.LENGTHUNIT.,'FOOT',#91);\n#90=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n#91=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#92);\n#92=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
    );
    const ft = await importIfc(ftText, { backdrop: false, origin: 'keep' });
    expect(ft.unit).toEqual({ name: 'foot', metres: 0.3048 });
    expect(byName(ft.layout.building.doors, 'D-103').width).toBeCloseTo(0.305, 3);
    expect(ft.layout.building.storeys.map((s) => s.elevation)).toEqual([0, 1.219]);
  });
});

describe('importIfc: the building plan', () => {
  it('cuts walls at door height, so a wall with a door comes out in pieces', () => {
    const south = byName(hall.layout.building.obstacles, 'Wall south');
    expect(south.outlines.map(box).sort((a, b) => a.min[0]! - b.min[0]!)).toEqual([
      { min: [0, -0.1], max: [4, 0.1] },
      { min: [7, -0.1], max: [20, 0.1] },
    ]);
    // Two walls of one type share a shape id in the file, but only one has a door cut in it.
    expect(byName(hall.layout.building.obstacles, 'Wall north').outlines).toHaveLength(1);
  });

  it('finds racks by name and leaves out what hangs from the roof', () => {
    expect(hall.layout.building.obstacles.filter((o) => o.kind === 'rack').map((o) => o.name)).toEqual(['Pallet rack 1', 'Pallet rack 2']);
    const names = two.layout.building.obstacles.map((o) => o.name);
    expect(byName(two.layout.building.obstacles, 'Shelving unit').kind).toBe('rack');
    expect(names).not.toContain('Light fitting');
    // Slabs and doors are not obstacles.
    expect(hall.layout.building.obstacles.map((o) => o.kind).sort()).toEqual(['column', 'column', 'rack', 'rack', 'wall', 'wall', 'wall', 'wall']);
  });

  it('turns spaces into zones with names, outlines, areas and storeys', () => {
    const z = hall.layout.building.zones;
    expect(z.map((x) => [x.name, x.number])).toEqual([
      ['Storage', 'S1'],
      ['Dispatch', 'S2'],
    ]);
    const dispatch = byName(z, 'Dispatch');
    // The five-sided room keeps its shape (not its box).
    expect(dispatch.outline).toHaveLength(5);
    expect(new Set(dispatch.outline.map((p) => p.join(',')))).toEqual(new Set(['14,0.1', '19.9,0.1', '19.9,9.9', '16,9.9', '14,7']));
    expect(dispatch.area).toBeCloseTo(5.9 * 9.8 - (2 * 2.9) / 2, 2);
    expect(dispatch.height).toBe(5);
    const office = byName(two.layout.building.zones, 'Office');
    expect(office.floor).toBe(4);
    expect(office.storey).toBe(two.layout.building.storeys[1]!.id);
    expect(two.layout.building.storeys).toEqual([
      { id: '2Bbbbbbbbbbbbbbbbbbb04', name: 'Ground floor', elevation: 0 },
      { id: '2Bbbbbbbbbbbbbbbbbbb05', name: 'Upper floor', elevation: 4 },
    ]);
  });

  it('finds doors, their size and facing, and dock doors by operation, type name and size', () => {
    const d1 = byName(hall.layout.building.doors, 'Door D1');
    expect(d1).toMatchObject({ at: [5.5, 0], along: [1, 0], outward: [0, -1], width: 3, height: 3.5, sill: 0, operation: 'ROLLINGUP', dock: true, dockBy: 'operation' });
    const d2 = byName(hall.layout.building.doors, 'Door D2');
    expect(d2).toMatchObject({ at: [20, 2.45], along: [0, 1], outward: [1, 0], width: 0.9, height: 2.1, dock: false });
    expect(d2.dockBy).toBeUndefined();
    const doors = two.layout.building.doors;
    expect(byName(doors, 'D-101')).toMatchObject({ type: 'Dock leveller door', dock: true, dockBy: 'name', width: 2.8, height: 3 });
    // No size attributes: the gate's size is its shape's.
    expect(byName(doors, 'Gate')).toMatchObject({ dock: true, dockBy: 'size', width: 3.2, height: 4, at: [22.6, 1], outward: [0, -1] });
    expect(byName(doors, 'D-103')).toMatchObject({ dock: false, operation: 'SINGLE_SWING_LEFT', type: 'Single leaf', outward: [-1, 0] });
  });

  it('dock door rules can be changed', async () => {
    const r = await importIfc(twoText, { backdrop: false, dockDoors: { names: /^$/, minWidth: 3.5 } });
    expect(r.layout.building.doors.map((d) => d.dock)).toEqual([false, false, false]);
    const wide = await importIfc(hallText, { backdrop: false, dockDoors: { rollingMinWidth: 5 } });
    expect(byName(wide.layout.building.doors, 'Door D1')).toMatchObject({ dock: true, dockBy: 'size' });
  });

  it('gives the same output for the same file, and a layout layoutToScenario takes once conveyors are added', async () => {
    const again = await importIfc(hallText);
    expect(JSON.stringify(again.layout)).toBe(JSON.stringify(hall.layout));
    expect(backdropGlb(again.backdrop!)).toEqual(backdropGlb(hall.backdrop!));
    const { building, ...rest } = again.layout;
    expect(building.obstacles.length).toBe(8);
    const layout = { ...rest, conveyors: [{ points: [[2, 2], [12, 2]] as [number, number][] }] };
    expect(layoutToScenario(layout).nodes.some((n) => n.type === 'track')).toBe(true);
  });
});

describe('importIfc: backdrop', () => {
  it('merges by kind and colour, and places a shape used twice as instances', () => {
    const bd = hall.backdrop!;
    expect(bd.meshes.map((m) => [m.kind, m.instances ? m.instances.length / 16 : 0])).toEqual([
      ['wall', 0],
      ['slab', 0],
      ['door', 0],
      ['column', 2],
      ['rack', 2],
    ]);
    const rack = bd.meshes.find((m) => m.kind === 'rack')!;
    // Unit scale baked into the shape: a 2.7 m rack, placed by plain moves.
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < rack.positions.length; i += 3) {
      lo = Math.min(lo, rack.positions[i]!);
      hi = Math.max(hi, rack.positions[i]!);
    }
    expect(hi - lo).toBeCloseTo(2.7, 5);
    expect(Array.from(rack.instances!.subarray(12, 15), (v) => Math.round(v * 1000) / 1000)).toEqual([3, 2, -7]);
    expect(bd.triangles).toBe(164);
    // Roofs are left out by default; kinds picks.
    expect(hall.backdrop!.meshes.some((m) => m.kind === 'roof')).toBe(false);
  });

  it('keeps to the triangle budget: boxes first, then leaves out the least important kinds', async () => {
    // 164 triangles; the two walls with doors in them have 28 each, a box has 12.
    const boxed = await importIfc(hallText, { backdropOptions: { maxTriangles: 140 } });
    const b = boxed.backdrop!;
    expect(b.triangles).toBe(132);
    expect(b.boxed).toBe(2);
    expect(b.sourceTriangles).toBe(164);
    expect(b.boxed).toBeGreaterThan(0);
    expect(b.dropped).toBe(0);
    expect(boxed.warnings.some((w) => /maxTriangles/.test(w))).toBe(true);
    const tiny = await importIfc(hallText, { backdropOptions: { maxTriangles: 40 } });
    expect(tiny.backdrop!.triangles).toBeLessThanOrEqual(40);
    expect(tiny.backdrop!.dropped).toBeGreaterThan(0);
    // Walls go last.
    expect(tiny.backdrop!.meshes.map((m) => m.kind)).toContain('wall');
    expect(tiny.backdrop!.meshes.map((m) => m.kind)).not.toContain('door');
    const only = await importIfc(hallText, { backdropOptions: { kinds: ['wall'], instancing: false } });
    expect(only.backdrop!.meshes.map((m) => m.kind)).toEqual(['wall']);
  });

  it('puts back what fits after leaving out a large group', () => {
    // A unit cube (12 triangles), as a wall, a door and 100 copies of one column.
    const cube = (id: number): SourceGeometry => {
      const b = hall.backdrop!.meshes.find((m) => m.kind === 'column')!;
      return { id, positions: b.positions, normals: b.normals, indices: b.indices };
    };
    const at = (x: number) => Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1]);
    const col = cube(1);
    const pieces: Piece[] = [
      { element: 1, kind: 'wall', geometry: cube(2), matrix: at(0) },
      { element: 2, kind: 'door', geometry: cube(3), matrix: at(1) },
      ...Array.from({ length: 100 }, (_, k): Piece => ({ element: 10 + k, kind: 'column', geometry: col, matrix: at(2 + k) })),
    ];
    const b = buildBackdrop(pieces, [0, 0, 0], { maxTriangles: 100 }, String);
    // The door is left out first, then the columns (1200 triangles); the door then fits again.
    expect(b.meshes.map((m) => m.kind)).toEqual(['wall', 'door']);
    expect([b.triangles, b.dropped]).toEqual([24, 100]);
  });

  it('writes a .glb whose instances share one mesh', () => {
    const glb = backdropGlb(hall.backdrop!);
    const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
    expect(dv.getUint32(0, true)).toBe(0x46546c67);
    expect(dv.getUint32(8, true)).toBe(glb.byteLength);
    const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + dv.getUint32(12, true))));
    expect(json.meshes).toHaveLength(5);
    expect(json.nodes).toHaveLength(3 + 2 + 2);
    expect(json.nodes.filter((n: { mesh: number }) => n.mesh === 4)).toHaveLength(2);
  });

  it('builds three.js objects with the THREE passed in', () => {
    const g = backdropObject(hall.backdrop!, THREE);
    expect(g.children).toHaveLength(5);
    const inst = g.children.filter((c) => (c as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh[];
    expect(inst.map((m) => m.count)).toEqual([2, 2]);
    const box3 = new THREE.Box3().setFromObject(g);
    expect(box3.max.y).toBeCloseTo(6, 5);
    expect(box3.min.z).toBeCloseTo(-10.1, 5);
  });
});

describe('importIfc: limits and errors', () => {
  it('refuses a file over maxBytes, a model over maxElements, and a read over maxSeconds, saying which limit', async () => {
    await expect(importIfc(hallText, { maxBytes: 1000 })).rejects.toThrow(/over the limit of 0\.0 MiB \(maxBytes\)/);
    await expect(importIfc(hallText, { maxElements: 5 })).rejects.toThrow(/has 11 elements, over the limit of 5 \(maxElements\)/);
    await expect(importIfc(hallText, { maxSeconds: 1e-9 })).rejects.toThrow(/over the limit of 1e-9 s \(maxSeconds\)/);
    // A failed read leaves the reader working.
    expect((await importIfc(hallText, { backdrop: false })).counts.elements).toBe(11);
  });

  it('refuses what is not an IFC STEP file before parsing it', async () => {
    await expect(importIfc('')).rejects.toThrow(/the file is empty/);
    await expect(importIfc('<?xml version="1.0"?><ifcXML/>')).rejects.toThrow(/IFC-XML/);
    await expect(importIfc(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]))).rejects.toThrow(/zip file/);
    await expect(importIfc('0\nSECTION\n2\nHEADER\n')).rejects.toThrow(/not an IFC file/);
    await expect(importIfc("ISO-10303-21;\nHEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;\n#1=IFCPROJECT('x',$,$,$,$,$,$,$,$);\nENDSEC;END-ISO-10303-21;\n")).rejects.toThrow(/no building elements or spaces/);
  });

  it('reads a file in pieces through a reader', async () => {
    const bytes = new TextEncoder().encode(hallText);
    let calls = 0;
    const r = await importIfc(
      {
        size: bytes.length,
        read: (o, n) => {
          calls++;
          return bytes.slice(o, o + n);
        },
      },
      { backdrop: false },
    );
    expect(calls).toBeGreaterThan(1);
    expect(JSON.stringify(r.layout)).toBe(JSON.stringify(hall.layout));
  });

  it('says how to install web-ifc when it is missing', async () => {
    setWebIfcImporter(() => import(/* @vite-ignore */ ['web-ifc', 'not', 'installed'].join('-')));
    try {
      const e = await importIfc(hallText).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(IfcReaderMissingError);
      expect((e as Error).message).toContain(`npm install web-ifc@${WEB_IFC_VERSION}`);
      expect((e as Error).message).toContain('optional package web-ifc');
    } finally {
      setWebIfcImporter(undefined);
    }
    expect((await importIfc(hallText, { backdrop: false })).schema).toBe('IFC4');
  });

  it('checks its options, naming the bad one', async () => {
    await expect(importIfc(hallText, { maxbytes: 1 } as never)).rejects.toThrow(/unknown option "maxbytes" \(did you mean "maxBytes"\?\)/);
    await expect(importIfc(hallText, { origin: [1, 2] as never })).rejects.toThrow(/origin must be/);
    await expect(importIfc(hallText, { backdropOptions: { maxTriangles: 5 } })).rejects.toThrow(/maxTriangles must be a whole number ≥ 12/);
    await expect(importIfc(hallText, { backdropOptions: { kinds: ['roofs' as never] } })).rejects.toThrow(/"roofs" is not a kind/);
    await expect(importIfc(hallText, { dockDoors: { minWidth: -1 } })).rejects.toThrow(/dockDoors.minWidth/);
    await expect(importIfc(42 as never)).rejects.toThrow(/give the file as text/);
    await expect(importIfc(hallText, { webIfc: {} as never })).rejects.toThrow(/webIfc must be the web-ifc module/);
  });
});

describe('buildingIssues', () => {
  const b = hall.layout.building;
  const scenario = (nodes: unknown[]): ScenarioSpec => ({ version: 1, name: 'In the hall', nodes } as unknown as ScenarioSpec);
  it('flags a conveyor through a wall or column, a station on a column, and a dock away from dock doors', () => {
    const s = scenario([
      { type: 'source', id: 'src', output: 'out', interval: 5 },
      // Plan y = 5 is world z = -5: through column A2 at (7, 5).
      { type: 'track', id: 'out', path: { start: [2, 0.8, -5], segments: [{ straight: 9 }] }, exits: ['st'] },
      { type: 'station', id: 'st', position: [13, 0.8, -5], processTime: 5, output: 'through' },
      // Out through the south wall at x = 10.
      { type: 'track', id: 'through', path: { start: [10, 0.8, -2], heading: 90, segments: [{ straight: 4 }] }, exits: ['snk'] },
      { type: 'sink', id: 'snk' },
      { type: 'dock', id: 'dk', position: [15, 0, 3], mode: 'inbound', interval: 600, output: 'out2' },
      { type: 'track', id: 'out2', path: { start: [15, 0.8, -1], segments: [{ straight: 2 }] }, exits: ['snk'] },
    ]);
    const issues = buildingIssues(s, b);
    expect(issues.map((i) => [i.id, i.field])).toEqual([
      ['out', 'path'],
      ['st', 'position'],
      ['through', 'path'],
      ['dk', 'position'],
    ]);
    expect(issues[0]!.message).toMatch(/runs through column "Column A2" \(1Aaaaaaaaaaaaaaaaaaa20\) near \(6\.80, 5\.00\)/);
    expect(issues[2]!.message).toMatch(/runs through wall "Wall south"/);
    expect(issues[3]!.message).toMatch(/10\.0 m from the nearest dock door, "Door D1"/);
    expect(issues.every((i) => i.severity === 'warning')).toBe(true);
  });

  it('is quiet for a layout clear of the building, and at the obstacles of its height only', () => {
    const s = scenario([
      { type: 'source', id: 'src', output: 'a', interval: 5 },
      { type: 'track', id: 'a', path: { start: [8, 0.8, -2], segments: [{ straight: 4 }] }, exits: ['snk'] },
      // Above the racks (4 m high) but inside the walls.
      { type: 'track', id: 'high', path: { start: [1, 4.5, -7], segments: [{ straight: 4 }] }, exits: ['snk'] },
      { type: 'sink', id: 'snk' },
      { type: 'dock', id: 'dk', position: [5.5, 0, 2], mode: 'inbound', interval: 600, output: 'a' },
    ]);
    expect(buildingIssues(s, b)).toEqual([]);
    expect(() => buildingIssues(s, {} as never)).toThrow(/give the building from importIfc/);
  });

  it('follows a conveyor up and down: one that climbs over a rack clears it, one that drops into it does not', () => {
    // Pallet rack 1: plan x 1.65 to 4.35, y 6.45 to 7.55 (world z = -7), 0 to 4 m high; the walls are at x = 0.
    const s = scenario([
      { type: 'source', id: 'src', output: 'over', interval: 5 },
      // From 0.8 m up to 5.8 m before the rack (x 0.5 to 1.5), then level over it.
      { type: 'track', id: 'over', path: { start: [0.5, 0.8, -7], segments: [{ climb: [1, 5] }, { straight: 4 }] }, exits: ['snk'] },
      // From 5 m (above the rack) down to 0.5 m: inside the rack's height from x = 1.65.
      { type: 'track', id: 'down', path: { start: [0.5, 5, -7], segments: [{ climb: [3, -4.5] }, { straight: 1 }] }, exits: ['snk'] },
      { type: 'sink', id: 'snk' },
    ]);
    const issues = buildingIssues(s, b);
    expect(issues.map((i) => i.id)).toEqual(['down']);
    expect(issues[0]!.message).toMatch(/runs through rack "Pallet rack 1" .* near \(1\.65, 7\.00\)/);
  });
});

describe('plan outlines', () => {
  it('joins a cut into closed loops and leaves out holes', () => {
    // A 4 x 4 box with a 2 x 2 hole through it, as quads cut into triangles.
    const quad = (a: number[], b: number[], c: number[], d: number[]) => [...a, ...b, ...c, ...a, ...c, ...d];
    const wall = (x0: number, y0: number, x1: number, y1: number) => quad([x0, y0, 0], [x1, y1, 0], [x1, y1, 2], [x0, y0, 2]);
    const tris = [...wall(0, 0, 4, 0), ...wall(4, 0, 4, 4), ...wall(4, 4, 0, 4), ...wall(0, 4, 0, 0), ...wall(1, 1, 1, 3), ...wall(1, 3, 3, 3), ...wall(3, 3, 3, 1), ...wall(3, 1, 1, 1)];
    const { loops, open } = sliceOutlines(tris, 1);
    expect(open).toBe(0);
    expect(loops).toHaveLength(1);
    expect(polygonArea(loops[0]!)).toBeCloseTo(16, 9);
    expect(convexHull([[0, 0], [1, 0], [1, 1], [0, 1], [0.5, 0.5]])).toHaveLength(4);
  });
});

// Keep the type import used.
export type { IfcImport };
