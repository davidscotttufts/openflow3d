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

/** Thrown when the next request could take spend past the limit. */
export class BudgetStop extends Error {}

/**
 * Spend so far plus what in-flight requests could still cost. A request may
 * start only if, even at its worst (every input token written to the cache,
 * `maxTokens` of output), the total stays within the limit.
 */
class Budget {
  spent = 0;
  private reserved = 0;
  stopped: string | null = null;
  constructor(
    readonly max: number,
    readonly price: Price,
  ) {}
  /** Worst-case cost of a request with about `inputTokens` in and `maxTokens` out. */
  worst(inputTokens: number, maxTokens: number) {
    return (inputTokens * Math.max(this.price.input, this.price.cacheWrite) + maxTokens * this.price.output) / 1e6;
  }
  reserve(amount: number) {
    if (this.stopped) throw new BudgetStop(this.stopped);
    if (this.spent + this.reserved + amount > this.max) {
      this.stopped = `stopped before passing the $${this.max} limit: $${this.spent.toFixed(4)} spent, the next request could cost up to $${amount.toFixed(4)}`;
      throw new BudgetStop(this.stopped);
    }
    this.reserved += amount;
  }
  settle(reserved: number, actual: number) {
    this.reserved -= reserved;
    this.spent += actual;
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

async function attempt(task: Task, n: number, provider: Provider, budget: Budget, opts: Required<Pick<RunOptions, 'toolCap' | 'maxTokens'>>, bench: BenchTools): Promise<Attempt> {
  const t0 = Date.now();
  const messages: Message[] = [{ role: 'user', content: [{ type: 'text', text: task.prompt }] }];
  let usage = zero();
  let toolCalls = 0;
  let turns = 0;
  let submitted: unknown = null;
  let gaveUp: string | null = null;
  let reminded = false;
  let stopReason = '';
  let lastInput = tokensOf({ system: SYSTEM_PROMPT, tools: bench.tools });
  while (submitted === null && gaveUp === null) {
    if (turns >= turnCap(opts.toolCap)) {
      gaveUp = `no hand-in after ${turns} turns`;
      break;
    }
    const pending = tokensOf(messages[messages.length - 1]);
    const reserve = budget.worst(lastInput + pending, opts.maxTokens);
    budget.reserve(reserve);
    let turn: Turn;
    try {
      turn = await provider.complete({ system: SYSTEM_PROMPT, tools: bench.tools, messages, maxTokens: opts.maxTokens, task, attempt: n });
    } catch (e) {
      budget.settle(reserve, 0);
      throw e;
    }
    const cost = costOf(turn.usage, provider.price);
    budget.settle(reserve, cost);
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
    messages.push({ role: 'user', content: results });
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
  summary: Rates & { tasks: number; usage: Usage; costUsd: number; costPerAttemptUsd: number; costPerTaskUsd: number; stopped: string | null };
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
  let next = 0;
  const worker = async () => {
    while (next < queue.length && !budget.stopped) {
      const i = next++;
      const { task, n } = queue[i]!;
      try {
        const a = await attempt(task, n, wrapped, budget, { toolCap, maxTokens }, bench);
        done[i] = a;
        log(`${a.outcome.padEnd(7)} ${task.id} #${n}  ${a.toolCalls} tools, ${a.turns} turns, $${a.costUsd.toFixed(4)}  ${a.outcome === 'correct' ? '' : a.reason.slice(0, 160)}`);
      } catch (e) {
        // Over budget, or the provider failed for good (after the SDK's own
        // retries): stop handing out attempts and report what finished.
        if (!(e instanceof BudgetStop)) budget.stopped ??= `stopped on an error: ${e instanceof Error ? e.message : String(e)}`;
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, opts.concurrency ?? 1) }, worker));
  const attempts = done.filter((a): a is Attempt => a !== undefined);
  const usage = attempts.reduce((u, a) => addUsage(u, a.usage), zero());
  const costUsd = attempts.reduce((s, a) => s + a.costUsd, 0);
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
      costPerAttemptUsd: attempts.length ? costUsd / attempts.length : 0,
      costPerTaskUsd: tasksRun ? costUsd / tasksRun : 0,
      stopped: budget.stopped,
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
  out.push('', `Tokens: ${s.usage.input} input, ${s.usage.cacheWrite} written to and ${s.usage.cacheRead} read from the cache, ${s.usage.output} output. ${p.provider === 'mock' ? 'Nominal cost (mock provider: estimated token counts at a made-up price; nothing was spent)' : 'Estimated cost'} $${s.costUsd.toFixed(2)}: $${s.costPerTaskUsd.toFixed(3)} per task, $${s.costPerAttemptUsd.toFixed(3)} per attempt (at $${p.price.input}/$${p.price.output} per million input/output tokens).`);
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
