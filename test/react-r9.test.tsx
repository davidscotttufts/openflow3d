// @vitest-environment jsdom
// Round-9 grading findings in the React kit: KpiPanel charts that invented
// samples after a jump, ControlBar's speed buttons' aria-pressed, and
// ScenarioSliders committing on key release.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Simulation } from '../src/core/index.js';
import { ControlBar, KpiPanel, ScenarioSliders, type ViewLike } from '../src/react/index.js';
import type { ViewMode } from '../src/three/index.js';

/** A ViewLike whose time is set by hand. */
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
  play() {
    this.playing = true;
  }
  pause() {}
  seek(t: number) {
    this.sim.advanceTo(t);
    this.frame();
  }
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

afterEach(cleanup);

const kpis = [{ label: 'Time', value: (s: Simulation) => s.time, chart: true }];
/** The chart's path: its points, and how many runs of joined points (each starts with M). */
const path = (c: HTMLElement) => {
  const d = c.querySelector('path')?.getAttribute('d') ?? '';
  return { points: (d.match(/[ML]/g) ?? []).length, runs: (d.match(/M/g) ?? []).length };
};

describe('KpiPanel charts plot only what they saw', () => {
  it('a forward seek leaves a gap, not a line of copies of the new value', () => {
    const v = new StubView();
    const { container } = render(<KpiPanel view={v} sampleEvery={30} refreshMs={0} kpis={kpis} />);
    v.frame(); // t = 0
    v.seek(10);
    v.seek(610);
    // Before: 21 points, t = 30…600 all holding 610.
    expect(path(container)).toEqual({ points: 2, runs: 2 });
    expect(screen.getByRole('img', { name: /Time: latest 610/ })).toBeTruthy();
    // Sampling carries on every 30 s from there.
    v.seek(640);
    v.seek(670);
    expect(path(container)).toEqual({ points: 4, runs: 2 });
  });

  it('starting late (startAt) gives one sample at the time reached', () => {
    const v = new StubView();
    v.sim.advanceTo(600);
    const { container } = render(<KpiPanel view={v} sampleEvery={30} refreshMs={0} kpis={kpis} />);
    v.frame();
    expect(screen.getByRole('img', { name: /Time: collecting data/ })).toBeTruthy();
    v.seek(630);
    // Before: 600 plotted at 0, 30, …, 600, then 630.
    expect(path(container)).toEqual({ points: 2, runs: 1 });
  });

  it('a frame that steps over several sample times adds one point and a gap', () => {
    const v = new StubView();
    const { container } = render(<KpiPanel view={v} sampleEvery={1} history={5} refreshMs={0} kpis={kpis} />);
    for (const t of [0, 1, 2, 3]) v.seek(t);
    v.seek(9.5);
    // 0, 1, 2, 3, then a gap (4) and 9: history 5 keeps 1, 2, 3, gap, 9.
    expect(path(container)).toEqual({ points: 4, runs: 2 });
  });
});

describe('ControlBar speed buttons', () => {
  it('mark the current speed with aria-pressed, and only that one', () => {
    const v = new StubView();
    render(<ControlBar view={v} />);
    const pressed = () => screen.getAllByRole('button', { pressed: true }).map((b) => b.textContent);
    expect(screen.getByRole('button', { name: '1×' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: '50×' }).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: '50×' }));
    v.frame();
    expect(screen.getByRole('button', { name: '50×' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: '1×' }).getAttribute('aria-pressed')).toBe('false');
    expect(pressed().filter((t) => t?.endsWith('×'))).toEqual(['50×']);
  });
});

describe('ScenarioSliders from the keyboard', () => {
  it('commit when the key is released (no pointer, no blur)', () => {
    const changes: [string, number][] = [];
    render(<ScenarioSliders params={[{ key: 'stations', label: 'Stations', min: 1, max: 8 }]} values={{ stations: 3 }} onChange={(k, x) => changes.push([k, x])} />);
    const slider = screen.getByRole('slider');
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    fireEvent.change(slider, { target: { value: '4' } });
    expect(changes).toEqual([]);
    fireEvent.keyUp(slider, { key: 'ArrowRight' });
    expect(changes).toEqual([['stations', 4]]);
    // Nothing more to commit: a second release adds nothing.
    fireEvent.keyUp(slider, { key: 'ArrowRight' });
    expect(changes).toEqual([['stations', 4]]);
  });
});
