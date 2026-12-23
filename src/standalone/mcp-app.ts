// MCP Apps view (extension io.modelcontextprotocol/ui, spec 2026-01-26): the
// host renders this page in a sandboxed iframe for the `show_scenario` tool.
// The page asks the host to start (ui/initialize, with appInfo and
// appCapabilities as the spec requires: a host built on the official
// @modelcontextprotocol/ext-apps AppBridge refuses the request otherwise), then
// plays the scene from the tool's result: structuredContent.scene =
// { scenario, operations?, title?, view? } (see SceneData), or the same object as JSON in
// the result's text content when a host passes no structuredContent. A result
// that arrives before the host finished ui/initialize waits for it; a later
// result with another scene replaces the view.
import { validateOperations } from '../operations/validate.js';
import { validateScenario } from '../scenario/validate.js';
import { overLinkBudget } from './budget.js';
import { extraRefusal } from './extra-refusal.js';
import { mountScene } from './mount.js';
import type { SceneData } from './scene-data.js';
import { siteParts } from './site-parts.js';

let nextId = 1;
const pending = new Map<number, (m: { result?: unknown; error?: { message?: string } }) => void>();
const send = (m: object) => parent.postMessage({ jsonrpc: '2.0', ...m }, '*');
const request = (method: string, params: unknown) =>
  new Promise<{ result?: unknown; error?: { message?: string } }>((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    send({ id, method, params });
  });

/** The host's container, from hostContext.containerDimensions: a fixed height, or a cap. */
let container: { height?: number; maxHeight?: number } = {};
function setContainer(ctx: unknown): void {
  const d = (ctx as { containerDimensions?: { height?: unknown; maxHeight?: unknown } } | null)?.containerDimensions;
  if (!d || typeof d !== 'object') return;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);
  container = { height: num(d.height), maxHeight: num(d.maxHeight) };
}

// Tell the host how tall the view wants to be (ui/notifications/size-changed),
// from its content: the 3D view, 3:5 of the frame's width (320–720 px), and
// at least down to the bottom of the panels and messages laid over it (the
// toolbar, the key figures, an error box). It is sent again when the width or
// the panels change. The height never depends on the frame's own height, so a
// host resizing the frame to it cannot set off a loop. A host that fixes the
// height gets that height; one that caps it gets no more than the cap.
function contentHeight(doc: Document = document): number {
  if (container.height) return Math.round(container.height);
  const width = doc.documentElement.clientWidth || 800;
  let h = Math.round(Math.min(720, Math.max(320, width * 0.6)));
  for (const e of doc.querySelectorAll<HTMLElement>('#bar, #kpis, [role=alert]')) {
    const r = e.getBoundingClientRect();
    if (r.height > 0) h = Math.max(h, Math.ceil(r.bottom + (doc.defaultView?.scrollY ?? 0) + 8));
  }
  return container.maxHeight ? Math.min(h, Math.round(container.maxHeight)) : h;
}
let sentHeight = 0;
function sendSize(): void {
  const height = contentHeight();
  if (height === sentHeight) return;
  sentHeight = height;
  // The page lays everything out absolutely in a 100%-high body, so it has no
  // height of its own: a host that measures the document (as the ext-apps SDK's
  // auto-resize does, with height: max-content) would read 0 and collapse the
  // frame. An invisible block in the flow, as tall as the height asked for,
  // makes both measures agree without changing the layout in the frame.
  let spacer = document.getElementById('of3d-size');
  if (!spacer) {
    spacer = document.createElement('div');
    spacer.id = 'of3d-size';
    spacer.setAttribute('aria-hidden', 'true');
    spacer.style.cssText = 'width:1px;visibility:hidden;pointer-events:none';
    document.body.append(spacer);
  }
  spacer.style.height = `${height}px`;
  const width = Math.ceil(window.innerWidth || 0);
  send({ method: 'ui/notifications/size-changed', params: width > 0 ? { width, height } : { height } });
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

type ToolResult = { structuredContent?: { scene?: Partial<SceneData> }; content?: { type?: string; text?: string }[]; isError?: boolean };

/** The scene of a result: from structuredContent, else from JSON text content (hosts that drop structuredContent). */
function sceneOf(result: ToolResult): Partial<SceneData> | undefined {
  const s = result?.structuredContent?.scene;
  if (s && typeof s === 'object') return s;
  for (const c of Array.isArray(result?.content) ? result.content : []) {
    if (c?.type !== 'text' || typeof c.text !== 'string' || !c.text.trimStart().startsWith('{')) continue;
    try {
      const scene = (JSON.parse(c.text) as { scene?: Partial<SceneData> })?.scene;
      if (scene && typeof scene === 'object') return scene;
    } catch {
      // not JSON: try the next block
    }
  }
  return undefined;
}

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
  for (const e of document.querySelectorAll('header, #kpis, [role=alert], .of3d-warmup')) e.remove();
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
  const scene = sceneOf(result);
  if (!scene || typeof scene !== 'object' || !scene.scenario) {
    clear();
    return fail('This result has no scenario to show.');
  }
  const data = { title: scene.title ?? scene.scenario.name ?? 'Simulation', scenario: scene.scenario, ...(scene.operations ? { operations: scene.operations } : {}), view: scene.view };
  const key = JSON.stringify(data);
  if (current?.key === key) return;
  const extra = extraRefusal(scene.scenario);
  if (extra) return fail(extra);
  const issues = validateScenario(scene.scenario);
  clear();
  const wrong = issues.length || !scene.operations ? [] : validateOperations(scene.operations, scene.scenario);
  if (wrong.length) return fail(`The operations file is not valid: ${wrong.slice(0, 3).map((i) => `${i.path}: ${i.message}`).join('; ')}`);
  if (issues.length) return fail(`The scenario is not valid: ${issues.slice(0, 3).map((i) => `${i.path}: ${i.message}`).join('; ')}`);
  const heavy = overLinkBudget(scene.scenario as never, 'in this view', scene.operations);
  if (heavy) return fail(heavy);
  const g = globalThis as { view?: { dispose(): void } };
  const before = g.view;
  let view: { dispose(): void } | undefined;
  try {
    view = mountScene(data, scene.operations && { site: siteParts(data) });
  } catch (e) {
    // Options the scene can't be built with (a bad `view.heat`, say): say so
    // rather than leave an empty frame. A view built before the throw goes too.
    if (g.view && g.view !== before) g.view.dispose();
    clear();
    current = { view: undefined, key };
    return fail(`The scenario could not be shown: ${e instanceof Error ? e.message : String(e)}`);
  }
  current = { view, key };
  sentHeight = 0;
  watchSize();
}

window.addEventListener('message', (ev) => {
  if (ev.source !== parent) return;
  const m = ev.data as { jsonrpc?: string; id?: number | string | null; method?: string; params?: unknown; result?: unknown; error?: unknown };
  if (!m || m.jsonrpc !== '2.0') return;
  if (typeof m.id === 'number' && !m.method) {
    pending.get(m.id)?.(m as never);
    pending.delete(m.id);
    return;
  }
  if (m.method === 'ui/notifications/tool-result') show(m.params as never);
  else if (m.method === 'ui/notifications/host-context-changed') {
    setContainer(m.params);
    if (ready) watchSize();
  } else if (m.id !== undefined && m.id !== null && typeof m.method === 'string') {
    // Every request gets an answer, or the host waits on it: teardown and ping
    // succeed, anything else is a method this view does not have.
    if (m.method === 'ui/resource-teardown' || m.method === 'ping') send({ id: m.id, result: {} });
    else send({ id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } });
  }
});

/** What the view tells the host in ui/initialize (McpUiInitializeRequest params). */
const INITIALIZE_PARAMS = {
  appInfo: { name: 'openflow3d', version: '1' },
  appCapabilities: { availableDisplayModes: ['inline'] },
  protocolVersion: '2026-01-26',
};

void request('ui/initialize', INITIALIZE_PARAMS).then((r) => {
  if (r.error) return fail(`The host refused to start the view: ${r.error.message ?? 'error'}`);
  setContainer((r.result as { hostContext?: unknown } | undefined)?.hostContext);
  send({ method: 'ui/notifications/initialized', params: {} });
  ready = true;
  // Ask for room now, so the host shows the frame while the tool result is on its way.
  watchSize();
  if (waiting) {
    const r0 = waiting;
    waiting = null;
    show(r0);
  }
});
