// Runs the benchmark: every task, `tries` attempts each, through a provider
// (the mock, or the Claude API). Each attempt is a tool-use conversation
// capped at `toolCap` tool calls; the submitted scenario is graded by
// grade.ts. Spend is estimated from token usage and the run stops before it
// would pass `maxUsd`.
import { VERSION } from '../../src/core/index.js';
import { grade, type Grade } from './grade.js';
import { GRADE_SEEDS } from './measure.js';
import { GIVE_UP, SUBMIT, SYSTEM_PROMPT, loadTools, scenarioOf, type BenchTools, type ToolDef } from './tools.js';
import type { Outcome, Task } from './types.js';

// ---------------------------------------------------------------- the conversation

/** Content blocks, in the Messages API's shape. Blocks the harness doesn't read (thinking) are passed back unchanged. */
export type Block =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean }
  | { type: string; [k: string]: unknown };

export interface Message {
  role: 'user' | 'assistant';
  content: Block[];
}

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface Turn {
  content: Block[];
  /** end_turn, tool_use, max_tokens, refusal, … */
  stopReason: string;
  usage: Usage;
  /** The model that answered, as the API reports it. */
  model?: string;
}

export interface TurnRequest {
  system: string;
  tools: ToolDef[];
  messages: Message[];
  maxTokens: number;
  /** For scripted providers: which task and attempt this is. */
  task: Task;
  attempt: number;
}

export interface Provider {
  name: string;
  model: string;
  /** US dollars per million tokens. */
  price: Price;
  complete(req: TurnRequest): Promise<Turn>;
}

export interface Price {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export const costOf = (u: Usage, p: Price) => (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite) / 1e6;
const addUsage = (a: Usage, b: Usage): Usage => ({ input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite });
const zero = (): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

// ---------------------------------------------------------------- budget

/** Thrown when an attempt can't go on: its next request could take spend past the limit, or the run stopped. */
export class BudgetStop extends Error {}

/** Thrown by a provider when the API rejected a request for good (bad key, no permission, no credit): retrying won't help. Its message is a one-line hint. */
export class ProviderRefused extends Error {}

/**
 * Spend so far plus an estimate of the most that requests could still cost.
 * Each request reserves that estimate (every input token written to the
 * cache, `maxTokens` of output) and may start only if the total stays within
 * the limit; one that doesn't fit waits while others are in flight.
 *
 * Attempts run at once only while the money left covers the worst case of
 * all of them: every turn each has left, at its latest request's estimate.
 * Otherwise a new attempt waits until the others are over, so attempts run
 * one at a time near the limit, and running them at once never leaves
 * several half done where one at a time would have finished them.
 *
 * The run stops when a request doesn't fit and there is nothing to wait for:
 * no new attempt starts, and an attempt under way goes on while its requests
 * fit. Every request's cost counts in `spent`, also an attempt cut short's.
 */
class Budget {
  spent = 0;
  /** Requests in flight, by attempt id: what each reserved. (A map, not a running sum, so rounding never leaves a phantom reservation to wait on.) */
  private flight = new Map<number, number>();
  /** Attempts under way, by id: the most their remaining turns could cost. */
  private live = new Map<number, number>();
  private waiting: (() => void)[] = [];
  /** Why the run stopped. */
  stopped: string | null = null;
  /** True when the run stopped on an error: attempts under way stop too. */
  halted = false;
  constructor(
    readonly max: number,
    readonly price: Price,
  ) {}
  /** Estimated most a request with about `inputTokens` in and `maxTokens` out could cost. */
  worst(inputTokens: number, maxTokens: number) {
    return (inputTokens * Math.max(this.price.input, this.price.cacheWrite) + maxTokens * this.price.output) / 1e6;
  }
  /** Reserve `amount` for a request of attempt `id`, which has at most `turnsLeft` requests left, this one included. */
  async reserve(id: number, amount: number, turnsLeft: number): Promise<void> {
    const sum = (m: Map<number, number>) => [...m.values()].reduce((a, b) => a + b, 0);
    for (;;) {
      const fresh = !this.live.has(id);
      if (this.halted || (fresh && this.stopped)) throw new BudgetStop(this.stopped ?? 'stopped');
      let go: boolean;
      let wait: boolean;
      if (!fresh) {
        go = this.spent + sum(this.flight) + amount <= this.max;
        wait = this.flight.size > 0;
      } else if (this.live.size) {
        // Alongside other attempts: only if the worst case of every one of them, this one included, fits.
        go = this.spent + sum(this.live) + amount * turnsLeft <= this.max;
        wait = true;
      } else {
        go = this.spent + amount <= this.max;
        wait = false;
      }
      if (go) {
        this.flight.set(id, amount);
        this.live.set(id, amount * turnsLeft);
        return;
      }
      if (!wait) {
        this.stopped ??= `stopped before passing the $${this.max} limit: the next request could cost up to $${amount.toFixed(4)}, more than the $${Math.max(0, this.max - this.spent).toFixed(4)} left`;
        throw new BudgetStop(this.stopped);
      }
      await new Promise<void>((r) => this.waiting.push(r));
    }
  }
  /** Attempt `id`'s request is over; it cost `actual`. */
  settle(id: number, actual: number) {
    // That turn is no longer ahead of the attempt.
    const left = this.live.get(id);
    if (left !== undefined) this.live.set(id, Math.max(0, left - (this.flight.get(id) ?? 0)));
    this.flight.delete(id);
    this.spent += actual;
    this.wake();
  }
  /** Attempt `id` is over (finished or cut short). */
  end(id: number) {
    if (this.live.delete(id)) this.wake();
  }
  /** Stop on an error: no new attempts, and attempts under way stop at their next request. */
  halt(why: string) {
    this.stopped ??= why;
    this.halted = true;
    this.wake();
  }
  private wake() {
    for (const w of this.waiting.splice(0)) w();
  }
}

/** An attempt cut short by the budget or an error, with what its requests cost. */
export interface Unfinished {
  task: string;
  try: number;
  turns: number;
  usage: Usage;
  costUsd: number;
}

/** Thrown out of an attempt that had made requests before it was cut short, so their cost is reported. */
class CutShort extends Error {
  constructor(
    readonly inner: unknown,
    readonly unfinished: Unfinished,
  ) {
    super(inner instanceof Error ? inner.message : String(inner));
  }
}

/** Rough token count of a request (about 3.5 characters a token for JSON-heavy text). */
const tokensOf = (x: unknown) => Math.ceil(JSON.stringify(x).length / 3.5);

// ---------------------------------------------------------------- one attempt

export interface Attempt {
  task: string;
  category: Task['category'];
  try: number;
  outcome: Outcome;
  reason: string;
  toolCalls: number;
  turns: number;
  usage: Usage;
  costUsd: number;
  stopReason: string;
  expectations: Grade['expectations'];
  checks: string[];
  /** The scenario handed in, if any. */
  submitted: unknown;
  /** Each tool call in order: its name, "!" if it failed, and the start of its result (to see why an attempt went wrong). */
  trail: string[];
  wallMs: number;
}

export interface RunOptions {
  tries: number;
  maxUsd: number;
  /** Tool calls allowed per attempt (submit_scenario and give_up are free). Default 8. */
  toolCap?: number;
  /** Output tokens per request. Default 16000. */
  maxTokens?: number;
  /** Attempts run at once. Default 1. */
  concurrency?: number;
  /** Extra settings to record with the results (effort, …). */
  settings?: Record<string, unknown>;
  /** The source revision, for provenance (the CLI gives `git rev-parse --short HEAD`). */
  commit?: string | null;
  log?: (line: string) => void;
}

/** Model turns allowed per attempt: room for every tool call, a reminder, and the hand-in. */
const turnCap = (toolCap: number) => toolCap + 4;

async function attempt(id: number, task: Task, n: number, provider: Provider, budget: Budget, opts: Required<Pick<RunOptions, 'toolCap' | 'maxTokens'>>, bench: BenchTools): Promise<Attempt> {
  const t0 = Date.now();
  const messages: Message[] = [{ role: 'user', content: [{ type: 'text', text: task.prompt }] }];
  let usage = zero();
  let toolCalls = 0;
  let turns = 0;
  let submitted: unknown = null;
  let gaveUp: string | null = null;
  let reminded = false;
  let stopReason = '';
  const trail: string[] = [];
  let lastInput = tokensOf({ system: SYSTEM_PROMPT, tools: bench.tools });
  while (submitted === null && gaveUp === null) {
    if (turns >= turnCap(opts.toolCap)) {
      gaveUp = `no hand-in after ${turns} turns`;
      break;
    }
    const pending = tokensOf(messages[messages.length - 1]);
    const reserve = budget.worst(lastInput + pending, opts.maxTokens);
    const cut = (e: unknown) => (turns ? new CutShort(e, { task: task.id, try: n, turns, usage, costUsd: costOf(usage, provider.price) }) : e);
    try {
      await budget.reserve(id, reserve, turnCap(opts.toolCap) - turns);
    } catch (e) {
      throw cut(e);
    }
    let turn: Turn;
    try {
      turn = await provider.complete({ system: SYSTEM_PROMPT, tools: bench.tools, messages, maxTokens: opts.maxTokens, task, attempt: n });
    } catch (e) {
      budget.settle(id, 0);
      throw cut(e);
    }
    const cost = costOf(turn.usage, provider.price);
    budget.settle(id, cost);
    usage = addUsage(usage, turn.usage);
    lastInput = turn.usage.input + turn.usage.cacheRead + turn.usage.cacheWrite + turn.usage.output;
    turns++;
    stopReason = turn.stopReason;
    messages.push({ role: 'assistant', content: turn.content });
    if (turn.stopReason === 'refusal') {
      gaveUp = 'the model declined (refusal)';
      break;
    }
    const uses = turn.content.filter((b): b is Extract<Block, { type: 'tool_use' }> => b.type === 'tool_use');
    if (!uses.length) {
      if (turn.stopReason === 'max_tokens') {
        gaveUp = 'ran out of output tokens';
        break;
      }
      if (reminded) {
        gaveUp = 'stopped without handing in a scenario';
        break;
      }
      reminded = true;
      messages.push({ role: 'user', content: [{ type: 'text', text: `Hand in your scenario with ${SUBMIT}, or call ${GIVE_UP} and say why.` }] });
      continue;
    }
    const results: Block[] = [];
    for (const u of uses) {
      if (u.name === SUBMIT) {
        try {
          submitted = scenarioOf((u.input ?? {}) as Record<string, unknown>);
          results.push({ type: 'tool_result', tool_use_id: u.id, content: 'Received.' });
        } catch (e) {
          results.push({ type: 'tool_result', tool_use_id: u.id, content: e instanceof Error ? e.message : String(e), is_error: true });
        }
      } else if (u.name === GIVE_UP) {
        const r = (u.input as { reason?: unknown } | null)?.reason;
        gaveUp = `gave up: ${typeof r === 'string' ? r.slice(0, 300) : 'no reason given'}`;
        results.push({ type: 'tool_result', tool_use_id: u.id, content: 'Noted.' });
      } else if (toolCalls >= opts.toolCap) {
        results.push({ type: 'tool_result', tool_use_id: u.id, content: `No tool calls left (${opts.toolCap} used). Hand in your scenario with ${SUBMIT} now, or call ${GIVE_UP}.`, is_error: true });
      } else {
        toolCalls++;
        const r = await bench.call(u.name, u.input);
        results.push({ type: 'tool_result', tool_use_id: u.id, content: r.text, ...(r.isError ? { is_error: true } : {}) });
      }
    }
    for (const [i, u] of uses.entries()) {
      const r = results[i] as Extract<Block, { type: 'tool_result' }>;
      trail.push(`${u.name}${r.is_error ? '!' : ''}: ${r.content.replace(/\s+/g, ' ').slice(0, 200)}`);
    }
    messages.push({ role: 'user', content: results });
    // A turn that hands in a scenario and also gives up: the scenario was handed in, so it is graded.
    if (submitted !== null) gaveUp = null;
  }
  const g = grade(task, submitted, gaveUp);
  return {
    task: task.id,
    category: task.category,
    try: n,
    outcome: g.outcome,
    reason: g.reason,
    toolCalls,
    turns,
    usage,
    costUsd: costOf(usage, provider.price),
    stopReason,
    expectations: g.expectations,
    checks: g.checks,
    submitted,
    trail,
    wallMs: Date.now() - t0,
  };
}

// ---------------------------------------------------------------- statistics

/** 95 % Wilson score interval for k successes in n trials. */
export function wilson(k: number, n: number, z = 1.959964): { rate: number; low: number; high: number } {
  if (n === 0) return { rate: NaN, low: 0, high: 1 };
  const p = k / n;
  const z2 = z * z;
  const d = 1 + z2 / n;
  const c = (p + z2 / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / d;
  return { rate: p, low: Math.max(0, c - h), high: Math.min(1, c + h) };
}

export interface Rates {
  attempts: number;
  correct: number;
  caught: number;
  flagged: number;
  silent: number;
  rates: Record<Outcome, { rate: number; low: number; high: number }>;
}

/**
 * 95 % Wilson interval for attempts grouped by task (`groups`: successes and
 * attempts per task). Tries of one task are not independent (the same task is
 * usually right every time, or wrong every time), so the interval uses the
 * effective number of attempts: the binomial variance p(1−p)/n_eff set equal
 * to the cluster-robust variance of the rate, Σ(k_j − p·m_j)² / N², at most N.
 * With one try per task that is N (plain Wilson); with tries that always agree
 * within a task it is the number of tasks. When every attempt has the same
 * outcome there is no spread to measure, and it counts one per task. With one
 * task, the tries are the only sample: plain Wilson.
 */
export function clusteredWilson(groups: readonly (readonly [number, number])[], z = 1.959964): { rate: number; low: number; high: number } {
  const k = groups.reduce((s, g) => s + g[0], 0);
  const n = groups.reduce((s, g) => s + g[1], 0);
  const J = groups.length;
  if (J <= 1 || n === 0) return wilson(k, n, z);
  const p = k / n;
  let eff: number;
  if (p === 0 || p === 1) eff = J;
  else {
    const v = groups.reduce((s, [kj, mj]) => s + (kj - p * mj) ** 2, 0) / (n * n);
    eff = v > 0 ? Math.min(n, (p * (1 - p)) / v) : n;
  }
  const w = wilson(p * eff, eff, z);
  return { rate: p, low: w.low, high: w.high };
}

/** Counts and rates; intervals are clustered by task (`clusteredWilson`). */
export function rates(list: Attempt[]): Rates {
  const n = list.length;
  const count = (o: Outcome) => list.filter((a) => a.outcome === o).length;
  const c = { correct: count('correct'), caught: count('caught'), flagged: count('flagged'), silent: count('silent') };
  const tasks = [...new Set(list.map((a) => a.task))];
  const ci = (o: Outcome) =>
    clusteredWilson(
      tasks.map((t) => {
        const of = list.filter((a) => a.task === t);
        return [of.filter((a) => a.outcome === o).length, of.length] as const;
      }),
    );
  return {
    attempts: n,
    ...c,
    rates: { correct: ci('correct'), caught: ci('caught'), flagged: ci('flagged'), silent: ci('silent') },
  };
}

// ---------------------------------------------------------------- the run

export interface BenchResult {
  provenance: {
    benchmark: string;
    engine: string;
    commit: string | null;
    provider: string;
    model: string;
    /** Models the API reported answering (should be just `model`). */
    servedBy: string[];
    gradeSeeds: number[];
    tries: number;
    toolCap: number;
    maxTokens: number;
    maxUsd: number;
    price: Price;
    settings: Record<string, unknown>;
    node: string;
    startedAt: string;
    finishedAt: string;
  };
  /**
   * `costUsd` and `usage` count everything spent, including attempts cut
   * short by a stop (listed in `unfinished`, not graded). The costs per
   * attempt and per task are of the finished attempts.
   */
  summary: Rates & {
    tasks: number;
    usage: Usage;
    costUsd: number;
    costPerAttemptUsd: number;
    costPerTaskUsd: number;
    stopped: string | null;
    /** The error the run stopped on (the provider failed for good, or the API refused a request), or null: a failed run, even if some attempts finished. */
    error: string | null;
    unfinished: Unfinished[];
  };
  byCategory: Record<string, Rates>;
  attempts: Attempt[];
}

export async function runBench(tasks: Task[], provider: Provider, opts: RunOptions): Promise<BenchResult> {
  const startedAt = new Date().toISOString();
  const toolCap = opts.toolCap ?? 8;
  const maxTokens = opts.maxTokens ?? 16000;
  const log = opts.log ?? (() => {});
  const budget = new Budget(opts.maxUsd, provider.price);
  const servedBy = new Set<string>();
  const wrapped: Provider = {
    ...provider,
    complete: async (r) => {
      const t = await provider.complete(r);
      if (t.model) servedBy.add(t.model);
      return t;
    },
  };
  for (const [name, v] of [['tries', opts.tries], ['toolCap', opts.toolCap], ['maxTokens', opts.maxTokens], ['concurrency', opts.concurrency]] as const)
    if (v !== undefined && !(Number.isSafeInteger(v) && v >= 1)) throw new Error(`runBench: ${name} must be a whole number 1 or more, got ${v}`);
  if (!(typeof opts.maxUsd === 'number' && opts.maxUsd >= 0)) throw new Error(`runBench: maxUsd must be a number 0 or more, got ${opts.maxUsd}`);
  const bench = await loadTools();
  // Attempts in a fixed order (task by task, try by try); results keep that order.
  const queue = tasks.flatMap((t) => Array.from({ length: opts.tries }, (_, i) => ({ task: t, n: i + 1 })));
  const done: (Attempt | undefined)[] = new Array(queue.length);
  const cutShort: (Unfinished | undefined)[] = new Array(queue.length);
  let error: string | null = null;
  let next = 0;
  const worker = async () => {
    while (next < queue.length && !budget.stopped) {
      const i = next++;
      const { task, n } = queue[i]!;
      try {
        const a = await attempt(i, task, n, wrapped, budget, { toolCap, maxTokens }, bench).finally(() => budget.end(i));
        done[i] = a;
        log(`${a.outcome.padEnd(7)} ${task.id} #${n}  ${a.toolCalls} tools, ${a.turns} turns, $${a.costUsd.toFixed(4)}  ${a.outcome === 'correct' ? '' : a.reason.slice(0, 160)}`);
      } catch (e) {
        // Over budget, or the provider failed for good (after the SDK's own
        // retries): stop handing out attempts, and report what finished and
        // what the attempts cut short cost. On a budget stop, attempts under
        // way go on while their requests fit; on an error they stop too.
        if (e instanceof CutShort) cutShort[i] = e.unfinished;
        const why = e instanceof CutShort ? e.inner : e;
        if (!(why instanceof BudgetStop)) {
          const message = why instanceof Error ? why.message : String(why);
          error ??= message;
          budget.halt(`stopped on an error: ${message}`);
        }
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, opts.concurrency ?? 1) }, worker));
  const attempts = done.filter((a): a is Attempt => a !== undefined);
  const unfinished = cutShort.filter((a): a is Unfinished => a !== undefined);
  const usage = [...attempts, ...unfinished].reduce((u, a) => addUsage(u, a.usage), zero());
  const finishedUsd = attempts.reduce((x, a) => x + a.costUsd, 0);
  // Everything spent: the finished attempts and those cut short (the same sum as budget.spent).
  const costUsd = budget.spent;
  if (budget.stopped) budget.stopped += `; $${costUsd.toFixed(4)} spent in all${unfinished.length ? `, $${unfinished.reduce((x, u) => x + u.costUsd, 0).toFixed(4)} of it on ${unfinished.length} attempt${unfinished.length === 1 ? '' : 's'} cut short` : ''}`;
  const byCategory: Record<string, Rates> = {};
  for (const c of [...new Set(tasks.map((t) => t.category))]) byCategory[c] = rates(attempts.filter((a) => a.category === c));
  const tasksRun = new Set(attempts.map((a) => a.task)).size;
  return {
    provenance: {
      benchmark: 'openflow3d assistant benchmark v1',
      engine: VERSION,
      commit: opts.commit ?? null,
      provider: provider.name,
      model: provider.model,
      servedBy: [...servedBy],
      gradeSeeds: GRADE_SEEDS,
      tries: opts.tries,
      toolCap,
      maxTokens,
      maxUsd: opts.maxUsd,
      price: provider.price,
      settings: opts.settings ?? {},
      node: (globalThis as { process?: { version?: string } }).process?.version ?? 'unknown',
      startedAt,
      finishedAt: new Date().toISOString(),
    },
    summary: {
      tasks: tasksRun,
      ...rates(attempts),
      usage,
      costUsd,
      costPerAttemptUsd: attempts.length ? finishedUsd / attempts.length : 0,
      costPerTaskUsd: tasksRun ? finishedUsd / tasksRun : 0,
      stopped: budget.stopped,
      error,
      unfinished,
    },
    byCategory,
    attempts,
  };
}

// ---------------------------------------------------------------- report

const pct = (x: number) => (Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : '–');
const ci = (r: { rate: number; low: number; high: number }) => `${pct(r.rate)} (${pct(r.low)}–${pct(r.high)})`;

export function markdown(r: BenchResult): string {
  const p = r.provenance;
  const s = r.summary;
  // Results written before attempts cut short were listed have no `unfinished`.
  const cut = s.unfinished ?? [];
  const out: string[] = [];
  out.push(`# Assistant benchmark: ${p.model}`, '');
  out.push(`openflow3d ${p.engine}${p.commit ? ` (${p.commit})` : ''}, provider \`${p.provider}\`, model \`${p.model}\`${p.servedBy.length && (p.servedBy.length > 1 || p.servedBy[0] !== p.model) ? ` (answered by ${p.servedBy.join(', ')})` : ''}.`);
  out.push(`${s.tasks} tasks × ${p.tries} tries = ${s.attempts} attempts; up to ${p.toolCap} tool calls each; graded on seeds ${p.gradeSeeds.join(', ')}. ${p.startedAt} to ${p.finishedAt}.`);
  if (Object.keys(p.settings).length) out.push(`Settings: ${Object.entries(p.settings).map(([k, v]) => `${k} ${JSON.stringify(v)}`).join(', ')}.`);
  if (s.stopped) out.push('', `**Stopped early:** ${s.stopped}. Rates cover the attempts that finished.`);
  out.push('', '| Outcome | Attempts | Rate (95% Wilson interval, clustered by task) |', '|---|---|---|');
  out.push(`| correct | ${s.correct} | ${ci(s.rates.correct)} |`);
  out.push(`| caught | ${s.caught} | ${ci(s.rates.caught)} |`);
  out.push(`| flagged (warning only) | ${s.flagged} | ${ci(s.rates.flagged)} |`);
  out.push(`| **silent** | ${s.silent} | ${ci(s.rates.silent)} |`);
  if (p.tries > 1) out.push('', `The ${p.tries} tries of a task are not independent, so each interval counts the effective number of attempts, not all ${s.attempts}: between the number of tasks and the number of attempts, depending on how often tries of a task agree.`);
  out.push('', `Tokens: ${s.usage.input} input, ${s.usage.cacheWrite} written to and ${s.usage.cacheRead} read from the cache, ${s.usage.output} output. ${p.provider === 'mock' ? 'Nominal cost (mock provider: estimated token counts at a made-up price; nothing was spent)' : 'Estimated cost'} $${s.costUsd.toFixed(2)}${cut.length ? `, of which $${cut.reduce((x, u) => x + u.costUsd, 0).toFixed(2)} on ${cut.length} attempt${cut.length === 1 ? '' : 's'} cut short` : ''}. Finished attempts: $${s.costPerTaskUsd.toFixed(3)} per task, $${s.costPerAttemptUsd.toFixed(3)} per attempt (at $${p.price.input}/$${p.price.output} per million input/output tokens).`);
  out.push('', '## By category', '', '| Category | Attempts | Correct | Caught | Flagged | Silent |', '|---|---|---|---|---|---|');
  for (const [c, x] of Object.entries(r.byCategory)) out.push(`| ${c} | ${x.attempts} | ${ci(x.rates.correct)} | ${ci(x.rates.caught)} | ${ci(x.rates.flagged)} | ${ci(x.rates.silent)} |`);
  out.push('', '## By task', '', '| Task | Category | Outcomes | Tool calls | Cost | Not correct because |', '|---|---|---|---|---|---|');
  const ids = [...new Set(r.attempts.map((a) => a.task))];
  for (const id of ids) {
    const list = r.attempts.filter((a) => a.task === id);
    const why = list.filter((a) => a.outcome !== 'correct').map((a) => `#${a.try} ${a.reason}`.replace(/\|/g, '\\|').slice(0, 200));
    out.push(`| ${id} | ${list[0]!.category} | ${list.map((a) => a.outcome).join(', ')} | ${list.map((a) => a.toolCalls).join(', ')} | $${list.reduce((x, a) => x + a.costUsd, 0).toFixed(3)} | ${why.join('<br>')} |`);
  }
  out.push('');
  return out.join('\n');
}
