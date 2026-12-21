// @vitest-environment jsdom
// Round-11 grading findings in the React kit and screens: strings entries left
// undefined, LineChart's default number format, hourMinute with times that are
// not times, and ControlBar's heat buttons' aria-pressed (untested before).
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { type HeatKind, Simulation, type StateLog } from '../src/core/index.js';
import { ControlBar, GanttChart, LineChart, type ViewLike, formatClock } from '../src/react/index.js';
import { hourMinute } from '../src/operations/react/index.js';
import type { ViewMode } from '../src/three/index.js';

afterEach(cleanup);

describe('strings entries left undefined', () => {
  it('LineChart keeps the English text', () => {
    const { container } = render(<LineChart label="Loads" xs={[0, 1]} ys={[1, 2]} strings={{ chartSummary: undefined }} />);
    expect(container.querySelector('title')!.textContent).toBe('Loads: latest 2, peak 2');
  });

  it('GanttChart keeps the English text, also of a state', () => {
    const log: StateLog = { from: 0, to: 100, resources: ['r'], segments: [{ resource: 'r', state: 'busy', from: 0, to: 100 }], dropped: 0, summary: [] };
    const { container } = render(<GanttChart log={log} strings={{ title: undefined, states: { busy: undefined } as never }} />);
    expect(screen.getByText('Resource states')).toBeTruthy();
    expect([...container.querySelectorAll('ul li')].map((li) => li.textContent)).toEqual(['Busy']);
  });
});

describe('LineChart default format', () => {
  const title = (ys: number[]) => {
    const { container, unmount } = render(<LineChart label="x" xs={ys.map((_, i) => i)} ys={ys} />);
    const out = { title: container.querySelector('title')!.textContent, top: container.querySelector('text')!.textContent };
    unmount();
    return out;
  };
  it('shows small values with two significant digits and never "-0"', () => {
    expect(title([0.0001, 0.0003, 0.0002])).toEqual({ title: 'x: latest 0.0002, peak 0.0003', top: expect.not.stringMatching(/^-?0$/) });
    const neg = title([-0.001, -0.002, -0.0005]);
    expect(neg.title).toBe('x: latest -0.0005, peak -0.0005');
    expect(neg.title).not.toMatch(/-0[,\s]|-0$/);
  });
  it('keeps whole numbers from 10 up', () => {
    expect(title([12.4, 250.6, 99.5]).title).toBe('x: latest 100, peak 251');
    expect(title([0, 0, 0]).title).toBe('x: latest 0, peak 0');
  });
});

describe('hourMinute', () => {
  it('shows negative, NaN and infinite times as 0:00, as clock() does', () => {
    expect(hourMinute(-90)).toBe('0:00');
    expect(hourMinute(NaN)).toBe('0:00');
    expect(hourMinute(Infinity)).toBe('0:00');
    expect(hourMinute(3900)).toBe('1:05');
  });
  it('formatClock still reads float drift as the whole second', () => {
    expect(formatClock(59.9999999)).toBe('00:01:00');
  });
});

/** A ViewLike with a heat map, whose frames are sent by hand. */
class HeatView implements ViewLike {
  playing = false;
  speed = 1;
  view: ViewMode = 'orbit';
  lagging = false;
  heat: HeatKind | null = null;
  selected = null as ViewLike['selected'];
  private frames: ((v: never) => void)[] = [];
  sim = new Simulation({ seed: 1 });
  get time() {
    return this.sim.time;
  }
  play() {}
  pause() {}
  seek() {}
  select() {}
  setView() {}
  setHeat(kind: HeatKind | null) {
    this.heat = kind;
  }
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

describe('ControlBar heat buttons', () => {
  it('mark the heat map shown with aria-pressed, and only that one', async () => {
    const v = new HeatView();
    render(<ControlBar view={v} />);
    const group = screen.getByRole('group', { name: 'Heat' });
    const pressed = () => [...group.querySelectorAll('button[aria-pressed="true"]')].map((b) => b.textContent);
    expect(pressed()).toEqual(['Off']);
    fireEvent.click(screen.getByRole('button', { name: 'Equipment' }));
    v.frame();
    expect(v.heat).toBe('utilisation');
    expect(pressed()).toEqual(['Equipment']);
    // The bar reads the view at most every 100 ms.
    await act(() => new Promise((r) => setTimeout(r, 150)));
    fireEvent.click(screen.getByRole('button', { name: 'Conveyors' }));
    v.frame();
    expect(pressed()).toEqual(['Conveyors']);
  });
});
