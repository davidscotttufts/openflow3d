// @vitest-environment jsdom
// Round-8 grading findings in the React kit: KpiPanel's sampleEvery, history
// and refreshMs, a LineChart whose series shrinks while hovered, LoadInspector's
// history order, and <OpenFlowView bottlenecks> errors.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Path, Simulation, Sink, Source, Station, vec3 } from '../src/core/index.js';
import { KpiPanel, LineChart, LoadInspector, OpenFlowView, type ViewLike } from '../src/react/index.js';
import type { FlowView, ViewMode } from '../src/three/index.js';

class StubView implements ViewLike {
  playing = false;
  speed = 1;
  view: ViewMode = 'orbit';
  lagging = false;
  selected = null as ViewLike['selected'];
  private frames: ((v: never) => void)[] = [];
  constructor(public sim = new Simulation({ seed: 1 })) {}
  get time() {
    return this.sim.time;
  }
  play() {}
  pause() {}
  seek() {}
  select() {}
  setView() {}
  on(event: 'frame' | 'select', fn: (x: never) => void) {
    if (event !== 'frame') return () => {};
    this.frames.push(fn);
    return () => this.frames.splice(this.frames.indexOf(fn), 1);
  }
  frame() {
    act(() => {
      for (const f of this.frames) f(undefined as never);
    });
  }
}

function stubRenderer() {
  const canvas = document.createElement('canvas');
  return {
    domElement: canvas,
    setPixelRatio() {},
    setSize() {},
    render() {},
    dispose() {},
    shadowMap: { enabled: false, type: 0 },
    info: { render: { calls: 0, triangles: 0 } },
    outputColorSpace: '',
    toneMapping: 0,
  } as never;
}

function line() {
  const sim = new Simulation({ seed: 1 });
  const sink = new Sink(sim, { id: 'sink' });
  const st = new Station(sim, { id: 'st', position: vec3(5, 0.8, 0), processTime: 3, output: sink });
  const t = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(5, 0.8, 0)) }).connect(st);
  new Source(sim, { id: 'in', output: t, interval: () => 4 });
  return sim;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('KpiPanel options', () => {
  const kpis = [{ label: 'n', value: (s: Simulation) => s.loadCount, chart: true }];

  it('sampleEvery of 0 or less is a RangeError, not a page that hangs', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const every of [0, -5, Number.NaN, Infinity])
      expect(() => render(<KpiPanel view={new StubView(line())} sampleEvery={every} kpis={kpis} />), String(every)).toThrow(/sampleEvery must be simulated seconds > 0/);
  });

  it('history and refreshMs are checked too', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<KpiPanel view={new StubView()} history={0} kpis={kpis} />)).toThrow(/history must be a whole number >= 1, got 0/);
    expect(() => render(<KpiPanel view={new StubView()} history={2.5} kpis={kpis} />)).toThrow(/history/);
    expect(() => render(<KpiPanel view={new StubView()} refreshMs={-1} kpis={kpis} />)).toThrow(/refreshMs must be milliseconds >= 0, got -1/);
  });

  it('a valid sampleEvery still samples', () => {
    const v = new StubView(line());
    const { container } = render(<KpiPanel view={v} sampleEvery={5} refreshMs={0} kpis={kpis} />);
    // A frame every 5 s (round 9: a single jump of 60 s gives one point, not 12 invented ones).
    for (let i = 0; i < 12; i++) {
      v.sim.run(5);
      v.frame();
    }
    expect(container.querySelector('path')?.getAttribute('d')?.length).toBeGreaterThan(20);
  });
});

describe('LineChart', () => {
  it('a series that shrinks while a point is hovered draws without that point, and no NaN', () => {
    const xs = Array.from({ length: 50 }, (_, i) => i);
    const r = render(<LineChart label="L" xs={xs} ys={xs.map((x) => x * 2)} />);
    const svg = r.container.querySelector('svg')!;
    // jsdom has no layout: the pointer lands past the end, on the last point.
    fireEvent.pointerMove(svg, { clientX: 500, clientY: 10 });
    expect(r.container.querySelector('circle')).toBeTruthy();
    expect(() => r.rerender(<LineChart label="L" xs={[0, 1, 2]} ys={[1, 2, 3]} />)).not.toThrow();
    expect(r.container.innerHTML).not.toContain('NaN');
    expect(r.container.querySelector('circle')).toBeNull();
  });
});

describe('LoadInspector history', () => {
  it('shows the most recent entries, the latest last', () => {
    const v = new StubView();
    const history = Array.from({ length: 12 }, (_, i) => ({ t: i * 10, event: `e${i}`, at: `n${i}` }));
    v.selected = { id: 7, kind: 'tote', holder: null, dest: null, createdAt: 0, data: {}, history } as never;
    const { container } = render(<LoadInspector view={v} historyLength={3} />);
    v.frame();
    const rows = [...container.querySelectorAll('li')].map((li) => li.textContent);
    expect(rows).toEqual(['00:01:30e9 · n9', '00:01:40e10 · n10', '00:01:50e11 · n11']);
  });
});

describe('<OpenFlowView bottlenecks>', () => {
  it('a changed bad threshold reaches the view as given (NaN, not null)', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const ref = createRef<FlowView>();
    const props = { source: line(), renderer: stubRenderer(), autoplay: false };
    const r = render(<OpenFlowView ref={ref} {...props} bottlenecks={{ threshold: 0.9 }} />);
    expect(() => r.rerender(<OpenFlowView ref={ref} {...props} bottlenecks={{ threshold: Number.NaN }} />)).toThrow(/threshold must be a number from 0 to 1, got NaN/);
  });
});
