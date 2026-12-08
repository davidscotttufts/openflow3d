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

  it('render() rejects when the scene reports an error for that request', async () => {
    const c = connectScene(iframe);
    fromScene({ of3d: 1, type: 'ready', title: 'T', duration: 900, kpis: [] });
    await c.ready;
    const p = c.render(Number.NaN);
    const req = sent.at(-1) as { id: number };
    const errors: string[] = [];
    c.onError((m) => errors.push(m));
    fromScene({ of3d: 1, type: 'error', message: 'time must be finite', id: req.id });
    await expect(p).rejects.toThrow(/time must be finite/);
    expect(errors).toEqual(['time must be finite']);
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
});
