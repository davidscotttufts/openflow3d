// Round 10, tools findings 3, 4 and 12: layout import wired a conveyor to the first station or conveyor in
// reach, not the nearest; dropped a split without a word; and was quadratic when many lines meet at a point.
import { describe, expect, it } from 'vitest';
import { layoutToScenario } from '../src/scenario/index.js';
import type { NodeSpec } from '../src/scenario/index.js';

const wire = (layout: Parameters<typeof layoutToScenario>[0]) => {
  const warnings: string[] = [];
  const s = layoutToScenario(layout, { onWarning: (m) => warnings.push(m) });
  const to = Object.fromEntries(s.nodes.map((n: NodeSpec) => [n.id, ((n as { exits?: string[] }).exits ?? [(n as { output?: string }).output]).join(',')]));
  return { s, to, warnings };
};

describe('layout import wires to the nearest', () => {
  it('a conveyor feeds the nearest station, not the first drawn in reach', () => {
    const { to, warnings } = wire({
      conveyors: [{ id: 'belt1', points: [[0, 0], [10, 0]] }, { id: 'belt2', points: [[0, 1.2], [10, 1.2]] }],
      stations: [{ id: 'st1', at: [10.4, 0] }, { id: 'st2', at: [10.4, 1.2] }],
    });
    expect(to).toMatchObject({ belt1: 'st1', belt2: 'st2' });
    expect(warnings).toEqual([]);
  });

  it('a station feeds the nearest conveyor that starts next to it, whatever the drawing order', () => {
    const { to } = wire({
      conveyors: [
        { id: 'in1', points: [[0, 0], [10, 0]] },
        { id: 'in2', points: [[0, 1.2], [10, 1.2]] },
        { id: 'out2', points: [[11, 1.2], [20, 1.2]] },
        { id: 'out1', points: [[11, 0], [20, 0]] },
      ],
      stations: [{ id: 'st1', at: [10.5, 0] }, { id: 'st2', at: [10.5, 1.2] }],
    });
    expect(to).toMatchObject({ st1: 'out1', st2: 'out2' });
  });
});

describe('a split in the drawing', () => {
  it('a conveyor ending where two start feeds both, with a warning that loads with no destination take the first', () => {
    const { s, to, warnings } = wire({ conveyors: [{ id: 'main', points: [[0, 0], [10, 0]] }, { id: 'left', points: [[10, 0], [10, 8]] }, { id: 'right', points: [[10, 0], [10, -8]] }], stations: [] });
    expect(to.main).toBe('left,right');
    // Neither branch gets an invented source.
    expect(s.nodes.filter((n) => n.type === 'source').map((n) => (n as { output: string }).output)).toEqual(['main']);
    expect(warnings).toEqual(['conveyor main ends where left and right start: loads with no destination all take left; give loads destinations (or a router, in code) to share them']);
  });

  it('a conveyor starting on the side of another branches off it: the other is split there, and carries on first', () => {
    const { s, to, warnings } = wire({ conveyors: [{ id: 'spur', points: [[10, 0], [10, 8]] }, { id: 'main', points: [[0, 0], [20, 0]] }], stations: [] });
    expect(to).toMatchObject({ main: 'mainb,spur', mainb: 'sink', spur: 'sink' });
    expect(s.nodes.filter((n) => n.type === 'source').map((n) => (n as { output: string }).output)).toEqual(['main']);
    expect(warnings).toHaveLength(1);
  });

  it('a conveyor starting at a station still takes its output, also on the side of another', () => {
    const { to } = wire({
      conveyors: [{ id: 'main', points: [[0, 0], [20, 0]] }, { id: 'out', points: [[10, 0], [10, 8]] }, { id: 'in', points: [[5, 5], [9.5, 5]] }],
      stations: [{ id: 'st', at: [10, 0.5] }],
    });
    expect(to.main).toBe('sink');
    expect(to.st).toBe('out');
  });
});

it('many lines from one point wire in about linear time (8000 lines took over 2 minutes)', () => {
  const star = (n: number) => ({ conveyors: Array.from({ length: n }, (_, i) => ({ points: [[0, 0], [10 + i, 5]] as [number, number][] })), stations: [] });
  const t = performance.now();
  const s = layoutToScenario(star(2000), { onWarning: () => {} });
  expect(s.nodes.filter((n) => n.type === 'track').length).toBeGreaterThanOrEqual(2000);
  // A guard against the quadratic wiring coming back, not a speed target. 2000 lines take about 0.4 s
  // on a laptop and up to 1.2 s on a loaded CI runner (1201 ms failed a 1200 ms limit on Node 22). The
  // quadratic code before the fix (aa0efab) took 5.1 s on the same laptop, so 3 s leaves CI room and
  // still fails a regression anywhere. One size only: above about 2000 lines the time still grows faster
  // than linear, so a ratio between two sizes would be noisier than this limit.
  expect(performance.now() - t).toBeLessThan(3000);
});
