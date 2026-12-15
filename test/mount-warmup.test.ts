// @vitest-environment jsdom
// The page runtime (mountScene) warms a scenario up in slices: the page paints
// and answers at once, a progress line (role=status) says how far it is, and
// the run it reaches is the same as one long seek. Steps per frame scale down
// with the scene's moving parts. jsdom has no WebGL: three's WebGLRenderer is
// a stand-in that draws nothing.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';
import { scenarioTimeline } from '../src/scenario/build.js';

vi.mock('three', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  WebGLRenderer: class {
    domElement = document.createElement('canvas');
    shadowMap = { enabled: false, type: 0 };
    info = { render: { calls: 0, triangles: 0 } };
    outputColorSpace = '';
    toneMapping = 0;
    setPixelRatio() {}
    setSize() {}
    render() {}
    dispose() {}
  },
}));
const { mountScene } = await import('../src/standalone/mount.js');

const fresh = () => (document.body.innerHTML = '<main id="view"></main>');
const status = () => document.querySelector('.of3d-warmup[role=status]')?.textContent ?? null;
afterEach(() => (globalThis as { view?: { dispose(): void } }).view?.dispose());

describe('mountScene warm-up', () => {
  it('returns at once, shows progress, then reaches the warm-up time with the same run as one seek, and plays', async () => {
    fresh();
    const spec = { ...goodsToPersonSpec({ stations: 2 }), warmup: 900, duration: 3600 };
    const t0 = performance.now();
    const view = mountScene({ title: 'W', scenario: spec, view: { autoplay: true } } as never);
    // Before: FlowView seeked the whole warm-up inside the constructor.
    expect(view.sim.time).toBe(0);
    expect(performance.now() - t0).toBeLessThan(5000);
    expect(view.playing).toBe(false);
    expect(status()).toMatch(/^Warming up: 00:00:00 \/ 00:15:00 \(0%\)$/);
    await vi.waitFor(() => expect(view.playing).toBe(true), { timeout: 30_000, interval: 20 });
    expect(status()).toBeNull();
    view.pause();
    // The same state as a single seek of a fresh timeline.
    const ref = scenarioTimeline(spec as never);
    ref.seek(900);
    expect(view.sim.stepCount).toBe(ref.sim.stepCount);
    expect(view.sim.time).toBe(ref.sim.time);
    expect(view.sim.loadCount).toBe(ref.sim.loadCount);
    expect(JSON.stringify([...(view.sim.metrics as any).counters])).toBe(JSON.stringify([...(ref.sim.metrics as any).counters]));
  }, 60_000);

  it('stops warming when the viewer seeks or plays, and when the view is closed', async () => {
    fresh();
    const spec = { ...goodsToPersonSpec({ stations: 2 }), warmup: 3000, duration: 3600 };
    const view = mountScene({ title: 'W', scenario: spec, view: { autoplay: false } } as never);
    view.seek(10);
    await new Promise((r) => setTimeout(r, 50));
    expect(status()).toBeNull();
    expect(view.sim.time).toBeLessThan(11);

    fresh();
    const v2 = mountScene({ title: 'W', scenario: spec, view: { autoplay: true } } as never);
    expect(status()).not.toBeNull();
    v2.dispose();
    await new Promise((r) => setTimeout(r, 50));
    expect(status()).toBeNull();
  }, 60_000);

  it('the progress line sits above the heat legend while that is shown (both are bottom left)', async () => {
    fresh();
    const spec = { ...goodsToPersonSpec({ stations: 2 }), warmup: 3000, duration: 3600 };
    const view = mountScene({ title: 'W', scenario: spec, view: { autoplay: false, heat: 'utilisation' } } as never);
    const note = () => document.querySelector<HTMLElement>('.of3d-warmup')!;
    const legend = document.querySelector<HTMLElement>('.of3d-heat-legend')!;
    expect(legend.style.display).toBe('block');
    // The legend is 12 px up and 80 px tall (measured in Chromium; jsdom has no layout): the line goes above it.
    expect(parseFloat(note().style.bottom)).toBeGreaterThanOrEqual(12 + 80 + 8);
    // Heat off (the H key): the line moves back down with the next slice.
    view.setHeat(null);
    await vi.waitFor(() => expect(note().style.bottom).toBe('16px'), { timeout: 10_000, interval: 10 });
    view.dispose();
  }, 60_000);

  it("the heat legend's percentages follow the page's language, as the KPI box does", () => {
    const legend = () => document.querySelector<HTMLElement>('.of3d-heat-legend')!.textContent;
    for (const [lang, strings, want] of [
      ['de', undefined, /0\s%.*100\s%/],
      ['de', { locale: '' }, /0\s%.*100\s%/],
      ['de', { locale: 'en-US' }, /0% .*100% /],
      [undefined, undefined, /0% .*100% /],
    ] as const) {
      fresh();
      const v = mountScene({ title: 'L', lang, strings, scenario: goodsToPersonSpec({ stations: 2 }), view: { autoplay: false, heat: 'utilisation' } } as never);
      expect(legend(), `${lang} ${JSON.stringify(strings)}`).toMatch(want);
      v.dispose();
    }
  }, 60_000);

  it('a scene with no warm-up starts at once with no progress line; big scenes take fewer steps per frame', () => {
    fresh();
    const v = mountScene({ title: 'Q', scenario: goodsToPersonSpec({ stations: 2 }), view: { autoplay: false } } as never);
    expect(status()).toBeNull();
    expect(v.maxStepsPerFrame).toBe(5000);
    v.dispose();
    fresh();
    const crowd = { version: 1, nodes: [{ type: 'source', id: 'in', output: 'k', interval: 60 }, { type: 'sink', id: 'k' }, { type: 'crew', id: 'c', size: 1000, home: [0, 0, 0] }] };
    const v2 = mountScene({ title: 'C', scenario: crowd, view: { autoplay: false } } as never);
    expect(v2.maxStepsPerFrame).toBe(199); // 200,000 entity-steps ÷ 1003
    v2.dispose();
  }, 60_000); // about a second alone, past the 5 s default under load

  it('the toolbar\'s toggle buttons keep aria-pressed in step with the view, after clicks and after changes made elsewhere', () => {
    fresh();
    const v = mountScene({ title: 'Q', scenario: goodsToPersonSpec({ stations: 2 }), view: { autoplay: false } } as never);
    const groups = [...document.querySelectorAll('#bar [role=group]')] as HTMLElement[];
    const pressed = (i: number) => [...groups[i]!.querySelectorAll('button')].map((b) => b.getAttribute('aria-pressed'));
    const [speeds, views, heats] = [0, 1, 2];
    // Speed 10× (the default), 3D view, heat off.
    expect(pressed(speeds)).toEqual(['false', 'true', 'false', 'false']);
    expect(pressed(views)).toEqual(['true', 'false', 'false']);
    expect(pressed(heats)).toEqual(['true', 'false', 'false']);
    // A click.
    (groups[views]!.querySelectorAll('button')[1] as HTMLButtonElement).click();
    expect(v.view).toBe('plan');
    expect(pressed(views)).toEqual(['false', 'true', 'false']);
    (groups[speeds]!.querySelectorAll('button')[3] as HTMLButtonElement).click();
    expect(pressed(speeds)).toEqual(['false', 'false', 'false', 'true']);
    // Changed by a key or a script, not the toolbar: the next frame brings the buttons in line.
    v.setHeat('utilisation');
    v.setView('orbit');
    v.pause();
    v.renderAt(5);
    expect(pressed(heats)).toEqual(['false', 'false', 'true']);
    expect(pressed(views)).toEqual(['true', 'false', 'false']);
    v.dispose();
  }, 60_000);
});
