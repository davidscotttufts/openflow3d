// @vitest-environment jsdom
// The OpenWOP viewer (src/standalone/openwop-viewer.ts) in a stand-in host: a
// scene whose `view` block the view refuses is reported in the frame, not lost
// as an unhandled rejection (vitest fails a run that has one). jsdom has no WebGL: three's WebGLRenderer is a stand-in.
import { describe, expect, it, vi } from 'vitest';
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

describe('OpenWOP viewer', () => {
  it('a bad view block shows an alert naming the problem', async () => {
    document.body.innerHTML = '<main id="view"></main>';
    // In jsdom the page is its own parent: answer the viewer's artifact.read request.
    const payload = { scenario: goodsToPersonSpec({ stations: 2 }), view: { heat: 'bogus', autoplay: false } };
    const host = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { data, source: window }));
    vi.spyOn(window, 'postMessage').mockImplementation(((msg: { type?: string; id?: number; method?: string }) => {
      if (msg.type === 'request' && msg.method === 'artifact.read') queueMicrotask(() => host({ openwop: 'ui-plugin/1', type: 'response', id: msg.id, ok: true, result: { payload } }));
    }) as never);
    await import('../src/standalone/openwop-viewer.js');
    host({ openwop: 'ui-plugin/1', type: 'event', event: 'host.init', data: { artifactId: 'a' } });
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')).toBeTruthy());
    expect(document.querySelector('[role="alert"]')!.textContent).toMatch(/could not be shown.*heat/);
  });
});
