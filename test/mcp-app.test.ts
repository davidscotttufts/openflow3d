// @vitest-environment jsdom
// The MCP Apps view (src/standalone/mcp-app.ts) against a mock host: the test
// plays the host's side of the postMessage protocol. It is not a real MCP Apps
// host; the 3D mount is stubbed (jsdom has no WebGL).
import { describe, expect, it, vi } from 'vitest';

const mounted: unknown[] = [];
// The stub adds the key-figures panel the real mount lays over the 3D view,
// with a bottom edge the test controls (jsdom does no layout).
let kpisBottom = 0;
vi.mock('../src/standalone/mount.js', () => ({
  mountScene: (data: unknown) => {
    mounted.push(data);
    const kpis = document.createElement('div');
    kpis.id = 'kpis';
    kpis.getBoundingClientRect = () => ({ top: 10, bottom: kpisBottom, height: kpisBottom - 10, left: 0, right: 200, width: 200, x: 0, y: 10, toJSON() {} }) as DOMRect;
    document.body.append(kpis);
  },
}));
let width = 1000;
Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, get: () => width });

const queue = {
  version: 1,
  nodes: [
    { type: 'source', id: 'in', output: 'servers', interval: { exp: 60 } },
    { type: 'station', id: 'servers', position: [0, 0.8, 0], capacity: 3, processTime: { exp: 150 }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
};

describe('MCP Apps view (mock host)', () => {
  it('initialises with the host, mounts the scene from the tool result and reports its size', async () => {
    // In jsdom the page is top level, so window.parent is window: the mock host
    // receives the view's messages through window.postMessage.
    const fromView: any[] = [];
    const toView = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { data, source: window }));
    window.postMessage = ((m: any) => {
      fromView.push(m);
      if (m.method === 'ui/initialize') queueMicrotask(() => toView({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2026-01-26', hostCapabilities: {}, hostInfo: { name: 'mock host', version: '0' }, hostContext: {} } }));
    }) as typeof window.postMessage;
    document.body.innerHTML = '<div id="view"></div>';

    await import('../src/standalone/mcp-app.js');
    await vi.waitFor(() => expect(fromView.map((m) => m.method)).toContain('ui/notifications/initialized'));
    expect(fromView[0]).toMatchObject({ jsonrpc: '2.0', method: 'ui/initialize', params: { appInfo: { name: 'openflow3d' } } });
    expect(mounted).toHaveLength(0);

    // A message from elsewhere (not the host) is ignored.
    window.dispatchEvent(new MessageEvent('message', { data: { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: { scene: { scenario: queue } } } }, source: null }));
    expect(mounted).toHaveLength(0);

    toView({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: { scene: { title: 'Queue', scenario: queue } } } });
    expect(mounted).toEqual([{ title: 'Queue', scenario: queue, view: undefined }]);
    // Sized from the content: the 3D view is 3:5 of the width (1000 px → 600),
    // once on initialize (before the result) and again once the scene is mounted.
    const sizes = () => fromView.filter((m) => m.method === 'ui/notifications/size-changed').map((m) => m.params.height);
    expect(sizes()).toEqual([600, 600]);
    // A narrower frame: the view asks for less (but not under 320 px).
    width = 400;
    window.dispatchEvent(new Event('resize'));
    expect(sizes()).toEqual([600, 600, 320]);
    // Panels taller than the view: it asks for enough to show them.
    kpisBottom = 700;
    window.dispatchEvent(new Event('resize'));
    expect(sizes()).toEqual([600, 600, 320, 708]);
    // Nothing changed: no repeat message.
    window.dispatchEvent(new Event('resize'));
    expect(sizes()).toHaveLength(4);

    // The same result again does not mount twice; teardown is answered.
    toView({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: { scene: { title: 'Queue', scenario: queue } } } });
    expect(mounted).toHaveLength(1);
    toView({ jsonrpc: '2.0', id: 9, method: 'ui/resource-teardown', params: {} });
    expect(fromView.at(-1)).toEqual({ jsonrpc: '2.0', id: 9, result: {} });
  });
});
