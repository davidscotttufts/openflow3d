// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { type Load, Path, Simulation, Sink, Station, capacitySweep, vec3 } from '../src/core/index.js';
import { CapacityCurve, ControlBar, KpiPanel, LoadInspector, ScenarioSliders, type ViewLike, formatClock } from '../src/react/index.js';
import type { ViewMode } from '../src/three/index.js';

/** A ViewLike over a real simulation, advanced by hand. */
class FakeView implements ViewLike {
  playing = false;
  speed = 1;
  view: ViewMode = 'orbit';
  lagging = false;
  selectedId: number | null = null;
  private frames: ((v: never) => void)[] = [];
  private selects: ((l: Load | null) => void)[] = [];
  constructor(public sim: Simulation) {}
  get time() {
    return this.sim.time;
  }
  get selected() {
    return this.selectedId === null ? null : (this.sim.getLoad(this.selectedId) ?? null);
  }
  play() {
    this.playing = true;
    this.frame();
  }
  pause() {
    this.playing = false;
    this.frame();
  }
  seek(t: number) {
    this.sim.advanceTo(t);
    this.frame();
  }
  select(id: number | null) {
    this.selectedId = id;
    for (const f of this.selects) f(this.selected);
  }
  setView(m: ViewMode) {
    this.view = m;
    this.frame();
  }
  on(event: 'frame' | 'select', fn: (x: never) => void) {
    const list = (event === 'frame' ? this.frames : this.selects) as ((x: never) => void)[];
    list.push(fn);
    return () => list.splice(list.indexOf(fn), 1);
  }
  frame() {
    for (const f of this.frames) f(undefined as never);
  }
  /** Advance and emit a frame, waiting past the components' refresh throttle. */
  async run(seconds: number) {
    this.sim.run(seconds);
    await new Promise((r) => setTimeout(r, 300));
    act(() => this.frame());
  }
}

function setup() {
  const sim = new Simulation({ seed: 2 });
  const sink = new Sink(sim, { id: 'sink' });
  const st = new Station(sim, { id: 'pick', position: vec3(5, 0.8, 0), processTime: 4, output: sink });
  const t = sim.track({ id: 'feed', path: Path.line(vec3(0, 0.8, 0), vec3(5, 0.8, 0)) }).connect(st);
  const load = sim.createLoad({ kind: 'tote', data: { sku: 'A-1' }, dest: 'pick' });
  t.accept(load);
  return { sim, view: new FakeView(sim), load };
}

afterEach(cleanup);

describe('React UI kit', () => {
  it('ControlBar plays, pauses, changes speed and view', async () => {
    const { view } = setup();
    render(<ControlBar view={view} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(view.playing).toBe(true);
    await view.run(65);
    expect(screen.getByLabelText('Simulation time').textContent).toBe('00:01:05');
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '50×' }));
    expect(view.speed).toBe(50);
    fireEvent.click(screen.getByRole('button', { name: 'Plan' }));
    expect(view.view).toBe('plan');
    await view.run(0);
    expect(screen.getByRole('button', { name: 'Plan' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('ControlBar seek slider seeks', () => {
    const { view } = setup();
    render(<ControlBar view={view} duration={600} />);
    fireEvent.change(screen.getByLabelText('Seek'), { target: { value: '120' } });
    expect(view.time).toBeCloseTo(120, 1);
  });

  it('LoadInspector shows the selected load and its history, and clears', async () => {
    const { view, load } = setup();
    render(<LoadInspector view={view} empty="Nothing selected" />);
    expect(screen.getByText('Nothing selected')).toBeTruthy();
    act(() => view.select(load.id));
    await view.run(8);
    expect(screen.getByText(`tote #${load.id}`)).toBeTruthy();
    expect(screen.getByText('A-1')).toBeTruthy();
    expect(screen.getByText(/enter · feed/)).toBeTruthy();
    expect(screen.getByText(/enter · pick/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    await view.run(0);
    expect(view.selectedId).toBeNull();
    expect(screen.getByText('Nothing selected')).toBeTruthy();
  });

  it('KpiPanel shows values and builds a chart over time', async () => {
    const { view, sim } = setup();
    const { container } = render(
      <KpiPanel view={view} sampleEvery={1} kpis={[{ label: 'Processed', value: (s) => s.metrics.count('pick.processed'), chart: true }]} />,
    );
    // A frame a second (round 9: one jump of 30 s gives one point, not 30 invented ones).
    for (let i = 0; i < 30; i++) {
      sim.run(1);
      act(() => view.frame());
    }
    await view.run(0);
    expect(sim.metrics.count('pick.processed')).toBe(1);
    expect(screen.getByText('Processed')).toBeTruthy();
    expect(container.querySelector('path')?.getAttribute('d')?.length).toBeGreaterThan(20);
    expect(screen.getByRole('img', { name: /Processed: latest 1/ })).toBeTruthy();
  });

  it('KpiPanel as a bottom sheet shows the first figure, and the rest when opened', () => {
    const { view } = setup();
    render(
      <KpiPanel view={view} sheet kpis={[{ label: 'First', value: () => 1 }, { label: 'Second', value: () => 2 }]} />,
    );
    const toggle = screen.getByRole('button', { name: /Key figures \(2\)/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('First')).toBeTruthy();
    expect(screen.queryByText('Second')).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByText('Second')).toBeTruthy();
  });

  it('ScenarioSliders commit on release only', () => {
    const changes: [string, number][] = [];
    render(
      <ScenarioSliders
        params={[{ key: 'stations', label: 'Stations', min: 1, max: 8 }]}
        values={{ stations: 3 }}
        onChange={(k, v) => changes.push([k, v])}
      />,
    );
    const slider = screen.getByRole('slider');
    fireEvent.change(slider, { target: { value: '5' } });
    expect(changes).toEqual([]);
    expect(screen.getByText('5')).toBeTruthy();
    fireEvent.pointerUp(slider);
    expect(changes).toEqual([['stations', 5]]);
  });

  it('CapacityCurve names the knee and bottleneck, with a data table', async () => {
    const result = await capacitySweep({ loads: [50, 100, 200], seeds: [1], run: (l) => ({ throughput: Math.min(l, 120), utilisation: { lift: Math.min(1, l / 120) } }) });
    render(<CapacityCurve result={result} unit="orders/h" />);
    expect(screen.getAllByText(/Keeps up to 100 orders\/h; at most about 120 orders\/h, limited by lift/).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('row')).toHaveLength(4);
  });

  it('formatClock', () => {
    expect(formatClock(3725.9)).toBe('01:02:05');
  });
});
