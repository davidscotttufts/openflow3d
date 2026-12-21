// Round 11, scenarios and tools findings.
import { describe, expect, it } from 'vitest';
import { Simulation, buildScenario, validateKpis, validateScenario } from '../src/core/index.js';
import { layoutToScenario } from '../src/scenario/index.js';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const { readFileSync, writeFileSync, mkdtempSync } = await ((m: string) => import(m) as Promise<Loose>)('node:fs');
const { tmpdir } = await ((m: string) => import(m) as Promise<Loose>)('node:os');
const { join } = await ((m: string) => import(m) as Promise<Loose>)('node:path');
const example = (f: string): Loose => JSON.parse(readFileSync(new URL(`../examples/scenarios/${f}.json`, import.meta.url), 'utf8'));

describe('finding 1: a bad choice list for order lines', () => {
  it('is an issue, not a crash', () => {
    for (const bad of ['', 'x', 1, {}, true, null]) {
      const spec = example('goods-to-person');
      spec.demand[0].lines = { choice: bad };
      const issues = validateScenario(spec);
      expect(issues.map((i) => i.path), JSON.stringify(bad)).toContain('demand[0].lines');
    }
  });
});

describe('finding 2: a KPI on a counter its node type never records', () => {
  const kpis = (list: Loose[]) => {
    const spec = example('goods-to-person');
    spec.kpis = list;
    const sim = new Simulation({ seed: 1 });
    return validateKpis(sim, buildScenario(sim, spec)).map((i) => i.message);
  };
  it('is refused for a node of a known type', () => {
    // pick1 is a station, aisle an aisle: neither consumes loads or times them in the system.
    expect(kpis([{ name: 'a', count: 'pick1.consumed' }, { name: 'b', mean: 'pick1.timeInSystem' }, { name: 'c', count: 'aisle.consumed' }])).toHaveLength(3);
    // What they do record, and any name under a track (a type with no list), stay accepted.
    expect(kpis([{ name: 'd', count: 'pick1.processed' }, { name: 'e', mean: 'pick1.wait' }, { name: 'f', count: 'aisle.retrieved' }, { name: 'g', count: 'main2.blocked' }])).toEqual([]);
  });
});

describe('finding 3: a drawn loop with a spur', () => {
  const sources = (conveyors: [number, number][][]) =>
    layoutToScenario({ conveyors: conveyors.map((points) => ({ points })), stations: [{ at: [16, 5] }] }).nodes.filter((n) => n.type === 'source').map((n) => (n as { output: string }).output);
  const loop: [number, number][] = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
  it('gets one infeed, like a loop without the spur', () => {
    expect(sources([loop, [[10, 5], [15, 5]]])).toEqual(['conveyor1']);
    expect(sources([loop])).toEqual(['conveyor1']);
  });
  it('still gives a free start its own source, and adds none where one already reaches', () => {
    expect(sources([[[0, 0], [10, 0]], [[10, 0], [10, 5], [15, 5]]])).toEqual(['conveyor1']);
    expect(sources([[[0, 0], [10, 0]], [[20, 0], [15, 5]]])).toEqual(['conveyor1', 'conveyor2']);
  });
});

describe('finding 4: ends joined within snap', () => {
  const ends = (conveyors: [number, number][][]) => {
    const s = layoutToScenario({ conveyors: conveyors.map((points) => ({ points })), stations: [] });
    const tracks = s.nodes.filter((n) => n.type === 'track') as Array<{ id: string; exits: string[]; path: { start: number[]; segments: { to: number[] }[] } }>;
    const at = (id: string) => tracks.find((t) => t.id === id)!;
    const end = (id: string) => at(id).path.segments.at(-1)!.to;
    // Every conveyor that feeds another ends exactly where that one starts.
    return tracks.flatMap((t) => t.exits.filter((x) => tracks.some((u) => u.id === x)).map((x) => Math.hypot(end(t.id)[0]! - at(x).path.start[0]!, end(t.id)[2]! - at(x).path.start[2]!)));
  };
  it('closes the gap, in a line, at a side merge, and round a loop', () => {
    const line = ends([[[0, 0], [10, 0]], [[10.3, 0], [20, 0]]]);
    const side = ends([[[0, 0], [20, 0]], [[10, -5], [10, -0.3]]]);
    const loop = ends([[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0.4]]]);
    for (const [name, gaps] of Object.entries({ line, side, loop })) {
      expect(gaps.length, name).toBeGreaterThan(0);
      for (const g of gaps) expect(g, name).toBeLessThan(1e-9);
    }
  });
});

describe.skipIf(!distFresh())('finding 5: models add into a file that is not a models file', () => {
  const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
  const glb = new URL('./fixtures/draco-box.glb', import.meta.url).pathname;
  it('refuses it and leaves it as it was, but takes a models file with a misspelt slot beside real ones', async () => {
    const dir: string = mkdtempSync(join(tmpdir(), 'of3d-r11m-'));
    const proof = join(dir, 'a.proof.json');
    const text = JSON.stringify({ format: 'openflow3d-proof', digest: 'abc', verdict: 'pass' });
    writeFileSync(proof, text);
    const r = await runNode([bin, 'models', 'add', 'load', glb, '--models', proof]);
    expect(r.code).toBe(1);
    expect(r.err).toContain('is not a models file');
    expect(readFileSync(proof, 'utf8')).toBe(text);
    const models = join(dir, 'models.json');
    writeFileSync(models, JSON.stringify({ load: { src: 'x.glb' }, lodd: { src: 'y.glb' } }));
    expect((await runNode([bin, 'models', 'add', 'station', glb, '--models', models])).code).toBe(0);
    expect(Object.keys(JSON.parse(readFileSync(models, 'utf8')))).toContain('station');
  }, 60_000);
});
