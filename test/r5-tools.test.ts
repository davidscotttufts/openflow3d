// Gap-closing round 5 for the scenario tools: arguments that gave raw
// TypeErrors now name themselves (dxfToLayout, summarizeResults, pairResults,
// ScenarioPool.all, inspectGltf, writeGlb), misspelt layout and graph keys are
// errors, layoutToScenario checks its numbers up front, the scenario format
// takes `curveSpacing` and bounds `spacing`, a bad rate profile names the bad
// point, duplicate variant names and fractional degrees of freedom are
// refused, summaries of huge values don't overflow, a NaN never reaches a GLB,
// and the CLI's usage errors are one line (with --version).
import { describe, expect, it } from 'vitest';
import { pacer } from './helpers/yielding.js';
import {
  SCENARIO_LIMITS,
  Simulation,
  buildScenario,
  compareScenarios,
  conveyorGraph,
  dxfToLayout,
  layoutToScenario,
  pairResults,
  parseDxf,
  scenarioJsonSchema,
  summarize,
  summarizeResults,
  tCritical,
  validateScenario,
} from '../src/core/index.js';
import { ScenarioPool, type WorkerLike } from '../src/worker/index.js';
import { boxMesh, inspectGltf, writeGlb } from '../src/assets/index.js';
import { Track, loadOverlaps } from '../src/core/index.js';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const P = (x: number, z: number) => [x, 0.8, z];
const line = (track: Record<string, unknown> = {}, source: Record<string, unknown> = { interval: { exp: 20 } }) => ({
  version: 1,
  duration: 300,
  nodes: [
    { type: 'source', id: 'src', output: 'belt', ...source },
    { type: 'track', id: 'belt', path: { start: P(0, 0), segments: [{ straight: 10 }] }, exits: ['sink'], ...track },
    { type: 'sink', id: 'sink' },
  ],
  kpis: [{ name: 'T', rate: 'sink.consumed' }],
});

describe('arguments that gave raw TypeErrors name themselves', () => {
  it('dxfToLayout(null) and parseDxf(42)', () => {
    expect(() => dxfToLayout(null as any)).toThrow(/DXF text must be a string \(the file's contents\), not null/);
    expect(() => parseDxf(42 as any)).toThrow(/DXF text must be a string .*not number/);
  });
  it('a layer pattern given as a string (it said "convLayer.test is not a function")', () => {
    const dxf = '0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n';
    expect(() => dxfToLayout(dxf, { conveyorLayer: '(' as any })).toThrow(/dxfToLayout: conveyorLayer must be a regular expression .*not the string "\(" \(use new RegExp/);
    expect(() => dxfToLayout(dxf, { stationLayer: 5 as any })).toThrow(/dxfToLayout: stationLayer must be a regular expression/);
    expect(dxfToLayout(dxf, { conveyorLayer: /belt/i })).toEqual({ conveyors: [], stations: [] });
  });
  it('summarizeResults and pairResults with a null or malformed result', () => {
    expect(() => summarizeResults([null] as any)).toThrow(/summarizeResults: results\[0\] must be a ScenarioPool result .*not null/);
    expect(() => summarizeResults(null as any)).toThrow(/summarizeResults: results must be a list/);
    expect(() => summarizeResults([{ kpis: [null] }] as any)).toThrow(/results\[0\]\.kpis\[0\] must be \{ name, value \}/);
    const ok = [{ kpis: [{ name: 'T', value: 1 }] }];
    expect(() => pairResults(ok, [{}] as any)).toThrow(/pairResults: variant\[0\] must be a ScenarioPool result/);
    expect(summarizeResults(ok)[0]!.summary.mean).toBe(1);
  });
  it('ScenarioPool.all(null) is a rejected promise naming the argument, not a synchronous throw', async () => {
    const fake = () => ({ postMessage() {}, addEventListener() {}, terminate() {} }) as WorkerLike;
    const pool = new ScenarioPool(fake, 1);
    let p: Promise<unknown> | undefined;
    expect(() => (p = pool.all(null as any))).not.toThrow();
    await expect(p).rejects.toThrow(/ScenarioPool.all: scenarios must be a list of scenarios, not null/);
    await expect(pool.all([])).resolves.toEqual([]);
    pool.close();
  });
  it('inspectGltf(null) and writeGlb(null)', () => {
    expect(() => inspectGltf(null as any)).toThrow(/inspectGltf: data must be the file's bytes \(a Uint8Array or Buffer\), not null/);
    expect(() => writeGlb(null as any)).toThrow(/writeGlb: meshes must be a list/);
    expect(() => writeGlb([null as any])).toThrow(/writeGlb: meshes\[0\] must be a mesh/);
  });
});

describe('a NaN never reaches a GLB (its bounds hid it)', () => {
  it('boxMesh refuses NaN corners and an inverted box', () => {
    expect(() => boxMesh('b', [NaN, 0, 0], [1, 1, 1])).toThrow(/boxMesh "b": min and max must be \[x, y, z\] of finite numbers/);
    expect(() => boxMesh('b', [0, 0, 0], [-1, 1, 1])).toThrow(/boxMesh "b": min \[0,0,0\] must not be above max/);
  });
  it('writeGlb refuses non-finite positions and placements, naming the mesh', () => {
    const m = boxMesh('crate', [0, 0, 0], [1, 1, 1]);
    const bad = { ...m, positions: m.positions.slice() };
    bad.positions[4] = Number.NaN;
    expect(() => writeGlb([m, bad])).toThrow(/writeGlb: meshes\[1\] \("crate"\)\.positions\[4\] is NaN/);
    expect(() => writeGlb([{ ...m, translation: [0, Infinity, 0] }])).toThrow(/meshes\[0\] \("crate"\)\.translation must be 3 finite numbers/);
    expect(inspectGltf(writeGlb([m])).meshes.length).toBe(1);
  });
  it('inspectGltf reports accessor bounds that are null (NaN written as JSON)', () => {
    const gltf = { asset: { version: '2.0' }, accessors: [{ count: 0, type: 'VEC3', componentType: 5126, min: [null, 0, 0], max: [1, 1, 1] }], meshes: [] };
    const out = new TextEncoder().encode(JSON.stringify(gltf));
    expect(() => inspectGltf(out)).toThrow(/glTF: accessor 0 has min \[null,0,0\]; every entry must be a finite number/);
  });
});

describe('layout and graph import: misspelt keys and bad numbers are errors', () => {
  const conv = [{ points: [[0, 0], [5, 0]] as [number, number][] }];
  it('a misspelt layout key (statoins) or entry key (pionts) used to be ignored', () => {
    expect(() => layoutToScenario({ conveyors: conv, statoins: [] } as any)).toThrow(/layout: unknown key "statoins" \(did you mean "stations"\?\)/);
    expect(() => layoutToScenario({ conveyors: [{ points: conv[0]!.points, sped: 1 }], stations: [] } as any)).toThrow(/layout.conveyors\[0\]: unknown key "sped" \(did you mean "speed"\?\)/);
    expect(() => layoutToScenario({ conveyors: conv, stations: [{ at: [6, 0], processtime: 5 }] } as any)).toThrow(/layout.stations\[0\]: unknown key "processtime" \(did you mean "processTime"\?\)/);
    expect(() => layoutToScenario({ conveyors: conv, stations: [{ at: [6, 0], yaw: Number.NaN }] })).toThrow(/layout.stations\[0\].yaw must be degrees/);
  });
  it('layoutToScenario checks processTime, speed, height and snap up front, like rate', () => {
    const l = { conveyors: conv, stations: [] };
    expect(() => layoutToScenario(l, { processTime: -1 })).toThrow(/layoutToScenario: processTime must be seconds ≥ 0, not -1/);
    expect(() => layoutToScenario(l, { processTime: Number.NaN })).toThrow(/processTime must be seconds ≥ 0, not NaN/);
    expect(() => layoutToScenario(l, { speed: 0 })).toThrow(/layoutToScenario: speed must be m\/s > 0, not 0/);
    expect(() => layoutToScenario(l, { snap: -1 })).toThrow(/layoutToScenario: snap must be metres ≥ 0/);
    expect(() => layoutToScenario(l, { height: Infinity })).toThrow(/layoutToScenario: height must be metres/);
    expect(validateScenario(layoutToScenario(l, { processTime: 0, speed: 1 }))).toEqual([]);
  });
  it('a misspelt graph segment or marker key (flw) used to be ignored', () => {
    expect(() => conveyorGraph({ segments: [{ a: [0, 0, 0], b: [5, 0, 0], flw: 'ab' }] } as any)).toThrow(/conveyorGraph: segments\[0\]: unknown key "flw" \(did you mean "flow"\?\)/);
    expect(() => conveyorGraph({ segments: [], marker: [] } as any)).toThrow(/conveyorGraph: input: unknown key "marker" \(did you mean "markers"\?\)/);
    expect(() => conveyorGraph({ segments: [{ a: [0, 0, 0], b: [5, 0, 0] }], markers: [{ at: [0, 0, 0], role: 'start', rol: 1 }] } as any)).toThrow(/markers\[0\]: unknown key "rol"/);
  });
});

describe('scenario format', () => {
  it('takes curveSpacing on a track and passes it to the engine', () => {
    expect(validateScenario(line({ curveSpacing: false }))).toEqual([]);
    expect(validateScenario(line({ curveSpacing: 'no' }))).toEqual([{ path: 'nodes[1].curveSpacing', message: 'must be true or false' }]);
    const build = (cs?: boolean) => buildScenario(new Simulation({ seed: 1 }), line(cs === undefined ? {} : { curveSpacing: cs }) as any).tracks[0]!.curveSpacing;
    expect([build(), build(false), build(true)]).toEqual([true, false, true]);
    const props = (scenarioJsonSchema as any).properties.nodes.items.oneOf.find((o: any) => o.properties.type.const === 'track').properties;
    expect(props.curveSpacing.type).toBe('boolean');
    expect(props.spacing.maximum).toBe(SCENARIO_LIMITS.maxSpacing);
  });
  it('quotes a value over its limit exactly, never rounded to the limit', () => {
    // 100.0001 was quoted as "got 100", equal to the limit it breaks
    expect(validateScenario(line({ spacing: 100.0001 }))).toEqual([{ path: 'nodes[1].spacing', message: 'must be ≤ 100 (got 100.0001); is there a typo?' }]);
  });

  it('bounds spacing (1e9 was accepted)', () => {
    expect(SCENARIO_LIMITS.maxSpacing).toBe(100);
    expect(validateScenario(line({ spacing: 1e9 }))).toEqual([{ path: 'nodes[1].spacing', message: 'must be ≤ 100 (got 1000000000); is there a typo?' }]);
    expect(validateScenario(line({ spacing: 100 }))).toEqual([]);
  });
  it('a bad rate profile names the bad point and says loads (sources) or orders (demand)', () => {
    const issues = (rate: unknown) => validateScenario(line({}, { rate }));
    expect(issues([[0, 10], [25, 10]])).toEqual([{ path: 'nodes[0].rate[1][0]', message: 'must be an hour of the day, hour 0–24, not 25' }]);
    expect(issues([[0, 10], [5, -1]])).toEqual([{ path: 'nodes[0].rate[1][1]', message: 'must be loads per hour (a number ≥ 0), not -1' }]);
    expect(issues([[0, 10], 5])).toEqual([{ path: 'nodes[0].rate[1]', message: 'must be a point [hour 0–24, loads per hour], not 5' }]);
    expect(issues('fast')[0]!.message).toMatch(/^must be loads per hour \(a number ≥ 0\), or a daily profile/);
    expect(issues([[0, 10], [12, 2e6]])).toEqual([{ path: 'nodes[0].rate[1][1]', message: `must be at most ${SCENARIO_LIMITS.maxRate} per hour; is there a typo?` }]);
    const demand = { ...line(), demand: [{ type: 'orders', rate: [[0, 'x']], skus: { count: 5 } }] };
    expect(validateScenario(demand)).toContainEqual({ path: 'demand[0].rate[0][1]', message: 'must be orders per hour (a number ≥ 0), not "x"' });
  });
});

describe('statistics', () => {
  it('compareScenarios refuses two variants with the same name', () => {
    expect(() => compareScenarios([{ name: 'A', scenario: line() }, { name: 'A', scenario: line() }])).toThrow(/compareScenarios: variants\[1\]\.name "A" is also the name of variants\[0\]/);
  });
  it('tCritical refuses a fractional df (1.5 gave 12.706)', () => {
    expect(() => tCritical(1.5)).toThrow(/tCritical: df must be a whole number of degrees of freedom \(n − 1\), not 1.5/);
    expect(tCritical(9)).toBe(2.262);
    expect(tCritical(Infinity)).toBe(1.96);
    expect(tCritical(0)).toBeNaN();
  });
  it('summarize does not overflow on values near the largest double (the mean was NaN)', () => {
    const s = summarize([1e308, 1e308, -1e308]);
    expect(s.mean).toBeCloseTo(1e308 / 3, -295);
    expect(Number.isFinite(s.sd)).toBe(true);
    expect(s.sd / 1e308).toBeCloseTo(Math.sqrt(((2 / 3) ** 2 * 2 + (4 / 3) ** 2) / 2), 10);
    // Ordinary values keep the plain sum's rounding.
    expect(summarize([0.1, 0.2, 0.3]).mean).toBe((0.1 + 0.2 + 0.3) / 3);
  });
});

describe('cookbook: stations along a line', () => {
  const mod = (m: string) => import(m) as Promise<any>;
  it('the spurs keep the default spacing (the page said 0.05 m boxes touch on corners) and queued cartons stay apart', async () => {
    const { readFileSync } = await mod('node:fs');
    const spec = JSON.parse(readFileSync(new URL('../docs/cookbook/stations-along-line.json', import.meta.url), 'utf8'));
    const spurs = spec.nodes.filter((n: { id: string }) => n.id.startsWith('spur'));
    expect(spurs.map((n: { spacing?: number }) => n.spacing)).toEqual([undefined, undefined, undefined]);
    const page = readFileSync(new URL('../docs/cookbook/stations-along-line.md', import.meta.url), 'utf8');
    expect(page).not.toMatch(/"spacing": 0\.15/);
    expect(page).toMatch(/about 75% busy/);
    const sim = new Simulation({ seed: 1, dt: spec.dt });
    sim.on('warning', () => {});
    const built = buildScenario(sim, spec);
    let same = 0;
    const pace = pacer(); // lets the test worker answer during the half hour (seconds of work under load)
    for (let t = 0.5; t <= 1800; t += 0.5) {
      sim.advanceTo(t);
      for (const [a, b] of loadOverlaps(sim, 0.005)) {
        const h = sim.getLoad(+a)?.holder;
        if (h instanceof Track && h.id.startsWith('spur') && h === sim.getLoad(+b)?.holder) same++;
      }
      await pace();
    }
    expect(same).toBe(0);
    // 60 cartons an hour per station at 45 s: 75% on average.
    const mean = built.stations.reduce((t, s) => t + s.utilisation(), 0) / built.stations.length;
    expect(mean).toBeGreaterThan(0.65);
    expect(mean).toBeLessThan(0.9);
  }, 120_000);
});

describe.skipIf(!distFresh())('CLI: usage errors are one line', () => {
  const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
  const cli = async (...args: string[]) => {
    const r = await runNode([bin, ...args]);
    return { code: r.code as number, out: r.out, err: r.err };
  };
  const oneLine = (r: { err: string }) => expect(r.err.trim().split('\n')).toHaveLength(1);
  it('--version prints the version', async () => {
    const r = await cli('--version');
    expect(r.code).toBe(0);
    expect(r.out.trim()).toMatch(/^\d+\.\d+\.\d+/);
    expect(r.out).not.toMatch(/Usage:/);
  }, 60_000);
  it('an unknown command, or build without -o, is one line and exit 1 (it printed the whole usage)', async () => {
    const bogus = await cli('bogus');
    expect(bogus).toMatchObject({ code: 1, out: '' });
    expect(bogus.err).toMatch(/^unknown command "bogus"; commands: validate, run, check/);
    oneLine(bogus);
    const build = await cli('build', 'docs/cookbook/merge.json');
    expect(build).toMatchObject({ code: 1, out: '' });
    expect(build.err).toMatch(/^openflow3d build: give -o <scene.html> for the page to write\. Usage: openflow3d build <scenario.json> -o <scene.html>/);
    oneLine(build);
    for (const args of [['run'], ['validate'], ['models'], ['assets', 'x'], ['import', 'a.dxf']]) {
      const r = await cli(...args);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.out, args.join(' ')).toBe('');
      oneLine(r);
      expect(r.err).toMatch(/Usage: openflow3d /);
    }
    const help = await cli('help');
    expect(help.code).toBe(0);
    expect(help.out).toMatch(/openflow3d --version/);
  }, 120_000);
});
