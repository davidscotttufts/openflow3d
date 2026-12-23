// @vitest-environment jsdom
// The hosted viewers (view.js, mcp-app.js, openwop-viewer.js) don't carry
// openflow3d/equipment-extra (their budgets have no room for it): a scenario
// with its nodes is refused with a message that names the entry and the page
// that draws them, before anything is built. The 3D mount is stubbed.
import { describe, expect, it, vi } from 'vitest';
import { VERSION } from '../src/core/index.js';

const nodeMod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await nodeMod('node:fs');
const { deflateRawSync } = await nodeMod('node:zlib');

const mounted: unknown[] = [];
vi.mock('../src/standalone/mount.js', () => ({
  mountScene: (data: unknown) => {
    mounted.push(data);
    return { dispose() {} };
  },
}));

const stacker = JSON.parse(readFileSync('examples/equipment-extra/stacker-crane.json', 'utf8'));
const tugger = JSON.parse(readFileSync('examples/equipment-extra/tugger-milk-run.json', 'utf8'));
const queue = { version: 1, nodes: [{ type: 'source', id: 'in', output: 'k', interval: 60 }, { type: 'sink', id: 'k' }] };
const alerts = () => [...document.querySelectorAll('[role=alert]')].map((e) => e.textContent);
const REFUSAL = /^This scenario has (stacker|tugger) nodes \(openflow3d\/equipment-extra, experimental\), which this viewer doesn't draw\. Make a page of it with `openflow3d build` or the MCP tool build_scene_page: such a page runs scene-extra\.js/;
const link = (scenario: object) => `#s1=${deflateRawSync(JSON.stringify({ t: 'x', s: scenario })).toString('base64url')}&v=${VERSION}`;

describe('hosted viewers refuse scenarios with openflow3d/equipment-extra nodes', () => {
  it('view.js (a link): says which nodes and where to draw them, and builds nothing', async () => {
    document.body.innerHTML = '<main id="view"></main>';
    const { showFromLink } = await import('../src/standalone/view.js');
    await vi.waitFor(() => expect(alerts()).toHaveLength(1)); // the no-fragment message on import
    document.body.innerHTML = '<main id="view"></main>';
    expect(await showFromLink(link(stacker))).toBe('error');
    expect(alerts()).toEqual([expect.stringMatching(REFUSAL)]);
    expect(alerts()[0]).toMatch(/^This scenario has stacker nodes/);
    expect(mounted).toHaveLength(0);
    document.body.innerHTML = '<main id="view"></main>';
    expect(await showFromLink(link(queue))).toBe('shown');
    expect(mounted).toHaveLength(1);
    mounted.length = 0;
  });

  it('mcp-app.js (a tool result): the same message, and the next scene still plays', async () => {
    document.body.innerHTML = '<div id="view"></div>';
    const fromView: any[] = [];
    const toView = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { data, source: window }));
    window.postMessage = ((m: any) => {
      fromView.push(m);
      if (m.method === 'ui/initialize') queueMicrotask(() => toView({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2026-01-26', hostCapabilities: {}, hostInfo: { name: 'mock', version: '0' }, hostContext: {} } }));
    }) as typeof window.postMessage;
    await import('../src/standalone/mcp-app.js');
    await vi.waitFor(() => expect(fromView.map((m) => m.method)).toContain('ui/notifications/initialized'));
    toView({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: { scene: { scenario: tugger } } } });
    expect(alerts()).toEqual([expect.stringMatching(REFUSAL)]);
    expect(alerts()[0]).toMatch(/^This scenario has tugger nodes/);
    expect(mounted).toHaveLength(0);
    toView({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: { scene: { scenario: queue } } } });
    expect(mounted).toHaveLength(1);
    expect(alerts()).toHaveLength(0);
    mounted.length = 0;
  });

  it('openwop-viewer.js (an artifact): the same message', async () => {
    document.body.innerHTML = '<main id="view"></main>';
    const host = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { data, source: window }));
    window.postMessage = ((msg: { type?: string; id?: number; method?: string }) => {
      if (msg.type === 'request' && msg.method === 'artifact.read') setTimeout(() => host({ openwop: 'ui-plugin/1', type: 'response', id: msg.id, ok: true, result: { payload: { scenario: stacker } } }), 0);
    }) as typeof window.postMessage;
    await import('../src/standalone/openwop-viewer.js');
    host({ openwop: 'ui-plugin/1', type: 'event', event: 'host.init', data: { artifactId: 'a' } });
    await vi.waitFor(() => expect(alerts()).toEqual([expect.stringMatching(REFUSAL)]));
    expect(mounted).toHaveLength(0);
  });
});
