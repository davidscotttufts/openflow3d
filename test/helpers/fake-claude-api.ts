// A stand-in for fetch that answers like the Claude Messages API, for the SDK's
// `fetch` option: no request leaves the machine and no key is used. Each request
// takes the next reply from a list (the last one repeats); `requests` counts them.
// The SDK turns error replies into its typed errors (AuthenticationError, ...).

export type FakeReply =
  | { status: 200; text?: string }
  | { status: number; type: string; message: string }
  | { network: true };

export const REPLIES = {
  auth: { status: 401, type: 'authentication_error', message: 'invalid x-api-key' },
  permission: { status: 403, type: 'permission_error', message: 'Your API key does not have permission to use the specified resource.' },
  credit: { status: 400, type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.' },
  rateLimit: { status: 429, type: 'rate_limit_error', message: 'Number of request tokens has exceeded your per-minute rate limit' },
  server: { status: 500, type: 'api_error', message: 'Internal server error' },
  overloaded: { status: 529, type: 'overloaded_error', message: 'Overloaded' },
} as const;

export function fakeClaudeApi(replies: FakeReply[] | ((n: number) => FakeReply)) {
  const api = {
    requests: 0,
    fetch: (async (_url: unknown, _init?: unknown) => {
      const n = api.requests++;
      const r = typeof replies === 'function' ? replies(n) : replies[Math.min(n, replies.length - 1)]!;
      // retry-after-ms: 1 keeps the SDK's retries (and record.mjs's) quick.
      const headers = { 'content-type': 'application/json', 'request-id': `req_fake_${n}`, 'retry-after-ms': '1' };
      if ('network' in r) throw new TypeError('fetch failed (fake network error)');
      if (r.status === 200) {
        const body = {
          id: `msg_fake_${n}`,
          type: 'message',
          role: 'assistant',
          model: 'fake-model',
          content: [{ type: 'text', text: (r as { text?: string }).text ?? '{"wait": true}' }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 5 },
        };
        return new Response(JSON.stringify(body), { status: 200, headers });
      }
      const e = r as { status: number; type: string; message: string };
      return new Response(JSON.stringify({ type: 'error', error: { type: e.type, message: e.message }, request_id: `req_fake_${n}` }), { status: e.status, headers });
    }) as typeof fetch,
  };
  return api;
}
