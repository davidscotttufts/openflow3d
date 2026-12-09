// Gap-closing round 4 for the scenario tools: input checks in conveyorGraph and
// graphToScenario, negative-radius and unitless DXF drawings, one rule for
// values a sweep run leaves out, misspelt option keys, confidence levels
// checked before any run, a worker-pool size cap and seeded results that pair
// by seed, coordinate bounds in validation, and strict CLI flags.
import { describe, expect, it, vi } from 'vitest';
import { pacer } from './helpers/yielding.js';
import {
  SCENARIO_LIMITS,
  capacitySweep,
  compareScenarios,
  conveyorGraph,
  dxfToLayout,
  graphToScenario,
  layoutToScenario,
  pairResults,
  pairedComparison,
  replicateScenario,
  summarize,
  validateScenario,
} from '../src/core/index.js';
import { ScenarioPool, type WorkerLike, handleRun } from '../src/worker/index.js';
import { Simulation, Track, buildScenario, loadOverlaps } from '../src/core/index.js';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const mod = (m: string) => import(m) as Promise<any>;
const { mkdtempSync, writeFileSync, existsSync, readFileSync, readdirSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');

const P = (x: number, z: number) => [x, 0.8, z];
const line = (extra: Record<string, unknown> = {}) => ({
  version: 1,
  duration: 300,
  nodes: [
    { type: 'source', id: 'src', output: 'belt', interval: { exp: 20 } },
    { type: 'track', id: 'belt', path: { start: P(0, 0), segments: [{ straight: 10 }] }, exits: ['sink'] },
    { type: 'sink', id: 'sink' },
  ],
  kpis: [{ name: 'T', rate: 'sink.consumed' }],
  ...extra,
});
const seg = (a: number[], b: number[], x: Record<string, unknown> = {}) => ({ a, b, ...x }) as any;

describe('conveyorGraph checks its input', () => {
  const good = seg([0, 0, 0], [5, 0, 0]);
  it('names a piece with a coordinate that is not a finite number (it was dropped silently, or crashed in toFixed)', () => {
    expect(() => conveyorGraph({ segments: [good, seg([5, 0, 0], [NaN, 0, 3])] })).toThrow(/conveyorGraph: segments\[1\]\.b must be \[x, y, z\]/);
    expect(() => conveyorGraph({ segments: [seg(['0', 0, 0] as any, [5, 0, 0])] })).toThrow(/segments\[0\]\.a must be \[x, y, z\]/);
    expect(() => conveyorGraph({ segments: [seg([0, 0], [5, 0])] })).toThrow(/segments\[0\]\.a/);
    expect(() => conveyorGraph({ segments: [seg([0, 0, 0], [5, 0, 0], { arc: { cx: NaN, cz: 0, sweep: 1 } })] })).toThrow(/segments\[0\]\.arc/);
  });
  it('names a missing or malformed input', () => {
    expect(() => conveyorGraph(null as any)).toThrow(/conveyorGraph: input must be \{ segments/);
    expect(() => conveyorGraph({} as any)).toThrow(/conveyorGraph: segments must be a list/);
    expect(() => conveyorGraph({ segments: [null] } as any)).toThrow(/segments\[0\] must be/);
  });
  it('checks piece fields, markers and options', () => {
    expect(() => conveyorGraph({ segments: [seg([0, 0, 0], [5, 0, 0], { width: -1 })] })).toThrow(/segments\[0\]\.width must be/);
    expect(() => conveyorGraph({ segments: [seg([0, 0, 0], [5, 0, 0], { flow: 'up' })] })).toThrow(/segments\[0\]\.flow must be "ab" or "ba"/);
    expect(() => conveyorGraph({ segments: [good], markers: [{ at: [0, 0, 0], role: 'begin' as any }] })).toThrow(/markers\[0\]\.role must be "start" or "end"/);
    expect(() => conveyorGraph({ segments: [good], markers: [{ at: [0, NaN, 0], role: 'start' }] })).toThrow(/markers\[0\]\.at/);
    expect(() => conveyorGraph({ segments: [good] }, { merge: -1 })).toThrow(/conveyorGraph: merge must be/);
    expect(() => conveyorGraph({ segments: [good] }, { fillet: NaN })).toThrow(/conveyorGraph: fillet must be/);
    expect(() => conveyorGraph({ segments: [good] }, { offset: [0, 0] as any })).toThrow(/conveyorGraph: offset must be/);
    expect(() => conveyorGraph({ segments: [good] }, { snp: 2 } as any)).toThrow(/unknown option "snp" \(did you mean "snap"\?\)/);
  });
  it('still builds the same runs from good input', () => {
    const g = conveyorGraph({ segments: [seg([10, 0, 5], [10, 0, 0]), seg([5, 0, 0], [0, 0, 0]), seg([5.03, 0, 0], [10, 0, 0])], markers: [{ at: [0, 0, 0], role: 'start' }] });
    expect(g.runs.length).toBe(1);
    expect(g.runs[0]!.pts[0]).toEqual([0, 0, 0]);
    expect(g.runs[0]!.pts.at(-1)).toEqual([10, 0, 5]);
    // A zero-length piece is a drawing artefact, still skipped.
    expect(conveyorGraph({ segments: [seg([0, 0, 0], [0, 0, 0]), good] }).runs.length).toBe(1);
  });
});

describe('graphToScenario checks its options', () => {
  const g = conveyorGraph({ segments: [seg([0, 0, 0], [5, 0, 0])] });
  it('refuses a rate or speed it cannot use, as layoutToScenario does (it wrote interval { exp: -720 })', () => {
    expect(() => graphToScenario(g, { rate: -5 })).toThrow(/graphToScenario: rate must be arrivals per hour, > 0/);
    expect(() => graphToScenario(g, { rate: 0 })).toThrow(/rate must be/);
    expect(() => graphToScenario(g, { speed: 0 })).toThrow(/graphToScenario: speed must be/);
    expect(() => graphToScenario(g, { rat: 5 } as any)).toThrow(/unknown option "rat" \(did you mean "rate"\?\)/);
    expect(() => graphToScenario(null as any)).toThrow(/graphToScenario: graph must be/);
    expect(validateScenario(graphToScenario(g, { rate: 60 }))).toEqual([]);
  });
});

describe('DXF import', () => {
  const dxf = (header: string, entities: string) => `0\nSECTION\n2\nHEADER\n${header}0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${entities}0\nENDSEC\n0\nEOF\n`;
  const lineE = '0\nLINE\n5\n1A\n8\nCONV\n10\n0\n20\n0\n30\n0\n11\n10\n21\n0\n31\n0\n';
  const arcE = (r: number) => `0\nARC\n5\n1B\n8\nCONV\n10\n10\n20\n2\n30\n0\n40\n${r}\n50\n270\n51\n360\n`;
  it('skips an arc with a radius that is not > 0, with a warning (it became a conveyor in the wrong place)', () => {
    for (const r of [-2, 0]) {
      const warnings: string[] = [];
      const layout = dxfToLayout(dxf('9\n$INSUNITS\n70\n6\n', lineE + arcE(r)), { onWarning: (m) => warnings.push(m) });
      expect(layout.conveyors.length, String(r)).toBe(1);
      expect(warnings.join('\n')).toMatch(/ARC 1B on layer "CONV": radius .* must be > 0, skipped/);
    }
    // A good arc still joins the line.
    expect(dxfToLayout(dxf('9\n$INSUNITS\n70\n6\n', lineE + arcE(2))).conveyors.length).toBe(1);
  });
  it('refuses misspelt option keys in dxfToLayout and layoutToScenario', () => {
    expect(() => dxfToLayout(dxf('', lineE), { scal: 0.001 } as any)).toThrow(/dxfToLayout: unknown option "scal" \(did you mean "scale"\?\)/);
    expect(() => layoutToScenario({ conveyors: [{ points: [[0, 0], [5, 0]] }], stations: [] }, { rte: 60 } as any)).toThrow(/layoutToScenario: unknown option "rte" \(did you mean "rate"\?\)/);
  });
  it('warns when the drawing gives no units and no scale is given (a mm drawing became 1000 times too big)', () => {
    for (const header of ['', '9\n$INSUNITS\n70\n0\n', '9\n$INSUNITS\n70\n99\n']) {
      const warnings: string[] = [];
      dxfToLayout(dxf(header, lineE), { onWarning: (m) => warnings.push(m) });
      expect(warnings.join('\n'), JSON.stringify(header)).toMatch(/no drawing units .*treated as metres.*scale/);
    }
    const quiet: string[] = [];
    dxfToLayout(dxf('', lineE), { scale: 0.001, onWarning: (m) => quiet.push(m) });
    dxfToLayout(dxf('9\n$INSUNITS\n70\n4\n', lineE), { onWarning: (m) => quiet.push(m) });
    expect(quiet).toEqual([]);
  });
});

describe('scenario validation bounds coordinates and lengths', () => {
  it('refuses a point or a length beyond SCENARIO_LIMITS.maxExtent (a 1e12 m conveyor validated and ran)', () => {
    const far = line();
    (far.nodes[1] as any).path.segments = [{ straight: 1e12 }];
    expect(validateScenario(far)).toEqual([{ path: 'nodes[1].path.segments[0].straight', message: expect.stringMatching(/at most 100000 m/) }]);
    const at = line();
    (at.nodes[1] as any).path.start = [1e9, 0, 0];
    expect(validateScenario(at)).toEqual([{ path: 'nodes[1].path.start', message: expect.stringMatching(/within ±100000 m/) }]);
    const big = line();
    (big.nodes[1] as any).path.segments = [{ arc: [1e7, 90] }];
    expect(validateScenario(big).map((i) => i.path)).toEqual(['nodes[1].path.segments[0].arc']);
    expect(SCENARIO_LIMITS.maxExtent).toBe(100_000);
  });
  it('accepts a rate profile point at hour 24, as RateProfile does', () => {
    const s = line();
    (s.nodes[0] as any) = { type: 'source', id: 'src', output: 'belt', rate: [[0, 60], [24, 60]] };
    expect(validateScenario(s)).toEqual([]);
    (s.nodes[0] as any).rate = [[0, 60], [24.5, 60]];
    expect(validateScenario(s)[0]?.message).toMatch(/hour 0–24/);
  });
});

describe('capacitySweep', () => {
  it('leaves a value a run does not report out of the mean, like a missing utilisation, and says so (it was averaged as 0)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const r = await capacitySweep({ loads: [100], seeds: [1, 2], run: (load, seed) => ({ throughput: load, utilisation: (seed === 1 ? { s: 0.8 } : {}) as Record<string, number>, values: (seed === 1 ? { q: 10 } : {}) as Record<string, number> }) });
      const p = r.points[0]!;
      expect(p.values.q).toEqual({ mean: 10, min: 10, max: 10 });
      expect(p.utilisation.s).toBe(0.8);
      expect(p.missing).toEqual({ 'utilisation.s': 1, 'values.q': 1 });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls.map((c) => String(c[0])).join('\n')).toMatch(/capacitySweep: left out of the mean, not counted as 0 .*utilisation "s" in 1 of 2 runs at load 100; value "q" in 1 of 2 runs at load 100/);
      // Nothing missing: no field, no warning.
      warn.mockClear();
      const full = await capacitySweep({ loads: [100], seeds: [1, 2], run: (load) => ({ throughput: load, values: { q: 1 } }) });
      expect(full.points[0]!.missing).toBeUndefined();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
  it('checks run, level and option names before any run', async () => {
    let calls = 0;
    const run = (l: number) => (calls++, { throughput: l });
    await expect(capacitySweep({ loads: [1], run: 5 as any })).rejects.toThrow(/capacitySweep: run must be a function/);
    await expect(capacitySweep({ loads: [1, 2, 3], level: 0.8, run })).rejects.toThrow(/capacitySweep: level must be 0.9, 0.95 or 0.99/);
    await expect(capacitySweep({ loads: [1, 2], keepup: 0.5, run } as any)).rejects.toThrow(/capacitySweep: unknown option "keepup" \(did you mean "keepUp"\?\)/);
    expect(calls).toBe(0);
  });
});

describe('replications and comparisons', () => {
  it('checks the confidence level up front, naming the caller', () => {
    expect(() => replicateScenario(line(), { seeds: [1], level: 0.8 })).toThrow(/replicateScenario: level must be 0.9, 0.95 or 0.99/);
    expect(() => pairedComparison(line(), line(), { seeds: [1, 2], level: 0.8 })).toThrow(/level must be 0.9, 0.95 or 0.99/);
    expect(() => summarize([1], 0.8)).toThrow(/summarize: level must be/);
  });
  it('compareScenarios refuses misspelt option and variant keys', () => {
    expect(() => compareScenarios([{ nmae: 'a', scenario: line() } as any])).toThrow(/compareScenarios: variants\[0\]: unknown key "nmae" \(did you mean "name"\?\)/);
    expect(() => compareScenarios([{ scenario: line() } as any])).toThrow(/compareScenarios: variants\[0\]\.name must be a non-empty string/);
    expect(() => compareScenarios([{ name: 'a', scenario: line() }], { sed: 2 } as any)).toThrow(/compareScenarios: unknown option "sed" \(did you mean "seed"\?\)/);
    expect(() => compareScenarios('x' as any)).toThrow(/compareScenarios: variants must be a non-empty list/);
  });
  it('pairResults pairs seeded results by seed, whatever their order (it paired by position)', () => {
    const res = (seed: number, v: number) => ({ seed, kpis: [{ name: 'T', value: v }] });
    const base = [res(1, 10), res(2, 20), res(3, 30)];
    const variant = [res(3, 31), res(1, 11), res(2, 21)];
    const d = pairResults(base, variant)[0]!;
    expect(d.diff.mean).toBe(1);
    expect(d.diff.sd).toBe(0);
    // Seeds in one arm only are left out, with a warning.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const e = pairResults(base, [res(1, 11), res(2, 21), res(4, 99)])[0]!;
      expect(e.diff.n).toBe(2);
      expect(warn.mock.calls.map((c) => String(c[0])).join('\n')).toMatch(/pairResults: .*seeds? 3, 4/);
    } finally {
      warn.mockRestore();
    }
    // Results without seeds still pair by position.
    expect(pairResults([{ kpis: [{ name: 'T', value: 1 }] }], [{ kpis: [{ name: 'T', value: 3 }] }])[0]!.diff.mean).toBe(2);
  });
});

describe('worker pool', () => {
  const fake = () => ({ postMessage() {}, addEventListener() {}, terminate() {} }) as WorkerLike;
  it('caps the number of workers (100 000 were spawned)', () => {
    let made = 0;
    const count = () => (made++, fake());
    expect(() => new ScenarioPool(count, 100_000)).toThrow(/ScenarioPool: size 100000 is more than the limit of \d+ workers \(2 × the \d+ CPUs/);
    expect(made).toBe(0);
    new ScenarioPool(count, 2).close();
    expect(made).toBe(2);
  });
  it('refuses a misspelt run option before taking a worker', async () => {
    const pool = new ScenarioPool(fake, 1);
    await expect(pool.run(line(), { durration: 5 } as any)).rejects.toThrow(/ScenarioPool.run: unknown option "durration" \(did you mean "duration"\?\)/);
    await expect(pool.replicate(line(), [1, 2], { sede: 1 } as any)).rejects.toThrow(/unknown option "sede"/);
    pool.close();
  });
  it('a result carries the seed it ran with', () => {
    const r = handleRun({ of3dRun: 1, id: 1, scenario: line({ seed: 7 }), duration: 60 });
    expect(r.ok && r.result.seed).toBe(7);
    const s = handleRun({ of3dRun: 1, id: 2, scenario: line(), seed: 3, duration: 60 });
    expect(s.ok && s.result.seed).toBe(3);
  });
});

describe.skipIf(!distFresh())('CLI: every flag is checked, build targets, compare usage', () => {
  const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
  const dir: string = mkdtempSync(join(tmpdir(), 'of3d-r4t-'));
  const file = (name: string, content: unknown) => {
    const p = join(dir, name);
    writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content));
    return p;
  };
  const cli = async (...args: string[]) => {
    const r = await runNode([bin, ...args]);
    return { code: r.code as number, out: r.out, err: r.err };
  };

  it('refuses an unknown build target (it built a normal page)', async () => {
    const s = file('t.json', line());
    const out = join(dir, 'i.html');
    const r = await cli('build', s, '-o', out, '--target', 'foo');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/--target must be openwop-plugin, not "foo"/);
    expect(existsSync(out)).toBe(false);
  }, 60_000);

  it('bounds --every below by the time step, and refuses it without --csv (1e-9 hung)', async () => {
    const s = file('e.json', line({ dt: 0.1 }));
    const tiny = await cli('run', s, '--every', '1e-9', '--csv', join(dir, 'k.csv'));
    expect(tiny.code).toBe(1);
    expect(tiny.err).toMatch(/--every must be at least the time step \(0.1 s\)/);
    for (const v of ['0', '-1', '5']) {
      const r = await cli('run', s, '--every', v);
      expect(r.code, v).toBe(1);
      expect(r.err, v).toMatch(/--every/);
    }
    expect((await cli('run', s, '--every', '0.1', '--csv', join(dir, 'k.csv'), '--duration', '10')).code).toBe(0);
  }, 60_000);

  it('checks every numeric flag that is given, whether or not the command uses it', async () => {
    const s = file('n.json', line());
    const r = await cli('validate', s, '--duration', 'abc');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/--duration does not apply to validate|--duration must be a decimal number/);
    const unused = await cli('run', s, '--duration', '10', '--budget', '-3');
    expect(unused.code).toBe(1);
    expect(unused.err).toMatch(/--budget does not apply to run/);
  }, 60_000);

  it('refuses a flag given twice (it silently took the last)', async () => {
    const s = file('d.json', line());
    const r = await cli('run', s, '--seed', '1', '--seed', '2');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/--seed is given twice/);
  }, 60_000);

  it('compare with one file says what is missing', async () => {
    const s = file('c.json', line());
    const r = await cli('compare', s);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/compare: give two or more scenario files .*not 1\. Usage: openflow3d compare/);
  }, 60_000);
});

describe('cookbook', () => {
  const dir = new URL('../docs/cookbook/', import.meta.url);
  it('queues stay apart: no two loads on one track overlap (stations-along-line overlapped at its spur corners)', async () => {
    const pace = pacer(); // lets the test worker answer during the runs (every cookbook scenario for 20 minutes)
    for (const f of readdirSync(dir).filter((x: string) => x.endsWith('.json')).sort()) {
      const spec = JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
      const sim = new Simulation({ seed: spec.seed ?? 1, dt: spec.dt });
      sim.on('warning', () => {});
      buildScenario(sim, spec);
      let same = 0;
      for (let t = 0; t < 1200; t += 1) {
        sim.advanceTo(t);
        for (const [a, b] of loadOverlaps(sim, 0.005)) {
          const h = sim.getLoad(+a)?.holder;
          if (h instanceof Track && h === sim.getLoad(+b)?.holder) same++;
        }
        await pace();
      }
      expect(same, f).toBe(0);
    }
  }, 120_000);
});
