// @vitest-environment jsdom
// The MCP Apps view follows the host's containerDimensions (spec 2026-01-26):
// a capped height (maxHeight) caps what it asks for, a fixed height is used as
// given, and host-context-changed updates both. The 3D mount is stubbed.
import { describe, expect, it, vi } from 'vitest';
import { strictHost } from './helpers/mcp-apps-host.js';

vi.mock('../src/standalone/mount.js', () => ({ mountScene: () => ({ dispose() {} }) }));
Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, get: () => 1000 });

describe('MCP Apps view: container dimensions', () => {
  it('keeps under the host cap and takes a fixed height as given', async () => {
    const host = strictHost({ hostContext: { containerDimensions: { maxWidth: 1200, maxHeight: 450 } } });
    document.body.innerHTML = '<main id="view"></main>';
    await import('../src/standalone/mcp-app.js');
    await vi.waitFor(() => expect(host.initialized).toBe(true));
    // 3:5 of 1000 px is 600, capped at 450.
    expect(host.sizes()).toEqual([450]);
    // The host changes to a fixed height.
    host.toView({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { containerDimensions: { height: 380, width: 900 } } });
    expect(host.sizes()).toEqual([450, 380]);
    // A context change without dimensions leaves them as they were.
    host.toView({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { theme: 'dark' } });
    expect(host.sizes()).toEqual([450, 380]);
  });
});
