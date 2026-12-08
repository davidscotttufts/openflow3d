// The Claude API provider, through the official SDK (@anthropic-ai/sdk, a
// devDependency: it is not part of the published package). The API key is
// read from the ANTHROPIC_API_KEY environment variable and nothing else; it
// is never printed, logged or written anywhere.
//
// Requests use adaptive thinking at a set effort, and top-level prompt
// caching, so the system prompt, the tools and the conversation so far are
// read from the cache on every later turn. Refusals are not retried on
// another model: every answer must come from the model being measured.
import Anthropic from '@anthropic-ai/sdk';
import type { Block, Price, Provider, Turn, TurnRequest } from '../runner.js';

/** US dollars per million tokens (5-minute cache writes cost 1.25× input). */
export const PRICES: Record<string, Price> = {
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
};

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export function anthropicProvider(opts: { model: string; effort: Effort; price?: Price }): Provider {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('Set ANTHROPIC_API_KEY in the environment to run the anthropic provider.');
  const price = opts.price ?? PRICES[opts.model];
  if (!price) throw new Error(`No price known for ${opts.model}: give one with --price input,output[,cacheRead,cacheWrite] (US$ per million tokens). Known: ${Object.keys(PRICES).join(', ')}.`);
  const client = new Anthropic({ apiKey, authToken: null, maxRetries: 4 });
  return {
    name: 'anthropic',
    model: opts.model,
    price,
    async complete(req: TurnRequest): Promise<Turn> {
      const msg = await client.messages.create({
        model: opts.model,
        max_tokens: req.maxTokens,
        system: req.system,
        tools: req.tools as Anthropic.Tool[],
        messages: req.messages as Anthropic.MessageParam[],
        thinking: { type: 'adaptive' },
        output_config: { effort: opts.effort },
        cache_control: { type: 'ephemeral' },
      });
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
