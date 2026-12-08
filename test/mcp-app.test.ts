// @vitest-environment jsdom
// The MCP Apps view (src/standalone/mcp-app.ts) against a mock host: the test
// plays the host's side of the postMessage protocol. It is not a real MCP Apps
// host; the 3D mount is stubbed (jsdom has no WebGL).
import { describe, expect, it, vi } from 'vitest';

const mounted: unknown[] = [];
vi.mock('../src/standalone/mount.js', () => ({ mountScene: (data: unknown) => void mounted.push(data) }));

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
    expect(fromView[0]).toMatchObject({ jsonrpc: '2.0', method: 'ui/initialize', params: { clientInfo: { name: 'openflow3d' } } });
    expect(mounted).toHaveLength(0);

    // A message from elsewhere (not the host) is ignored.
    window.dispatchEvent(new MessageEvent('message', { data: { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: { scene: { scenario: queue } } } }, source: null }));
    expect(mounted).toHaveLength(0);

    toView({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: { scene: { title: 'Queue', scenario: queue } } } });
    expect(mounted).toEqual([{ title: 'Queue', scenario: queue, view: undefined }]);
    const size = fromView.filter((m) => m.method === 'ui/notifications/size-changed');
    expect(size).toHaveLength(1);
    expect(size[0].params.height).toBeGreaterThan(0);

    // A second result does not mount twice; teardown is answered.
    toView({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: { scene: { scenario: queue } } } });
    expect(mounted).toHaveLength(1);
    toView({ jsonrpc: '2.0', id: 9, method: 'ui/resource-teardown', params: {} });
    expect(fromView.at(-1)).toEqual({ jsonrpc: '2.0', id: 9, result: {} });
  });
});
