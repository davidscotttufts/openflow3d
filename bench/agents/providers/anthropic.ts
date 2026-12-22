// The Claude API provider, through the official SDK (@anthropic-ai/sdk, a
// devDependency: it is not part of the published package). The API key is
// read from the ANTHROPIC_API_KEY environment variable and nothing else; it
// is never printed, logged or written anywhere.
//
// Requests use adaptive thinking at a set effort, and top-level prompt
// caching, so the system prompt, the tools and the conversation so far are
// read from the cache on every later turn. Refusals are not retried on
// another model: every answer must come from the model being measured.
//
// Rate limits (429), server errors (5xx) and overloads are retried by the SDK
// (up to 4 times). A request the API rejects for good (a bad key, no
// permission, too little credit, any other 4xx) is not retried: it throws
// ProviderRefused, with a one-line hint, and the run stops.
import Anthropic from '@anthropic-ai/sdk';
import { ProviderRefused, type Block, type Price, type Provider, type Turn, type TurnRequest } from '../runner.js';

/** US dollars per million tokens (5-minute cache writes cost 1.25× input). */
export const PRICES: Record<string, Price> = {
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
};

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** Statuses the SDK retries (with 5xx): not a refusal, even though 4xx. */
const RETRIED = new Set([408, 409, 429]);

/**
 * The one-line reason a request failed for good, or null when the error is
 * not a refusal (a 429, a 5xx or an overload the SDK retries, a lost
 * connection, a timeout). Classified by the SDK's error classes and status
 * codes; the API's own error type and message only tailor the hint. The key
 * is never part of it.
 */
export function apiRefusal(e: unknown, apiKey?: string): string | null {
  if (!(e instanceof Anthropic.APIError) || typeof e.status !== 'number' || e.status < 400 || e.status >= 500 || RETRIED.has(e.status)) return null;
  const body = (e.error as { error?: { type?: unknown; message?: unknown } } | undefined)?.error;
  const type = typeof body?.type === 'string' ? body.type : 'error';
  let said = typeof body?.message === 'string' ? body.message : e.message;
  if (apiKey) said = said.split(apiKey).join('[key]');
  said = said.replace(/\s+/g, ' ').trim().slice(0, 200);
  const what = `The Claude API rejected the request (${e.status} ${type}: ${said})`;
  if (e instanceof Anthropic.AuthenticationError) return `${what}: check ANTHROPIC_API_KEY, the API does not accept that key (wrong, revoked or deleted).`;
  if (e instanceof Anthropic.PermissionDeniedError) return `${what}: the key has no access to this model or workspace; check it in the Claude Console.`;
  if (e instanceof Anthropic.PaymentRequiredError || (e instanceof Anthropic.BadRequestError && /credit|billing/i.test(said)))
    return `${what}: add credits under Billing in the Claude Console, then run again.`;
  if (e instanceof Anthropic.NotFoundError) return `${what}: check the model id (--model).`;
  return `${what}; retrying would not help.`;
}

export function anthropicProvider(opts: {
  model: string;
  effort: Effort;
  price?: Price;
  /** For tests: the key (default ANTHROPIC_API_KEY) and a stand-in for fetch, so no request leaves the machine. */
  apiKey?: string;
  fetch?: typeof fetch;
}): Provider {
  const apiKey = opts.apiKey ?? process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('Set ANTHROPIC_API_KEY in the environment to run the anthropic provider.');
  const price = opts.price ?? PRICES[opts.model];
  if (!price) throw new Error(`No price known for ${opts.model}: give one with --price input,output[,cacheRead,cacheWrite] (US$ per million tokens). Known: ${Object.keys(PRICES).join(', ')}.`);
  const client = new Anthropic({ apiKey, authToken: null, maxRetries: 4, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
  return {
    name: 'anthropic',
    model: opts.model,
    price,
    async complete(req: TurnRequest): Promise<Turn> {
      let msg: Anthropic.Message;
      try {
        msg = await client.messages.create({
          model: opts.model,
          max_tokens: req.maxTokens,
          system: req.system,
          tools: req.tools as Anthropic.Tool[],
          messages: req.messages as Anthropic.MessageParam[],
          thinking: { type: 'adaptive' },
          output_config: { effort: opts.effort },
          cache_control: { type: 'ephemeral' },
        });
      } catch (e) {
        const refused = apiRefusal(e, apiKey);
        if (refused) throw new ProviderRefused(refused);
        throw e;
      }
      const u = msg.usage;
      return {
        content: msg.content as unknown as Block[],
        stopReason: msg.stop_reason ?? 'unknown',
        usage: { input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 },
        model: msg.model,
      };
    },
  };
}
