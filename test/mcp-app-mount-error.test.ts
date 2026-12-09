// @vitest-environment jsdom
// The MCP Apps view when building the scene throws (view options the renderer
// refuses, such as `view.heat: 'bogus'`): it must say so in an alert, not go
// blank. The 3D mount is stubbed (jsdom has no WebGL); the stub throws the way
// FlowView does for a bad option, after the page had a view.
import { describe, expect, it, vi } from 'vitest';

const mounted: unknown[] = [];
const disposed: string[] = [];
vi.mock('../src/standalone/mount.js', () => ({
  mountScene: (data: { title: string; view?: { heat?: unknown } }) => {
    const v = { dispose: () => disposed.push(data.title) };
    (globalThis as { view?: unknown }).view = v;
    if (data.view?.heat === 'bogus') throw new TypeError("FlowView.setHeat: heat must be null, 'utilisation', 'queue' or 'blocked', got \"bogus\"");
    mounted.push(data);
    const canvas = document.createElement('canvas');
    document.getElementById('view')!.append(canvas);
    return v;
  },
}));

const queue = {
  version: 1,
  nodes: [
    { type: 'source', id: 'in', output: 'servers', interval: { exp: 60 } },
    { type: 'station', id: 'servers', position: [0, 0.8, 0], capacity: 3, processTime: { exp: 150 }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
};

describe('MCP Apps view: a scene that fails to build', () => {
  it('shows an alert naming the problem, then recovers on the next good scene', async () => {
    const fromView: any[] = [];
    const toView = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { data, source: window }));
    window.postMessage = ((m: any) => {
      fromView.push(m);
      if (m.method === 'ui/initialize') queueMicrotask(() => toView({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2026-01-26', hostCapabilities: {}, hostInfo: { name: 'mock host', version: '0' }, hostContext: {} } }));
    }) as typeof window.postMessage;
    document.body.innerHTML = '<div id="view"></div>';
    const errors = vi.spyOn(console, 'error');

    await import('../src/standalone/mcp-app.js');
    await vi.waitFor(() => expect(fromView.map((m) => m.method)).toContain('ui/notifications/initialized'));
    const result = (title: string, view?: object) => toView({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: { scene: { title, scenario: queue, view } } } });
    const alerts = () => [...document.querySelectorAll('[role=alert]')].map((e) => e.textContent);

    result('Good');
    expect(mounted).toHaveLength(1);
    expect(document.querySelectorAll('canvas')).toHaveLength(1);

    // Throws while mounting: an alert, announced, naming the problem; nothing thrown out of the handler.
    expect(() => result('Bad', { heat: 'bogus' })).not.toThrow();
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toMatch(/could not be shown.*heat must be/);
    // The old view is gone, and the half-built one is disposed.
    expect(disposed).toEqual(['Good', 'Bad']);
    expect(document.querySelectorAll('canvas')).toHaveLength(0);
    // The frame is sized to show the alert.
    expect(fromView.filter((m) => m.method === 'ui/notifications/size-changed').length).toBeGreaterThan(0);
    // The same bad scene again: no second alert.
    result('Bad', { heat: 'bogus' });
    expect(alerts()).toHaveLength(1);

    // A good scene replaces the alert.
    result('Good again');
    expect(alerts()).toHaveLength(0);
    expect(mounted).toHaveLength(2);
    expect(document.querySelectorAll('canvas')).toHaveLength(1);
    expect(errors).not.toHaveBeenCalled();
  });
});
