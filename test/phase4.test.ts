// Phase 4 of the AI roadmap: sanity checks, queueing references, scenario diffs.
import { describe, expect, it } from 'vitest';
import { FlowMonitor, diffScenarios, mmcReference, sanityChecks } from '../src/ai/index.js';
import { Simulation } from '../src/core/index.js';
import { buildScenario } from '../src/scenario/index.js';

import { distributionCentreSpec } from '../examples/scenarios/distribution-centre.js';

/** Poisson arrivals, one a minute, into a 39.4 m buffer conveyor (2 m/s) and `servers` exponential servers (mean 150 s). */
const queue = (servers: number, interval = 60, buffer = 39.4) => ({
  version: 1 as const,
  dt: 0.5,
  nodes: [
    { type: 'source', id: 'in', output: 'q', interval: { exp: interval } },
    { type: 'track', id: 'q', path: { start: [-buffer - 0.6, 0.8, 0], segments: [{ straight: buffer }] }, speed: 2, exits: ['servers'] },
    { type: 'station', id: 'servers', position: [0, 0.8, 0], capacity: servers, processTime: { exp: 150 }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
});

function run(spec: unknown, seed: number, seconds: number) {
  const sim = new Simulation({ seed, dt: 0.5 });
  buildScenario(sim, spec as never);
  const monitor = new FlowMonitor(sim);
  sim.run(seconds);
  return { sim, checks: sanityChecks(sim, monitor) };
}

describe('queueing reference', () => {
  it('Erlang C matches textbook values', () => {
    // M/M/1, utilisation 0.5: W = 2 / μ.
    const one = mmcReference(1 / 120, 60, 1);
    expect(one.W).toBeCloseTo(120, 9);
    expect(one.pWait).toBeCloseTo(0.5, 9);
    expect(() => mmcReference(1 / 30, 60, 2)).toThrow(/Unstable/);
  });

  it('the engine agrees with Erlang C on an M/M/3 queue', () => {
    const ref = mmcReference(1 / 60, 150, 3);
    let w = 0;
    const seeds = [1, 2, 3, 4, 5];
    for (const s of seeds) w += run(queue(3), s, 24 * 3600).sim.metrics.stat('out.timeInSystem').mean;
    // Minus the conveyor ride (39.4 m at 2 m/s).
    const sim = w / seeds.length - 19.7;
    expect(Math.abs(sim - ref.W) / ref.W).toBeLessThan(0.06);
  }, 120_000);
});

describe('sanity checks', () => {
  it('pass on a stable queue, with Little’s law exact', () => {
    const { checks } = run(queue(3), 1, 4 * 3600);
    const by = Object.fromEntries(checks.map((c) => [c.name, c]));
    expect(by.conservation!.status).toBe('pass');
    expect(by["Little's law"]!.status).toBe('pass');
    expect(by['arrivals turned away']!.status).toBe('pass');
    expect(checks.every((c) => c.status === 'pass')).toBe(true);
  });

  it('warn when demand outruns capacity, or arrivals are dropped', () => {
    // A conveyor long enough to hold the growing backlog.
    const over = Object.fromEntries(run(queue(1, 60, 1200), 1, 4 * 3600).checks.map((c) => [c.name, c.status]));
    expect(over['keeping up']).toBe('warn');
    const noBuffer = { ...queue(1), nodes: [{ type: 'source', id: 'in', output: 'servers', interval: { exp: 60 } }, ...queue(1).nodes.slice(2)] };
    const dropped = Object.fromEntries(run(noBuffer, 1, 3600).checks.map((c) => [c.name, c.status]));
    expect(dropped['arrivals turned away']).toBe('warn');
  });

  it('report loads leaving through other equipment, and still check Little’s law there', () => {
    const { checks } = run(distributionCentreSpec(), 1, 1800);
    const c = checks.find((x) => x.name === 'conservation')!;
    expect(c.status).toBe('pass');
    expect(c.values!.removedElsewhere).toBeGreaterThan(0);
    const little = checks.find((x) => x.name === "Little's law")!;
    expect(little.status).toBe('pass');
    expect(little.detail).toMatch(/other than sinks/);
  }, 60_000);
});

describe('scenario diff', () => {
  it('matches nodes by id and reports paths', () => {
    const a = queue(3);
    const b = structuredClone(a) as ReturnType<typeof queue> & { nodes: Record<string, unknown>[] };
    b.nodes.reverse();
    // Order matters to the engine (equipment steps in list order): one order change, with the ids.
    expect(diffScenarios(a, b)).toEqual([{ path: 'nodes', kind: 'changed', before: a.nodes.map((n) => n.id), after: b.nodes.map((n) => n.id), order: true }]);
    b.nodes.reverse();
    (b.nodes.find((n) => n.id === 'servers') as Record<string, unknown>).capacity = 4;
    b.nodes.push({ type: 'sink', id: 'spare' });
    (b as Record<string, unknown>).dt = 0.25;
    expect(diffScenarios(a, b)).toEqual([
      { path: 'dt', kind: 'changed', before: 0.5, after: 0.25 },
      { path: 'nodes[id=servers].capacity', kind: 'changed', before: 3, after: 4 },
      { path: 'nodes[id=spare]', kind: 'added', after: { type: 'sink', id: 'spare' } },
    ]);
  });
});
