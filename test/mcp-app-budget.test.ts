// @vitest-environment jsdom
// The MCP Apps view refuses a scene over the link work budget (LINK_BUDGET)
// with a message, before anything is built: a tool result is as untrusted as a
// link. Mock host; the 3D mount is stubbed.
import { describe, expect, it, vi } from 'vitest';

const mounted: unknown[] = [];
vi.mock('../src/standalone/mount.js', () => ({
  mountScene: (data: unknown) => {
    mounted.push(data);
    return { dispose() {} };
  },
}));

describe('MCP Apps view work budget', () => {
  it('refuses a scene over the budget and still shows the next good one', async () => {
    const fromView: any[] = [];
    const toView = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { data, source: window }));
    window.postMessage = ((m: any) => {
      fromView.push(m);
      if (m.method === 'ui/initialize') queueMicrotask(() => toView({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2026-01-26', hostCapabilities: {}, hostInfo: { name: 'mock', version: '0' }, hostContext: {} } }));
    }) as typeof window.postMessage;
    document.body.innerHTML = '<div id="view"></div>';
    await import('../src/standalone/mcp-app.js');
    await vi.waitFor(() => expect(fromView.map((m) => m.method)).toContain('ui/notifications/initialized'));

    const nodes: object[] = [{ type: 'sink', id: 'k' }];
    for (let i = 0; i < 200; i++) nodes.push({ type: 'aisle', id: `a${i}`, position: [i * 3, 0, 0], levels: 200, bays: 5000, depth: 2 });
    const t0 = performance.now();
    toView({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: { scene: { scenario: { version: 1, nodes } } } } });
    // Refused from an estimate: building 800 million slots would take minutes or run out of
    // memory, so a generous limit tells the two apart and holds under load (1 s did not).
    expect(performance.now() - t0).toBeLessThan(15_000);
    expect(mounted).toHaveLength(0);
    expect([...document.querySelectorAll('[role=alert]')].map((e) => e.textContent)).toEqual([expect.stringMatching(/^This scenario is too big to open in this view: 800 million storage slots/)]);

    const queue = { version: 1, nodes: [{ type: 'source', id: 'in', output: 'k', interval: 60 }, { type: 'sink', id: 'k' }] };
    toView({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: { scene: { scenario: queue } } } });
    expect(mounted).toHaveLength(1);
    expect(document.querySelectorAll('[role=alert]')).toHaveLength(0);
  }, 60_000);
});
