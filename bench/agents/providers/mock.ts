// A scripted provider: no network, deterministic. By default it plays the
// moves of a careful assistant on every task (read the schema, validate and
// check the reference scenario, hand it in), so every attempt should be
// graded correct. Tests give it other scripts to exercise the caught and
// silent outcomes, the tool cap and the budget.
import type { Block, Message, Price, Provider, Turn, TurnRequest } from '../runner.js';
import type { Task } from '../types.js';

/** One model turn: text and/or tool calls. */
export type Step = { text?: string; calls?: { name: string; input: unknown }[] };

export type Script = (task: Task, attempt: number) => Step[];

/** Read the schema, validate, check, hand in the reference. */
export const carefulScript: Script = (task) => [
  { text: 'Reading the schema.', calls: [{ name: 'scenario_schema', input: {} }] },
  { calls: [{ name: 'validate_scenario', input: { scenario: task.reference } }] },
  { calls: [{ name: 'check_scenario', input: { scenario: task.reference } }] },
  { text: 'Done.', calls: [{ name: 'submit_scenario', input: { scenario: task.reference } }] },
];

/** A nominal price, so cost accounting and the budget are exercised; mock runs cost nothing. */
export const MOCK_PRICE: Price = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 };

const tokens = (x: unknown) => Math.ceil(JSON.stringify(x).length / 3.5);

export function mockProvider(opts: { scripts?: Record<string, Script>; fallback?: Script } = {}): Provider {
  return {
    name: 'mock',
    model: 'mock-scripted',
    price: MOCK_PRICE,
    async complete(req: TurnRequest): Promise<Turn> {
      const script = (opts.scripts?.[req.task.id] ?? opts.fallback ?? carefulScript)(req.task, req.attempt);
      const turn = req.messages.filter((m: Message) => m.role === 'assistant').length;
      const step = script[turn] ?? { text: 'I have nothing more to add.' };
      const content: Block[] = [];
      if (step.text) content.push({ type: 'text', text: step.text });
      (step.calls ?? []).forEach((c, i) => content.push({ type: 'tool_use', id: `toolu_mock_${turn}_${i}`, name: c.name, input: c.input }));
      // Deterministic usage, shaped like top-level prompt caching: everything up to
      // the newest message is read from the cache, the newest message is written.
      const prefix = tokens({ system: req.system, tools: req.tools });
      const before = tokens(req.messages.slice(0, -1));
      const newest = tokens(req.messages.slice(-1));
      const usage = turn === 0 ? { input: 0, output: tokens(content), cacheRead: 0, cacheWrite: prefix + newest } : { input: 0, output: tokens(content), cacheRead: prefix + before, cacheWrite: newest };
      return { content, stopReason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn', usage, model: 'mock-scripted' };
    },
  };
}
