// Round 12, tools nits 2 and 3: a conveyor drawn into the seam of a closed loop got false "belts overlap"
// warnings, and a loop running through a station whose output leads back into it got no "no way off" warning.
import { describe, expect, it } from 'vitest';
import { Simulation, buildScenario } from '../src/core/index.js';
import { layoutToScenario } from '../src/scenario/index.js';
import type { Layout } from '../src/scenario/index.js';

const load = (layout: Layout) => {
  const imported: string[] = [];
  const spec = layoutToScenario(layout, { onWarning: (m) => imported.push(m) });
  const sim = new Simulation({ seed: 1 });
  sim.on('warning', () => {});
  buildScenario(sim, spec);
  return { spec, imported, built: sim.warnings };
};

describe('a conveyor drawn into the seam of a closed loop', () => {
  it('gets no overlap warning, only the loop has no way off', () => {
    const { imported, built } = load({ conveyors: [{ points: [[-10, 0], [0, 0]] }, { points: [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]] }], stations: [] });
    expect(built.filter((w) => /overlap|can touch|runs over/.test(w))).toEqual([]);
    expect(imported).toEqual([expect.stringMatching(/^conveyor conveyor2 is a closed loop with no way off it/)]);
  });

  it('still warns of a feeder that runs along the loop, with the true distance', () => {
    const spec = layoutToScenario({ conveyors: [{ points: [[-10, 0], [0, 0]] }, { points: [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]] }], stations: [] });
    // The feeder runs down beside the loop's last leg (x = 0 in the world), 0.45 m off, then into the seam.
    const feeder = spec.nodes.find((n) => n.id === 'conveyor1') as { path: unknown };
    feeder.path = { start: [-0.45, 0.8, -9], segments: [{ to: [-0.45, 0.8, -1.5] }, { to: [-1.5, 0.8, 0] }, { to: [0, 0.8, 0] }] };
    const sim = new Simulation({ seed: 1 });
    sim.on('warning', () => {});
    buildScenario(sim, spec);
    expect(sim.warnings.filter((w) => /overlap/.test(w))).toEqual([expect.stringMatching(/^Tracks "conveyor1" and "conveyor2" both lead into "conveyor2", but their belts overlap 10\.8 m before it/)]);
  });
});

describe('a loop that runs through a station', () => {
  it('warns that it has no way off when the station leads back into it', () => {
    const { spec, imported } = load({ conveyors: [{ points: [[0, 0], [10, 0]] }, { points: [[12, 0], [12, 5], [0, 5], [0, 0]] }], stations: [{ at: [11, 0] }] });
    expect(spec.nodes.some((n) => n.type === 'sink')).toBe(false);
    expect(imported).toEqual([expect.stringMatching(/^conveyors conveyor1, conveyor2 form a closed loop with no way off it/)]);
  });

  it('does not when the station leads off the loop, or ends the flow', () => {
    const off = load({ conveyors: [{ points: [[0, 0], [10, 0]] }, { points: [[12, 0], [20, 0]] }, { points: [[10.5, 1.5], [10.5, 5], [0, 5], [0, 0]] }], stations: [{ at: [11, 0] }] });
    expect(off.imported.filter((w) => /no way off/.test(w))).toEqual([]);
    const end = load({ conveyors: [{ points: [[0, 0], [10, 0]] }], stations: [{ at: [11, 0] }] });
    expect(end.imported).toEqual([]);
  });

  it('a station sharing a conveyor id does not mix them up', () => {
    // Not a valid scenario (two ids "b"), but the import's warnings must still be right.
    const imported: string[] = [];
    layoutToScenario({ conveyors: [{ id: 'a', points: [[0, 0], [10, 0]] }, { id: 'b', points: [[12, 0], [20, 0]] }], stations: [{ id: 'b', at: [11, 0] }] }, { onWarning: (m) => imported.push(m) });
    expect(imported.filter((w) => /no way off/.test(w))).toEqual([]);
  });
});
