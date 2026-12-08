import { describe, expect, it } from 'vitest';
import { conveyorGraph, graphToScenario, runScenario, validateScenario } from '../src/core/index.js';

type P = [number, number, number];
const seg = (a: P, b: P, extra = {}) => ({ a, b, ...extra });

describe('conveyorGraph', () => {
  it('chains pieces drawn in any direction into runs, orients them by markers, closes a gap, prunes a stub, rounds corners', () => {
    const g = conveyorGraph({
      segments: [
        seg([5, 1, 0], [0, 1, 0]), // drawn backwards
        seg([5, 1, 0], [10, 1, 0]),
        seg([10, 1, 0], [10, 1, 6]), // a square corner
        seg([10, 1, 6.4], [10, 1, 12]), // after a 0.4 m gap at a module
        seg([10, 1, 3], [10.5, 1, 3]), // a 0.5 m stub off nothing: dropped (it isn't joined to anything)
      ],
      markers: [{ at: [0, 1, 0], role: 'start' }],
    });
    expect(g.runs).toHaveLength(2);
    const [a, b] = g.runs;
    expect(a!.pts[0]).toEqual([0, 1, 0]); // starts at the marker
    expect(a!.role).toBe('start');
    expect(a!.exits).toEqual([b!.id]); // the gap is bridged
    expect(a!.pts.length).toBeGreaterThan(5); // the corner became an arc
    expect(b!.pts[b!.pts.length - 1]).toEqual([10, 1, 12]);
    expect(g.sources).toEqual([a!.id]);
    expect(g.sinks).toEqual([b!.id]);
    expect(g.stats.pruned).toBe(1);

    const spec = graphToScenario(g);
    expect(validateScenario(spec)).toEqual([]);
    const { sim } = runScenario(spec, { duration: 1800 });
    expect(sim.metrics.count('sink.consumed')).toBeGreaterThan(30);
  });

  it('a known flow direction decides a run; junctions split runs; kinds and widths carry over', () => {
    const g = conveyorGraph(
      {
        segments: [
          seg([0, 1, 0], [4, 1, 0], { kind: 'roller' }),
          seg([8, 1, 0], [4, 1, 0], { kind: 'belt', width: 0.7 }), // drawn into the junction...
          seg([4, 1, 0], [4, 1, 4], { flow: 'ba', kind: 'pick' }), // ...this one flows into it
        ],
      },
      { kindPriority: ['pick'], fillet: 0 },
    );
    const byStart = new Map(g.runs.map((r) => [r.pts[0]!.join(','), r]));
    const spur = byStart.get('4,1,4')!;
    expect(spur.kind).toBe('pick');
    expect(spur.pts).toEqual([[4, 1, 4], [4, 1, 0]]);
    expect(g.runs.find((r) => r.kind === 'belt')!.width).toBe(0.7);
    expect(g.runs).toHaveLength(3);
  });
});
