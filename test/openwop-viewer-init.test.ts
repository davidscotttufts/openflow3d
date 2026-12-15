// @vitest-environment jsdom
// The OpenWOP viewer (src/standalone/openwop-viewer.ts) mounts the scene once:
// a host.init repeated while the artifact.read is pending mounted it twice
// (two canvases, two toolbars, two #kpis). A failed read may be tried again.
// Its own file: the viewer keeps its state in the module. Regrade 9, finding 6.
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

describe('OpenWOP viewer: host.init more than once', () => {
  it('two before the artifact arrives: one read, one scene; after a failed read, a later one reads again', async () => {
    document.body.innerHTML = '<main id="view"></main>';
    const payload = { scenario: goodsToPersonSpec({ stations: 2 }), view: { autoplay: false } };
    const host = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { data, source: window }));
    let reads = 0;
    let answer: (id: number) => unknown = (id) => ({ openwop: 'ui-plugin/1', type: 'response', id, ok: false, error: { code: 'busy' } });
    vi.spyOn(window, 'postMessage').mockImplementation(((msg: { type?: string; id?: number; method?: string }) => {
      if (msg.type === 'request' && msg.method === 'artifact.read') {
        reads++;
        setTimeout(() => host(answer(msg.id!)), 20);
      }
    }) as never);
    await import('../src/standalone/openwop-viewer.js');
    const init = () => host({ openwop: 'ui-plugin/1', type: 'event', event: 'host.init', data: { artifactId: 'a' } });

    // The first read fails: one read for two inits, and the frame says why.
    init();
    init();
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/Could not read the artifact \(busy\)/));
    expect(reads).toBe(1);

    // The host tries again, twice before the answer: one more read, one scene.
    answer = (id) => ({ openwop: 'ui-plugin/1', type: 'response', id, ok: true, result: { payload } });
    init();
    init();
    await vi.waitFor(() => expect(document.querySelectorAll('canvas').length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 100));
    expect(reads).toBe(2);
    expect(document.querySelectorAll('canvas')).toHaveLength(1);
    expect(document.querySelectorAll('header')).toHaveLength(1);
    expect(document.querySelectorAll('#kpis')).toHaveLength(1);

    // Once mounted, a later init changes nothing.
    init();
    await new Promise((r) => setTimeout(r, 60));
    expect(reads).toBe(2);
    expect(document.querySelectorAll('canvas')).toHaveLength(1);
  });
});
