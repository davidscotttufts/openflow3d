// The example adapters and proxy of docs/assistant.md (examples/assistant): the
// requests they make and the replies they read, with a fake fetch and a fake
// upstream. Nothing leaves this machine: the proxy listens on 127.0.0.1 and
// forwards to a function.
import { afterEach, describe, expect, it } from 'vitest';
import { anthropicChat, openAiCompatibleChat, toAnthropicMessages } from '../examples/assistant/adapters.js';
import { Assistant, type ChatMessage } from '../src/assistant/index.js';
import { line } from './helpers/assistant.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const signal = new AbortController().signal;

/** A fetch that records requests and answers with `replies` in turn. */
function fakeFetch(replies: unknown[]) {
  const requests: { url: string; headers: Record<string, string>; body: Loose }[] = [];
  const f = async (url: string, init: Loose) => {
    requests.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    const r = replies.shift();
    return { ok: true, status: 200, text: async () => JSON.stringify(r), json: async () => r };
  };
  return { f, requests };
}

const convo: ChatMessage[] = [
  { role: 'system', content: 'sys' },
  { role: 'user', content: 'run it' },
  { role: 'assistant', content: 'Running.', toolCalls: [{ id: 't1', name: 'run_scenario', arguments: { duration: 60 } }] },
  { role: 'tool', toolCallId: 't1', name: 'run_scenario', content: 'Error: bad', isError: true },
];
const tools = [{ name: 'run_scenario', description: 'Run', parameters: { type: 'object' as const, properties: {} } }];

describe('openAiCompatibleChat', () => {
  it('sends the conversation and tools as chat completions, and reads tool calls back', async () => {
    const { f, requests } = fakeFetch([{ choices: [{ message: { content: null, tool_calls: [{ id: 'x', type: 'function', function: { name: 'check_scenario', arguments: '{"seed":2}' } }] } }] }]);
    const chat = openAiCompatibleChat({ url: 'http://127.0.0.1:9/v1/', model: 'local-model', fetch: f });
    const reply = await chat(convo, tools, { signal });
    expect(reply).toEqual({ text: '', toolCalls: [{ id: 'x', name: 'check_scenario', arguments: '{"seed":2}' }] });
    const r = requests[0]!;
    expect(r.url).toBe('http://127.0.0.1:9/v1/chat/completions');
    expect(r.headers.authorization).toBeUndefined();
    expect(r.body.messages).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'run it' },
      { role: 'assistant', content: 'Running.', tool_calls: [{ id: 't1', type: 'function', function: { name: 'run_scenario', arguments: '{"duration":60}' } }] },
      { role: 'tool', tool_call_id: 't1', content: 'Error: bad' },
    ]);
    expect(r.body.tools).toEqual([{ type: 'function', function: { name: 'run_scenario', description: 'Run', parameters: { type: 'object', properties: {} } } }]);
    // No tools at all past the assistant's limit; a key as a bearer token.
    const second = fakeFetch([{ choices: [{ message: { content: 'ok' } }] }]);
    await openAiCompatibleChat({ url: 'https://x.test/v1', model: 'm', key: 'k', fetch: second.f })(convo, [], { signal });
    expect(second.requests[0]!.body.tools).toBeUndefined();
    expect(second.requests[0]!.headers.authorization).toBe('Bearer k');
  });

  it('turns an HTTP error into an error, which the assistant shows', async () => {
    const f = async () => ({ ok: false, status: 401, text: async () => 'no key', json: async () => ({}) });
    const a = new Assistant({ chat: openAiCompatibleChat({ url: 'http://127.0.0.1:9/v1', model: 'm', fetch: f }) });
    expect((await a.send('hi')).end).toBe('model-error');
    expect(a.state.entries.at(-1)).toMatchObject({ text: 'The model call failed: HTTP 401: no key' });
  });
});

describe('anthropicChat', () => {
  it('sends system apart, tool results as user blocks, and the raw blocks back unchanged', async () => {
    const blocks = [{ type: 'thinking', thinking: '', signature: 'sig' }, { type: 'text', text: 'Checking.' }, { type: 'tool_use', id: 'tu1', name: 'check_scenario', input: {} }];
    const { f, requests } = fakeFetch([{ content: blocks, stop_reason: 'tool_use' }, { content: [{ type: 'text', text: 'Fine.' }], stop_reason: 'end_turn' }]);
    const a = new Assistant({ chat: anthropicChat({ url: 'https://proxy.test', model: 'claude-opus-5-5', fetch: f }), scenario: line() });
    const r = await a.send('check it');
    expect(r.text).toBe('Fine.');
    const [first, second] = requests;
    expect(first!.url).toBe('https://proxy.test/v1/messages');
    expect(first!.headers['anthropic-version']).toBe('2026-10-21');
    expect(first!.headers['x-api-key']).toBeUndefined();
    expect(first!.body.system).toMatch(/^You help the user design/);
    expect(first!.body.tools[0]).toMatchObject({ name: 'scenario_schema', input_schema: { type: 'object' } });
    expect(first!.body.messages).toEqual([{ role: 'user', content: [{ type: 'text', text: 'check it' }] }]);
    expect(second!.body.messages[1]).toEqual({ role: 'assistant', content: blocks });
    expect(second!.body.messages[2].content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'tu1' });
    expect(JSON.parse(second!.body.messages[2].content[0].content).status).toMatch(/pass|warn/);
  });

  it('puts consecutive user messages together and treats a refusal as an error', async () => {
    const { messages } = toAnthropicMessages([...convo, { role: 'user', content: 'next' }]);
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(messages[2]!.content).toEqual([{ type: 'tool_result', tool_use_id: 't1', content: 'Error: bad', is_error: true }, { type: 'text', text: 'next' }]);
    const { f, requests } = fakeFetch([{ content: [], stop_reason: 'refusal' }]);
    await expect(anthropicChat({ url: 'https://x.test', model: 'm', key: 'k', fetch: f })(convo, tools, { signal })).rejects.toThrow(/refusal/);
    expect(requests[0]!.headers['x-api-key']).toBe('k');
    expect(requests[0]!.headers['anthropic-dangerous-direct-browser-access']).toBe('true');
  });
});

describe('the proxy example', () => {
  let close: (() => void) | null = null;
  afterEach(() => close?.());

  async function start(opts: Loose) {
    const { createProxy } = await import('../examples/assistant/proxy.mjs' as string);
    const seen: Loose[] = [];
    const server = createProxy({
      upstream: 'https://api.invalid/v1',
      key: 'secret-key',
      origin: 'http://127.0.0.1:8080',
      fetch: async (url: string, init: Loose) => {
        seen.push({ url, headers: init.headers, body: JSON.parse(init.body) });
        return { status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: 'hello from upstream' } }] }) };
      },
      ...opts,
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    close = () => server.close();
    return { base: `http://127.0.0.1:${server.address().port}`, seen };
  }

  it('adds the key, never passes one from the page, and the adapter works through it', async () => {
    const { base, seen } = await start({});
    const a = new Assistant({ chat: openAiCompatibleChat({ url: `${base}/v1`, model: 'm' }) });
    expect((await a.send('hi')).text).toBe('hello from upstream');
    expect(seen[0].url).toBe('https://api.invalid/v1/chat/completions');
    expect(seen[0].headers.authorization).toBe('Bearer secret-key');
    const res = await fetch(`${base}/v1/chat/completions`, { method: 'POST', headers: { authorization: 'Bearer page-key', 'content-type': 'application/json' }, body: '{"model":"m","messages":[]}' });
    expect(res.status).toBe(200);
    expect(seen[1].headers.authorization).toBe('Bearer secret-key');
  });

  it('refuses other origins, paths, models, bodies that are not JSON and bodies too big', async () => {
    const { base, seen } = await start({ models: ['m'] });
    const post = (path: string, body: string, headers: Record<string, string> = {}) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
    expect((await post('/v1/chat/completions', '{}', { origin: 'https://elsewhere.test' })).status).toBe(403);
    expect((await post('/v1/other', '{}')).status).toBe(404);
    expect((await post('/v1/chat/completions', '{"model":"big"}')).status).toBe(400);
    expect((await post('/v1/chat/completions', 'nope')).status).toBe(400);
    expect((await post('/v1/chat/completions', `{"model":"m","x":"${'a'.repeat(3 * 1024 * 1024)}"}`).catch(() => ({ status: 413 }))).status).toBe(413);
    expect(seen).toHaveLength(0);
    const pre = await fetch(`${base}/v1/chat/completions`, { method: 'OPTIONS', headers: { origin: 'http://127.0.0.1:8080' } });
    expect(pre.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:8080');
  });

  it('needs an upstream and a key', async () => {
    const { createProxy } = await import('../examples/assistant/proxy.mjs' as string);
    expect(() => createProxy({ upstream: 'https://x.test' })).toThrow(/OF3D_PROXY_KEY is not set/);
    expect(() => createProxy({ key: 'k' })).toThrow(/OF3D_PROXY_UPSTREAM/);
    expect(() => createProxy({ upstream: 'https://x.test', key: 'k', style: 'other' })).toThrow(/style must be/);
  });
});

describe('the example page model (examples/assistant/demo-model.ts)', () => {
  it('finds the bottleneck, reads the page, and proposes more capacity there', async () => {
    const { demoModel } = await import('../examples/assistant/demo-model.js');
    const a = new Assistant({ chat: demoModel, scenario: line(1, 150) });
    const r = await a.send('Make it faster');
    expect(r.end).toBe('done');
    expect(a.state.entries.filter((e) => e.kind === 'tool').map((e) => e.kind === 'tool' && `${e.name}:${e.status}`)).toEqual(['explain_bottleneck:ok', 'current_scenario:ok', 'apply_scenario:ok']);
    expect(a.state.proposal!.changes).toEqual([{ path: 'nodes[id=pack].capacity', kind: 'changed', before: 1, after: 2 }]);
    expect(a.state.scenario).toEqual(line(1, 150));
    expect((await a.send('run it')).text).toMatch(/^Over 1800 s: Packed \/ h: \d+/);
  }, 30_000);
});
