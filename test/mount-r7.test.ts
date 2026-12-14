// @vitest-environment jsdom
// Round-7 grading findings in the page runtime: a page starts in the camera
// view its build asked for (every FlowView mode), and the warm-up line is in
// Strings. jsdom has no WebGL: three's WebGLRenderer is a stand-in.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';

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
const { VIEW_MODES } = await import('../src/three/view.js');

const fresh = () => (document.body.innerHTML = '<main id="view"></main>');
afterEach(() => (globalThis as { view?: { dispose(): void } }).view?.dispose());

describe('page view setting', () => {
  it.each(['orbit', 'plan', 'walk'] as const)('view: %s starts the page in that view', (mode) => {
    fresh();
    const view = mountScene({ title: 'V', scenario: goodsToPersonSpec({ stations: 2 }), view: { autoplay: false, view: mode } } as never);
    expect(view.view).toBe(mode);
  });

  it('view: ride rides the first load once there is one', () => {
    fresh();
    const view = mountScene({ title: 'V', scenario: goodsToPersonSpec({ stations: 2 }), view: { autoplay: false, view: 'ride' } } as never);
    view.seek(60);
    expect(view.view).toBe('ride');
    expect(view.selected).not.toBeNull();
  });

  it('covers every FlowView mode', () => {
    expect([...VIEW_MODES].sort()).toEqual(['orbit', 'plan', 'ride', 'walk']);
  });
});

describe('warm-up line', () => {
  it('is translatable through strings.warmingUp', () => {
    fresh();
    const spec = { ...goodsToPersonSpec({ stations: 2 }), warmup: 900, duration: 3600 };
    mountScene({ title: 'W', scenario: spec, view: { autoplay: false }, strings: { warmingUp: 'Aufwärmen' } } as never);
    expect(document.querySelector('.of3d-warmup[role=status]')?.textContent).toBe('Aufwärmen: 00:00:00 / 00:15:00 (0%)');
  });
});
