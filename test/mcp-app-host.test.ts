// @vitest-environment jsdom
// The MCP Apps view against a strict host that checks messages like the
// official ext-apps AppBridge (see helpers/mcp-apps-host.ts). Each part is a
// reason the view stayed empty in a real host:
// - ui/initialize sent `clientInfo`; the spec (and AppBridge) require `appInfo`,
//   so the host refused it and never sent the tool result;
// - no size was asked for until a scene was mounted, so the frame had no
//   height while the view waited for the result;
// - the page has no height of its own (everything is absolutely placed in a
//   100%-high body), so a host measuring the document reads 0;
// - requests other than teardown (ping, say) got no answer;
// - a result without structuredContent showed nothing, though its text holds the scene.
// The 3D mount is stubbed (jsdom has no WebGL).
import { describe, expect, it, vi } from 'vitest';
import { strictHost } from './helpers/mcp-apps-host.js';

const mounted: { title: string }[] = [];
vi.mock('../src/standalone/mount.js', () => ({
  mountScene: (data: { title: string }) => {
    mounted.push(data);
    return { dispose() {} };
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

describe('MCP Apps view (strict, AppBridge-like host)', () => {
  it('is accepted by the host, sizes itself before the result, answers requests and shows a text-only result', async () => {
    const host = strictHost();
    document.body.innerHTML = '<main id="view"></main>';
    await import('../src/standalone/mcp-app.js');

    // The handshake passes the spec's checks, so the host takes the view as initialized.
    await vi.waitFor(() => expect(host.initialized).toBe(true));
    const init = host.fromView.find((m) => m.method === 'ui/initialize');
    expect(init.params).toMatchObject({ appInfo: { name: 'openflow3d', version: expect.any(String) }, appCapabilities: {}, protocolVersion: '2026-01-26' });
    expect(document.querySelector('[role=alert]')).toBeNull();

    // Before any tool result, the view already asks for room (3:5 of 1000 px).
    expect(mounted).toHaveLength(0);
    expect(host.sizes()).toEqual([600]);
    // ...and the document is that tall in the flow, for hosts that measure it.
    expect((document.getElementById('of3d-size') as HTMLElement).style.height).toBe('600px');

    // Requests are answered: ping succeeds, an unknown method is refused (not left hanging).
    host.toView({ jsonrpc: '2.0', id: 'p1', method: 'ping', params: {} });
    expect(host.fromView.at(-1)).toEqual({ jsonrpc: '2.0', id: 'p1', result: {} });
    host.toView({ jsonrpc: '2.0', id: 7, method: 'ui/something-new', params: {} });
    expect(host.fromView.at(-1)).toMatchObject({ jsonrpc: '2.0', id: 7, error: { code: -32601 } });

    // A host that passes only the text content: the scene is read from its JSON.
    const text = JSON.stringify({ summary: 'Queue', scene: { title: 'Queue', scenario: queue } }, null, 2);
    expect(host.sendToolResult({ content: [{ type: 'text', text }] })).toBe(true);
    expect(mounted.map((m) => m.title)).toEqual(['Queue']);
    expect(document.querySelector('[role=alert]')).toBeNull();
    // structuredContent still wins when both are there.
    host.sendToolResult({ content: [{ type: 'text', text }], structuredContent: { scene: { title: 'Structured', scenario: queue } } });
    expect(mounted.map((m) => m.title)).toEqual(['Queue', 'Structured']);
    // Text that is not a scene: the usual message.
    host.sendToolResult({ content: [{ type: 'text', text: 'no scene here' }] });
    expect(document.querySelector('[role=alert]')?.textContent).toMatch(/no scenario to show/);
  });
});
