// The assistant: a tool-calling loop over a chat function the host supplies.
// openflow3d holds no SDK and no key: `chat(messages, tools)` is the host's own
// call to whatever model it uses. No DOM: the loop runs in browsers and Node.
import { assertKnownKeys } from '../core/keys.js';
import { diffScenarios, type ScenarioChange } from '../ai/diff.js';
import { canonicalJson } from '../scenario/fingerprint.js';
import { scenarioJsonSchema } from '../scenario/schema.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { validateScenario } from '../scenario/validate.js';
import { SIMULATION_TOOL_DEFS, ToolLimitError, type AssistantTool } from './tools.js';
import { inThreadToolRunner, type ToolRunner } from './worker.js';

/** A tool call the model asks for. `arguments` is an object, or its JSON text (as some providers send it). */
export interface ToolCall {
  id: string;
  name: string;
  arguments: unknown;
}

/** One message of the conversation, in a provider-neutral form (an adapter turns it into the provider's). */
export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[]; raw?: unknown }
  | { role: 'tool'; toolCallId: string; name: string; content: string; isError?: boolean };

/** What the model answers: text, tool calls, or both. */
export interface ChatReply {
  text?: string;
  toolCalls?: ToolCall[];
  /**
   * The provider's own message, kept with the assistant message and given
   * back to the adapter on later calls, for providers that need parts of a
   * reply sent back unchanged (such as reasoning blocks). Must be JSON.
   */
  raw?: unknown;
}

/**
 * The host's model call. Given the conversation and the tools, return the
 * model's reply. Bring any provider (an HTTP endpoint, a local model server, a
 * proxy that holds the key); openflow3d has no SDK dependency and never sees a
 * key. Honour `signal`: it is aborted when the user presses Stop or the call
 * runs past `limits.maxChatMs`.
 */
export type ChatFunction = (messages: readonly ChatMessage[], tools: readonly AssistantTool[], ctx: { signal: AbortSignal }) => ChatReply | Promise<ChatReply>;

/** Limits of the assistant. Every one is checked; each has a default. */
export interface AssistantLimits {
  /** Tool calls per turn (one message from the user). Past it, the model gets one more call, without tools, to answer. Default 8. */
  maxToolCalls: number;
  /** Simulated seconds one run may cover. Default 14400 (4 hours). */
  maxDuration: number;
  /** Wall-clock milliseconds one tool call may take. Default 10000. */
  maxRunMs: number;
  /** Wall-clock milliseconds one model call may take. Default 120000. */
  maxChatMs: number;
  /** Characters of a tool result given back to the model; longer ones are cut. Default 40000. */
  maxResultChars: number;
}

export const DEFAULT_ASSISTANT_LIMITS: Readonly<AssistantLimits> = Object.freeze({ maxToolCalls: 8, maxDuration: 14_400, maxRunMs: 10_000, maxChatMs: 120_000, maxResultChars: 40_000 });

/** A change to the scenario that the model proposed. Nothing is applied until the user accepts it. */
export interface Proposal {
  id: number;
  /** The model's one-line summary of the change. */
  summary: string;
  /** The scenario on the page when it was proposed (null when there was none). */
  before: ScenarioSpec | null;
  after: ScenarioSpec;
  /** What changes (`diffScenarios`); empty when there was no scenario before. */
  changes: ScenarioChange[];
  /** pending: waiting for the user. replaced: a later proposal took its place. stale: the page's scenario changed first. */
  status: 'pending' | 'accepted' | 'rejected' | 'replaced' | 'stale';
}

/** Why something happened outside the conversation itself, for the panel to say in its own words. */
export type NoticeCode = 'stopped' | 'tool-limit' | 'model-error' | 'bad-reply' | 'accepted' | 'rejected' | 'undone' | 'stale';

/** One item of the visible conversation. */
export type AssistantEntry =
  | { kind: 'user'; id: number; text: string }
  | { kind: 'assistant'; id: number; text: string }
  | { kind: 'tool'; id: number; name: string; args: unknown; status: 'running' | 'ok' | 'error'; result?: unknown; error?: string }
  | { kind: 'proposal'; id: number; proposal: Proposal }
  | { kind: 'notice'; id: number; code: NoticeCode; text: string };

/** An entry before it has an id. */
type NewEntry = AssistantEntry extends infer E ? (E extends AssistantEntry ? Omit<E, 'id'> : never) : never;

/** Everything a view needs, replaced (never changed in place) on every change. */
export interface AssistantState {
  entries: readonly AssistantEntry[];
  /** A turn is running. */
  busy: boolean;
  /** The proposal waiting for the user, if any. */
  proposal: Proposal | null;
  /** The scenario on the page (only `accept`, `undo` and `setScenario` change it). */
  scenario: ScenarioSpec | null;
  canUndo: boolean;
}

/** How a turn ended. */
export interface TurnResult {
  /** The model's last text. */
  text: string;
  /** done: the model answered. stopped: the user pressed Stop. tool-limit: past maxToolCalls the model still asked for tools. model-error: the chat function failed or timed out. bad-reply: it returned something that is not a reply. */
  end: 'done' | 'stopped' | 'tool-limit' | 'model-error' | 'bad-reply';
  toolCalls: number;
  /** The proposal made in this turn, if any (still waiting for the user). */
  proposal: Proposal | null;
}

export interface AssistantOptions {
  /** The host's model call. */
  chat: ChatFunction;
  /** The scenario on the page. Default none: the model can build one. */
  scenario?: ScenarioSpec | null;
  /** Extra instructions for the model (the site, the user's goals), after the built-in ones. */
  instructions?: string;
  limits?: Partial<AssistantLimits>;
  /** Where the simulation tools run. Default this thread; `workerToolRunner(...)` runs them in a worker with a hard wall-clock limit. */
  runner?: ToolRunner;
  /** Called when the user accepts a proposal or undoes one: show this scenario. */
  onChange?: (scenario: ScenarioSpec | null, why: 'accept' | 'undo') => void;
}

const OPTIONS = ['chat', 'scenario', 'instructions', 'limits', 'runner', 'onChange'];

/** The tool that reads the page's scenario. */
export const CURRENT_SCENARIO = 'current_scenario';
/** The tool that proposes a scenario to the user. */
export const APPLY_SCENARIO = 'apply_scenario';

/** Every tool the model gets: the simulation tools, then current_scenario and apply_scenario. */
export const ASSISTANT_TOOLS: readonly AssistantTool[] = [
  ...SIMULATION_TOOL_DEFS,
  { name: CURRENT_SCENARIO, description: 'The scenario now on the page (null when there is none). Read it before proposing a change to it.', parameters: { type: 'object', properties: {} } },
  {
    name: APPLY_SCENARIO,
    description:
      'Propose a new scenario to the user: the whole scenario, changed as you suggest. It must be valid. The user sees what changes and decides: it is NOT applied until they accept it, so never say it has been applied. A new proposal replaces one still waiting.',
    parameters: {
      type: 'object',
      properties: { scenario: { type: 'object', description: 'The whole new scenario (openflow3d scenario JSON, version 1).' }, summary: { type: 'string', description: 'One line for the user: what the change does and why.' } },
      required: ['scenario', 'summary'],
    },
  },
];

/** The built-in instructions. */
export const ASSISTANT_INSTRUCTIONS = `You help the user design and understand a material-flow simulation (openflow3d) shown on their page.
Use the tools: read the scenario on the page with current_scenario, the format with scenario_schema; check a scenario with validate_scenario, run it with run_scenario, check it with check_scenario, find its limit with explain_bottleneck, compare two with diff_scenarios.
To change what is on the page, call apply_scenario with the whole new scenario and a one-line summary. It is only a proposal: the user must accept it. Validate and check a scenario before you propose it.
Quote figures only from tool results. Runs here are short; say so when it matters. Be brief.`;

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const copy = <T>(x: T): T => (x === null || x === undefined ? x : (JSON.parse(JSON.stringify(x)) as T));
const shown = (x: unknown): string => (typeof x === 'string' ? JSON.stringify(x) : x === null ? 'null' : Array.isArray(x) ? 'a list' : typeof x);

function checkLimits(given: unknown): AssistantLimits {
  if (given === undefined) return { ...DEFAULT_ASSISTANT_LIMITS };
  if (!isObj(given)) throw new TypeError(`Assistant: limits must be an object, not ${shown(given)}`);
  assertKnownKeys(given, Object.keys(DEFAULT_ASSISTANT_LIMITS), 'Assistant limits', 'limit');
  const out = { ...DEFAULT_ASSISTANT_LIMITS, ...given } as AssistantLimits;
  for (const [k, v] of Object.entries(out)) {
    const whole = k === 'maxToolCalls' || k === 'maxResultChars';
    if (!(typeof v === 'number' && v > 0 && Number.isFinite(v) && (!whole || Number.isInteger(v)))) throw new RangeError(`Assistant: limits.${k} must be ${whole ? 'a whole number' : 'a number'} > 0, not ${shown(v)}`);
  }
  if (out.maxRunMs > 2_147_483_647) throw new RangeError(`Assistant: limits.maxRunMs must be at most 2147483647 (the longest timer), not ${out.maxRunMs}`);
  if (out.maxChatMs > 2_147_483_647) throw new RangeError(`Assistant: limits.maxChatMs must be at most 2147483647 (the longest timer), not ${out.maxChatMs}`);
  if (out.maxDuration > 2_592_000) throw new RangeError(`Assistant: limits.maxDuration must be at most 2592000 s (30 days, SCENARIO_LIMITS.maxDuration), not ${out.maxDuration}`);
  return out;
}

function checkScenarioOption(s: unknown, where: string): ScenarioSpec | null {
  if (s === undefined || s === null) return null;
  if (!isObj(s)) throw new TypeError(`${where}: scenario must be a scenario object or null, not ${shown(s)}`);
  return copy(s) as unknown as ScenarioSpec;
}

/** A tool call as the loop reads it: its arguments parsed, or why they couldn't be. */
interface ReadCall {
  id: string;
  name: string;
  args?: unknown;
  error?: string;
}

/**
 * The assistant panel's engine, with no DOM. Give it the host's `chat`
 * function and the page's scenario; `send` runs one turn: the model calls
 * tools (simulation tools on copies, never the page's scenario) until it
 * answers. A scenario the model wants on the page becomes a `Proposal`;
 * `accept` applies it (and calls `onChange`), `reject` drops it, and `undo`
 * goes back. `stop` ends a running turn. Experimental.
 *
 * ```ts
 * const assistant = new Assistant({ chat: myChat, scenario, onChange: (s) => view.load(s) });
 * await assistant.send('Add a second pick station and compare.');
 * if (assistant.state.proposal) assistant.accept();
 * ```
 */
export class Assistant {
  readonly limits: Readonly<AssistantLimits>;
  private readonly chat: ChatFunction;
  private readonly runner: ToolRunner;
  private readonly onChange?: AssistantOptions['onChange'];
  private readonly system: string;
  private conversation: ChatMessage[] = [];
  private snapshot: AssistantState;
  private readonly listeners = new Set<() => void>();
  private undoStack: (ScenarioSpec | null)[] = [];
  private notes: string[] = [];
  private controller: AbortController | null = null;
  private nextId = 1;

  constructor(options: AssistantOptions) {
    if (!isObj(options)) throw new TypeError(`Assistant: options must be an object, not ${shown(options)}`);
    assertKnownKeys(options, OPTIONS, 'Assistant');
    if (typeof options.chat !== 'function') throw new TypeError(`Assistant: chat must be a function (messages, tools, { signal }) => { text?, toolCalls? }, not ${shown(options.chat)}`);
    if (options.instructions !== undefined && typeof options.instructions !== 'string') throw new TypeError(`Assistant: instructions must be a string, not ${shown(options.instructions)}`);
    if (options.runner !== undefined && typeof options.runner !== 'function') throw new TypeError(`Assistant: runner must be a function (such as workerToolRunner(...)), not ${shown(options.runner)}`);
    if (options.onChange !== undefined && typeof options.onChange !== 'function') throw new TypeError(`Assistant: onChange must be a function, not ${shown(options.onChange)}`);
    this.chat = options.chat;
    this.limits = Object.freeze(checkLimits(options.limits));
    this.runner = options.runner ?? inThreadToolRunner;
    this.onChange = options.onChange;
    const l = this.limits;
    this.system = `${ASSISTANT_INSTRUCTIONS}\nLimits here: at most ${l.maxToolCalls} tool calls per message from the user; runs of at most ${l.maxDuration} simulated seconds and ${l.maxRunMs} ms of wall-clock time.${options.instructions?.trim() ? `\n\n${options.instructions.trim()}` : ''}`;
    this.snapshot = { entries: [], busy: false, proposal: null, scenario: checkScenarioOption(options.scenario, 'Assistant'), canUndo: false };
  }

  /** The current state (a new object after every change). */
  get state(): AssistantState {
    return this.snapshot;
  }

  /** The conversation as the model sees it, system message first (a copy). */
  get messages(): ChatMessage[] {
    return copy([{ role: 'system', content: this.system } as ChatMessage, ...this.conversation]);
  }

  /** The tools the model is given. */
  get tools(): readonly AssistantTool[] {
    return ASSISTANT_TOOLS;
  }

  /** Be told after every change of `state`. Returns a function that stops it. */
  subscribe(fn: () => void): () => void {
    if (typeof fn !== 'function') throw new TypeError(`Assistant.subscribe: listener must be a function, not ${shown(fn)}`);
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(patch: Partial<AssistantState>): void {
    this.snapshot = { ...this.snapshot, ...patch, canUndo: (patch.canUndo ?? this.undoStack.length > 0) };
    for (const fn of [...this.listeners]) fn();
  }

  private add(entry: NewEntry): number {
    const id = this.nextId++;
    this.set({ entries: [...this.snapshot.entries, { ...entry, id } as AssistantEntry] });
    return id;
  }

  private update(id: number, patch: Record<string, unknown>): void {
    this.set({ entries: this.snapshot.entries.map((e) => (e.id === id ? ({ ...e, ...patch } as AssistantEntry) : e)) });
  }

  private notice(code: NoticeCode, text: string): void {
    this.add({ kind: 'notice', code, text });
  }

  /**
   * Send the user's message and run one turn. Resolves when the model has
   * answered, the user pressed Stop, a limit was reached or the model call
   * failed (`end` says which); it rejects only when called with bad input or
   * while a turn is running. Tool errors and malformed tool calls are answered
   * to the model as errors, never thrown.
   */
  async send(text: string): Promise<TurnResult> {
    if (typeof text !== 'string' || !text.trim()) throw new TypeError(`Assistant.send: text must be a non-empty string, not ${shown(text)}`);
    if (this.controller) throw new Error('Assistant.send: a turn is already running; wait for it or stop() it first');
    const controller = new AbortController();
    this.controller = controller;
    const signal = controller.signal;
    const notes = this.notes.splice(0);
    this.conversation.push({ role: 'user', content: notes.length ? `${notes.map((n) => `[${n}]`).join('\n')}\n${text}` : text });
    this.add({ kind: 'user', text });
    this.set({ busy: true });
    let calls = 0;
    let lastText = '';
    let proposal: Proposal | null = null;
    let end: TurnResult['end'] = 'done';
    try {
      let tools: readonly AssistantTool[] = ASSISTANT_TOOLS;
      for (;;) {
        if (signal.aborted) {
          end = 'stopped';
          break;
        }
        let reply: unknown;
        try {
          reply = await this.callModel(tools, signal);
        } catch (e) {
          if (signal.aborted) end = 'stopped';
          else {
            end = 'model-error';
            this.notice('model-error', `The model call failed: ${e instanceof Error ? e.message : String(e)}`);
          }
          break;
        }
        if (signal.aborted) {
          end = 'stopped';
          break;
        }
        const read = readReply(reply);
        if (typeof read === 'string') {
          end = 'bad-reply';
          this.notice('bad-reply', read);
          break;
        }
        if (read.text) {
          lastText = read.text;
          this.add({ kind: 'assistant', text: read.text });
        }
        const raw = read.raw === undefined ? {} : { raw: read.raw };
        if (!read.calls.length) {
          this.conversation.push({ role: 'assistant', content: read.text, ...raw });
          break;
        }
        if (tools.length === 0) {
          // Past the limit the model was given no tools, yet asked for some: end here.
          this.conversation.push({ role: 'assistant', content: read.text, ...raw });
          end = 'tool-limit';
          this.notice('tool-limit', `The model asked for more tools after the limit of ${this.limits.maxToolCalls} tool calls in one turn.`);
          break;
        }
        this.conversation.push({ role: 'assistant', content: read.text, toolCalls: read.calls.map((c) => ({ id: c.id, name: c.name, arguments: c.args ?? null })), ...raw });
        for (const c of read.calls) {
          if (signal.aborted) {
            this.toolMessage(c, 'Stopped by the user.', true);
            continue;
          }
          if (calls >= this.limits.maxToolCalls) {
            this.toolMessage(c, `Not run: the limit of ${this.limits.maxToolCalls} tool calls in one turn is reached. Answer the user now with what you have.`, true);
            continue;
          }
          calls++;
          const made = await this.runTool(c, signal);
          if (made) proposal = made;
        }
        if (signal.aborted) {
          end = 'stopped';
          break;
        }
        if (calls >= this.limits.maxToolCalls) tools = [];
      }
    } finally {
      this.controller = null;
      if (end === 'stopped') this.notice('stopped', 'Stopped.');
      this.set({ busy: false });
    }
    return { text: lastText, end, toolCalls: calls, proposal: proposal && proposal.status === 'pending' ? proposal : null };
  }

  /** Stop the running turn: the model call is aborted and no further tool runs (one in a worker is ended at once). */
  stop(): void {
    this.controller?.abort();
  }

  private async callModel(tools: readonly AssistantTool[], turn: AbortSignal): Promise<unknown> {
    const call = new AbortController();
    const onTurn = () => call.abort();
    turn.addEventListener('abort', onTurn);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          call.abort();
          reject(new Error(`no answer within ${this.limits.maxChatMs} ms`));
        }, this.limits.maxChatMs);
      });
      const stopped = new Promise<never>((_, reject) => {
        if (turn.aborted) reject(new Error('stopped'));
        turn.addEventListener('abort', () => reject(new Error('stopped')));
      });
      // The chat function gets copies: what it does to them can't change the conversation.
      const answer = Promise.resolve().then(() => this.chat(this.messages, copy(tools as AssistantTool[]), { signal: call.signal }));
      // Whichever loses the race may still settle later: never an unhandled rejection.
      for (const p of [answer, timeout, stopped]) p.catch(() => {});
      return await Promise.race([answer, timeout, stopped]);
    } finally {
      if (timer) clearTimeout(timer);
      turn.removeEventListener('abort', onTurn);
    }
  }

  private toolMessage(c: ReadCall, content: string, isError: boolean): void {
    this.conversation.push({ role: 'tool', toolCallId: c.id, name: c.name, content, ...(isError ? { isError: true } : {}) });
  }

  /** Run one tool call and answer it to the model. Returns the proposal it made, if any. */
  private async runTool(c: ReadCall, signal: AbortSignal): Promise<Proposal | null> {
    const entry = this.add({ kind: 'tool', name: c.name, args: c.args, status: 'running' });
    const fail = (message: string): null => {
      this.update(entry, { status: 'error', error: message });
      this.toolMessage(c, `Error: ${message}`, true);
      return null;
    };
    if (c.error) return fail(c.error);
    try {
      if (c.name === APPLY_SCENARIO) {
        const p = this.propose(c.args);
        this.update(entry, { status: 'ok', result: { proposed: p.id, changes: p.changes.length } });
        this.toolMessage(c, JSON.stringify({ proposed: true, changes: p.changes.length, note: 'Shown to the user, who decides. It is not applied until they accept it.' }), false);
        return p;
      }
      if (c.name === CURRENT_SCENARIO) {
        if (isObj(c.args) && Object.keys(c.args).length) throw new Error(`${CURRENT_SCENARIO} takes no arguments`);
        const out = { scenario: this.snapshot.scenario };
        this.update(entry, { status: 'ok', result: { scenario: out.scenario ? (out.scenario.name ?? 'unnamed') : null } });
        this.toolMessage(c, this.cut(JSON.stringify(out)), false);
        return null;
      }
      const args = this.withDefaults(c.name, c.args);
      let out = await this.runner(c.name, args, { limits: { maxDuration: this.limits.maxDuration, maxRunMs: this.limits.maxRunMs }, signal });
      // The schema with its descriptions (about 66,000 characters) when maxResultChars lets it through whole;
      // else the schema without them (about 39,000), rather than JSON cut short.
      if (c.name === 'scenario_schema' && (JSON.stringify(out) ?? '').length > this.limits.maxResultChars) out = scenarioJsonSchema;
      this.update(entry, { status: 'ok', result: out });
      this.toolMessage(c, this.cut(JSON.stringify(out) ?? 'null'), false);
      return null;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return fail(e instanceof ToolLimitError ? `limit: ${message}` : message);
    }
  }

  /** The page's scenario where a tool's scenario is left out (a copy: tools never touch the page's). */
  private withDefaults(name: string, args: unknown): unknown {
    if (!isObj(args)) return args;
    const s = this.snapshot.scenario;
    if (s === null) return args;
    if (name === 'diff_scenarios') return args.before === undefined ? { ...args, before: copy(s) } : args;
    if (name !== 'scenario_schema' && args.scenario === undefined) return { ...args, scenario: copy(s) };
    return args;
  }

  private cut(text: string): string {
    const n = this.limits.maxResultChars;
    return text.length > n ? `${text.slice(0, n)}… (cut at ${n} characters)` : text;
  }

  private propose(args: unknown): Proposal {
    if (!isObj(args)) throw new Error(`${APPLY_SCENARIO}: the arguments must be a JSON object with scenario and summary`);
    assertKnownKeys(args, ['scenario', 'summary'], APPLY_SCENARIO, 'argument');
    if (!isObj(args.scenario)) throw new Error(`${APPLY_SCENARIO}: scenario must be the whole new scenario, a JSON object`);
    if (typeof args.summary !== 'string' || !args.summary.trim()) throw new Error(`${APPLY_SCENARIO}: summary must be one line for the user`);
    const issues = validateScenario(args.scenario);
    if (issues.length) throw new Error(`${APPLY_SCENARIO}: the scenario has problems, so it was not proposed:\n${issues.slice(0, 20).map((i) => `${i.path}: ${i.message}`).join('\n')}${issues.length > 20 ? `\n… and ${issues.length - 20} more` : ''}`);
    const before = this.snapshot.scenario;
    const after = copy(args.scenario) as unknown as ScenarioSpec;
    let changes: ScenarioChange[] = [];
    if (before) {
      // The page's scenario may be invalid (an edit under way): then there is no diff to give, only the new one.
      changes = validateScenario(before).length ? [] : diffScenarios(before, after);
      if (canonicalJson(before) === canonicalJson(after)) throw new Error(`${APPLY_SCENARIO}: this is the scenario already on the page; there is nothing to propose`);
    }
    const old = this.snapshot.proposal;
    if (old) this.setProposalStatus(old, 'replaced');
    const p: Proposal = { id: this.nextId, summary: args.summary.trim(), before: copy(before), after, changes, status: 'pending' };
    this.add({ kind: 'proposal', proposal: p });
    this.set({ proposal: p });
    return p;
  }

  private setProposalStatus(p: Proposal, status: Proposal['status']): Proposal {
    const next = { ...p, status };
    this.set({
      entries: this.snapshot.entries.map((e) => (e.kind === 'proposal' && e.proposal.id === p.id ? { ...e, proposal: next } : e)),
      proposal: status === 'pending' ? next : this.snapshot.proposal?.id === p.id ? null : this.snapshot.proposal,
    });
    return next;
  }

  /** Apply the waiting proposal: it becomes the page's scenario, `onChange` is called, and `undo` can take it back. Returns the new scenario. */
  accept(): ScenarioSpec {
    const p = this.snapshot.proposal;
    if (!p) throw new Error('Assistant.accept: there is no proposal waiting');
    this.undoStack.push(this.snapshot.scenario);
    this.setProposalStatus(p, 'accepted');
    const scenario = copy(p.after);
    this.set({ scenario });
    this.notes.push(`The user accepted your proposal "${p.summary}": it is now on the page.`);
    this.notice('accepted', `Applied: ${p.summary}`);
    this.onChange?.(copy(scenario), 'accept');
    return copy(scenario);
  }

  /** Drop the waiting proposal; the page is unchanged. */
  reject(): void {
    const p = this.snapshot.proposal;
    if (!p) throw new Error('Assistant.reject: there is no proposal waiting');
    this.setProposalStatus(p, 'rejected');
    this.notes.push(`The user turned down your proposal "${p.summary}"; the page is unchanged.`);
    this.notice('rejected', `Not applied: ${p.summary}`);
  }

  /** Go back to the scenario before the last accepted proposal (`onChange` is called). Returns it. */
  undo(): ScenarioSpec | null {
    if (!this.undoStack.length) throw new Error('Assistant.undo: nothing to undo');
    const scenario = this.undoStack.pop()!;
    const p = this.snapshot.proposal;
    if (p) this.setProposalStatus(p, 'stale');
    this.set({ scenario });
    this.notes.push('The user undid the last accepted change; the page shows the scenario from before it.');
    this.notice('undone', 'Undone.');
    this.onChange?.(copy(scenario), 'undo');
    return copy(scenario);
  }

  /**
   * The page's scenario changed outside the assistant (the user edited it):
   * tell the assistant. A proposal still waiting no longer fits and is
   * dropped, and so is the undo history. The same scenario again does nothing.
   */
  setScenario(scenario: ScenarioSpec | null): void {
    const next = checkScenarioOption(scenario, 'Assistant.setScenario');
    const cur = this.snapshot.scenario;
    if ((next === null && cur === null) || (next !== null && cur !== null && canonicalJson(next) === canonicalJson(cur))) return;
    const p = this.snapshot.proposal;
    if (p) {
      this.setProposalStatus(p, 'stale');
      this.notice('stale', 'The scenario changed on the page, so the waiting proposal was dropped.');
    }
    this.undoStack = [];
    this.notes.push('The user changed the scenario on the page; read it again with current_scenario before proposing a change.');
    this.set({ scenario: next, canUndo: false });
  }
}

/** Read a reply: its text and tool calls, each with parsed arguments or an error for the model. A string when it isn't a reply at all. */
function readReply(reply: unknown): { text: string; calls: ReadCall[]; raw?: unknown } | string {
  if (!isObj(reply)) return `The model's reply was ${shown(reply)}, not { text?, toolCalls? }: the chat function must return an object.`;
  if (reply.text !== undefined && reply.text !== null && typeof reply.text !== 'string') return `The model's reply text was ${shown(reply.text)}, not a string.`;
  if (reply.toolCalls !== undefined && reply.toolCalls !== null && !Array.isArray(reply.toolCalls)) return `The model's toolCalls was ${shown(reply.toolCalls)}, not a list.`;
  const list = (reply.toolCalls as unknown[] | undefined) ?? [];
  const seen = new Set<string>();
  const known = ASSISTANT_TOOLS.map((t) => t.name);
  const calls = list.map((raw, i): ReadCall => {
    const r = isObj(raw) ? raw : {};
    let id = typeof r.id === 'string' && r.id ? r.id : `call_${i + 1}`;
    while (seen.has(id)) id = `${id}_`;
    seen.add(id);
    const name = typeof r.name === 'string' ? r.name : '';
    if (!isObj(raw)) return { id, name: name || '(none)', error: `tool call ${i + 1} is ${shown(raw)}, not { id, name, arguments }` };
    if (!known.includes(name)) return { id, name: name || '(none)', error: `unknown tool ${name ? `"${name}"` : '(no name)'}; the tools are ${known.join(', ')}` };
    let args = r.arguments ?? {};
    if (typeof args === 'string') {
      try {
        args = args.trim() ? JSON.parse(args) : {};
      } catch (e) {
        return { id, name, error: `the arguments are not valid JSON (${(e as Error).message}); send a JSON object` };
      }
    }
    if (!isObj(args)) return { id, name, error: `the arguments must be a JSON object, not ${shown(args)}` };
    return { id, name, args };
  });
  return { text: typeof reply.text === 'string' ? reply.text : '', calls, ...(reply.raw !== undefined ? { raw: copy(reply.raw) } : {}) };
}
