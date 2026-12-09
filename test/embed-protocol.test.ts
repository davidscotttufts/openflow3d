import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { connectScene } from '../src/embed/host.js';

// A stand-in for the host window and a framed scene, without a DOM.
let win: EventTarget;
const sent: unknown[] = [];
const frameWindow = { postMessage: (m: unknown) => sent.push(m) };
const iframe = { contentWindow: frameWindow } as unknown as HTMLIFrameElement;
const fromScene = (data: unknown, source: unknown = frameWindow) =>
  win.dispatchEvent(Object.assign(new Event('message'), { data, source }));

beforeEach(() => {
  win = new EventTarget();
  (globalThis as { window?: unknown }).window = win;
  sent.length = 0;
});
afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
});

describe('connectScene', () => {
  it('queues commands until ready, then sends them in order', async () => {
    const c = connectScene(iframe);
    c.seek(120);
    c.setHeat('congestion');
    expect(sent).toEqual([{ of3d: 1, type: 'hello' }]); // only the hello, which asks a ready scene to say so again
    fromScene({ of3d: 1, type: 'ready', title: 'T', duration: 900, kpis: ['a'] });
    await expect(c.ready).resolves.toEqual({ title: 'T', duration: 900, kpis: ['a'] });
    expect(sent).toEqual([
      { of3d: 1, type: 'hello' },
      { of3d: 1, type: 'seek', time: 120 },
      { of3d: 1, type: 'heat', heat: 'congestion' },
    ]);
    c.disconnect();
  });

  it('ignores messages from other windows and other protocols', () => {
    const c = connectScene(iframe);
    let ready = false;
    void c.ready.then(() => (ready = true));
    fromScene({ of3d: 1, type: 'ready', title: 'x', duration: 1, kpis: [] }, {});
    fromScene({ openwop: 'ui-plugin/1', type: 'event' });
    return Promise.resolve().then(() => {
      expect(ready).toBe(false);
      c.disconnect();
    });
  });

  it('render(t) resolves when the matching frame is drawn', async () => {
    const c = connectScene(iframe);
    fromScene({ of3d: 1, type: 'ready', title: 'T', duration: 900, kpis: [] });
    await c.ready;
    let done = false;
    const p = c.render(300).then(() => (done = true));
    const req = sent.at(-1) as { type: string; time: number; id: number };
    expect(req).toMatchObject({ type: 'render', time: 300 });
    fromScene({ of3d: 1, type: 'rendered', id: req.id + 1 });
    await Promise.resolve();
    expect(done).toBe(false);
    fromScene({ of3d: 1, type: 'rendered', id: req.id });
    await p;
    expect(done).toBe(true);
    c.disconnect();
  });

  it('delivers frames and errors to subscribers', async () => {
    const c = connectScene(iframe);
    const frames: number[] = [];
    const errors: string[] = [];
    c.onFrame((f) => frames.push(f.time), 250);
    c.onError((m) => errors.push(m));
    fromScene({ of3d: 1, type: 'ready', title: 'T', duration: 900, kpis: [] });
    await c.ready;
    expect(sent).toContainEqual({ of3d: 1, type: 'subscribe', ms: 250 });
    fromScene({ of3d: 1, type: 'frame', time: 12, playing: true, speed: 1, kpis: [], selected: null });
    fromScene({ of3d: 1, type: 'error', message: 'bad' });
    expect(frames).toEqual([12]);
    expect(errors).toEqual(['bad']);
    c.disconnect();
    fromScene({ of3d: 1, type: 'frame', time: 13, playing: true, speed: 1, kpis: [], selected: null });
    expect(frames).toEqual([12]);
  });

  it('onFrame: the interval is recomputed when a subscriber leaves, and each subscriber gets frames no faster than it asked', async () => {
    const c = connectScene(iframe);
    fromScene({ of3d: 1, type: 'ready', title: 'T', duration: 900, kpis: [] });
    await c.ready;
    const subs = () => (sent as { type: string; ms?: number }[]).filter((m) => m.type === 'subscribe').map((m) => m.ms);
    const fast: number[] = [];
    const slow: number[] = [];
    const u1 = c.onFrame((f) => fast.push(f.time), 100);
    const u2 = c.onFrame((f) => slow.push(f.time), 1000);
    expect(subs()).toEqual([100]); // the slower one needs no change
    // Frames every 100 ms for 1.05 s: the fast subscriber gets each, the slow one about one a second.
    let now = 1000;
    const clock = globalThis.performance;
    (globalThis as { performance: unknown }).performance = { now: () => now };
    try {
      for (let i = 0; i <= 10; i++, now += 100) fromScene({ of3d: 1, type: 'frame', time: i, playing: true, speed: 1, kpis: [], selected: null });
    } finally {
      (globalThis as { performance: unknown }).performance = clock;
    }
    expect(fast).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(slow).toEqual([0, 10]);
    u1();
    expect(subs()).toEqual([100, 1000]); // back up to the slowest one left
    u1(); // twice: nothing more
    u2();
    expect(subs()).toEqual([100, 1000, 0]);
    c.disconnect();
  });

  it('onFrame: a frame up to one animation frame (16 ms) early still counts, so a 300 ms subscriber gets every 300 ms frame', async () => {
    const c = connectScene(iframe);
    fromScene({ of3d: 1, type: 'ready', title: 'T', duration: 900, kpis: [] });
    await c.ready;
    const got: number[] = [];
    c.onFrame((f) => got.push(f.time), 300);
    let now = 1000;
    const clock = globalThis.performance;
    (globalThis as { performance: unknown }).performance = { now: () => now };
    const frame = (time: number) => fromScene({ of3d: 1, type: 'frame', time, playing: true, speed: 1, kpis: [], selected: null });
    try {
      // The scene sends on animation frames, so 300 ms apart is often 290 ms.
      for (const gap of [0, 290, 300, 286, 295]) {
        now += gap;
        frame(now);
      }
      // More than a frame early: dropped.
      now += 250;
      frame(now);
    } finally {
      (globalThis as { performance: unknown }).performance = clock;
    }
    expect(got).toEqual([1000, 1290, 1590, 1876, 2171]);
    c.disconnect();
  });

  it('render() rejects when the scene reports an error for that request', async () => {
    const c = connectScene(iframe);
    fromScene({ of3d: 1, type: 'ready', title: 'T', duration: 900, kpis: [] });
    await c.ready;
    const p = c.render(5);
    const req = sent.at(-1) as { id: number };
    const errors: string[] = [];
    c.onError((m) => errors.push(m));
    fromScene({ of3d: 1, type: 'error', message: 'scene failed to draw', id: req.id });
    await expect(p).rejects.toThrow(/scene failed to draw/);
    expect(errors).toEqual(['scene failed to draw']);
    c.disconnect();
  });

  it('disconnect rejects pending renders, and later ones at once', async () => {
    const c = connectScene(iframe);
    fromScene({ of3d: 1, type: 'ready', title: 'T', duration: 900, kpis: [] });
    await c.ready;
    const p = c.render(10);
    c.disconnect();
    await expect(p).rejects.toThrow(/disconnected/);
    await expect(c.render(11)).rejects.toThrow(/disconnected/);
  });

  it('a reloaded frame: re-subscribes, refreshes info, and tells onReady (scene without a session id)', async () => {
    let onload: (() => void) | undefined;
    const frame = { contentWindow: frameWindow, addEventListener: (e: string, f: () => void) => e === 'load' && (onload = f), removeEventListener: () => {} };
    const c = connectScene(frame as unknown as HTMLIFrameElement);
    const readies: string[] = [];
    c.onReady((i) => readies.push(i.title));
    c.onFrame(() => {}, 100);
    fromScene({ of3d: 1, type: 'ready', title: 'T', duration: 100, kpis: [] });
    await c.ready;
    expect(sent.filter((m) => (m as { type: string }).type === 'subscribe')).toEqual([{ of3d: 1, type: 'subscribe', ms: 100 }]); // once, not twice
    const lost = c.render(50); // posted to the old page, which goes away
    sent.length = 0;
    onload!();
    c.play(); // queued until the new page is ready
    expect(sent).toEqual([{ of3d: 1, type: 'hello' }]);
    fromScene({ of3d: 1, type: 'ready', title: 'T2', duration: 200, kpis: ['x'] });
    expect(sent).toEqual([{ of3d: 1, type: 'hello' }, { of3d: 1, type: 'play' }, { of3d: 1, type: 'subscribe', ms: 100 }]);
    expect(c.info).toEqual({ title: 'T2', duration: 200, kpis: ['x'] });
    expect(readies).toEqual(['T', 'T2']);
    await expect(lost).rejects.toThrow(/reloaded/);
    c.disconnect();
  });

  it('uses the session id: a repeat ready is ignored, a new session is a new scene even without a load event', async () => {
    const c = connectScene(iframe);
    const readies: string[] = [];
    c.onReady((i) => readies.push(i.title));
    c.onFrame(() => {}, 250);
    fromScene({ of3d: 1, type: 'ready', title: 'A', duration: 10, kpis: [], session: 's1' });
    fromScene({ of3d: 1, type: 'ready', title: 'A', duration: 10, kpis: [], session: 's1' }); // answer to a hello
    expect(readies).toEqual(['A']);
    expect(sent.filter((m) => (m as { type: string }).type === 'subscribe').length).toBe(1);
    fromScene({ of3d: 1, type: 'ready', title: 'B', duration: 20, kpis: [], session: 's2' });
    expect(readies).toEqual(['A', 'B']);
    expect(sent.filter((m) => (m as { type: string }).type === 'subscribe').length).toBe(2);
    await expect(c.ready).resolves.toEqual({ title: 'A', duration: 10, kpis: [] }); // the first one
    c.disconnect();
  });

  it('checks command arguments on the host side, before sending', async () => {
    const c = connectScene(iframe);
    expect(() => c.seek(Number.NaN)).toThrow(/seek: time must be a finite number, got NaN/);
    expect(() => c.seek('5' as unknown as number)).toThrow(RangeError);
    expect(() => c.setSpeed(-3)).toThrow(/speed must be >= 0/);
    expect(() => c.setSpeed(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => c.setView('top' as 'orbit')).toThrow(/view must be one of orbit, plan, ride, walk, got top/);
    expect(() => c.setHeat('heat' as 'congestion')).toThrow(/heat must be null/);
    expect(() => c.select(1.5)).toThrow(/whole number/);
    expect(() => c.showControls('no' as unknown as boolean)).toThrow(TypeError);
    expect(() => c.onFrame(() => {}, 0)).toThrow(/ms must be a positive number/);
    await expect(c.render(Number.NaN)).rejects.toThrow(/render: time must be a finite number/);
    c.setSpeed(0);
    c.setHeat(null);
    c.select(null);
    fromScene({ of3d: 1, type: 'ready', title: 'T', duration: 9, kpis: [] });
    expect(sent.slice(1)).toEqual([
      { of3d: 1, type: 'speed', speed: 0 },
      { of3d: 1, type: 'heat', heat: null },
      { of3d: 1, type: 'select', id: null },
    ]);
    c.disconnect();
  });
});
