// Gap-closing round 2 for the scenario tools: run-option checks (seeds,
// durations, warm-ups, keepUp), scenario bounds and zero-length paths,
// layout/DXF import hardening, quantized GLB sizes, the worker pool size,
// static checks (unreachable destinations on single-exit tracks, a coarse
// time step), and the CLI's one-line errors.
import { describe, expect, it } from 'vitest';
import { inspectGltf } from '../src/assets/index.js';
import {
  SCENARIO_LIMITS,
  capacitySweep,
  compareScenarios,
  dxfToLayout,
  layoutToScenario,
  pairedComparison,
  replicateScenario,
  staticChecks,
  validateScenario,
} from '../src/core/index.js';
import { ScenarioPool, type WorkerLike, handleRun } from '../src/worker/index.js';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const { spawnSync } = await mod('node:child_process');
const { mkdtempSync, writeFileSync, readFileSync, readdirSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const node = (globalThis as any).process.execPath as string;

const P = (x: number, z: number) => [x, 0.8, z];
/** source -> line -> pick -> out -> sink, all single exits. */
const line = (extra: Record<string, unknown> = {}) => ({
  version: 1,
  duration: 600,
  nodes: [
    { type: 'source', id: 'src', output: 'line', interval: { exp: 20 } },
    { type: 'track', id: 'line', path: { start: P(0, 0), segments: [{ straight: 10 }] }, exits: ['pick'] },
    { type: 'station', id: 'pick', position: P(10, 0), processTime: 10, output: 'out' },
    { type: 'track', id: 'out', path: { start: P(10, 0), segments: [{ straight: 5 }] }, exits: ['sink'] },
    { type: 'sink', id: 'sink' },
  ],
  kpis: [{ name: 'T', rate: 'sink.consumed' }],
  ...extra,
});
const paths = (s: unknown) => validateScenario(s).map((i) => i.path);

describe('scenario validation: zero-length paths and bounds', () => {
  it('rejects a zero-length track with its node path (it used to pass and then fail to build)', () => {
    const s = line();
    (s.nodes[1] as any).path = { start: P(0, 0), segments: [{ to: P(0, 0) }] };
    const issues = validateScenario(s);
    expect(issues).toEqual([{ path: 'nodes[1].path', message: expect.stringMatching(/zero length/) }]);
    // A path that comes back to its start through other points has a length.
    (s.nodes[1] as any).path = { start: P(0, 0), segments: [{ to: P(5, 0) }, { to: P(0, 0) }] };
    expect(validateScenario(s)).toEqual([]);
  });

  it('bounds seeds to 0..2^32-1 whole numbers (2^32 + 1 would silently run as seed 1)', () => {
    expect(paths(line({ seed: 2 ** 32 + 1 }))).toEqual(['$.seed']);
    expect(paths(line({ seed: -1 }))).toEqual(['$.seed']);
    expect(paths(line({ seed: 1.5 }))).toEqual(['$.seed']);
    expect(paths(line({ seed: SCENARIO_LIMITS.maxSeed }))).toEqual([]);
    expect(paths(line({ seed: 0 }))).toEqual([]);
  });

  it('bounds dt, duration, warm-up and sizes', () => {
    expect(paths(line({ dt: 60 }))).toEqual(['$.dt']);
    expect(paths(line({ dt: 1e-9 }))).toEqual(['$.dt']);
    expect(paths(line({ dt: 0.05 }))).toEqual([]);
    expect(paths(line({ duration: 1e15 }))).toEqual(['$.duration']);
    expect(paths(line({ duration: 600, warmup: 600 }))).toEqual(['$.warmup']);
    const big = line();
    big.nodes.push({ type: 'aisle', id: 'a', position: [0, 0, 5], levels: 100_000, bays: 10 } as any);
    expect(validateScenario(big)).toEqual([{ path: 'nodes[5].levels', message: expect.stringMatching(/≤ 200/) }]);
    const cap = line();
    (cap.nodes[2] as any).capacity = 1e9;
    expect(paths(cap)).toEqual(['nodes[2].capacity']);
  });
});

describe('replications and comparisons check their options', () => {
  const spec = line({ duration: 120 });
  it('rejects duplicate seeds: pseudo-replications gave ± 0 and a false significant', () => {
    expect(() => replicateScenario(spec, { seeds: [1, 1, 1] })).toThrow(/seed 1 is given twice/);
    expect(() => pairedComparison(spec, spec, { seeds: [3, 4, 3] })).toThrow(/seed 3 is given twice/);
    expect(() => replicateScenario(spec, { seeds: [1.5, 2] })).toThrow(/seeds\[0\].*whole number/);
    expect(() => replicateScenario(spec, { seeds: [Number.NaN] })).toThrow(/whole number/);
    expect(() => replicateScenario(spec, { seeds: [2 ** 32] })).toThrow(/whole number from 0 to 4294967295/);
    expect(() => replicateScenario(spec, { seeds: [] })).toThrow(/non-empty/);
  });

  it('rejects a NaN, negative or huge duration and a NaN warm-up (they used to run 0 s or be ignored)', () => {
    expect(() => replicateScenario(spec, { seeds: [1, 2], duration: Number.NaN })).toThrow(/duration must be a number of seconds > 0/);
    expect(() => replicateScenario(spec, { seeds: [1, 2], duration: -5 })).toThrow(/duration must be/);
    expect(() => replicateScenario(spec, { seeds: [1, 2], duration: 1e15 })).toThrow(/maximum/);
    expect(() => replicateScenario(spec, { seeds: [1, 2], warmup: Number.NaN })).toThrow(/warmup must be a number/);
    expect(() => replicateScenario(spec, { seeds: [1, 2], duration: 100, warmup: 200 })).toThrow(/warmup must be less than the duration \(100 s\)/);
    // The scenario's own duration counts when none is given.
    expect(() => replicateScenario(spec, { seeds: [1, 2], warmup: 120 })).toThrow(/warmup must be less than the duration \(120 s\)/);
    expect(() => compareScenarios([{ name: 'a', scenario: spec }], { duration: Number.NaN })).toThrow(/duration/);
    expect(() => compareScenarios([{ name: 'a', scenario: spec }], { seed: -1 })).toThrow(/seed -1/);
    expect(replicateScenario(spec, { seeds: [1, 2], warmup: 60 }).seeds).toEqual([1, 2]);
  }, 60_000);
});

describe('capacitySweep validates keepUp, seeds and utilisations', () => {
  const run = (load: number) => ({ throughput: Math.min(load, 100), utilisation: { a: Math.min(1, load / 100), b: 0.5 } });
  it('rejects keepUp outside (0, 1] (NaN or 5 silently gave knee null)', async () => {
    for (const keepUp of [Number.NaN, 5, 0, -1]) await expect(capacitySweep({ loads: [50, 100], run, keepUp })).rejects.toThrow(/keepUp must be a share/);
    expect((await capacitySweep({ loads: [50, 100, 200], run, keepUp: 1 })).knee).toBe(100);
  });

  it('rejects a NaN utilisation (it could be named the binding resource) and duplicate seeds', async () => {
    await expect(capacitySweep({ loads: [50], run: () => ({ throughput: 1, utilisation: { a: Number.NaN, b: 0.5 } }) })).rejects.toThrow(/utilisation "a" = NaN/);
    await expect(capacitySweep({ loads: [50], seeds: [1, 1], run })).rejects.toThrow(/given twice/);
  });

  it('leaves a resource a run does not report out of that run\'s mean, instead of counting it idle', async () => {
    const r = await capacitySweep({ loads: [10], seeds: [1, 2], run: (_l, seed) => ({ throughput: 10, utilisation: (seed === 1 ? { a: 0.8 } : {}) as Record<string, number> }) });
    expect(r.points[0]!.utilisation.a).toBeCloseTo(0.8);
  });
});

describe('layout import: shape, empty and degenerate geometry, loops', () => {
  it('accepts a layout without stations (it crashed with a TypeError)', () => {
    const s = layoutToScenario({ conveyors: [{ points: [[0, 0], [5, 0]] }] } as any);
    expect(validateScenario(s)).toEqual([]);
    expect(s.nodes.map((n) => n.type)).toEqual(['track', 'source', 'sink']);
  });

  it('names a malformed entry', () => {
    expect(() => layoutToScenario({ conveyors: [{ points: [[0, 0], [5, 'x']] }] } as any)).toThrow(/layout\.conveyors\[0\]\.points\[1\] must be \[x, y\]/);
    expect(() => layoutToScenario({ conveyors: {} } as any)).toThrow(/layout\.conveyors must be a list/);
    expect(() => layoutToScenario({ conveyors: [], stations: [{ at: [1] }] } as any)).toThrow(/layout\.stations\[0\]/);
  });

  it('drops zero-length and one-point conveyors with a warning, so the result validates', () => {
    const warnings: string[] = [];
    const s = layoutToScenario({ conveyors: [{ points: [[0, 0], [0, 0]] }, { points: [[3, 3]] }, { points: [[0, 0], [5, 0], [5, 0]] }], stations: [] }, { onWarning: (m) => warnings.push(m) });
    expect(warnings).toEqual([expect.stringMatching(/conveyor1 has zero length/), expect.stringMatching(/conveyor2 has 1 point/)]);
    expect(validateScenario(s)).toEqual([]);
    expect(s.nodes.filter((n) => n.type === 'track').map((n) => n.id)).toEqual(['conveyor3']);
  });

  it('makes a closed conveyor a loop that feeds itself, not a line into a sink', () => {
    const warnings: string[] = [];
    const s = layoutToScenario({ conveyors: [{ points: [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]] }], stations: [] }, { onWarning: (m) => warnings.push(m) });
    const track = s.nodes.find((n) => n.type === 'track') as any;
    expect(track.exits).toEqual(['conveyor1']);
    expect(s.nodes.some((n) => n.type === 'sink')).toBe(false);
    expect(warnings).toEqual([expect.stringMatching(/closed loop with no way off it/)]);
    expect(validateScenario(s)).toEqual([]);
    // With a spur starting at the seam, the spur comes first and the loop goes on.
    const t = layoutToScenario({ conveyors: [{ points: [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]] }, { points: [[0, 0], [-5, 0]] }], stations: [] });
    expect((t.nodes.find((n) => n.id === 'conveyor1') as any).exits).toEqual(['conveyor2', 'conveyor1']);
  });
});

/** A minimal ASCII DXF with the given entities (each a list of [code, value]). */
const dxf = (...entities: [number, string | number][][]) =>
  ['0', 'SECTION', '2', 'ENTITIES', ...entities.flatMap((e) => e.flatMap(([c, v]) => [String(c), String(v)])), '0', 'ENDSEC', '0', 'EOF'].join('\n');

describe('DXF import: empty and degenerate entities', () => {
  const conveyor: [number, string | number][] = [[0, 'LINE'], [8, 'CONVEYOR'], [10, 0], [20, 0], [11, 5], [21, 0]];
  it('skips an empty station polyline with a warning (it threw "Cannot read properties of undefined")', () => {
    const warnings: string[] = [];
    const l = dxfToLayout(dxf(conveyor, [[0, 'LWPOLYLINE'], [5, 'A1'], [8, 'STATIONS'], [90, 0], [70, 1]]), { scale: 1, onWarning: (m) => warnings.push(m) });
    expect(l.stations).toEqual([]);
    expect(l.conveyors.length).toBe(1);
    expect(warnings).toEqual(['LWPOLYLINE A1 on layer "STATIONS": a polyline with no points, skipped']);
  });

  it('skips a zero-length conveyor line and an empty conveyor polyline', () => {
    const warnings: string[] = [];
    const l = dxfToLayout(dxf(conveyor, [[0, 'LINE'], [8, 'CONVEYOR'], [10, 7], [20, 7], [11, 7], [21, 7]], [[0, 'LWPOLYLINE'], [8, 'CONVEYOR'], [90, 0]]), { scale: 1, onWarning: (m) => warnings.push(m) });
    expect(l.conveyors.length).toBe(1);
    expect(warnings).toEqual([expect.stringMatching(/LINE on layer "CONVEYOR": zero length, skipped/), expect.stringMatching(/LWPOLYLINE on layer "CONVEYOR": fewer than two points, skipped/)]);
  });
});

describe('inspectGltf: quantized (KHR_mesh_quantization) positions', () => {
  // A glTF whose positions are normalized int16 (±32767 stands for ±1), scaled by its node: 0.6 × 0.5 × 0.4 m.
  const quantized = {
    asset: { version: '2.0' },
    extensionsUsed: ['KHR_mesh_quantization'],
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, scale: [0.3, 0.25, 0.2], translation: [0, 0.25, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ count: 8, componentType: 5122, normalized: true, type: 'VEC3', min: [-32767, -32767, -32767], max: [32767, 32767, 32767] }],
  };
  it('dequantizes normalized accessor bounds (it read ±32767 as metres and assumed millimetres)', () => {
    const r = inspectGltf(new TextEncoder().encode(JSON.stringify(quantized)));
    expect(r.placement).toMatchObject({ units: 'm', size: [0.6, 0.5, 0.4], baseY: 0 });
    expect(r.placement!.suggestion).toEqual({});
  });

  it('gives every repo model a plausible size in metres, with no unit scale', async () => {
    const { MeshoptDecoder } = await import('three/examples/jsm/libs/meshopt_decoder.module.js');
    await MeshoptDecoder.ready;
    const dir = new URL('../examples/assets/', import.meta.url);
    const glbs = (readdirSync(dir) as string[]).filter((f) => f.endsWith('.glb'));
    expect(glbs.length).toBeGreaterThan(10);
    const height: Record<string, number> = {};
    for (const f of glbs) {
      const r = inspectGltf(new Uint8Array(readFileSync(new URL(f, dir))), { meshoptDecoder: MeshoptDecoder });
      expect(r.placement, f).toBeDefined();
      expect(r.placement!.units, f).toBe('m');
      expect(r.placement!.suggestion.scale, f).toBeUndefined();
      expect(Math.max(...r.placement!.size), f).toBeLessThan(20);
      expect(Math.max(...r.placement!.size), f).toBeGreaterThan(0.1);
      height[f] = r.placement!.size[1];
    }
    // Skinned, quantized people: their size is in the inverse bind matrices.
    expect(height['human-male.glb']).toBeGreaterThan(1.5);
    expect(height['human-male.glb']).toBeLessThan(2);
    expect(height['case.glb']).toBeLessThan(2);
  }, 30_000);

  it('without a meshopt decoder, leaves skinned quantized meshes out and says so', () => {
    const r = inspectGltf(new Uint8Array(readFileSync(new URL('../examples/assets/human-male.glb', import.meta.url))));
    expect(r.placement).toBeUndefined();
    expect(r.advice.join(' ')).toMatch(/skinned meshes with quantized positions left out/);
  });

  it('says a truncated GLB is truncated (not a raw JSON.parse message)', () => {
    const full = new Uint8Array(readFileSync(new URL('../examples/assets/tote.glb', import.meta.url)));
    expect(() => inspectGltf(full.subarray(0, 60))).toThrow(/GLB is truncated/);
  });
});

describe('ScenarioPool checks its size and seeds', () => {
  const fake = (): WorkerLike => ({ postMessage() {}, addEventListener() {}, terminate() {} }) as unknown as WorkerLike;
  it('rejects a size that is not a whole number ≥ 1 (size 0 left run() pending forever)', () => {
    for (const n of [0, -1, Number.NaN, 1.5]) expect(() => new ScenarioPool(fake, n)).toThrow(/size must be a whole number of workers ≥ 1/);
    const pool = new ScenarioPool(fake, 2);
    expect(pool.size).toBe(2);
    pool.close();
  });

  it('rejects duplicate seeds in replicate', async () => {
    const pool = new ScenarioPool(fake, 1);
    await expect(pool.replicate({}, [1, 1])).rejects.toThrow(/seed 1 is given twice/);
    await expect(pool.replicate({}, [-1])).rejects.toThrow(/whole number/);
    pool.close();
  });
});

describe('ScenarioPool / worker runs take streams', () => {
  it('a run request with streams overrides the scenario (same as a direct run with those streams)', () => {
    const spec = { ...line({ duration: 300 }), demand: undefined } as any;
    delete spec.demand;
    const shared = handleRun({ of3dRun: 1, id: 1, scenario: spec, seed: 4 });
    const separate = handleRun({ of3dRun: 1, id: 2, scenario: spec, seed: 4, streams: 'separate' });
    const direct = replicateScenario(spec, { seeds: [4], streams: 'separate' });
    expect(separate.ok && separate.result.kpis.map((k) => k.value)).toEqual(direct.values.map((v) => v[0]));
    expect(shared.ok && separate.ok).toBe(true);
  });

  it('rejects a bad streams value', async () => {
    const pool = new ScenarioPool((() => ({ postMessage() {}, addEventListener() {}, terminate() {} })) as unknown as () => WorkerLike, 1);
    await expect(pool.run({}, { streams: 'both' as any })).rejects.toThrow(/streams must be "shared" or "separate"/);
    pool.close();
  });
});

describe('staticChecks: reachable destinations and the time step, without a run', () => {
  it('fails a destination nothing leads to, also on single-exit tracks (the run only warned "sinks reached")', () => {
    const s = line();
    (s.nodes[0] as any).load = { dest: 'island' };
    s.nodes.push({ type: 'sink', id: 'island' } as any);
    const [reach] = staticChecks(s);
    expect(reach).toMatchObject({ name: 'reachable', status: 'fail', values: { 'src->island': 1 } });
    expect(reach!.detail).toMatch(/src's loads for "island" enter at "line"/);
  });

  it('passes destinations reached through a station or a list of them', () => {
    const s = line();
    (s.nodes[0] as any).load = { dest: ['pick', 'sink'] };
    expect(staticChecks(s)[0]!.status).toBe('pass');
  });

  it('warns when dt is coarse next to process times or conveyor speed', () => {
    expect(staticChecks(line())[1]).toMatchObject({ name: 'time step', status: 'pass' });
    const slow = staticChecks(line({ dt: 5 }))[1]!;
    expect(slow.status).toBe('warn');
    expect(slow.detail).toMatch(/50% of pick's mean process time/);
    const fast = line();
    (fast.nodes[1] as any).speed = 1000;
    expect(staticChecks(fast)[1]!.detail).toMatch(/on line a load moves/);
  });

  it('passes every example scenario and cookbook pattern', () => {
    for (const d of ['../examples/scenarios/', '../docs/cookbook/']) {
      const dir = new URL(d, import.meta.url);
      for (const f of (readdirSync(dir) as string[]).filter((x) => x.endsWith('.json')))
        for (const c of staticChecks(JSON.parse(readFileSync(new URL(f, dir), 'utf8')))) expect(`${f} ${c.name} ${c.status}`).toBe(`${f} ${c.name} pass`);
    }
  });
});

const built = distFresh();
describe.skipIf(!built)('CLI: one-line errors, bounds, import, assets, build', () => {
  const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
  const dir: string = mkdtempSync(join(tmpdir(), 'of3d-r2-'));
  const file = (name: string, content: unknown) => {
    const p = join(dir, name);
    writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content));
    return p;
  };
  const cli = (...args: string[]) => {
    const r = spawnSync(node, [bin, ...args], { encoding: 'utf8', timeout: 55_000, cwd: dir });
    return { code: r.status as number, out: r.stdout as string, err: r.stderr as string };
  };
  const noStack = (r: { err: string }) => expect(r.err).not.toMatch(/\n\s+at /);
  const S = file('s.json', line({ duration: 120 }));

  it('validates --every, --duration, --seed and --seeds instead of hanging or giving a stack trace', () => {
    const every = cli('run', S, '--every', '0', '--csv', join(dir, 'k.csv'));
    expect(every).toMatchObject({ code: 1, err: '--every must be a number > 0, not "0"\n' });
    expect(cli('run', S, '--duration', '1e15')).toMatchObject({ code: 1, err: expect.stringMatching(/--duration must be at most 2592000 s/) });
    expect(cli('run', S, '--seed', '99999999999999999999')).toMatchObject({ code: 1, err: expect.stringMatching(/--seed must be a whole number from 0 to 4294967295/) });
    expect(cli('run', S, '--seed', '-1')).toMatchObject({ code: 1 });
    const dup = cli('compare', S, S, '--seeds', '1,1,1');
    expect(dup).toMatchObject({ code: 1, err: expect.stringMatching(/seed 1 is given twice/) });
  }, 60_000);

  it('prints a library error as one line, and the stack only with --debug', () => {
    const w = cli('compare', S, S, '--duration', '100', '--warmup', '200');
    expect(w.code).toBe(1);
    expect(w.err).toBe('openflow3d compare: warmup must be less than the duration (100 s), not 200 s\n');
    const d = cli('compare', S, S, '--duration', '100', '--warmup', '200', '--debug');
    expect(d.code).toBe(1);
    expect(d.err).toMatch(/\n\s+at /);
  }, 60_000);

  it('check fails an unreachable destination on a single-exit line, and warns about a coarse dt', () => {
    const s = line({ duration: 120 });
    (s.nodes[0] as any).load = { dest: 'island' };
    s.nodes.push({ type: 'sink', id: 'island' } as any);
    const r = cli('check', file('island.json', s), '--json');
    expect(r.code).toBe(1);
    const j = JSON.parse(r.out);
    expect(j.checks.find((c: any) => c.name === 'reachable').status).toBe('fail');
    const coarse = JSON.parse(cli('check', file('coarse.json', line({ duration: 120, dt: 5 })), '--json').out);
    expect(coarse.checks.find((c: any) => c.name === 'time step').status).toBe('warn');
  }, 60_000);

  it('imports a layout without stations; drops zero-length conveyors; exits 1 when nothing is left', () => {
    const ok = cli('import', file('lay.json', { conveyors: [{ points: [[0, 0], [5, 0]] }] }), '-o', join(dir, 'lay-out.json'));
    expect(ok.code).toBe(0);
    noStack(ok);
    const zero = cli('import', file('zero.json', { conveyors: [{ points: [[0, 0], [0, 0]] }] }), '-o', join(dir, 'zero-out.json'));
    expect(zero.code).toBe(1);
    expect(zero.err).toMatch(/conveyor1 has zero length/);
    expect(zero.err).toMatch(/nothing left to import/);
    const bad = cli('import', file('bad.json', { conveyors: [{ points: 'x' }] }), '-o', join(dir, 'bad-out.json'));
    expect(bad).toMatchObject({ code: 1, err: expect.stringMatching(/bad\.json: layout\.conveyors\[0\] must be/) });
    noStack(bad);
  }, 60_000);

  it('imports a DXF with an empty station polyline and a closed conveyor loop', () => {
    const loop: [number, string | number][] = [[0, 'LWPOLYLINE'], [8, 'CONVEYOR'], [90, 4], [70, 1], [10, 0], [20, 0], [10, 10], [20, 0], [10, 10], [20, 10], [10, 0], [20, 10]];
    const r = cli('import', file('loop.dxf', dxf(loop, [[0, 'LWPOLYLINE'], [8, 'STATIONS'], [90, 0]])), '-o', join(dir, 'loop.json'), '--ids', 'index');
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/a polyline with no points, skipped/);
    const spec = JSON.parse(readFileSync(join(dir, 'loop.json'), 'utf8'));
    expect(spec.nodes.find((n: any) => n.type === 'track').exits).toEqual(['conveyor1']);
  }, 60_000);

  it('assets inspect and models add size a quantized model in metres, with no bogus scale', () => {
    const glb = new URL('../examples/assets/case.glb', import.meta.url).pathname;
    const human = new URL('../examples/assets/human-female.glb', import.meta.url).pathname;
    const r = cli('assets', 'inspect', glb, human, '--json');
    expect(r.code).toBe(0);
    // Several files: one list (round 10; it was one object after another).
    const [a, b] = JSON.parse(r.out);
    expect(a.placement.units).toBe('m');
    expect(Math.max(...a.placement.size)).toBeLessThan(2);
    expect(b.placement.size[1]).toBeGreaterThan(1.4);
    expect(b.placement.size[1]).toBeLessThan(2);
    const m = cli('models', 'add', 'load:tote', glb, '--models', join(dir, 'models.json'));
    expect(m.code).toBe(0);
    const entry = JSON.parse(readFileSync(join(dir, 'models.json'), 'utf8'))['load:tote'];
    expect(entry.scale).toBeUndefined();
    expect(entry.offset).toBeUndefined();
  }, 60_000);

  it('check lists build warnings (settings) as warn-level checks', () => {
    const s = line({ duration: 120 }) as any;
    s.nodes.push({ type: 'crew', id: 'team', home: [0, 0, 2], size: 1, breaks: { after: 60, length: 600 } });
    s.nodes[2].crew = 'team';
    const j = JSON.parse(cli('check', file('crew.json', s), '--json').out);
    expect(j.checks.find((c: any) => c.name === 'settings')).toMatchObject({ status: 'warn', detail: expect.stringMatching(/team: breaks of 600 s/) });
  }, 60_000);

  it('MCP check_scenario catches an unreachable destination on a single-exit line, and its limits agree with SCENARIO_LIMITS', async () => {
    const mcp = await import('../bin/mcp-tools.mjs' as string);
    const s = line({ duration: 120 }) as any;
    s.nodes[0].load = { dest: 'island' };
    s.nodes.push({ type: 'sink', id: 'island' });
    const r = await mcp.handlers.check_scenario({ scenario: s });
    expect(r.status).toBe('fail');
    expect(r.checks.find((c: any) => c.name === 'reachable')).toMatchObject({ status: 'fail', detail: expect.stringMatching(/"island"/) });
    expect(mcp.LIMITS.duration).toBeLessThanOrEqual(SCENARIO_LIMITS.maxDuration);
    expect(() => mcp.checkArguments('run_scenario', { scenario: line(), seed: 2 ** 32 })).toThrow(/seed: must be a whole number from 0 to 4294967295/);
    expect(() => mcp.checkArguments('capacity_sweep', { scenario: line(), rates: [10], seeds: [1, -2] })).toThrow(/seeds\[1\]: must be a whole number/);
    // An environment limit past the library's maximum is refused at start-up.
    const r2 = spawnSync(node, ['-e', "import('./bin/mcp-tools.mjs').then(() => console.log('loaded'))"], { encoding: 'utf8', cwd: new URL('..', import.meta.url).pathname, env: { ...(globalThis as any).process.env, OPENFLOW3D_MCP_MAX_DURATION: '99999999' } });
    expect(r2.stderr).toMatch(/OPENFLOW3D_MCP_MAX_DURATION must be at most 2592000/);
  }, 60_000);

  it('build attributes models.json problems to models.json, and refuses URLs clearly', () => {
    const g = new URL('../examples/scenarios/goods-to-person.json', import.meta.url).pathname;
    const broken = file('broken-models.json', '{ "load:tote": ');
    const r = cli('build', g, '-o', join(dir, 'x.html'), '--models', broken);
    expect(r.code).toBe(1);
    expect(r.err.startsWith(`${broken}: not valid JSON`)).toBe(true);
    const url = file('url-models.json', { 'load:tote': 'https://example.com/tote.glb' });
    const u = cli('build', g, '-o', join(dir, 'x.html'), '--models', url);
    expect(u.code).toBe(1);
    expect(u.err).toMatch(/url-models\.json: slot "load:tote" \(https:\/\/example\.com\/tote\.glb\): src is a URL/);
    const missing = file('missing-models.json', { 'load:tote': 'nope.glb' });
    expect(cli('build', g, '-o', join(dir, 'x.html'), '--models', missing).err).toMatch(/missing-models\.json: slot "load:tote" \(nope\.glb\): model file not found/);
  }, 60_000);
});
