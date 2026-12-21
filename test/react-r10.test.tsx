// @vitest-environment jsdom
// Round-10 grading findings in the React kit: the last of two quick seeks on a paused
// KpiPanel, and a GanttChart whose log gets shorter. Also what no test looked at: the
// trailing read of useFrameValue, charts that start again after going back, and the
// middle of a zoom.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Simulation } from '../src/core/index.js';
import { GanttChart, KpiPanel, type ViewLike, useFrameValue } from '../src/react/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

/** A paused view whose time is set by hand. */
class StubView {
  sim = new Simulation({ seed: 1 });
  selected = null;
  private readonly frames = new Set<() => void>();
  get time() {
    return this.sim.time;
  }
  on(event: string, fn: () => void) {
    if (event !== 'frame') return () => {};
    this.frames.add(fn);
    return () => void this.frames.delete(fn);
  }
  /** To a time, also one before now: another run, as a Timeline makes. */
  seek(t: number) {
    if (t < this.sim.time) this.sim = new Simulation({ seed: 1 });
    this.sim.advanceTo(t);
    act(() => this.frames.forEach((f) => f()));
  }
  get listeners() {
    return this.frames.size;
  }
}
const like = (v: StubView) => v as unknown as ViewLike;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const kpis = [{ label: 'T', value: (s: Simulation) => s.time, chart: true }];

describe('a paused view', () => {
  it('KpiPanel shows the last of two quick seeks', () => {
    const v = new StubView();
    const { unmount } = render(<KpiPanel view={like(v)} kpis={[{ label: 'T', value: (s) => s.time }]} sheet={false} />);
    wait(1000);
    v.seek(20);
    v.seek(50);
    wait(300);
    expect(screen.getByRole('region').textContent).toBe('T50');
    // Nothing is left to run after it has gone.
    v.seek(60);
    v.seek(70);
    unmount();
    expect([v.listeners, vi.getTimerCount()]).toEqual([0, 0]);
  });

  it('useFrameValue reads the last of two quick frames', () => {
    const v = new StubView();
    const Time = () => <p>{useFrameValue(like(v), (x) => x.time)}</p>;
    const { container } = render(<Time />);
    wait(1000);
    v.seek(20);
    v.seek(50);
    expect(container.textContent).toBe('20');
    wait(300);
    expect(container.textContent).toBe('50');
  });
});

describe('KpiPanel charts', () => {
  it('start again after going back in time', () => {
    const v = new StubView();
    const { container } = render(<KpiPanel view={like(v)} sampleEvery={10} refreshMs={0} kpis={kpis} />);
    const points = () => (container.querySelector('path')?.getAttribute('d')?.match(/[ML]/g) ?? []).length;
    for (const t of [0, 10, 20, 30, 40]) v.seek(t);
    expect(points()).toBe(5);
    v.seek(5);
    for (const t of [10, 20]) v.seek(t);
    expect(points()).toBe(3);
    expect(screen.getByRole('img', { name: /T: latest 20, peak 20/ })).toBeTruthy();
  });
});

describe('GanttChart', () => {
  /** Ten seconds busy, ten idle, and so on, for each resource. */
  const log = (resources: string[], to: number): Loose => ({ from: 0, to, resources, segments: resources.flatMap((resource) => Array.from({ length: to / 10 }, (_, i) => ({ resource, state: i % 2 ? 'idle' : 'busy', from: i * 10, to: i * 10 + 10 }))) });
  const chart = (c: HTMLElement) => c.querySelector('svg[role="application"]')!;
  const bars = (c: HTMLElement) => c.querySelectorAll('[data-state]').length;
  const ticks = (c: HTMLElement) => [...c.querySelectorAll('g > line + text')].map((x) => x.textContent);

  it('keeps its cursor and its zoom inside a log that gets shorter', () => {
    const { container, rerender } = render(<GanttChart log={log(['a', 'b', 'c'], 1000)} />);
    const press = (key: string, n = 1) => {
      for (let i = 0; i < n; i++) fireEvent.keyDown(chart(container), { key });
    };
    fireEvent.focus(chart(container));
    press('ArrowDown', 3);
    press('End');
    press('+', 8);
    expect(bars(container)).toBeGreaterThan(0);
    expect(ticks(container).every((x) => x! > '00:15:00')).toBe(true);
    // Back in time: one resource so far, and 100 s.
    rerender(<GanttChart log={log(['a'], 100)} />);
    expect(bars(container)).toBeGreaterThan(0);
    expect(ticks(container).every((x) => x! <= '00:01:40')).toBe(true);
    expect(container.querySelector('rect[stroke-width="2"]')).toBeTruthy();
    press('ArrowLeft');
    press('Enter');
    expect(container.querySelector('[aria-live="polite"]')!.textContent).toBe('a: Busy from 00:01:20 to 00:01:30, 10 s');
    // Nothing recorded, then more again.
    rerender(<GanttChart log={log([], 0)} />);
    expect(screen.getByText('No states recorded yet')).toBeTruthy();
    rerender(<GanttChart log={log(['a', 'b'], 200)} />);
    expect(bars(container)).toBeGreaterThan(0);
  });

  it('zooms about the middle with the button', () => {
    const { container } = render(<GanttChart log={log(['a'], 100)} width={538} labelWidth={130} />);
    // 400 px for 100 s: 50 s is in the middle, where a bar begins.
    const middle = () => [...container.querySelectorAll('[data-state="idle"] rect')].some((r) => Math.abs(Number(r.getAttribute('x')) - 331) < 1e-6);
    expect(middle()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(bars(container)).toBeLessThan(10);
    expect(middle()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    expect(bars(container)).toBe(10);
  });

  it('says what it is in another language too', () => {
    const { container, rerender } = render(<GanttChart log={log(['a'], 100)} />);
    expect(chart(container).getAttribute('aria-roledescription')).toBe('Gantt chart');
    rerender(<GanttChart log={log(['a'], 100)} strings={{ chart: 'Balkenplan' }} />);
    expect(chart(container).getAttribute('aria-roledescription')).toBe('Balkenplan');
  });
});
