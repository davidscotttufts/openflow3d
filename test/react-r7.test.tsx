// @vitest-environment jsdom
// Round-7 grading nits in the React kit: useFrameValue's `equal` and the
// ControlBar clock near a whole second.
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Simulation } from '../src/core/index.js';
import { ControlBar, type ViewLike, useFrameValue } from '../src/react/index.js';
import type { ViewMode } from '../src/three/index.js';

/** A ViewLike whose time is set by hand. */
class StubView implements ViewLike {
  sim = new Simulation({ seed: 1 });
  time = 0;
  playing = false;
  speed = 1;
  view: ViewMode = 'orbit';
  lagging = false;
  selected = null;
  private frames: ((v: never) => void)[] = [];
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
  async frame() {
    // Past the hooks' refresh throttle.
    await new Promise((r) => setTimeout(r, 120));
    act(() => {
      for (const f of this.frames) f(undefined as never);
    });
  }
}

afterEach(cleanup);

describe('useFrameValue', () => {
  it('uses the latest `equal` it is given, not the first', async () => {
    const view = new StubView();
    function Probe({ equal }: { equal: (a: number, b: number) => boolean }) {
      const t = useFrameValue(view, (v) => v.time, 10, equal);
      return <span data-testid="t">{String(t)}</span>;
    }
    const never = () => true; // "always equal": never re-render
    const { rerender } = render(<Probe equal={never} />);
    rerender(<Probe equal={Object.is} />);
    view.time = 5;
    await view.frame();
    expect(screen.getByTestId('t').textContent).toBe('5');
  });
});

describe('ControlBar clock', () => {
  it('a time a hair under a whole second (float drift) shows that second, as formatClock does', async () => {
    const view = new StubView();
    render(<ControlBar view={view} />);
    view.time = 59.9999999;
    await view.frame();
    expect(screen.getByLabelText('Simulation time').textContent).toBe('00:01:00');
  });
});
