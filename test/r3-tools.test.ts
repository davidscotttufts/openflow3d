// Gap-closing round 3 for the scenario tools: work bounds in validation (arc
// turns, zero intervals, arrival rates, duplicate KPI names), a linear aisle
// fill, KPI-name pairing and zero baselines in comparisons, empty sweep seeds,
// a linear DXF import with unique ids, strict CLI numbers, accessor sizes in
// asset inspection, worker-pool timeouts and durations, and the API
// "additions only" diff.
import { describe, expect, it, vi } from 'vitest';
import { inspectGltf } from '../src/assets/index.js';
import {
  SCENARIO_LIMITS,
  Simulation,
  buildScenario,
  capacitySweep,
  compareScenarios,
  dxfToLayout,
  layoutToScenario,
  pairedComparison,
  validateScenario,
} from '../src/core/index.js';
import { ScenarioPool, type WorkerLike, handleRun } from '../src/worker/index.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const mod = (m: string) => import(m) as Promise<any>;
const { mkdtempSync, writeFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const { apiRemovals } = await mod('../scripts/api-diff.mjs');

const P = (x: number, z: number) => [x, 0.8, z];
/** source -> belt -> sink. */
const line = (extra: Record<string, unknown> = {}, source: Record<string, unknown> = { interval: { exp: 20 } }) => ({
  version: 1,
  duration: 600,
  nodes: [
    { type: 'source', id: 'src', output: 'belt', ...source },
    { type: 'track', id: 'belt', path: { start: P(0, 0), segments: [{ straight: 10 }] }, exits: ['sink'] },
    { type: 'sink', id: 'sink' },
  ],
  kpis: [{ name: 'T', rate: 'sink.consumed' }],
  ...extra,
});
const paths = (s: unknown) => validateScenario(s).map((i) => i.path);
const ms = (f: () => void) => {
  const t = performance.now();
  f();
  return performance.now() - t;
};

describe('validation bounds the work a scenario can ask for', () => {
  it('refuses an arc of a billion degrees quickly (it used to run out of memory building the path)', () => {
    const s = line();
    (s.nodes[1] as any).path.segments = [{ arc: [1, 1e9] }];
    let issues: ReturnType<typeof validateScenario> = [];
    // Building that path ran out of memory, so a generous limit still tells the two apart and
    // holds on a machine at load average 100 (2 s did not have that room).
    expect(ms(() => (issues = validateScenario(s)))).toBeLessThan(15_000);
    expect(issues).toEqual([{ path: 'nodes[1].path.segments[0].arc', message: expect.stringMatching(/at most 3600°/) }]);
    // A spiral of several turns is still fine.
    (s.nodes[1] as any).path.segments = [{ arc: [1.2, 3 * 360, 6] }];
    expect(validateScenario(s)).toEqual([]);
    expect(SCENARIO_LIMITS.maxArcDegrees).toBe(3600);
  }, 60_000);

  it('refuses a zero time between arrivals, failures or trucks (it made a million events a simulated second)', () => {
    for (const interval of [0, { exp: 0 }, { const: 0 }, { uniform: [0, 0] }, { exp: 0.001 }, { normal: [-10, 1] }])
      expect(paths(line({}, { interval })), JSON.stringify(interval)).toEqual(['nodes[0].interval']);
    expect(validateScenario(line({}, { interval: 0 }))[0]!.message).toMatch(/average at least 0.0036 s \(mean 0 s\), or the clock never moves/);
    // Short but real intervals, and ones that are sometimes 0, are fine.
    for (const interval of [0.01, { exp: 0.5 }, { uniform: [0, 2] }, { normal: [0, 1] }]) expect(paths(line({}, { interval })), JSON.stringify(interval)).toEqual([]);
    const failures = [{ target: 'belt', mtbf: { exp: 0 }, mttr: 10 }];
    expect(paths(line({ failures }))).toEqual(['failures[0].mtbf']);
    expect(paths(line({ failures: [{ target: 'belt', mtbf: 600, mttr: 0 }] }))).toEqual([]);
  });

  it('caps arrival rates (rate 1e12 validated and then never finished)', () => {
    expect(paths(line({}, { rate: 1e12 }))).toEqual(['nodes[0].rate']);
    expect(paths(line({}, { rate: SCENARIO_LIMITS.maxRate }))).toEqual([]);
    expect(paths(line({}, { rate: [[0, 100], [8, 5e6]] }))).toEqual(['nodes[0].rate[1][1]']);
  });

  it('refuses two KPIs with one name (run --csv crashed and --json kept only one)', () => {
    const s = line({ kpis: [{ name: 'T', rate: 'sink.consumed' }, { name: 'T', count: 'sink.consumed' }] });
    expect(validateScenario(s)).toEqual([{ path: 'kpis[1].name', message: expect.stringMatching(/duplicate KPI name "T" \(also kpis\[0\]\)/) }]);
  });

  // Sized to prove the bound without blocking the test worker for long (main took 15 s here).
  it('builds a 200-level × 1000-bay aisle with a fill in well under 5 s (filling was quadratic: 15 s, 57 s at 2000 bays)', () => {
    const s = goodsToPersonSpec({ stations: 1 }) as any;
    const a = s.nodes.find((n: any) => n.type === 'aisle');
    Object.assign(a, { levels: 200, bays: 1000, fill: { share: 0.7 } });
    expect(validateScenario(s)).toEqual([]);
    const t = ms(() => buildScenario(new Simulation({ seed: 1 }), s));
    expect(t).toBeLessThan(5000);
  }, 60_000);

  it('fills the same slots, in the same order, as drawing from the free list with splice', () => {
    const s = goodsToPersonSpec({ stations: 1 }) as any;
    const a = s.nodes.find((n: any) => n.type === 'aisle');
    Object.assign(a, { levels: 4, bays: 30, fill: { count: 0 } });
    const sim = new Simulation({ seed: 7 });
    const built = buildScenario(sim, s);
    const aisle = built.aisles[0]! as any;
    // Take some slots first, so the free list has gaps.
    aisle.fill(37);
    const free: number[] = [];
    for (let i = 0; i < aisle.slots.length; i++) if (!aisle.slots[i] && !aisle.reserved[i]) free.push(i);
    const draws: number[] = [];
    const next = sim.rng.next.bind(sim.rng);
    sim.rng.next = () => {
      const u = next();
      draws.push(u);
      return u;
    };
    const loads = aisle.fill(150);
    const expected = draws.map((u) => free.splice(Math.floor(u * free.length), 1)[0]);
    expect(loads.map((l: unknown) => aisle.spot.get(l).slot)).toEqual(expected);
  });
});

describe('comparisons pair KPIs by name and say when there is no relative change', () => {
  const kpiAs = (name: string) => line({ kpis: [{ name, rate: 'sink.consumed' }] });

  it('pairedComparison throws when the two arms share no KPI name (it returned [] silently)', () => {
    expect(() => pairedComparison(kpiAs('Throughput'), kpiAs('Throughput / h'), { seeds: [1, 2], duration: 300 })).toThrow(
      /no KPI names in common \(baseline: "Throughput"; variant: "Throughput \/ h"\)/,
    );
  }, 60_000);

  it('warns, naming them, about KPIs only one arm has', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const b = line({ kpis: [{ name: 'T', rate: 'sink.consumed' }, { name: 'Extra', count: 'sink.consumed' }] });
    const out = pairedComparison(line(), b, { seeds: [1, 2], duration: 300 });
    expect(out.map((d) => d.kpi)).toEqual(['T']);
    expect(warn.mock.calls.flat().join(' ')).toMatch(/left out \(in one arm only\): "Extra"/);
    warn.mockRestore();
  }, 60_000);

  it('gives NaN with a note, not 0, as the relative change from a zero baseline', () => {
    // Nothing reaches the sink in the baseline (the belt takes 1000 s); the variant has arrivals.
    const base = line();
    (base.nodes[1] as any).speed = 0.01;
    const [d] = pairedComparison(base, line({}, { interval: 10 }), { seeds: [1, 2], duration: 300 });
    expect(d!.base.mean).toBe(0);
    expect(d!.relative).toBeNaN();
    expect(d!.note).toMatch(/baseline mean is 0/);
    const cmp = compareScenarios([{ name: 'a', scenario: base }, { name: 'b', scenario: line({}, { interval: 10 }) }], { duration: 300 });
    expect(cmp.table()).toMatch(/\(baseline 0\)/);
    expect(cmp.table()).not.toMatch(/\+0\.0%/);
  }, 60_000);

  it('capacitySweep refuses an empty seed list (it quietly used [1, 2, 3])', async () => {
    await expect(capacitySweep({ loads: [1], seeds: [], run: async () => ({ throughput: 1 }) })).rejects.toThrow(/seeds must be a non-empty list/);
  });
});

describe('DXF import is linear and its ids unique', () => {
  /** n LINE entities, 3 m long, scattered over 5 km × 5 km (each a conveyor; nothing joins). */
  const dxf = (n: number) => {
    let seed = 1;
    const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const out = ['0', 'SECTION', '2', 'ENTITIES'];
    for (let i = 0; i < n; i++) {
      const x = r() * 5000;
      const y = r() * 5000;
      out.push('0', 'LINE', '5', (i + 1).toString(16), '8', 'CONVEYOR', '10', String(x), '20', String(y), '11', String(x + 3), '21', String(y));
    }
    out.push('0', 'ENDSEC', '0', 'EOF');
    return out.join('\n');
  };

  // 8000 lines prove the bound (main: over 10 s) without blocking the test worker for long; 20 000 take under a second.
  it('imports 8000 scattered lines in well under 5 s (main took over 10 s; 20 000 took 103 s)', () => {
    const text = dxf(8000);
    let spec: ReturnType<typeof layoutToScenario> | undefined;
    const t = ms(() => (spec = layoutToScenario(dxfToLayout(text, { stableIds: true }))));
    expect(t).toBeLessThan(5000);
    expect(spec!.nodes.filter((n) => n.type === 'track').length).toBeGreaterThan(7900);
  }, 60_000);

  it('gives every split piece its own id (a line merged into twice made two "…b" tracks)', () => {
    const layout = { conveyors: [{ points: [[9, 9], [12, 9]] }, { points: [[9, 9], [9, 3]] }, { points: [[9, 0], [9, 9], [18, 9]] }], stations: [{ at: [0, 3] }] } as any;
    const spec = layoutToScenario(layout);
    const ids = spec.nodes.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(validateScenario(spec)).toEqual([]);
  });

  it('keeps the sink and source ids clear of conveyor ids', () => {
    const spec = layoutToScenario({ conveyors: [{ id: 'sink', points: [[0, 0], [5, 0]] }, { id: 'sink-in', points: [[20, 0], [25, 0]] }], stations: [] });
    const ids = spec.nodes.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(validateScenario(spec)).toEqual([]);
  });

  it('counts and warns about entities whose coordinates are not numbers, stations too', () => {
    const text = ['0', 'SECTION', '2', 'ENTITIES', '0', 'LINE', '8', 'CONV', '10', '0', '20', '0', '11', '10', '21', '0', '0', 'LINE', '8', 'CONV', '10', 'abc', '20', '0', '11', '1', '21', '0', '0', 'INSERT', '8', 'STATION', '10', 'xx', '20', '0', '0', 'ENDSEC', '0', 'EOF'].join('\n');
    const warnings: string[] = [];
    const layout = dxfToLayout(text, { onWarning: (m) => warnings.push(m) });
    expect(layout.conveyors).toHaveLength(1);
    expect(layout.stations).toHaveLength(0);
    expect(warnings).toContain('2 entities skipped for coordinates that are not numbers');
    expect(warnings.some((w) => /INSERT on layer "STATION": coordinates that are not numbers/.test(w))).toBe(true);
  });

  it('bounds the scale and the arrival rate', () => {
    expect(() => dxfToLayout(dxf(10), { scale: 1e300 })).toThrow(/scale must be metres per drawing unit, from 0.000001 to 10000/);
    expect(() => dxfToLayout(dxf(10), { scale: 0 })).toThrow(/scale/);
    expect(() => layoutToScenario({ conveyors: [{ points: [[0, 0], [5, 0]] }], stations: [] }, { rate: 1e12 })).toThrow(/rate must be arrivals per hour/);
  });
});

describe('inspectGltf checks accessor counts against the bytes behind them', () => {
  const gltf = (count: number) =>
    new TextEncoder().encode(
      JSON.stringify({
        asset: { version: '2.0' },
        buffers: [{ byteLength: 36 }],
        bufferViews: [{ buffer: 0, byteLength: 36 }],
        accessors: [{ bufferView: 0, componentType: 5126, type: 'VEC3', count, min: [0, 0, 0], max: [1, 1, 1] }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      }),
    );

  it('reads a model whose accessors fit, and refuses a count of 1e12 (it reported a trillion vertices)', () => {
    expect(inspectGltf(gltf(3)).vertices).toBe(3);
    expect(() => inspectGltf(gltf(1e12))).toThrow(/accessor 0 has count 1,000,000,000,000, which needs 12,000,000,000,000 bytes, but its bufferView 0 has 36/);
    expect(() => inspectGltf(gltf(1.5))).toThrow(/accessor 0 has count 1.5/);
  });
});

describe('ScenarioPool: timeouts and durations', () => {
  const fake = (): WorkerLike => {
    let fn: ((e: { data: unknown }) => void) | null = null;
    return { postMessage: (m) => setTimeout(() => fn?.({ data: handleRun(m as never) }), 0), addEventListener: (_t: string, f: any) => (fn = f), terminate: () => (fn = null) } as WorkerLike;
  };

  it('refuses a timeout past 2^31 − 1 ms (setTimeout fired it after 1 ms) and takes Infinity as no limit', async () => {
    const pool = new ScenarioPool(fake, 1);
    await expect(pool.run(line(), { duration: 60, timeout: 1e10 })).rejects.toThrow(/at most 2147483647 \(2\^31 − 1\), or Infinity/);
    await expect(pool.run(line(), { duration: 60, timeout: Number.NaN })).rejects.toThrow(/timeout/);
    const r = await pool.run(line(), { duration: 60, timeout: Infinity });
    expect(r.time).toBeCloseTo(60, 6);
    pool.close();
  });

  it('refuses a duration past SCENARIO_LIMITS (1e12 s never finished), in the pool and in the worker', async () => {
    const pool = new ScenarioPool(fake, 1);
    await expect(pool.run(line(), { duration: 1e12 })).rejects.toThrow(/duration 1000000000000 s is more than the maximum of 2592000 s/);
    pool.close();
    const reply = handleRun({ of3dRun: 1, id: 1, scenario: line(), duration: 1e12 });
    expect(reply.ok).toBe(false);
    expect(!reply.ok && reply.error).toMatch(/more than the maximum/);
  });
});

describe('API "additions only" diff', () => {
  const was = { exports: { '.': { a: 'function', B: 'interface', c: 'const' } }, signatures: { '.': { a: ['(x: number) => void'], B: ['x: number'], c: ['maxSeed: 1'] } } };

  it('passes additions: a new export, a new member, a new overload', () => {
    const now = {
      exports: { '.': { a: 'function', B: 'interface', c: 'const', d: 'function' } },
      signatures: { '.': { a: ['(x: number) => void', '(x: string) => void'], B: ['x: number', 'y?: string'], c: ['maxSeed: 1', 'maxRate: 2'], d: ['() => void'] } },
    };
    expect(apiRemovals(was, now)).toEqual([]);
  });

  it('lists a removed export, a changed kind and a changed signature', () => {
    const now = { exports: { '.': { a: 'function', B: 'type' } }, signatures: { '.': { a: ['(x: string) => void'], B: ['x: number'] } } };
    expect(apiRemovals(was, now)).toEqual([
      '.  B: was a interface, now a type',
      '.  c: removed (was a const)',
      '.  a: no longer has  (x: number) => void',
    ]);
  });

  it('takes a union of literals as the same in any order, and still sees one taken away', () => {
    const api = (line: string) => ({ exports: { '.': { V: 'type' } }, signatures: { '.': { V: [line] } } });
    const rel = api('mode?: "orbit" | "plan" | "ride"');
    expect(apiRemovals(rel, api('mode?: "ride" | "orbit" | "plan"'))).toEqual([]);
    expect(apiRemovals(rel, api('mode?: "ride" | "orbit"'))).toEqual(['.  V: no longer has  mode?: "orbit" | "plan" | "ride"']);
    expect(apiRemovals(rel, api('mode: "ride" | "orbit" | "plan"'))).toHaveLength(1);
    expect(apiRemovals(api('"a" | "b" & X'), api('"b" | "a" & X'))).toHaveLength(1);
  });

  it('lets a constant gain members (an optional field in the scenario format), but not lose or change one', () => {
    const api = (kind: string, line: string) => ({ exports: { '.': { S: kind } }, signatures: { '.': { S: [line] } } });
    const rel = 'properties: { readonly a: { readonly type: "number"; }; readonly mergeB: { readonly enum: readonly ["x", "y"]; }; }';
    const more = 'properties: { readonly a: { readonly type: "number"; }; readonly mergeA: { readonly anyOf: readonly [{ readonly type: "number"; }, { readonly const: "length"; }]; readonly description: "a; b"; }; readonly mergeB: { readonly enum: readonly ["x", "y"]; readonly maximum: 600; }; readonly z: { readonly type: "boolean"; }; }';
    expect(apiRemovals(api('const', rel), api('const', more))).toEqual([]);
    // Not for a type (an object it takes can't gain a required member), nor a value taken away or changed.
    expect(apiRemovals(api('type', rel), api('type', more))).toHaveLength(1);
    expect(apiRemovals(api('const', rel), api('const', rel.replace('"y"', '"y", "z"')))).toHaveLength(1);
    expect(apiRemovals(api('const', rel), api('const', rel.replace('readonly a: { readonly type: "number"; }; ', '')))).toHaveLength(1);
    expect(apiRemovals(api('const', rel), api('const', rel.replace('"number"', '"string"')))).toHaveLength(1);
  });

  it('lets a description in a JSON Schema constant be reworded, but not a field or an allowed value changed', () => {
    const api = (line: string) => ({ exports: { '.': { S: 'const' } }, signatures: { '.': { S: [line] } } });
    const rel = api('m: { readonly enum: readonly ["a", "b"]; readonly description: "Say \\"a\\" (default)."; }');
    expect(apiRemovals(rel, api('m: { readonly enum: readonly ["a", "b"]; readonly description: "Say \\"b\\" (default)."; }'))).toEqual([]);
    expect(apiRemovals(rel, api('m: { readonly enum: readonly ["a"]; readonly description: "Say \\"a\\" (default)."; }'))).toHaveLength(1);
    expect(apiRemovals(rel, api('m: { readonly enum: readonly ["a", "b"]; }'))).toHaveLength(1);
  });

  it("lets a version constant move from the release's version to the next, and nothing else", () => {
    const rel = { tag: 'v1.0.0-rc.6', exports: { '.': { VERSION: 'const' } }, signatures: { '.': { VERSION: ['"1.0.0-rc.6"'] } } };
    const sig = (v: string) => ({ exports: { '.': { VERSION: 'const' } }, signatures: { '.': { VERSION: [v] } } });
    expect(apiRemovals(rel, sig('"1.0.0-rc.7"'))).toEqual([]);
    expect(apiRemovals(rel, sig('"1.0.0"'))).toEqual([]);
    expect(apiRemovals(rel, sig('string'))).toEqual(['.  VERSION: no longer has  "1.0.0-rc.6"']);
    // A constant that held some other value is still held to additions only.
    const other = { ...rel, signatures: { '.': { VERSION: ['"1.0.0-rc.5"'] } } };
    expect(apiRemovals(other, sig('"1.0.0-rc.7"'))).toEqual(['.  VERSION: no longer has  "1.0.0-rc.5"']);
  });
});

describe.skipIf(!distFresh())('CLI: strict numbers, caps, compare without shared KPIs, model sizes', () => {
  const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
  const dir: string = mkdtempSync(join(tmpdir(), 'of3d-r3-'));
  const file = (name: string, content: unknown) => {
    const p = join(dir, name);
    writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content));
    return p;
  };
  // Async, so the CLI runs don't block the test worker (see helpers/spawn.ts).
  const cli = async (...args: string[]) => {
    const r = await runNode([bin, ...args]);
    return { code: r.code as number, out: r.out, err: r.err };
  };

  it('takes only decimal numbers (--duration 0x10 ran 16 s)', async () => {
    const s = file('line.json', line());
    for (const v of ['0x10', '0b11', '1_000', ' 5', 'Infinity', '']) {
      const r = await cli('run', s, '--duration', v);
      expect(r.code, v).toBe(1);
      expect(r.err, v).toMatch(/--duration must be a decimal number/);
    }
    expect((await cli('run', s, '--duration', '1e2')).code).toBe(0);
  }, 60_000);

  it('caps --rate and --scale on import', async () => {
    const dxf = file('plan.dxf', ['0', 'SECTION', '2', 'ENTITIES', '0', 'LINE', '8', 'CONV', '10', '0', '20', '0', '11', '10', '21', '0', '0', 'ENDSEC', '0', 'EOF'].join('\n'));
    const out = join(dir, 'out.json');
    expect((await cli('import', dxf, '-o', out, '--rate', '1e12')).err).toMatch(/--rate must be at most 1000000 per hour/);
    expect((await cli('import', dxf, '-o', out, '--scale', '1e300')).err).toMatch(/--scale must be at most 10000/);
    expect((await cli('import', dxf, '-o', out, '--scale', '1e-9')).err).toMatch(/--scale must be at least 0.000001/);
    expect((await cli('import', dxf, '-o', out, '--rate', '600')).code).toBe(0);
  }, 60_000);

  it('compare exits 1 when the variants share no KPI name (it printed an empty table, exit 0)', async () => {
    const a = file('a.json', { ...line(), name: 'a' });
    const b = file('b.json', { ...line({ kpis: [{ name: 'Other', rate: 'sink.consumed' }] }), name: 'b' });
    for (const extra of [[], ['--seeds', '2']]) {
      const r = await cli('compare', a, b, '--duration', '60', ...extra);
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/b: no KPI names in common with the baseline a/);
    }
  }, 60_000);

  it('models add --scenario warns about a load or vehicle kind the scenario never makes (it was accepted silently)', async () => {
    const scen = new URL('../examples/scenarios/distribution-centre.json', import.meta.url).pathname;
    const tote = new URL('../examples/assets/tote.glb', import.meta.url).pathname;
    const fork = new URL('../examples/assets/forklift.glb', import.meta.url).pathname;
    const models = join(dir, 'kinds.json');
    const bad = await cli('models', 'add', 'load:crate', tote, '--models', models, '--scenario', scen);
    expect(bad.code).toBe(0);
    expect(bad.err).toMatch(/never makes a load of kind "crate" .*"load:crate" may never be drawn/);
    expect((await cli('models', 'add', 'vehicle:agv', fork, '--models', models, '--scenario', scen)).err).toMatch(/never makes a vehicle of kind "agv" \(it has "forklift"\)/);
    expect((await cli('models', 'add', 'load:tote', tote, '--models', models, '--scenario', scen)).err).not.toMatch(/never makes/);
    expect((await cli('models', 'add', 'vehicle:forklift', fork, '--models', models, '--scenario', scen)).err).not.toMatch(/never makes/);
  }, 60_000);

  it('models add prints small sizes with significant figures, not "0 × 0"', async () => {
    const glb = new URL('../examples/assets/forklift.glb', import.meta.url).pathname;
    const r = await cli('models', 'add', 'vehicle:forklift', glb, '--models', join(dir, 'models.json'), '--scale', '0.00001');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/: 0\.0000\d+ × 0\.0000\d+ × 0\.0000\d+ m/);
  }, 60_000);
});

describe.skipIf(!distFresh())('the no-bundler global leaves the authoring tools out', () => {
  it('stubs the schema, DXF/layout import, conveyorGraph, staticChecks, validateKpis and USDZ export with a clear error (about 14 KiB gzipped)', async () => {
    const { readFileSync } = await mod('node:fs');
    const code: string = readFileSync(new URL('../dist/standalone/openflow3d.js', import.meta.url), 'utf8');
    for (const n of ['scenarioJsonSchema', 'layoutToScenario', 'dxfToLayout', 'dxfLayers', 'parseDxf', 'conveyorGraph', 'graphToScenario', 'staticChecks', 'validateKpis', 'exportUSDZ', 'flattenForExport'])
      expect(code, n).toContain(`${n} needs openflow3d-tools.js: add <script src=`); // the full message is checked in a page: test/standalone-tools.test.ts
    // Their code is gone: the DXF reader's binary check and the schema's $id.
    expect(code).not.toContain('AutoCAD Binary DXF');
    expect(code).not.toContain('schema/scenario-v1.json');
    // What a page uses is still there.
    expect(code).toContain('scenarioTimeline');
    // The page bundles never had them.
    expect(readFileSync(new URL('../dist/standalone/scene.js', import.meta.url), 'utf8')).not.toContain('AutoCAD Binary DXF');
  });
});
