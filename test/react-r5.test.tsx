// @vitest-environment jsdom
// React kit fixes from the fifth regrade: LineChart scales to negative values
// (every point inside the chart), and its data and label props are checked.
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { LineChart } from '../src/react/index.js';

afterEach(cleanup);

/** The [x, y] points of the chart's line. */
const points = (c: HTMLElement) =>
  [...c.querySelector('path')!.getAttribute('d')!.matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);

describe('LineChart (regrade 5)', () => {
  it('keeps negative values inside the chart: all negative, and mixed', () => {
    for (const ys of [
      [-5, -10, -3, -8],
      [5, -10, 3, 8],
      [-0.2, -0.1, -0.4, -0.3],
    ]) {
      const { container } = render(<LineChart label="Net" xs={[0, 1, 2, 3]} ys={ys} />);
      const p = points(container);
      expect(p).toHaveLength(4);
      for (const [x, y] of p) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(220);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(56);
      }
      // Lower values are drawn lower: the order of the y pixels is the reverse of the values'.
      const order = (a: number[]) => a.map((_, i) => i).sort((i, j) => a[i]! - a[j]!);
      expect(order(p.map(([, y]) => -y!))).toEqual(order(ys));
      // The zero line is inside the chart, and the floor is labelled.
      const zero = Number(container.querySelectorAll('line')[1]!.getAttribute('y1'));
      expect(zero).toBeGreaterThanOrEqual(0);
      expect(zero).toBeLessThanOrEqual(56);
      expect(container.textContent).toMatch(/-/);
      cleanup();
    }
  });

  it('draws positive data exactly as before', () => {
    const { container } = render(<LineChart label="x" xs={[0, 1, 2, 3]} ys={[1, 2, 3, 4]} />);
    expect(container.querySelector('path')!.getAttribute('d')).toBe('M2.0,42.8L74.0,33.6L146.0,24.4L218.0,15.2');
  });

  it('refuses data that is not a list, and a missing label, naming the prop', () => {
    expect(() => render(<LineChart label="x" xs={null as never} ys={[1, 2]} />)).toThrow(/<LineChart>: xs must be a list of numbers, got null/);
    expect(() => render(<LineChart label="x" xs={[0, 1]} ys={'12' as never} />)).toThrow(/<LineChart>: ys must be a list of numbers, got string/);
    expect(() => render(<LineChart xs={[0, 1]} ys={[1, 2]} {...({} as { label: string })} />)).toThrow(/<LineChart>: label must be text/);
  });
});

describe('FlowScene props (regrade 5)', async () => {
  const { FlowScene } = await import('../src/r3f/index.js');
  const { Simulation } = await import('../src/core/index.js');
  // The checks run before any hook, so the component can be called bare.
  const call = (props: object) => () => FlowScene(props as never);
  it('refuses a source that is not a simulation, a non-boolean playing and a non-object theme, naming the prop', () => {
    expect(call({ source: null })).toThrow(/FlowScene: source must be a Simulation or a Timeline, got null/);
    expect(call({ source: { nodes: [] } })).toThrow(/source must be a Simulation or a Timeline, got an object/);
    expect(call({ source: new Simulation(), playing: 'no' })).toThrow(/FlowScene: playing must be true or false, got "no"/);
    expect(call({ source: new Simulation(), theme: 'dark' })).toThrow(/FlowScene: theme must be an object of theme values, got "dark"/);
  });
});
