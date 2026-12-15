import type { FlowView } from './view.js';

export interface RenderHookOptions {
  /** Resolve when the page is ready to draw frames (for example, once models have loaded). */
  ready?: Promise<unknown>;
  /** Run length in seconds, published as `window.duration` for capture tools. */
  duration?: number;
  /** Frames per second the capture tool should use, published as `window.fps`. Default 30. */
  fps?: number;
  /** Object to install on. Default `globalThis`. */
  target?: Record<string, unknown>;
}

/**
 * Install the frame-by-frame render contract used by video renderers:
 *
 * - `window.renderReady`: a promise that resolves when frames can be drawn
 * - `window.render(t)`: draw exactly simulation time `t` (seconds) and resolve
 *   when the frame is on the canvas. The same `t` always gives the same picture.
 * - `window.duration`, `window.fps`: hints for the capture tool
 *
 * The first `render(t)` call pauses the view: from then on only `render(t)` moves time.
 */
export function installRenderHook(view: FlowView, opts: RenderHookOptions = {}): void {
  const target = opts.target ?? (globalThis as unknown as Record<string, unknown>);
  const ready = Promise.resolve(opts.ready).then(() => undefined);
  target.renderReady = ready;
  target.render = async (time: number) => {
    // Not converted: null, '' or true would otherwise draw t = 0 or 1.
    if (!Number.isFinite(time)) throw new RangeError(`render(t): t must be a finite number of seconds, got ${String(time)}`);
    await ready;
    if (view.playing) view.pause();
    // Clamped to the run: a capture tool asking past the end gets the last frame, not a long hang.
    view.renderAt(Math.max(0, opts.duration !== undefined ? Math.min(time, opts.duration) : time));
  };
  if (opts.duration !== undefined) target.duration = opts.duration;
  target.fps = opts.fps ?? 30;
}
