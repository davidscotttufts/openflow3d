// Two example adapters from the assistant's provider-neutral chat function to
// a model's HTTP API, with `fetch` and nothing else. They are examples to copy
// into your app, not part of the library: openflow3d depends on no provider.
// See docs/assistant.md.
//
// A key typed into a page is visible to that browser (its scripts, extensions
// and developer tools). Prefer a server proxy that holds the key
// (examples/assistant/proxy.mjs) and give these adapters its URL and no key.
import type { AssistantTool, ChatFunction, ChatMessage } from '../../src/assistant/index.js';

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string>; json(): Promise<unknown> }>;

const objectOf = (x: unknown): Record<string, unknown> => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {});

async function post(f: Fetch, url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal): Promise<Record<string, unknown>> {
  const res = await f(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return objectOf(await res.json());
}

/** Options of `openAiCompatibleChat`. */
export interface OpenAiCompatibleOptions {
  /** Base URL of the API, e.g. "http://127.0.0.1:8787/v1" (the proxy) or a local model server's "http://127.0.0.1:11434/v1". "/chat/completions" is added. */
  url: string;
  /** Model name, as the server knows it. */
  model: string;
  /** Sent as "Authorization: Bearer <key>". Leave it out with a proxy or a local server. */
  key?: string;
  /** Most tokens in one answer. Default 4096. */
  maxTokens?: number;
  /** For tests: a fetch to use instead of the global one. */
  fetch?: Fetch;
}

/** The conversation in the chat-completions format. */
export function toOpenAiMessages(messages: readonly ChatMessage[]): unknown[] {
  return messages.map((m) => {
    if (m.role === 'assistant')
      return {
        role: 'assistant',
        content: m.content || null,
        ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(objectOf(c.arguments)) } })) } : {}),
      };
    if (m.role === 'tool') return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
    return { role: m.role, content: m.content };
  });
}

/**
 * A chat function for any server with an OpenAI-compatible
 * `/chat/completions` endpoint: hosted APIs, the proxy example, and local
 * model servers (most offer this endpoint).
 */
export function openAiCompatibleChat(o: OpenAiCompatibleOptions): ChatFunction {
  if (!o || typeof o.url !== 'string' || !/^https?:\/\//.test(o.url)) throw new TypeError('openAiCompatibleChat: url must be an http(s) URL');
  if (typeof o.model !== 'string' || !o.model) throw new TypeError('openAiCompatibleChat: model must be a model name');
  const f = o.fetch ?? (globalThis.fetch as unknown as Fetch);
  const url = `${o.url.replace(/\/+$/, '')}/chat/completions`;
  return async (messages, tools: readonly AssistantTool[], { signal }) => {
    const body = {
      model: o.model,
      max_tokens: o.maxTokens ?? 4096,
      messages: toOpenAiMessages(messages),
      // No tools at all when the assistant gives none (past its tool-call limit).
      ...(tools.length ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
    };
    const out = await post(f, url, o.key ? { authorization: `Bearer ${o.key}` } : {}, body, signal);
    const choice = objectOf((out.choices as unknown[] | undefined)?.[0]);
    const message = objectOf(choice.message);
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls.map(objectOf) : [];
    return {
      text: typeof message.content === 'string' ? message.content : '',
      // Arguments stay as the JSON text the server sent: the assistant parses them and answers bad JSON to the model.
      toolCalls: calls.map((c) => ({ id: String(c.id ?? ''), name: String(objectOf(c.function).name ?? ''), arguments: objectOf(c.function).arguments })),
    };
  };
}

/** Options of `anthropicChat`. */
export interface AnthropicOptions {
  /** Base URL, e.g. "https://api.anthropic.com" or your proxy's. "/v1/messages" is added. */
  url: string;
  /** Model id, e.g. "claude-opus-5-5". */
  model: string;
  /** Sent as "x-api-key". Leave it out with a proxy that adds it. */
  key?: string;
  /** Most tokens in one answer. Default 16000. */
  maxTokens?: number;
  /** API version header. Default "2026-10-21". */
  version?: string;
  /** For tests: a fetch to use instead of the global one. */
  fetch?: Fetch;
}

/** The conversation in the Messages API format: system apart, tool results in user messages, assistant messages sent back as the API gave them (`raw`). */
export function toAnthropicMessages(messages: readonly ChatMessage[]): { system: string; messages: { role: 'user' | 'assistant'; content: unknown[] }[] } {
  const system: string[] = [];
  const out: { role: 'user' | 'assistant'; content: unknown[] }[] = [];
  const add = (role: 'user' | 'assistant', blocks: unknown[]) => {
    const last = out[out.length - 1];
    // Consecutive user messages (tool results, then the user's next words) go in one.
    if (last && last.role === role && role === 'user') last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === 'system') system.push(m.content);
    else if (m.role === 'user') add('user', [{ type: 'text', text: m.content }]);
    else if (m.role === 'tool') add('user', [{ type: 'tool_result', tool_use_id: m.toolCallId, content: m.content, ...(m.isError ? { is_error: true } : {}) }]);
    else if (Array.isArray(m.raw)) add('assistant', m.raw);
    else add('assistant', [...(m.content ? [{ type: 'text', text: m.content }] : []), ...(m.toolCalls ?? []).map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: objectOf(c.arguments) }))]);
  }
  return { system: system.join('\n\n'), messages: out };
}

/**
 * A chat function for the Anthropic Messages API, or a server compatible with
 * it. The reply's content blocks are kept (`raw`) and sent back unchanged,
 * as the API asks for blocks such as thinking.
 */
export function anthropicChat(o: AnthropicOptions): ChatFunction {
  if (!o || typeof o.url !== 'string' || !/^https?:\/\//.test(o.url)) throw new TypeError('anthropicChat: url must be an http(s) URL');
  if (typeof o.model !== 'string' || !o.model) throw new TypeError('anthropicChat: model must be a model id');
  const f = o.fetch ?? (globalThis.fetch as unknown as Fetch);
  const url = `${o.url.replace(/\/+$/, '')}/v1/messages`;
  const headers: Record<string, string> = { 'anthropic-version': o.version ?? '2026-10-21' };
  if (o.key) {
    headers['x-api-key'] = o.key;
    // Needed for a key sent straight from a browser page; with a proxy, leave the key out.
    headers['anthropic-dangerous-direct-browser-access'] = 'true';
  }
  return async (messages, tools, { signal }) => {
    const { system, messages: msgs } = toAnthropicMessages(messages);
    const body = {
      model: o.model,
      max_tokens: o.maxTokens ?? 16_000,
      ...(system ? { system } : {}),
      messages: msgs,
      ...(tools.length ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) } : {}),
    };
    const out = await post(f, url, headers, body, signal);
    if (out.stop_reason === 'refusal') throw new Error('the model declined to answer (stop_reason "refusal")');
    const blocks = Array.isArray(out.content) ? out.content.map(objectOf) : [];
    return {
      text: blocks.filter((b) => b.type === 'text').map((b) => String(b.text ?? '')).join(''),
      toolCalls: blocks.filter((b) => b.type === 'tool_use').map((b) => ({ id: String(b.id ?? ''), name: String(b.name ?? ''), arguments: b.input })),
      raw: blocks,
    };
  };
}
