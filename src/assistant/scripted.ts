import { assertKnownKeys } from '../core/keys.js';
import type { ChatFunction, ChatMessage, ChatReply } from './assistant.js';
import type { AssistantTool } from './tools.js';

/** One reply of a script: a reply, or a function of the conversation so far that gives one. */
export type ScriptStep = ChatReply | ((messages: readonly ChatMessage[], tools: readonly AssistantTool[]) => ChatReply | Promise<ChatReply>);

/** A scripted chat function, with what it has done. */
export interface ScriptedChat extends ChatFunction {
  /** Model calls made so far. */
  readonly calls: number;
  /** What each call was given: the conversation and the names of the tools. */
  readonly log: readonly { messages: readonly ChatMessage[]; tools: readonly string[] }[];
}

/**
 * A fake model for tests and demos: it answers with `steps` in order, and
 * throws once they run out. `delayMs` waits before each answer (and honours
 * Stop). It calls no network and needs no key.
 */
export function scriptedChat(steps: readonly ScriptStep[], opts: { delayMs?: number } = {}): ScriptedChat {
  if (!Array.isArray(steps)) throw new TypeError('scriptedChat: steps must be a list of replies or functions');
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError('scriptedChat: options must be an object, { delayMs? }');
  assertKnownKeys(opts, ['delayMs'], 'scriptedChat');
  const delay = opts.delayMs ?? 0;
  if (!(typeof delay === 'number' && delay >= 0 && Number.isFinite(delay))) throw new RangeError(`scriptedChat: delayMs must be a number of milliseconds, 0 or more, not ${String(delay)}`);
  let i = 0;
  const log: { messages: readonly ChatMessage[]; tools: readonly string[] }[] = [];
  const fn = (async (messages, tools, { signal }) => {
    log.push({ messages, tools: tools.map((t) => t.name) });
    if (delay > 0)
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, delay);
        signal.addEventListener('abort', () => {
          clearTimeout(t);
          reject(new Error('aborted'));
        }, { once: true });
      });
    if (i >= steps.length) throw new Error(`scriptedChat: no more replies (the script has ${steps.length})`);
    const step = steps[i++]!;
    return typeof step === 'function' ? step(messages, tools) : step;
  }) as ChatFunction;
  Object.defineProperty(fn, 'calls', { get: () => log.length });
  Object.defineProperty(fn, 'log', { get: () => log });
  return fn as ScriptedChat;
}
