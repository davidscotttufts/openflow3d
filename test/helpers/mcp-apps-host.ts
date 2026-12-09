// A strict MCP Apps host for jsdom tests of the view (src/standalone/mcp-app.ts).
// It checks the view's messages the way the reference host does: the official
// @modelcontextprotocol/ext-apps AppBridge validates ui/initialize against the
// spec (2026-01-26) and answers a request without `appInfo` with
//   -32602 "Invalid params for ui/initialize: appInfo: Invalid input: expected object, received undefined"
// and then never sends the tool input or result. A lenient mock host hid that.
// In jsdom the page is top level, so window.parent is window: the host receives
// the view's messages through window.postMessage.

export type HostOptions = {
  /** hostContext sent in the ui/initialize result. */
  hostContext?: Record<string, unknown>;
};

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The reasons a ui/initialize params object fails the spec's McpUiInitializeRequest schema ([] when it passes). */
export function initializeIssues(params: unknown): string[] {
  const issues: string[] = [];
  if (!isObject(params)) return ['params: expected object'];
  const info = params.appInfo;
  if (!isObject(info)) issues.push('appInfo: Invalid input: expected object, received undefined');
  else {
    if (typeof info.name !== 'string') issues.push('appInfo.name: expected string');
    if (typeof info.version !== 'string') issues.push('appInfo.version: expected string');
  }
  if (!isObject(params.appCapabilities)) issues.push('appCapabilities: expected object');
  else {
    const modes = params.appCapabilities.availableDisplayModes;
    if (modes !== undefined && (!Array.isArray(modes) || modes.some((m) => !['inline', 'fullscreen', 'pip'].includes(m)))) issues.push('appCapabilities.availableDisplayModes: invalid');
  }
  if (typeof params.protocolVersion !== 'string') issues.push('protocolVersion: expected string');
  return issues;
}

export function strictHost(o: HostOptions = {}) {
  const fromView: any[] = [];
  const toView = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { data, source: window }));
  let initialized = false;
  window.postMessage = ((m: any) => {
    fromView.push(m);
    if (m?.method === 'ui/initialize') {
      const issues = initializeIssues(m.params);
      queueMicrotask(() =>
        toView(
          issues.length
            ? { jsonrpc: '2.0', id: m.id, error: { code: -32602, message: `Invalid params for ui/initialize: ${issues.join('; ')}` } }
            : { jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2026-01-26', hostCapabilities: {}, hostInfo: { name: 'strict host', version: '0' }, hostContext: o.hostContext ?? {} } },
        ),
      );
    } else if (m?.method === 'ui/notifications/initialized') initialized = true;
    else if (m?.method === 'ui/notifications/size-changed') {
      const p = m.params;
      if (!isObject(p) || (p.height !== undefined && typeof p.height !== 'number') || (p.width !== undefined && typeof p.width !== 'number')) throw new Error(`bad size-changed params: ${JSON.stringify(p)}`);
    }
  }) as typeof window.postMessage;
  return {
    fromView,
    toView,
    get initialized() {
      return initialized;
    },
    /** Like AppBridge: tool input and result are sent only once the view said it is initialized. */
    sendToolResult(result: unknown) {
      if (!initialized) return false;
      toView({ jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: { arguments: {} } });
      toView({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: result });
      return true;
    },
    sizes: () => fromView.filter((m) => m.method === 'ui/notifications/size-changed').map((m) => m.params.height as number),
  };
}
