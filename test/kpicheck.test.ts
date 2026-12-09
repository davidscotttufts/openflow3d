import { describe, expect, it } from 'vitest';
import { Simulation, buildScenario, runScenario, validateKpis } from '../src/core/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync, readdirSync } = await mod('node:fs');

const line = {
  version: 1,
  nodes: [
    { type: 'source', id: 'src', output: 'belt', interval: 5 },
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ straight: 6 }] }, exits: ['snk'] },
    { type: 'sink', id: 'snk' },
  ],
};

describe('validateKpis', () => {
  it('flags a KPI on a counter nothing records, with a suggestion', () => {
    const spec = { ...line, kpis: [{ name: 'out', rate: 'snk.in' }, { name: 'ok', count: 'snk.consumed' }, { name: 'tis', mean: 'snk.timeInSystem' }] };
    const sim = new Simulation({ seed: 1 });
    const built = buildScenario(sim, spec);
    const issues = validateKpis(sim, built);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.path).toBe('kpis[0].rate');
    expect(issues[0]!.message).toMatch(/snk\.consumed/);
  });

  it('flags an unknown node, a typo and a stat read as a counter', () => {
    const spec = { ...line, kpis: [{ name: 'a', count: 'sink.consumed' }, { name: 'b', count: 'snk.consumd' }, { name: 'c', count: 'snk.timeInSystem' }, { name: 'd', mean: 'snk.consumed' }] };
    const sim = new Simulation({ seed: 1 });
    const issues = validateKpis(sim, buildScenario(sim, spec));
    expect(issues.map((i) => i.path)).toEqual(['kpis[0].count', 'kpis[1].count', 'kpis[2].count', 'kpis[3].mean']);
    expect(issues[0]!.message).toMatch(/no node "sink".*did you mean "snk"/);
    expect(issues[1]!.message).toMatch(/did you mean "snk.consumed"/);
    expect(issues[2]!.message).toMatch(/statistic, not a counter/);
    expect(issues[3]!.message).toMatch(/counter, not a statistic/);
  });

  it('suggests the run-wide orders.completed for a misspelt orders counter, and lists it with what the demand records', () => {
    const gtp = JSON.parse(readFileSync(new URL('../examples/scenarios/goods-to-person.json', import.meta.url), 'utf8'));
    const spec = { ...gtp, kpis: [{ name: 'a', count: 'orders.complted' }, { name: 'b', count: 'orders.xyzzyxyzzy' }, { name: 'c', mean: 'orders.cycleTme' }] };
    const sim = new Simulation({ seed: 1 });
    const issues = validateKpis(sim, buildScenario(sim, spec));
    expect(issues[0]!.message).toMatch(/did you mean "orders\.completed"\?/);
    expect(issues[1]!.message).toMatch(/known: orders\.created, orders\.lines, orders\.completed\)/);
    expect(issues[2]!.message).toMatch(/did you mean "orders\.cycleTime"\?/);
  });

  it('accepts names recorded during a run (custom counters)', () => {
    const spec = { ...line, kpis: [{ name: 'x', count: 'custom.thing' }] };
    const { sim, built } = runScenario(spec, { duration: 10 });
    expect(validateKpis(sim, built)).toHaveLength(1);
    sim.metrics.inc('custom.thing');
    expect(validateKpis(sim, built)).toEqual([]);
  });

  it('finds no problem in the example scenarios', () => {
    const dir = new URL('../examples/scenarios/', import.meta.url);
    for (const f of readdirSync(dir).filter((x: string) => x.endsWith('.json'))) {
      const spec = JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
      const sim = new Simulation({ seed: 1 });
      const built = buildScenario(sim, spec);
      expect(validateKpis(sim, built), f).toEqual([]);
    }
  });
});
