import { describe, expect, it, vi } from 'vitest';
import { scenarioJsonSchema } from '../src/scenario/schema.js';
import { describeScenarioSchema } from '../src/scenario/schema-help.js';
import { Assistant, ASSISTANT_TOOLS, DEFAULT_ASSISTANT_LIMITS, scriptedChat, type ChatMessage, type ChatReply, type ToolRunner } from '../src/assistant/index.js';
import { validateScenario } from '../src/core/index.js';
import { line } from './helpers/assistant.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

const call = (name: string, args: unknown, id?: string): ChatReply => ({ toolCalls: [{ id: id ?? `c-${name}`, name, arguments: args }] });
/** The tool messages the model was sent, by tool call id. */
const toolAnswers = (a: Assistant) => Object.fromEntries(a.messages.filter((m): m is Extract<ChatMessage, { role: 'tool' }> => m.role === 'tool').map((m) => [m.toolCallId, m]));

describe('Assistant: a conversation', () => {
  it('builds a small layout, validates, checks, runs and proposes it; nothing is applied before accept', async () => {
    expect(validateScenario(line())).toEqual([]);
    const typo = { ...line(), nodes: line().nodes.map((n: Loose) => (n.id === 'pack' ? { ...n, procesTime: n.processTime, processTime: undefined } : n)) };
    const chat = scriptedChat([
      call('current_scenario', {}),
      call('scenario_schema', {}),
      call('validate_scenario', { scenario: typo }, 'v1'),
      call('validate_scenario', { scenario: line() }, 'v2'),
      { text: 'Checking and running it.', toolCalls: [{ id: 'chk', name: 'check_scenario', arguments: { scenario: line() } }, { id: 'run', name: 'run_scenario', arguments: JSON.stringify({ scenario: line(), duration: 1800 }) }] },
      call('apply_scenario', { scenario: line(), summary: 'A source, a 8 m belt and one pack station.' }),
      { text: 'Here is a small line. Accept it to see it.' },
    ]);
    const onChange = vi.fn();
    const a = new Assistant({ chat, onChange });
    const r = await a.send('Build me a small pack line.');
    expect(r.end).toBe('done');
    expect(r.text).toBe('Here is a small line. Accept it to see it.');
    expect(r.toolCalls).toBe(7);
    expect(chat.calls).toBe(7);
    // Every tool call was answered to the model, in its own message, with its id.
    const ans = toolAnswers(a);
    expect(JSON.parse(ans['c-current_scenario']!.content)).toEqual({ scenario: null });
    expect(JSON.parse(ans['c-scenario_schema']!.content).title ?? JSON.parse(ans['c-scenario_schema']!.content).$schema).toBeTruthy();
    const v1 = JSON.parse(ans.v1!.content);
    expect(v1.valid).toBe(false);
    expect(JSON.stringify(v1.issues)).toMatch(/procesTime/);
    expect(JSON.parse(ans.v2!.content)).toEqual({ valid: true });
    expect(JSON.parse(ans.chk!.content).status).toMatch(/pass|warn/);
    const run = JSON.parse(ans.run!.content);
    expect(run.simulated).toBe(1800);
    expect(run.kpis['Packed / h']).toBeGreaterThan(50);
    expect(JSON.parse(ans['c-apply_scenario']!.content)).toMatchObject({ proposed: true });
    // A proposal waits; the page still has no scenario.
    expect(r.proposal?.status).toBe('pending');
    expect(a.state.proposal?.summary).toBe('A source, a 8 m belt and one pack station.');
    expect(a.state.scenario).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    // The entries a panel shows.
    expect(a.state.entries.map((e) => (e.kind === 'tool' ? `${e.name}:${e.status}` : e.kind))).toEqual([
      'user',
      'current_scenario:ok',
      'scenario_schema:ok',
      'validate_scenario:ok',
      'validate_scenario:ok',
      'assistant',
      'check_scenario:ok',
      'run_scenario:ok',
      'apply_scenario:ok',
      'proposal',
      'assistant',
    ]);
    // Accept applies it.
    const applied = a.accept();
    expect(applied).toEqual(line());
    expect(onChange).toHaveBeenCalledWith(line(), 'accept');
    expect(a.state.scenario).toEqual(line());
    expect(a.state.proposal).toBeNull();
    expect(a.state.canUndo).toBe(true);
  }, 60_000);

  it('proposes a change to the page as a diff; accept, then undo; the model is told', async () => {
    const two = line(2, 150);
    const chat = scriptedChat([
      call('explain_bottleneck', { duration: 1800 }),
      call('diff_scenarios', { after: two }),
      call('apply_scenario', { scenario: two, summary: 'A second packer at the pack station.' }),
      { text: 'Proposed a second packer.' },
      (messages) => {
        // The next user message carries what the user did with the proposal.
        const last = messages[messages.length - 1]!;
        expect(last.role).toBe('user');
        expect(last.content).toMatch(/accepted your proposal "A second packer/);
        return { text: 'Noted.' };
      },
      (messages) => {
        expect(messages[messages.length - 1]!.content).toMatch(/undid the last accepted change/);
        return { text: 'Back to one packer.' };
      },
    ]);
    const onChange = vi.fn();
    const a = new Assistant({ chat, scenario: line(1, 150), onChange });
    await a.send('Why is it slow? Fix it.');
    const ans = toolAnswers(a);
    // Tools without a scenario use the page's (explain_bottleneck) or take it as `before` (diff_scenarios).
    expect(JSON.parse(ans['c-explain_bottleneck']!.content).explanation).toMatch(/pack/);
    expect(JSON.parse(ans['c-diff_scenarios']!.content).diff).toEqual([{ path: 'nodes[id=pack].capacity', kind: 'changed', before: 1, after: 2 }]);
    const p = a.state.proposal!;
    expect(p.changes).toEqual([{ path: 'nodes[id=pack].capacity', kind: 'changed', before: 1, after: 2 }]);
    expect(a.state.scenario).toEqual(line(1, 150));
    a.accept();
    expect(a.state.scenario!.nodes.find((n) => n.id === 'pack')).toMatchObject({ capacity: 2 });
    await a.send('ok');
    expect(a.undo()).toEqual(line(1, 150));
    expect(onChange.mock.calls.map((c) => c[1])).toEqual(['accept', 'undo']);
    expect(a.state.scenario).toEqual(line(1, 150));
    expect(a.state.canUndo).toBe(false);
    expect(() => a.undo()).toThrow(/nothing to undo/);
    await a.send('and now?');
    expect(chat.calls).toBe(6);
  }, 60_000);

  it('reject leaves the page alone; a new proposal replaces a waiting one; a page edit makes it stale', async () => {
    const chat = scriptedChat([
      call('apply_scenario', { scenario: line(2), summary: 'two' }),
      call('apply_scenario', { scenario: line(3), summary: 'three' }),
      { text: 'Two options.' },
      call('apply_scenario', { scenario: line(4), summary: 'four' }),
      { text: 'Another.' },
    ]);
    const onChange = vi.fn();
    const a = new Assistant({ chat, scenario: line(), onChange });
    await a.send('options?');
    const statuses = () => a.state.entries.flatMap((e) => (e.kind === 'proposal' ? [`${e.proposal.summary}:${e.proposal.status}`] : []));
    expect(statuses()).toEqual(['two:replaced', 'three:pending']);
    a.reject();
    expect(statuses()).toEqual(['two:replaced', 'three:rejected']);
    expect(a.state.proposal).toBeNull();
    expect(() => a.accept()).toThrow(/no proposal waiting/);
    expect(a.state.scenario).toEqual(line());
    await a.send('another');
    // The page's scenario changes outside the assistant: the waiting proposal no longer fits.
    a.setScenario(line(1, 60));
    expect(statuses()).toEqual(['two:replaced', 'three:rejected', 'four:stale']);
    expect(() => a.accept()).toThrow(/no proposal waiting/);
    expect(onChange).not.toHaveBeenCalled();
    // The same scenario again changes nothing.
    const n = a.state.entries.length;
    a.setScenario(line(1, 60));
    expect(a.state.entries.length).toBe(n);
  });

  it('refuses an invalid or unchanged proposal, answering the model with the problems', async () => {
    const bad = { ...line(), nodes: [...line().nodes, { type: 'sink', id: 'out' }] };
    const chat = scriptedChat([
      call('apply_scenario', { scenario: bad, summary: 'dup' }, 'bad'),
      call('apply_scenario', { scenario: line(), summary: 'same' }, 'same'),
      call('apply_scenario', { scenario: line(2) }, 'nosum'),
      { text: 'Sorry.' },
    ]);
    const a = new Assistant({ chat, scenario: line() });
    await a.send('change it');
    const ans = toolAnswers(a);
    expect(ans.bad!.isError).toBe(true);
    expect(ans.bad!.content).toMatch(/has problems, so it was not proposed:\n.*out/);
    expect(ans.same!.content).toMatch(/already on the page/);
    expect(ans.nosum!.content).toMatch(/summary must be one line/);
    expect(a.state.proposal).toBeNull();
    expect(a.state.scenario).toEqual(line());
  });
});

describe('Assistant: malformed tool calls are answered, never thrown', () => {
  it('unknown tool, bad JSON, arguments not an object, bad argument names and kinds, a missing id, a call that is not an object', async () => {
    const chat = scriptedChat([
      {
        toolCalls: [
          { id: 'u', name: 'delete_everything', arguments: {} },
          { id: 'j', name: 'run_scenario', arguments: '{"duration": 60,' },
          { id: 'l', name: 'run_scenario', arguments: [1, 2] },
          { id: 'k', name: 'run_scenario', arguments: { durration: 60 } },
          { id: 's', name: 'run_scenario', arguments: { seed: 1.5, streams: 'mixed' } },
          { name: 'validate_scenario', arguments: { scenario: 'not a scenario' } } as Loose,
          'run it' as Loose,
          { id: 'n', name: 'run_scenario', arguments: { scenario: { version: 1, nodes: [] } } },
        ],
      },
      { text: 'I will fix those.' },
    ]);
    const a = new Assistant({ chat, scenario: line() });
    const r = await a.send('go');
    expect(r.end).toBe('done');
    const ans = toolAnswers(a);
    expect(Object.values(ans).every((m) => m.isError)).toBe(true);
    expect(ans.u!.content).toMatch(/unknown tool "delete_everything"; the tools are scenario_schema/);
    expect(ans.j!.content).toMatch(/not valid JSON/);
    expect(ans.l!.content).toMatch(/must be a JSON object, not a list/);
    expect(ans.k!.content).toMatch(/unknown argument "durration" \(did you mean "duration"\?\)/);
    expect(ans.s!.content).toMatch(/seed must be a whole number[\s\S]*streams must be "shared" or "separate"/);
    expect(ans.call_6!.content).toMatch(/scenario must be a JSON object/);
    expect(ans.call_7!.content).toMatch(/tool call 7 is "run it"/);
    expect(ans.n!.content).toMatch(/The scenario has problems/);
    // Each call in the assistant message has an answer with the same id (providers require it).
    const asked = a.messages.flatMap((m) => (m.role === 'assistant' ? (m.toolCalls ?? []).map((c) => c.id) : []));
    expect(asked.sort()).toEqual(Object.keys(ans).sort());
    expect(a.state.entries.filter((e) => e.kind === 'tool').every((e) => e.kind === 'tool' && e.status === 'error')).toBe(true);
  });

  it('a reply that is not a reply, a failing model, and a model that never answers end the turn with a notice', async () => {
    for (const [reply, end] of [
      ['text' as Loose, 'bad-reply'],
      [{ text: 3 } as Loose, 'bad-reply'],
      [{ toolCalls: 'run' } as Loose, 'bad-reply'],
    ] as const) {
      const a = new Assistant({ chat: scriptedChat([reply]) });
      const r = await a.send('hi');
      expect(r.end).toBe(end);
      expect(a.state.busy).toBe(false);
      expect(a.state.entries.at(-1)).toMatchObject({ kind: 'notice', code: 'bad-reply' });
    }
    const failing = new Assistant({ chat: () => Promise.reject(new Error('HTTP 500')) });
    expect((await failing.send('hi')).end).toBe('model-error');
    expect(failing.state.entries.at(-1)).toMatchObject({ kind: 'notice', code: 'model-error', text: 'The model call failed: HTTP 500' });
    let aborted = false;
    const silent = new Assistant({
      chat: (_m, _t, { signal }) => {
        signal.addEventListener('abort', () => (aborted = true));
        return new Promise<ChatReply>(() => {});
      },
      limits: { maxChatMs: 30 },
    });
    expect((await silent.send('hi')).end).toBe('model-error');
    expect(aborted).toBe(true);
    expect(silent.state.entries.at(-1)!).toMatchObject({ text: 'The model call failed: no answer within 30 ms' });
    // A failed turn leaves the assistant usable.
    expect(silent.state.busy).toBe(false);
  });
});

describe('Assistant: limits', () => {
  it('caps tool calls per turn: the rest are answered as not run, then one call without tools', async () => {
    const many = { toolCalls: Array.from({ length: 5 }, (_, i) => ({ id: `v${i}`, name: 'validate_scenario', arguments: {} })) };
    const chat = scriptedChat([many, { text: 'Done with what I have.' }, many, { text: 'Again.' }]);
    const a = new Assistant({ chat, scenario: line(), limits: { maxToolCalls: 3 } });
    const r = await a.send('validate a lot');
    expect(r.toolCalls).toBe(3);
    expect(r.end).toBe('done');
    const answers = a.messages.filter((m) => m.role === 'tool');
    expect(answers.filter((m) => !(m as Loose).isError)).toHaveLength(3);
    expect(answers.filter((m) => /limit of 3 tool calls/.test(m.content))).toHaveLength(2);
    // After the cap the model got no tools.
    expect(chat.log.map((l) => l.tools.length)).toEqual([ASSISTANT_TOOLS.length, 0]);
    expect(chat.calls).toBe(2);
    // A new turn has a new budget.
    const r2 = await a.send('again');
    expect(r2).toMatchObject({ text: 'Again.', toolCalls: 3, end: 'done' });
    expect(chat.log.map((l) => l.tools.length)).toEqual([ASSISTANT_TOOLS.length, 0, ASSISTANT_TOOLS.length, 0]);
  });

  it('a model that keeps asking for tools past the cap ends the turn (tool-limit)', async () => {
    const ask = call('validate_scenario', {});
    const a = new Assistant({ chat: scriptedChat([ask, ask, ask, ask]), scenario: line(), limits: { maxToolCalls: 2 } });
    const r = await a.send('loop');
    expect(r.end).toBe('tool-limit');
    expect(r.toolCalls).toBe(2);
    expect(a.state.entries.at(-1)).toMatchObject({ kind: 'notice', code: 'tool-limit' });
  });

  it('caps simulated duration and wall-clock time of a run', async () => {
    const slow = { ...line(), dt: 0.001, duration: 3600 };
    const chat = scriptedChat([
      call('run_scenario', { duration: 20_000 }, 'long'),
      call('check_scenario', { scenario: slow }, 'slow'),
      { text: 'Too slow.' },
    ]);
    const a = new Assistant({ chat, scenario: line(), limits: { maxDuration: 7200, maxRunMs: 150 } });
    const t0 = Date.now();
    await a.send('run long');
    const ans = toolAnswers(a);
    expect(ans.long!.content).toMatch(/limit: The run \(20000 s\) is over this assistant's limit of 7200 s/);
    expect(ans.slow!.content).toMatch(/limit: The run was stopped after 150 ms of wall-clock time/);
    expect(Date.now() - t0).toBeLessThan(5000);
  }, 30_000);

  it('Stop during a model call ends the turn at once; during tools it runs no more of them', async () => {
    const chat = scriptedChat([{ text: 'never' }], { delayMs: 10_000 });
    const a = new Assistant({ chat });
    const p = a.send('hi');
    expect(a.state.busy).toBe(true);
    await expect(a.send('again')).rejects.toThrow(/already running/);
    setTimeout(() => a.stop(), 20);
    const r = await p;
    expect(r.end).toBe('stopped');
    expect(a.state.busy).toBe(false);
    expect(a.state.entries.at(-1)).toMatchObject({ kind: 'notice', code: 'stopped' });

    // Stop while the first of three tools runs: the other two are answered "Stopped", not run.
    const ran: string[] = [];
    let b!: Assistant;
    const runner: ToolRunner = async (name) => {
      ran.push(name);
      b.stop();
      return { ok: true };
    };
    b = new Assistant({ chat: scriptedChat([{ toolCalls: [call('validate_scenario', {}, 'a').toolCalls![0]!, call('run_scenario', {}, 'b').toolCalls![0]!, call('check_scenario', {}, 'c').toolCalls![0]!] }]), scenario: line(), runner });
    const r2 = await b.send('go');
    expect(r2.end).toBe('stopped');
    expect(ran).toEqual(['validate_scenario']);
    const ans = toolAnswers(b);
    expect(ans.b!.content).toBe('Stopped by the user.');
    expect(ans.c!.content).toBe('Stopped by the user.');
  });

  it('cuts long tool results', async () => {
    const a = new Assistant({ chat: scriptedChat([call('scenario_schema', {}), { text: 'ok' }]), limits: { maxResultChars: 100 } });
    await a.send('schema');
    const m = toolAnswers(a)['c-scenario_schema']!;
    expect(m.content).toMatch(/… \(cut at 100 characters\)$/);
    expect(m.content.length).toBeLessThan(140);
  });

  it('gives the schema with its descriptions when they fit, else whole without them, not cut short', async () => {
    const schema = async (maxResultChars?: number) => {
      const a = new Assistant({ chat: scriptedChat([call('scenario_schema', {}), { text: 'ok' }]), ...(maxResultChars && { limits: { maxResultChars } }) });
      await a.send('schema');
      return JSON.parse(toolAnswers(a)['c-scenario_schema']!.content);
    };
    // The default 40,000 characters: the schema as exported, whole.
    expect(await schema()).toEqual(JSON.parse(JSON.stringify(scenarioJsonSchema)));
    // Room for it: the described one, as the MCP server gives it.
    expect(await schema(65_000)).toEqual(describeScenarioSchema(scenarioJsonSchema));
  });
});

describe('Assistant: options are checked', () => {
  it('names the problem', () => {
    const chat = scriptedChat([]);
    expect(() => new Assistant({} as Loose)).toThrow(/chat must be a function/);
    expect(() => new Assistant({ chat, limits: { maxToolCals: 3 } as Loose })).toThrow(/unknown limit "maxToolCals" \(did you mean "maxToolCalls"\?\)/);
    expect(() => new Assistant({ chat, limits: { maxToolCalls: 2.5 } })).toThrow(/limits.maxToolCalls must be a whole number > 0/);
    expect(() => new Assistant({ chat, limits: { maxRunMs: -1 } })).toThrow(/limits.maxRunMs must be a number > 0/);
    expect(() => new Assistant({ chat, limits: { maxDuration: 3e6 } })).toThrow(/at most 2592000/);
    expect(() => new Assistant({ chat, scenario: 'x' as Loose })).toThrow(/scenario must be a scenario object or null/);
    expect(() => new Assistant({ chat, onChnage: () => {} } as Loose)).toThrow(/unknown option "onChnage"/);
    expect(new Assistant({ chat }).limits).toEqual(DEFAULT_ASSISTANT_LIMITS);
  });

  it('keeps its own copies: the host and the model cannot change the page scenario behind its back', async () => {
    const s = line();
    const sent = line(2);
    const a = new Assistant({ chat: scriptedChat([call('apply_scenario', { scenario: sent, summary: 'two' }), { text: 'ok' }]), scenario: s });
    s.nodes[2].capacity = 9;
    expect(a.state.scenario!.nodes[2]).toMatchObject({ capacity: 1 });
    await a.send('x');
    sent.nodes[2].capacity = 7;
    expect(a.accept().nodes[2]).toMatchObject({ capacity: 2 });
  });
});
