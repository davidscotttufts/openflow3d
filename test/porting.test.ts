// Bringing your own plant: sanity checks that catch modelling errors, stable
// DXF ids and layer listing, model inspection (units, up axis, origin), model
// rotation, slot checks, and the scenario cookbook.
import { Box3, BoxGeometry, Group, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { FlowMonitor, sanityChecks } from '../src/ai/index.js';
import { boxMesh, checkModelSlots, inspectGltf, writeGlb } from '../src/assets/index.js';
import { Simulation, buildScenario, dxfLayers, dxfToLayout, layoutToScenario, validateScenario, type ScenarioSpec } from '../src/core/index.js';
import { fitModel } from '../src/three/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readdirSync, readFileSync } = await mod('node:fs');

function check(spec: unknown, seconds = 3600, withKpis = true) {
  const sim = new Simulation({ seed: 1, dt: 0.5 });
  const built = buildScenario(sim, spec as ScenarioSpec);
  const monitor = new FlowMonitor(sim);
  sim.run(seconds);
  const kpis = Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)]));
  const checks = sanityChecks(sim, monitor, withKpis ? kpis : undefined);
  return { sim, checks, by: Object.fromEntries(checks.map((c) => [c.name, c])) };
}

const P = (x: number, z: number): [number, number, number] => [x, 0.8, z];
const line = (id: string, a: [number, number, number], b: [number, number, number], exits: string[]) => ({ type: 'track', id, path: { start: a, segments: [{ to: b }] }, exits });

/** A line with two stations at its end; loads are sent to `dest`. */
const twoStations = (dest: string, kpis = true) => ({
  version: 1,
  nodes: [
    { type: 'source', id: 'in', output: 'main', interval: 20, load: { dest } },
    line('main', P(0, 0), P(10, 0), ['pack1', 'pack2']),
    { type: 'station', id: 'pack1', position: P(10.6, 0), processTime: 15, output: 'out' },
    { type: 'station', id: 'pack2', position: P(10.6, 2), processTime: 15, output: 'out' },
    { type: 'sink', id: 'out' },
    { type: 'sink', id: 'ship' },
  ],
  kpis: kpis ? [{ name: 'Out', rate: 'out.consumed' }] : [],
});

describe('sanity checks catch modelling errors', () => {
  it('a scenario with no KPIs is a warning, not a pass; leaving kpis out skips the check', () => {
    expect(check(twoStations('pack1', false), 1800).by.KPIs).toMatchObject({ status: 'warn', detail: expect.stringMatching(/no KPIs/) });
    expect(check(twoStations('pack1'), 1800).by.KPIs!.status).toBe('pass');
    expect(check(twoStations('pack1', false), 1800, false).by.KPIs).toBeUndefined();
  });

  it('loads sent to a destination no exit leads to fail, naming the track', () => {
    const { by, sim } = check(twoStations('ship'), 1800);
    expect(sim.metrics.count('main.unreachable')).toBeGreaterThan(50);
    expect(by.reachable).toMatchObject({ status: 'fail', detail: expect.stringMatching(/main \(\d+ times\)/) });
    expect(check(twoStations('pack1'), 1800).by.reachable!.status).toBe('pass');
  });

  it('a station never reached is a warning naming it', () => {
    const { by } = check(twoStations('pack1'), 1800);
    expect(by['stations used']).toMatchObject({ status: 'warn', detail: expect.stringMatching(/pack2/) });
  });

  it('a station busy all the time while arrivals are turned away is overloaded, by name', () => {
    const spec = {
      version: 1,
      nodes: [
        { type: 'source', id: 'in', output: 'main', interval: 10 },
        line('main', P(0, 0), P(6, 0), ['pack']),
        { type: 'station', id: 'pack', position: P(6.6, 0), processTime: 30, output: 'out' },
        { type: 'sink', id: 'out' },
      ],
      kpis: [{ name: 'Out', rate: 'out.consumed' }],
    };
    const { by } = check(spec, 3600);
    expect(by.overloaded).toMatchObject({ status: 'warn', detail: expect.stringMatching(/^pack \(100% busy\)/) });
    // Half the load: no finding.
    expect(check({ ...spec, nodes: spec.nodes.map((n) => (n.id === 'in' ? { ...n, interval: 60 } : n)) }).by.overloaded).toBeUndefined();
  });

  it('stations placed along a track but fed from its end are not connected', () => {
    const spec = {
      version: 1,
      nodes: [
        { type: 'source', id: 'in', output: 'main', interval: 30, load: { dest: ['p1', 'p2'] } },
        line('main', P(0, 0), P(30, 0), ['p1', 'p2']),
        { type: 'station', id: 'p1', position: P(10, 1.5), processTime: 20, output: 'out' },
        { type: 'station', id: 'p2', position: P(30.6, 0), processTime: 20, output: 'out' },
        { type: 'sink', id: 'out' },
      ],
      kpis: [{ name: 'Out', rate: 'out.consumed' }],
    };
    const { by } = check(spec, 1800);
    expect(by.connected).toMatchObject({ status: 'warn', detail: expect.stringMatching(/^p1 is 20\.1 m from the end of main/) });
  });
});

// ---------------------------------------------------------------- DXF

const dxf = (entities: string[], insunits = 4) =>
  ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', String(insunits), '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', ...entities.flatMap((e) => e.split('|')), '0', 'ENDSEC', '0', 'EOF'].join('\n');
const L = (h: string | null, layer: string, x1: number, y1: number, x2: number, y2: number) => `0|LINE|${h ? `5|${h}|` : ''}8|${layer}|10|${x1}|20|${y1}|11|${x2}|21|${y2}`;
const STN = (h: string | null, x: number, y: number) => `0|INSERT|${h ? `5|${h}|` : ''}8|PICK|2|STN|10|${x}|20|${y}|50|0`;

describe('DXF import: layers and stable ids', () => {
  it('lists the layers with entity counts by type', () => {
    const text = dxf([L('2A', 'CONV', 0, 0, 4000, 0), L('2B', 'CONV', 4000, 0, 8000, 0), STN('3C', 9000, 0), L('4D', 'WALLS', 0, 0, 1, 1)]);
    expect(dxfLayers(text)).toEqual([
      { name: 'CONV', entities: 2, types: { LINE: 2 } },
      { name: 'PICK', entities: 1, types: { INSERT: 1 } },
      { name: 'WALLS', entities: 1, types: { LINE: 1 } },
    ]);
  });

  it('ids from handles survive an edited drawing (pieces moved, elements added)', () => {
    const a = dxfToLayout(dxf([L('2A', 'CONV', 0, 0, 4000, 0), L('2B', 'CONV', 4000, 0, 8000, 0), STN('3C', 9000, 0)]), { stableIds: true });
    expect(a.conveyors.map((c) => c.id)).toEqual(['conveyor-2A']);
    expect(a.stations.map((s) => s.id)).toEqual(['station-3C']);
    // Edited: a new conveyor drawn first, the old line's start moved, the station moved, a new station.
    const b = dxfToLayout(
      dxf([L('5E', 'CONV', 0, 5000, 8000, 5000), STN('6F', 9000, 5000), L('2A', 'CONV', -1000, 0, 4000, 0), L('2B', 'CONV', 4000, 0, 8000, 0), STN('3C', 9100, 0)]),
      { stableIds: true },
    );
    expect(b.conveyors.map((c) => c.id).sort()).toEqual(['conveyor-2A', 'conveyor-5E']);
    expect(b.stations.map((s) => s.id)).toEqual(['station-6F', 'station-3C']);
    const spec = layoutToScenario(b);
    expect(validateScenario(spec)).toEqual([]);
    expect(spec.nodes.find((n) => n.id === 'station-3C')).toMatchObject({ output: 'sink' });
    // Default: no ids (layoutToScenario numbers them), as before.
    expect(dxfToLayout(dxf([L('2A', 'CONV', 0, 0, 4000, 0)])).conveyors[0]).not.toHaveProperty('id');
  });

  it('without handles, ids hash the layer and geometry: unchanged elements keep theirs', () => {
    const a = dxfToLayout(dxf([L(null, 'CONV', 0, 0, 4000, 0), STN(null, 4600, 0)]), { stableIds: true });
    const b = dxfToLayout(dxf([L(null, 'CONV', 0, 3000, 4000, 3000), L(null, 'CONV', 0, 0, 4000, 0), STN(null, 4600, 0), STN(null, 4600, 3000)]), { stableIds: true });
    expect(a.conveyors[0]!.id).toMatch(/^conveyor-[0-9a-z]+$/);
    expect(b.conveyors.map((c) => c.id)).toContain(a.conveyors[0]!.id);
    expect(b.stations.map((s) => s.id)).toContain(a.stations[0]!.id);
    // Identical duplicates still get distinct ids.
    const d = dxfToLayout(dxf([STN(null, 0, 0), STN(null, 0, 0)]), { stableIds: true });
    expect(new Set(d.stations.map((s) => s.id)).size).toBe(2);
  });
});

// ---------------------------------------------------------------- models

const bytes = (meshes: Parameters<typeof writeGlb>[0]) => writeGlb(meshes);

describe('assets inspect: units, up axis, origin', () => {
  it('a 1200 mm bench exported Z-up from a corner: mm (scale 0.001), Z-up, and the models.json fix', () => {
    // 1200 long (x), 800 deep (y), 900 tall (z), origin at a corner.
    const r = inspectGltf(bytes([boxMesh('bench', [0, 0, 0], [1200, 800, 900])]));
    expect(r.placement).toMatchObject({ units: 'mm', scale: 0.001, up: 'z', size: [1.2, 0.9, 0.8], baseY: 0, originOffset: [-0.6, 0.4] });
    expect(r.placement!.suggestion).toEqual({ scale: 0.001, up: 'z', offset: [-0.6, 0, 0.4] });
    expect(r.placement!.candidates.find((c) => c.units === 'cm')!.size).toEqual([12, 9, 8]);
    const advice = r.advice.join('\n');
    expect(advice).toMatch(/millimetres.*scale 0\.001.*1\.20 × 0\.90 × 0\.80 m/);
    expect(advice).not.toMatch(/scale 0\.01\b/);
    expect(advice).toMatch(/Z-up/);
  });

  it('a model in metres, Y-up, centred on the floor: no advice and nothing to fix', () => {
    const r = inspectGltf(bytes([boxMesh('bench', [-0.6, 0, -0.4], [0.6, 0.9, 0.4])]));
    expect(r.placement).toMatchObject({ units: 'm', up: 'y', upConfidence: 'high', baseY: 0, suggestion: {} });
    expect(r.advice).toEqual([]);
  });

  it('a Z-up model whose base is on z = 0 and that reaches below y = 0 is Z-up with high confidence; node transforms count', () => {
    const r = inspectGltf(bytes([boxMesh('crate', [-0.5, -0.4, 0], [0.5, 0.4, 0.6])]));
    expect(r.placement).toMatchObject({ up: 'z', upConfidence: 'high', size: [1, 0.6, 0.8] });
    // Translated by its node: bounds include the transform, mesh sizes don't.
    const t = inspectGltf(bytes([boxMesh('b', [-0.5, 0, -0.5], [0.5, 1, 0.5], { translation: [0, 2, 0] })]));
    expect(t.bounds).toEqual({ min: [-0.5, 2, -0.5], max: [0.5, 3, 0.5] });
    expect(t.placement).toMatchObject({ baseY: 2, suggestion: { offset: [0, -2, 0] } });
  });
});

describe('model options: up and rotation', () => {
  const raw = () => {
    const g = new Group();
    // 1.2 (x) × 0.8 (y) × 0.9 (z): a Z-up bench 0.9 tall.
    const m = new Mesh(new BoxGeometry(1.2, 0.8, 0.9), new MeshStandardMaterial());
    m.position.set(0.6, 0.4, 0.45);
    g.add(m);
    return g;
  };
  const size = (o: ReturnType<typeof fitModel>) => new Box3().setFromObject(o).getSize(new Vector3());

  it('up: "z" stands a Z-up model upright; scale and offset still apply', () => {
    const s = size(fitModel(raw(), { src: raw(), up: 'z' }, 'none'));
    expect([s.x, s.y, s.z].map((v) => +v.toFixed(6))).toEqual([1.2, 0.9, 0.8]);
    const fitted = fitModel(raw(), { src: raw(), up: 'z', scale: 2, offset: [-1.2, 0, 0.8] }, 'none');
    const box = new Box3().setFromObject(fitted);
    expect([box.min.x, box.min.y, box.max.z].map((v) => +v.toFixed(6))).toEqual([-1.2, 0, 0.8]);
    expect(+size(fitted).y.toFixed(6)).toBe(1.8);
  });

  it('rotation: [x, y, z] degrees, about x then y then z', () => {
    const s = size(fitModel(raw(), { src: raw(), rotation: [-90, 90, 0] }, 'none'));
    // x -90: (1.2, 0.9 tall, 0.8); then y 90: x and z swap.
    expect([s.x, s.y, s.z].map((v) => +v.toFixed(6))).toEqual([0.8, 0.9, 1.2]);
    // Without the new options nothing changes.
    expect([...Object.values(size(fitModel(raw(), { src: raw(), rotateY: 0 }, 'none')))].map((v) => +(v as number).toFixed(6))).toEqual([1.2, 0.8, 0.9]);
  });
});

describe('model slots', () => {
  it('unknown names and node:<id> for missing nodes, with did-you-mean', () => {
    const issues = checkModelSlots(['load', 'opertor', 'node:statoin2', 'node:station1', 'node:zzz'], ['station1', 'station2']);
    expect(issues.map((i) => [i.slot, i.suggestion])).toEqual([
      ['opertor', 'operator'],
      ['node:statoin2', 'node:station2'],
      ['node:zzz', undefined],
    ]);
    expect(issues[1]!.message).toMatch(/names node "statoin2", which is not in the scenario \(did you mean "node:station2"\?\)/);
    expect(checkModelSlots(['node:anything'])).toEqual([]);
  });
});

// ---------------------------------------------------------------- cookbook

describe('scenario cookbook (docs/cookbook)', () => {
  const dir = new URL('../docs/cookbook/', import.meta.url);
  const files: string[] = readdirSync(dir).filter((f: string) => f.endsWith('.json')).sort();

  it('has the patterns, each with its page, listed in the index', () => {
    // The 1.0 patterns are all there; later ones (each a JSON file with its page) are checked the same way below.
    expect(files).toEqual(expect.arrayContaining(['amr-fleet.json', 'crew-stations.json', 'divert.json', 'dock.json', 'loop.json', 'merge.json', 'spur-station.json', 'stations-along-line.json', 'storage-aisle.json']));
    const index = readFileSync(new URL('README.md', dir), 'utf8');
    for (const f of files) {
      expect(readFileSync(new URL(f.replace('.json', '.md'), dir), 'utf8')).toMatch(new RegExp(`\\(${f.replace('.', '\\.')}\\)`));
      expect(index).toContain(`(${f})`);
    }
  });

  for (const f of files.map((x) => x.replace(/\.json$/, '')))
    it(`${f}.json validates, runs and passes every sanity check with no failure`, () => {
      const spec = JSON.parse(readFileSync(new URL(`${f}.json`, dir), 'utf8'));
      expect(validateScenario(spec)).toEqual([]);
      const { checks, sim } = check(spec, spec.duration ?? 3600);
      expect(checks.filter((c) => c.status === 'fail')).toEqual([]);
      expect(checks.find((c) => c.name === 'KPIs')!.status).toBe('pass');
      expect(sim.loadsCreated).toBeGreaterThan(0);
    }, 60_000);
});
