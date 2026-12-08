// MCP Apps view (extension io.modelcontextprotocol/ui): the host renders this
// page in a sandboxed iframe for the `show_scenario` tool. The page asks the host
// to start (ui/initialize), then plays the scene from the tool's result:
// structuredContent.scene = { scenario, title?, view? } (see SceneData).
import { validateScenario } from '../scenario/validate.js';
import { mountScene } from './mount.js';
import type { SceneData } from './scene-data.js';

let nextId = 1;
const pending = new Map<number, (m: { result?: unknown; error?: { message?: string } }) => void>();
const send = (m: object) => parent.postMessage({ jsonrpc: '2.0', ...m }, '*');
const request = (method: string, params: unknown) =>
  new Promise<{ result?: unknown; error?: { message?: string } }>((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    send({ id, method, params });
  });

// Tell the host how tall the view wants to be (ui/notifications/size-changed).
// The page fills its frame (absolutely placed 3D view and panels), so it has
// no natural content height: it asks for a fixed one, once it has something to show.
const VIEW_HEIGHT = 560;
let sized = false;
function watchSize(): void {
  if (sized) return;
  sized = true;
  send({ method: 'ui/notifications/size-changed', params: { height: VIEW_HEIGHT } });
}

function fail(message: string): void {
  const box = document.createElement('div');
  box.setAttribute('role', 'alert');
  box.style.cssText = 'position:absolute;inset:auto 16px 16px 16px;padding:12px 14px;border-radius:8px;background:#b4232318;color:#b42323;font:13px system-ui';
  box.textContent = message;
  document.body.append(box);
  watchSize();
}

let mounted = false;
function show(result: { structuredContent?: { scene?: Partial<SceneData> }; isError?: boolean }): void {
  if (mounted) return;
  if (result?.isError) return fail('The tool reported an error; see the conversation.');
  const scene = result?.structuredContent?.scene;
  if (!scene || typeof scene !== 'object' || !scene.scenario) return fail('This result has no scenario to show.');
  const issues = validateScenario(scene.scenario);
  if (issues.length) return fail(`The scenario is not valid: ${issues.slice(0, 3).map((i) => `${i.path}: ${i.message}`).join('; ')}`);
  mounted = true;
  mountScene({ title: scene.title ?? scene.scenario.name ?? 'Simulation', scenario: scene.scenario, view: scene.view }, { embed: false });
  watchSize();
}

window.addEventListener('message', (ev) => {
  if (ev.source !== parent) return;
  const m = ev.data as { jsonrpc?: string; id?: number; method?: string; params?: unknown; result?: unknown; error?: unknown };
  if (!m || m.jsonrpc !== '2.0') return;
  if (typeof m.id === 'number' && !m.method) {
    pending.get(m.id)?.(m as never);
    pending.delete(m.id);
    return;
  }
  if (m.method === 'ui/notifications/tool-result') show(m.params as never);
  else if (m.method === 'ui/resource-teardown' && m.id !== undefined) send({ id: m.id, result: {} });
});

void request('ui/initialize', { appCapabilities: {}, clientInfo: { name: 'openflow3d', version: '1' }, protocolVersion: '2026-01-26' }).then((r) => {
  if (r.error) return fail(`The host refused to start the view: ${r.error.message ?? 'error'}`);
  send({ method: 'ui/notifications/initialized', params: {} });
});
