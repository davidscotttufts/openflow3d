// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { connectScene } from '../src/embed/host.js';
import { serveEmbed } from '../src/embed/scene-side.js';
import { installRenderHook } from '../src/three/render-hook.js';
import type { FlowView } from '../src/three/view.js';

/** A FlowView stand-in that records what the scene side asks of it. */
function fakeView() {
  const calls: string[] = [];
  let playing = true;
  let time = 0;
  const view = {
    get playing() {
      return playing;
    },
    speed: 1,
    selected: null,
    get sim() {
      return { time };
    },
    on: () => () => {},
    pause: () => {
      playing = false;
      calls.push('pause');
    },
    seek: (t: number) => {
      time = t;
      calls.push(`seek ${t}`);
    },
    renderAt: (t: number) => {
      time = t;
      calls.push(`renderAt ${t}`);
    },
  } as unknown as FlowView;
  return { view, calls };
}

// The scene runs in a frame: give this window a parent that records what is posted to it.
const posted: { type: string; [k: string]: unknown }[] = [];
const parent = { postMessage: (m: { type: string }) => posted.push(m) };
const realParent = Object.getOwnPropertyDescriptor(window, 'parent');
const fromHost = (data: unknown) => window.dispatchEvent(Object.assign(new Event('message'), { data, source: parent }));
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  posted.length = 0;
  Object.defineProperty(window, 'parent', { value: parent, configurable: true });
});
afterEach(() => {
  if (realParent) Object.defineProperty(window, 'parent', realParent);
});

describe('serveEmbed (scene side)', () => {
  it('posts ready once ready, and again when a late host says hello', async () => {
    const { view } = fakeView();
    let release!: () => void;
    const stop = serveEmbed(view, { title: 'T', duration: 600, kpis: [{ name: 'out', value: () => 1 }], ready: new Promise<void>((r) => (release = r)) });
    fromHost({ of3d: 1, type: 'hello' });
    await tick();
    expect(posted).toEqual([]); // not ready yet: nothing to say
    release();
    await tick();
    expect(posted).toEqual([{ of3d: 1, type: 'ready', title: 'T', duration: 600, kpis: ['out'], session: expect.any(String) }]);
    // A host that connected after that first ready (its listener missed it):
    fromHost({ of3d: 1, type: 'hello' });
    await tick();
    expect(posted.filter((m) => m.type === 'ready').length).toBe(2);
    stop();
  });

  it('answers an unknown message type with an error, and each page has its own session id', async () => {
    const a = serveEmbed(fakeView().view, { title: 'A', duration: 1, kpis: [] });
    await tick();
    a();
    const b = serveEmbed(fakeView().view, { title: 'B', duration: 1, kpis: [] });
    await tick();
    const [ra, rb] = posted.filter((m) => m.type === 'ready');
    expect(ra!.session).not.toBe(rb!.session);
    fromHost({ of3d: 1, type: 'teleport' });
    await tick();
    expect(posted.at(-1)).toEqual({ of3d: 1, type: 'error', message: 'openflow3d: unknown message type "teleport"' });
    b();
  });

  it('clamps seek and render times to the run; rejects non-finite times with the request id', async () => {
    const { view, calls } = fakeView();
    const stop = serveEmbed(view, { title: 'T', duration: 600, kpis: [] });
    await tick();
    fromHost({ of3d: 1, type: 'seek', time: -20 });
    fromHost({ of3d: 1, type: 'seek', time: 1e12 });
    fromHost({ of3d: 1, type: 'render', time: 1e12, id: 4 });
    await tick();
    fromHost({ of3d: 1, type: 'render', time: 'soon', id: 5 });
    fromHost({ of3d: 1, type: 'seek', time: null });
    await tick();
    expect(calls).toEqual(['seek 0', 'seek 600', 'pause', 'renderAt 600']);
    expect(posted).toContainEqual({ of3d: 1, type: 'rendered', id: 4, time: 600 });
    const errors = posted.filter((m) => m.type === 'error');
    expect(errors[0]).toMatchObject({ id: 5, message: expect.stringMatching(/finite/) });
    expect(errors[1]).not.toHaveProperty('id');
    stop();
  });

  it('ignores messages from any window but its parent (a sibling frame or popup cannot drive it)', async () => {
    const { view, calls } = fakeView();
    const stop = serveEmbed(view, { title: 'T', duration: 600, kpis: [] });
    try {
      await tick();
      posted.length = 0;
      const other = { postMessage: () => {} };
      for (const data of [
        { of3d: 1, type: 'seek', time: 10 },
        { of3d: 1, type: 'render', time: 20, id: 1 },
        { of3d: 1, type: 'hello' },
        { of3d: 1, type: 'teleport' },
      ])
        window.dispatchEvent(Object.assign(new Event('message'), { data, source: other }));
      await tick();
      expect(calls).toEqual([]);
      expect(posted).toEqual([]);
      // The same message from the parent is obeyed.
      fromHost({ of3d: 1, type: 'seek', time: 10 });
      await tick();
      expect(calls).toEqual(['seek 10']);
    } finally {
      stop();
    }
  });
});

describe('serveEmbed checks what the host sends', () => {
  it('select, speed, controls and subscribe with the wrong kind of value answer an error and change nothing', async () => {
    const { view } = fakeView();
    const selected: unknown[] = [];
    Object.assign(view, { select: (id: unknown) => selected.push(id) });
    document.body.classList.remove('capture');
    const stop = serveEmbed(view, { title: 'T', duration: 600, kpis: [] });
    await tick();
    posted.length = 0;
    for (const m of [
      { type: 'select', id: 'abc' },
      { type: 'select', id: { x: 1 } },
      { type: 'select', id: 1.5 },
      { type: 'speed', speed: '7' },
      { type: 'speed', speed: Number.NaN },
      { type: 'speed' },
      { type: 'controls' },
      { type: 'controls', show: 'no' },
      { type: 'subscribe', ms: -5 },
      { type: 'subscribe', ms: '100' },
    ])
      fromHost({ of3d: 1, ...m });
    await tick();
    const errors = posted.filter((m) => m.type === 'error').map((m) => m.message as string);
    expect(errors).toEqual([
      'openflow3d: select needs a load id (a whole number >= 0) or null, got "abc"',
      'openflow3d: select needs a load id (a whole number >= 0) or null, got an object',
      'openflow3d: select needs a load id (a whole number >= 0) or null, got 1.5',
      'openflow3d: speed must be a finite number >= 0, got "7"',
      'openflow3d: speed must be a finite number >= 0, got NaN',
      'openflow3d: speed must be a finite number >= 0, got undefined',
      'openflow3d: controls needs show: true or false, got undefined',
      'openflow3d: controls needs show: true or false, got "no"',
      'openflow3d: subscribe needs ms, a finite number >= 0 (0 stops frames), got -5',
      'openflow3d: subscribe needs ms, a finite number >= 0 (0 stops frames), got "100"',
    ]);
    expect(selected).toEqual([]);
    expect(view.speed).toBe(1);
    expect(document.body.classList.contains('capture')).toBe(false); // controls without show did not hide them
    // Good values still work.
    fromHost({ of3d: 1, type: 'select', id: 3 });
    fromHost({ of3d: 1, type: 'select', id: null });
    fromHost({ of3d: 1, type: 'speed', speed: 7 });
    fromHost({ of3d: 1, type: 'controls', show: false });
    await tick();
    expect(selected).toEqual([3, null]);
    expect(view.speed).toBe(7);
    expect(document.body.classList.contains('capture')).toBe(true);
    document.body.classList.remove('capture');
    stop();
  });
});

describe('serveEmbed frames', () => {
  it('KPI values carry their unit when the KPI has one', async () => {
    const { view } = fakeView();
    let frame!: () => void;
    (view as unknown as { on: (e: string, fn: () => void) => () => void }).on = (_e, fn) => ((frame = fn), () => {});
    const stop = serveEmbed(view, { title: 'T', duration: 60, kpis: [{ name: 'busy', unit: 'percent', value: () => 0.5 }, { name: 'n', value: () => 3 }] });
    fromHost({ of3d: 1, type: 'subscribe', ms: 1 });
    await tick();
    frame();
    const f = posted.find((m) => m.type === 'frame')!;
    expect(f.kpis).toEqual([{ name: 'busy', value: 0.5, unit: 'percent' }, { name: 'n', value: 3 }]);
    stop();
  });
});

describe('connectScene ↔ serveEmbed', () => {
  it('a host that connects after the scene is ready still resolves ready (hello), and render errors reject', async () => {
    // Wire a host window and a scene window together through postMessage stand-ins.
    const hostWin = new EventTarget();
    const jsdomWin = window;
    const sceneWin = { postMessage: (m: unknown) => jsdomWin.dispatchEvent(Object.assign(new Event('message'), { data: m, source: parent })) };
    const toHost = (m: unknown) => hostWin.dispatchEvent(Object.assign(new Event('message'), { data: m, source: sceneWin }));
    parent.postMessage = ((m: { type: string }) => {
      posted.push(m);
      toHost(m);
    }) as typeof parent.postMessage;
    const { view } = fakeView();
    const stop = serveEmbed(view, { title: 'Late', duration: 60, kpis: [] });
    await tick(); // the scene's ready goes out now: no host is listening yet
    const realWindow = globalThis.window;
    // connectScene listens on `window`: point it at the host window for this part.
    (globalThis as { window: unknown }).window = hostWin;
    try {
      const c = connectScene({ contentWindow: sceneWin } as unknown as HTMLIFrameElement);
      await expect(c.ready).resolves.toEqual({ title: 'Late', duration: 60, kpis: [] });
      await expect(c.render(30)).resolves.toBeUndefined();
      await expect(c.render(Number.NaN)).rejects.toThrow(/finite/);
      c.disconnect();
    } finally {
      (globalThis as { window: unknown }).window = realWindow;
      stop();
    }
  });
});

describe('render hook', () => {
  it('render(t) rejects non-finite t and clamps to [0, duration]', async () => {
    const { view, calls } = fakeView();
    const target: Record<string, unknown> = {};
    installRenderHook(view, { target, duration: 100 });
    const render = target.render as (t: number) => Promise<void>;
    await expect(render(Number.NaN)).rejects.toThrow(RangeError);
    await render(1e12);
    await render(-3);
    expect(calls).toEqual(['pause', 'renderAt 100', 'renderAt 0']);
  });
});
