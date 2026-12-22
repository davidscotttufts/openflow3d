// Gap-closing round 7 for the scenario tools and CLI: run --csv/--history and
// import -o refuse to overwrite their input, import refuses the DXF-only flags
// for a JSON layout, closed-polyline stations sit at their centre, mirrored
// (OCS) arcs, circles, blocks and polylines land where CAD draws them, closed
// polylines and inch units are pinned, the capacity knee is the highest load
// kept up with, runScenario checks its options, pairResults refuses a repeated
// seed, schema and validator agree on names, and conveyorGraph splits
// a piece at a T-junction.
import { describeScenarioSchema } from '../src/scenario/schema-help.js';
import { describe, expect, it } from 'vitest';
import {
  SCENARIO_LIMITS,
  capacitySweep,
  compareScenarios,
  conveyorGraph,
  dxfToLayout,
  graphToScenario,
  pairResults,
  replicateScenario,
  runScenario,
  scenarioJsonSchema,
  validateScenario,
} from '../src/core/index.js';
import { boxMesh, inspectGltf, writeGlb } from '../src/assets/index.js';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const mod = (m: string) => import(m) as Promise<any>;
const { mkdtempSync, writeFileSync, readFileSync, symlinkSync, existsSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');

const P = (x: number, z: number) => [x, 0.8, z];
const line = () => ({
  version: 1,
  duration: 300,
  nodes: [
    { type: 'source', id: 'src', output: 'belt', interval: { exp: 20 } },
    { type: 'track', id: 'belt', path: { start: P(0, 0), segments: [{ straight: 10 }] }, exits: ['sink'] },
    { type: 'sink', id: 'sink' },
  ],
});

/** An ASCII DXF with these entities (each a flat list of code, value, code, value...). */
const dxf = (ents: (string | number)[][], insunits?: number) =>
  [
    ...(insunits !== undefined ? ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', String(insunits), '0', 'ENDSEC'] : []),
    '0',
    'SECTION',
    '2',
    'ENTITIES',
    ...ents.flat().map(String),
    '0',
    'ENDSEC',
    '0',
    'EOF',
  ].join('\n');
const MIRROR = [210, 0, 220, 0, 230, -1];
const close = (a: number[], b: number[]) => {
  expect(a[0]).toBeCloseTo(b[0]!, 6);
  expect(a[1]).toBeCloseTo(b[1]!, 6);
};

describe('DXF stations from closed polylines sit at their centre', () => {
  it('a closed rectangle is centred (the repeated first vertex pulled it toward a corner)', () => {
    const l = dxfToLayout(dxf([['0', 'LWPOLYLINE', '8', 'STATION', '90', 4, '70', 1, '10', 10, '20', -1, '10', 12, '20', -1, '10', 12, '20', 1, '10', 10, '20', 1]]));
    close(l.stations[0]!.at, [11, 0]);
  });
  it('an open outline that repeats its first vertex is centred too', () => {
    const l = dxfToLayout(dxf([['0', 'LWPOLYLINE', '8', 'STATION', '90', 5, '70', 0, '10', 0, '20', 0, '10', 4, '20', 0, '10', 4, '20', 4, '10', 0, '20', 4, '10', 0, '20', 0]]));
    close(l.stations[0]!.at, [2, 2]);
  });
  it('a bulged edge does not drag the centre toward its arc points', () => {
    // A 4 × 4 square whose bottom edge is a shallow outward bulge: the centre moves a little down, not by the
    // number of arc points. Area centroid of square plus circular segment, worked out by hand below.
    const b = 0.1; // tan(theta/4); > 0 turns counter-clockwise, so from (0, 0) to (4, 0) it bows outward (to -y)
    const l = dxfToLayout(dxf([['0', 'LWPOLYLINE', '8', 'STATION', '90', 4, '70', 1, '10', 0, '20', 0, '42', b, '10', 4, '20', 0, '10', 4, '20', 4, '10', 0, '20', 4]]));
    const [x, y] = l.stations[0]!.at;
    expect(x).toBeCloseTo(2, 6);
    // Segment of chord 4, sagitta s = 2b = 0.2 (≈ for small b): area ≈ 2/3 · 4 · 0.2 ≈ 0.53, centroid ≈ 0.4 s below.
    // The square's centre is y = 2; the combined centroid is a little below it, well within 0.1 m.
    expect(y).toBeLessThan(2);
    expect(y).toBeGreaterThan(1.9);
  });
  it('a degenerate outline (no area) falls back to the mean of its distinct points', () => {
    const l = dxfToLayout(dxf([['0', 'LWPOLYLINE', '8', 'STATION', '90', 2, '70', 1, '10', 0, '20', 0, '10', 4, '20', 0]]));
    close(l.stations[0]!.at, [2, 0]);
  });
});

describe('DXF closed polylines and units are pinned', () => {
  it('a closed conveyor polyline is a loop: its last point is its first', () => {
    const l = dxfToLayout(dxf([['0', 'LWPOLYLINE', '8', 'CONVEYOR', '90', 4, '70', 1, '10', 0, '20', 0, '10', 10, '20', 0, '10', 10, '20', 10, '10', 0, '20', 10]]));
    const pts = l.conveyors[0]!.points;
    expect(pts).toHaveLength(5);
    close(pts[pts.length - 1]!, pts[0]!);
  });
  it('an open one is not', () => {
    const l = dxfToLayout(dxf([['0', 'LWPOLYLINE', '8', 'CONVEYOR', '90', 4, '70', 0, '10', 0, '20', 0, '10', 10, '20', 0, '10', 10, '20', 10, '10', 0, '20', 10]]));
    expect(l.conveyors[0]!.points).toHaveLength(4);
  });
  it.each([
    [1, 0.0254],
    [2, 0.3048],
    [4, 0.001],
    [5, 0.01],
    [6, 1],
  ])('$INSUNITS %i scales coordinates by %f', (units, k) => {
    const l = dxfToLayout(dxf([['0', 'LINE', '8', 'CONVEYOR', '10', 0, '20', 0, '11', 1000, '21', 0]], units));
    expect(l.conveyors[0]!.points[1]![0]).toBeCloseTo(1000 * k, 9);
  });
});

describe('DXF entities with a mirrored extrusion (0, 0, -1) are placed in world coordinates', () => {
  it('an ARC runs (-5, 0) → (0, 5), not (5, 0) → (0, 5)', () => {
    const pts = dxfToLayout(dxf([['0', 'ARC', '8', 'CONVEYOR', '10', 0, '20', 0, '40', 5, '50', 0, '51', 90, ...MIRROR]])).conveyors[0]!.points;
    const ends = [pts[0]!, pts[pts.length - 1]!].sort((a, b) => a[0] - b[0]);
    close(ends[0]!, [-5, 0]);
    close(ends[1]!, [0, 5]);
    for (const p of pts) expect(p[0]).toBeLessThanOrEqual(1e-9);
  });
  it('a mirrored arc joins the line it meets on the mirrored side', () => {
    // A belt along y = 5 from x = 10 back to x = 0, then the mirrored quarter arc down to (-5, 0).
    const l = dxfToLayout(dxf([
      ['0', 'LINE', '8', 'CONVEYOR', '10', 10, '20', 5, '11', 0, '21', 5],
      ['0', 'ARC', '8', 'CONVEYOR', '10', 0, '20', 0, '40', 5, '50', 0, '51', 90, ...MIRROR],
    ]));
    expect(l.conveyors).toHaveLength(1);
    const pts = l.conveyors[0]!.points;
    close(pts[0]!, [10, 5]);
    close(pts[pts.length - 1]!, [-5, 0]);
  });
  it('a CIRCLE, an INSERT (and its rotation) and an LWPOLYLINE are mirrored too; a POINT is not (it is in world coordinates)', () => {
    const l = dxfToLayout(dxf([
      ['0', 'CIRCLE', '8', 'STATION', '10', 3, '20', 4, '40', 1, ...MIRROR],
      ['0', 'INSERT', '8', 'STATION', '2', 'B', '10', 3, '20', 4, '50', 30, ...MIRROR],
      ['0', 'POINT', '8', 'STATION', '10', 3, '20', 4, ...MIRROR],
      ['0', 'LWPOLYLINE', '8', 'STATION', '90', 4, '70', 1, '10', 10, '20', -1, '10', 12, '20', -1, '10', 12, '20', 1, '10', 10, '20', 1, ...MIRROR],
    ]));
    close(l.stations[0]!.at, [-3, 4]);
    close(l.stations[1]!.at, [-3, 4]);
    // OCS 30° from OCS x (world -x) is world 150°: yaw -150.
    expect(l.stations[1]!.yaw).toBeCloseTo(-150, 6);
    close(l.stations[2]!.at, [3, 4]);
    close(l.stations[3]!.at, [-11, 0]);
  });
  it('the default extrusion (0, 0, 1), given or not, changes nothing', () => {
    const plain = dxfToLayout(dxf([['0', 'ARC', '8', 'CONVEYOR', '10', 0, '20', 0, '40', 5, '50', 0, '51', 90]]));
    const given = dxfToLayout(dxf([['0', 'ARC', '8', 'CONVEYOR', '10', 0, '20', 0, '40', 5, '50', 0, '51', 90, '210', 0, '220', 0, '230', 1]]));
    expect(given).toEqual(plain);
    close(plain.conveyors[0]!.points[0]!, [5, 0]);
  });
  it('a 3D POLYLINE (flag 8) is in world coordinates and is not mirrored', () => {
    const l = dxfToLayout(dxf([
      ['0', 'POLYLINE', '8', 'CONVEYOR', '66', 1, '70', 8, ...MIRROR],
      ['0', 'VERTEX', '8', 'CONVEYOR', '10', 1, '20', 0, '30', 0, '70', 32],
      ['0', 'VERTEX', '8', 'CONVEYOR', '10', 6, '20', 0, '30', 0, '70', 32],
      ['0', 'SEQEND'],
    ]));
    close(l.conveyors[0]!.points[0]!, [1, 0]);
  });
  it('a tilted extrusion is projected onto the plan, with a warning', () => {
    const warnings: string[] = [];
    const s = Math.SQRT1_2;
    const l = dxfToLayout(dxf([['0', 'CIRCLE', '8', 'STATION', '10', 0, '20', 2, '40', 1, '210', s, '220', 0, '230', s]]), { onWarning: (m) => warnings.push(m) });
    expect(warnings.join('\n')).toMatch(/tilted plane.*projected onto the plan/);
    // N = (s, 0, s) is far from z, so Ax = Wz × N = (0, 1, 0) and Ay = N × Ax = (-s, 0, s):
    // OCS (0, 2) is world (-2s, 0, 2s), which is (-2s, 0) on the plan.
    close(l.stations[0]!.at, [-2 * s, 0]);
  });
});

describe('capacitySweep knee is the highest load kept up with', () => {
  it('a noisy lowest load does not make the knee null while higher loads keep up', async () => {
    // Kept-up ratios 0.92, 1.02, 0.90, 0.69 (as the capacity.md example gave with short runs).
    const ratio: Record<number, number> = { 200: 0.92, 400: 1.02, 600: 0.9, 800: 0.69 };
    const r = await capacitySweep({
      loads: [200, 400, 600, 800],
      seeds: [1],
      run: async (load) => ({ throughput: load * ratio[load]!, utilisation: { low: load / 1000, lift: load === 600 ? 0.99 : 0.5 } }),
    });
    expect(r.points.map((p) => p.keepsUp)).toEqual([false, true, false, false]);
    expect(r.knee).toBe(400);
    // The bottleneck is read where it stops keeping up above the knee (600), not at the noisy 200.
    expect(r.binding).toBe('lift');
  });
  it('null when no load keeps up; the highest when all do', async () => {
    const none = await capacitySweep({ loads: [1, 2], seeds: [1], run: async (l) => ({ throughput: l / 2 }) });
    expect(none.knee).toBeNull();
    const all = await capacitySweep({ loads: [1, 2], seeds: [1], run: async (l) => ({ throughput: l }) });
    expect(all.knee).toBe(2);
  });
});

describe('runScenario checks its options as the other entry points do', () => {
  it.each([
    [{ duration: 0 }, /duration must be a number of seconds > 0/],
    [{ duration: -5 }, /duration must be a number of seconds > 0/],
    [{ duration: Number.NaN }, /duration must be a number of seconds > 0/],
    [{ duration: Number.POSITIVE_INFINITY }, /duration must be a number of seconds > 0/],
    [{ durration: 60 }, /runScenario: unknown option "durration" \(did you mean "duration"\?\)/],
  ])('%j is refused', (opts, msg) => {
    expect(() => runScenario(line(), opts as never)).toThrow(msg);
  });
  // In a child process with a time limit: without the check this runs 31 simulated years (it hung).
  it.skipIf(!distFresh())('a duration over the maximum (1e9 s) is refused at once, not run', async () => {
    const lib = new URL('../dist/core/index.js', import.meta.url).href;
    const code = `const m = await import(${JSON.stringify(lib)}); try { m.runScenario(${JSON.stringify(line())}, { duration: 1e9 }); console.log('ran'); } catch (e) { console.log(e.message); }`;
    const r = await runNode(['--input-type=module', '-e', code], { timeout: 30_000 });
    expect(r.out).toMatch(/runScenario: duration 1000000000 s is more than the maximum of 2592000 s/);
  }, 60_000);
  it('the maximum and the simulation options are still taken', () => {
    expect(SCENARIO_LIMITS.maxDuration).toBe(2_592_000);
    const { sim } = runScenario(line(), { duration: 60, seed: 3, recordHistory: false });
    expect(sim.time).toBeCloseTo(60, 6);
    expect(sim.seed).toBe(3);
  });
});

describe('pairResults refuses a seed given twice in one set', () => {
  const r = (seed: number, value: number) => ({ seed, kpis: [{ name: 'x', value }] });
  it('in the baseline', () => {
    expect(() => pairResults([r(1, 1), r(1, 2), r(2, 3)], [r(1, 5), r(2, 6)])).toThrow(/pairResults: the baseline has seed 1 more than once.*falsely narrow/);
  });
  it('in the variant', () => {
    expect(() => pairResults([r(1, 1), r(2, 3)], [r(1, 5), r(2, 6), r(2, 7)])).toThrow(/the variant has seed 2 more than once/);
  });
  it('distinct seeds in any order still pair', () => {
    const d = pairResults([r(2, 3), r(1, 1), r(3, 2)], [r(1, 5), r(3, 4), r(2, 6)]);
    expect(d[0]!.diff.n).toBe(3);
    expect(d[0]!.diff.mean).toBeCloseTo((4 + 3 + 2) / 3, 9);
  });
});

describe('schema and validator agree on name', () => {
  it('a name or description that is not a string is refused by the validator, as by the schema', () => {
    expect(validateScenario({ ...line(), name: 5 }).map((i) => i.path)).toContain('$.name');
    expect(validateScenario({ ...line(), description: {} }).map((i) => i.path)).toContain('$.description');
    expect((scenarioJsonSchema as any).properties.name.type).toBe('string');
  });
  it('the published schema file is the exported schema', () => {
    const file = JSON.parse(readFileSync(new URL('../schema/scenario-v1.json', import.meta.url), 'utf8'));
    expect(file).toEqual(describeScenarioSchema(scenarioJsonSchema));
  });
});

describe('conveyorGraph splits a piece where a branch meets its middle', () => {
  it('a T-junction merges onto the through piece instead of ending in the sink', () => {
    const g = conveyorGraph({ segments: [{ a: [0, 0, 0], b: [20, 0, 0], flow: 'ab' }, { a: [10, 0, 6], b: [10, 0, 0], flow: 'ab' }] });
    expect(g.runs).toHaveLength(3);
    const branch = g.runs.find((r) => r.pts[0]![2] === 6)!;
    const downstream = g.runs.find((r) => r.pts[0]![0] === 10 && r.pts[0]![2] === 0)!;
    expect(branch.exits).toEqual([downstream.id]);
    expect(g.sinks).toEqual([downstream.id]);
    const spec = graphToScenario(g);
    const sinkFed = spec.nodes.filter((n) => (n as { exits?: string[] }).exits?.some((e) => e.startsWith('sink')));
    expect(sinkFed.map((n) => n.id)).toEqual([downstream.id]);
  });
  it('a stub shorter than `stub` touching the middle does not split it (it is pruned as an artefact)', () => {
    const g = conveyorGraph({ segments: [{ a: [0, 0, 0], b: [20, 0, 0], flow: 'ab' }, { a: [10, 0, 0], b: [10, 0, 0.5] }] });
    expect(g.runs).toHaveLength(1);
    expect(g.stats.pruned).toBe(1);
  });
  it('an end near a piece but off it (more than merge away) does not split it', () => {
    const g = conveyorGraph({ segments: [{ a: [0, 0, 0], b: [20, 0, 0] }, { a: [10, 0, 6], b: [10, 0, 0.5] }] }, { snap: 0 });
    expect(g.runs.some((r) => r.pts.length === 2 && r.pts[0]![0] === 0 && r.pts[1]![0] === 20)).toBe(true);
  });
});

describe('option messages', () => {
  it('a seed given as a string says so', () => {
    expect(() => compareScenarios([{ name: 'a', scenario: line() }], { seed: '3' as never })).toThrow(/seed "3" is a string; it must be a whole number/);
  });
  it('replicateScenario names itself for a bad streams', () => {
    expect(() => replicateScenario(line(), { seeds: [1, 2], duration: 10, streams: 'bad' as never })).toThrow(/^replicateScenario: streams must be "shared" or "separate"/);
    expect(() => compareScenarios([{ name: 'a', scenario: line() }], { streams: 'bad' as never })).toThrow(/^compareScenarios: streams must be/);
  });
  it('a model one unit across says "1 unit across"', () => {
    const r = inspectGltf(writeGlb([boxMesh('box', [0, 0, 0], [1, 0.5, 0.5])]));
    expect(r.placement!.unitsReason).toMatch(/^1 unit across/);
  });
});

describe.skipIf(!distFresh())('CLI: outputs never replace inputs; import flags a JSON layout does not read', () => {
  const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
  const cli = (...args: string[]) => runNode([bin, ...args]);
  const dir: string = mkdtempSync(join(tmpdir(), 'of3d-r7t-'));
  const scenario = join(dir, 'g.json');
  const text = `${JSON.stringify(line(), null, 2)}\n`;
  writeFileSync(scenario, text);
  const layout = join(dir, 'lay.json');
  const layText = '{"conveyors":[{"points":[[0,0],[10,0]]}],"stations":[{"at":[10,0]}]}\n';
  writeFileSync(layout, layText);

  it.each([
    [['--csv', 'SELF'], /the --csv output is the input file/],
    [['--history', 'SELF'], /the --history output is the input file/],
    [['--csv', 'LINK'], /the --csv output is the input file/],
  ])('run %j refuses and leaves the scenario as it was', async (flags, msg) => {
    const link = join(dir, `link-${Math.random().toString(36).slice(2)}.json`);
    symlinkSync(scenario, link);
    const r = await cli('run', scenario, '--duration', '60', ...flags.map((f) => (f === 'SELF' ? scenario : f === 'LINK' ? link : f)));
    expect(r.code).toBe(1);
    expect(r.err).toMatch(msg);
    expect(readFileSync(scenario, 'utf8')).toBe(text);
  }, 60_000);
  it('run with --csv and --history on one file refuses', async () => {
    const out = join(dir, 'x.csv');
    const r = await cli('run', scenario, '--duration', '60', '--csv', out, '--history', out);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/--csv and --history name the same file/);
    expect(existsSync(out)).toBe(false);
  }, 60_000);
  it('run with distinct outputs still writes both', async () => {
    const r = await cli('run', scenario, '--duration', '60', '--csv', join(dir, 'k.csv'), '--history', join(dir, 'h.csv'));
    expect(r.code).toBe(0);
    expect(existsSync(join(dir, 'k.csv')) && existsSync(join(dir, 'h.csv'))).toBe(true);
  }, 60_000);
  it('import -o to its own input refuses and leaves it as it was', async () => {
    const r = await cli('import', layout, '-o', layout);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/the output is the input file/);
    expect(readFileSync(layout, 'utf8')).toBe(layText);
  }, 60_000);
  it.each([['--scale', '0.001'], ['--conveyor-layer', 'foo'], ['--station-layer', 'foo'], ['--ids', 'index']])(
    'import of a JSON layout refuses %s (it reads a DXF drawing)',
    async (flag, value) => {
      const out = join(dir, `o${flag}.json`);
      const r = await cli('import', layout, '-o', out, flag, value);
      expect(r.code).toBe(1);
      expect(r.err).toMatch(new RegExp(`${flag} reads a DXF drawing`));
      expect(existsSync(out)).toBe(false);
    },
    60_000,
  );
  it('import of a JSON layout without them still works', async () => {
    const r = await cli('import', layout, '-o', join(dir, 'ok.json'));
    expect(r.code).toBe(0);
  }, 60_000);
  it('-o with no value names -o; schema refuses a stray argument', async () => {
    const o = await cli('import', layout, '-o');
    expect(o.code).toBe(1);
    expect(o.err.trim()).toBe('-o needs a value (the file to write)');
    const s = await cli('schema', 'extra');
    expect(s.code).toBe(1);
    expect(s.err).toMatch(/schema takes no arguments/);
  }, 60_000);
  it('--version from a clone says it is a source checkout', async () => {
    const r = await cli('--version');
    expect(r.code).toBe(0);
    if (existsSync(new URL('../.git', import.meta.url))) expect(r.out).toMatch(/\(source checkout/);
  }, 60_000);
  it('models add takes a 60-unit load as centimetres, not 60 m', async () => {
    const glb = join(dir, 'tote.glb');
    writeFileSync(glb, writeGlb([boxMesh('tote', [0, 0, 0], [60, 40, 30])]));
    const models = join(dir, 'models.json');
    const r = await cli('models', 'add', 'load:tote', glb, '--models', models);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/0\.6 × 0\.4 × 0\.3 m/);
    expect(JSON.parse(readFileSync(models, 'utf8'))['load:tote'].scale).toBe(0.01);
    // A big model in another slot keeps the metres guess.
    const r2 = await cli('models', 'add', 'node:hall', glb, '--models', join(dir, 'm2.json'));
    expect(r2.out).toMatch(/60 × 40 × 30 m/);
  }, 60_000);
});
