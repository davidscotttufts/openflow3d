// @vitest-environment jsdom
// The MCP Apps view against a mock host: a tool result that arrives before the
// host has answered ui/initialize waits for it, and a later result with
// another scene replaces the view (the old one is disposed). The 3D mount is
// stubbed (jsdom has no WebGL).
import { describe, expect, it, vi } from 'vitest';

const mounted: { title: string }[] = [];
const disposed: string[] = [];
vi.mock('../src/standalone/mount.js', () => ({
  mountScene: (data: { title: string }) => {
    mounted.push(data);
    const kpis = document.createElement('div');
    kpis.id = 'kpis';
    kpis.textContent = data.title;
    document.body.append(kpis);
    document.getElementById('view')!.append(document.createElement('canvas'));
    return { dispose: () => disposed.push(data.title) };
  },
}));

const queue = (capacity: number) => ({
  version: 1,
  nodes: [
    { type: 'source', id: 'in', output: 'servers', interval: { exp: 60 } },
    { type: 'station', id: 'servers', position: [0, 0.8, 0], capacity, processTime: { exp: 150 }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
});

describe('MCP Apps view: result order (mock host)', () => {
  it('waits for initialize before showing a result, then replaces the view on a new scene', async () => {
    const fromView: any[] = [];
    const toView = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { data, source: window }));
    let answerInit: (() => void) | null = null;
    window.postMessage = ((m: any) => {
      fromView.push(m);
      // The host answers ui/initialize only when the test says so.
      if (m.method === 'ui/initialize') answerInit = () => toView({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2026-01-26', hostCapabilities: {}, hostInfo: { name: 'mock', version: '0' }, hostContext: {} } });
    }) as typeof window.postMessage;
    document.body.innerHTML = '<div id="view"></div>';
    await import('../src/standalone/mcp-app.js');
    const result = (title: string, capacity = 3) => toView({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: { scene: { title, scenario: queue(capacity) } } } });

    // Two results before initialize completes: nothing is mounted yet.
    result('early');
    result('newest');
    expect(mounted).toHaveLength(0);
    expect(answerInit).not.toBeNull();
    answerInit!();
    await vi.waitFor(() => expect(mounted.map((m) => m.title)).toEqual(['newest']));
    // initialized was sent before the view mounted.
    expect(fromView.map((m) => m.method)).toContain('ui/notifications/initialized');

    // The same scene again: no change.
    result('newest');
    expect(mounted).toHaveLength(1);

    // Another scene: the old view is disposed and its panels removed, the new one shown.
    result('second', 5);
    expect(mounted.map((m) => m.title)).toEqual(['newest', 'second']);
    expect(disposed).toEqual(['newest']);
    expect([...document.querySelectorAll('#kpis')].map((e) => e.textContent)).toEqual(['second']);
    expect(document.querySelectorAll('#view canvas')).toHaveLength(1);

    // An error result after a scene: the view is cleared and an error shown.
    toView({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { isError: true } });
    expect(disposed).toEqual(['newest', 'second']);
    expect(document.querySelector('[role=alert]')?.textContent).toMatch(/tool reported an error/);
    expect(document.querySelectorAll('#kpis')).toHaveLength(0);

    // A good scene after the error replaces the error box.
    result('third', 4);
    expect(mounted.at(-1)!.title).toBe('third');
    expect(document.querySelector('[role=alert]')).toBeNull();
  });
});
