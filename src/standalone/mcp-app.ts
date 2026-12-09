// MCP Apps view (extension io.modelcontextprotocol/ui): the host renders this
// page in a sandboxed iframe for the `show_scenario` tool. The page asks the host
// to start (ui/initialize), then plays the scene from the tool's result:
// structuredContent.scene = { scenario, title?, view? } (see SceneData). A
// result that arrives before the host finished ui/initialize waits for it; a
// later result with another scene replaces the view.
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

// Tell the host how tall the view wants to be (ui/notifications/size-changed),
// from its content: the 3D view, 3:5 of the frame's width (320–720 px), and
// at least down to the bottom of the panels and messages laid over it (the
// toolbar, the key figures, an error box). It is sent again when the width or
// the panels change. The height never depends on the frame's own height, so a
// host resizing the frame to it cannot set off a loop.
function contentHeight(doc: Document = document): number {
  const width = doc.documentElement.clientWidth || 800;
  let h = Math.round(Math.min(720, Math.max(320, width * 0.6)));
  for (const e of doc.querySelectorAll<HTMLElement>('#bar, #kpis, [role=alert]')) {
    const r = e.getBoundingClientRect();
    if (r.height > 0) h = Math.max(h, Math.ceil(r.bottom + (doc.defaultView?.scrollY ?? 0) + 8));
  }
  return h;
}
let sentHeight = 0;
function sendSize(): void {
  const height = contentHeight();
  if (height === sentHeight) return;
  sentHeight = height;
  send({ method: 'ui/notifications/size-changed', params: { height } });
}
let watching = false;
function watchSize(): void {
  sendSize();
  if (watching) return;
  watching = true;
  window.addEventListener('resize', sendSize);
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(sendSize);
    ro.observe(document.body);
    for (const e of document.querySelectorAll('#bar, #kpis')) ro.observe(e);
  }
}

function fail(message: string): void {
  const box = document.createElement('div');
  box.setAttribute('role', 'alert');
  box.style.cssText = 'position:absolute;inset:auto 16px 16px 16px;padding:12px 14px;border-radius:8px;background:#b4232318;color:#b42323;font:13px system-ui';
  box.textContent = message;
  document.body.append(box);
  watchSize();
}

type ToolResult = { structuredContent?: { scene?: Partial<SceneData> }; isError?: boolean };

/** The view on screen, and the scene it shows (as JSON), if any. */
let current: { view: { dispose(): void } | undefined; key: string } | null = null;
/** True once the host answered ui/initialize and was told the view is ready. */
let ready = false;
/** The newest tool result that arrived before that: shown once ready. */
let waiting: ToolResult | null = null;

/** Take the page back to its empty shell: no view, toolbar, figures or error box. */
function clear(): void {
  current?.view?.dispose();
  current = null;
  for (const e of document.querySelectorAll('header, #kpis, [role=alert]')) e.remove();
  document.getElementById('view')?.replaceChildren();
}

/**
 * Show a tool result. Results that arrive before the host has finished
 * ui/initialize wait (only the newest is kept). A later result with a
 * different scene replaces the view; the same scene again changes nothing.
 */
function show(result: ToolResult): void {
  if (!ready) {
    waiting = result;
    return;
  }
  if (result?.isError) {
    clear();
    return fail('The tool reported an error; see the conversation.');
  }
  const scene = result?.structuredContent?.scene;
  if (!scene || typeof scene !== 'object' || !scene.scenario) {
    clear();
    return fail('This result has no scenario to show.');
  }
  const data = { title: scene.title ?? scene.scenario.name ?? 'Simulation', scenario: scene.scenario, view: scene.view };
  const key = JSON.stringify(data);
  if (current?.key === key) return;
  const issues = validateScenario(scene.scenario);
  clear();
  if (issues.length) return fail(`The scenario is not valid: ${issues.slice(0, 3).map((i) => `${i.path}: ${i.message}`).join('; ')}`);
  const view = mountScene(data, { embed: false }) as { dispose(): void } | undefined;
  current = { view, key };
  sentHeight = 0;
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
  ready = true;
  if (waiting) {
    const r0 = waiting;
    waiting = null;
    show(r0);
  }
});
