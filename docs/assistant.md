# Assistant panel

`openflow3d/assistant` is an assistant that works on the scenario shown on a page. The user asks in plain words ("why is packing slow?", "add a second packer"); a language model answers, using the same simulation tools as the MCP server ([ai.md](ai.md)): it reads the scenario format, validates, runs, checks, finds the bottleneck and compares scenarios. When it wants to change what is on the page, it proposes a whole new scenario. The user sees what would change and accepts or rejects it. **Nothing is applied without the user's accept**, and Undo takes an accepted change back. **Experimental (v1.x).**

`<AssistantPanel>` in `openflow3d/assistant/react` is the chat panel for React 18 and 19. Put it beside an `<OpenFlowView>` or a `<LayoutEditor>` ([editor.md](editor.md)).

**openflow3d calls no model and holds no key.** You give the assistant your own `chat` function, which calls the model you choose: a hosted API through a server proxy of your own, or a model server on your machine. The library has no SDK dependency. Two example adapters and a small proxy are below and in `examples/assistant/`.

## How it works

```
user ──► Assistant.send(text)
            │  chat(messages, tools) ──► your model
            │  ◄── { text?, toolCalls? }
            │  each tool call: run on a copy of the scenario, answer to the model
            │  apply_scenario ──► a Proposal (waits for the user)
            ▼
         { text, end }          user: Accept ──► onChange(scenario) ──► your view
```

The loop runs with no DOM: in a page, a worker or Node.

## The tools

| Tool | Does | Like the MCP tool |
|---|---|---|
| `scenario_schema` | the JSON Schema of scenario files, with a description, unit and default on every property when `maxResultChars` lets its 66,000 characters through (else without them, 39,000) | yes |
| `validate_scenario` | problems with JSON paths and "did you mean" | yes |
| `run_scenario` | KPIs, counters, busiest parts | yes, with short limits |
| `check_scenario` | conservation, Little's law, keeping up, reached sinks, and the run's `kpis` | yes |
| `explain_bottleneck` | what limits throughput and what comes next | yes |
| `diff_scenarios` | what changed between two scenarios | yes |
| `current_scenario` | the scenario on the page | page only |
| `apply_scenario` | proposes a new scenario to the user | page only |

The six simulation tools give the same results as the MCP server's tools of the same name (a test runs both on the same scenarios and compares them). The MCP handlers read files and run in Node worker threads, so they can't run in a page; these call the library directly, with the same steps. They take scenarios inline, with no `path` and no operations file; for a site with one, `explainBottleneck(scenario, operations, options)` in `openflow3d/operations` gives what the server's explain_bottleneck gives with `operations`. A tool given no scenario uses the one on the page (a copy: no tool changes the page's scenario). Arguments are checked, and a misspelt or wrong one is answered to the model with the problem, as is any malformed tool call (unknown tool, arguments that are not JSON): the model can fix it, and nothing is thrown.

## Limits

| Limit | Default | What happens |
|---|---|---|
| `maxToolCalls` | 8 per turn | further calls are answered "not run"; the model gets one more call, without tools, to answer |
| `maxDuration` | 14,400 simulated s (4 hours) | a longer run is refused with the limit in the message |
| `maxRunMs` | 10,000 ms wall clock per tool call | the run is stopped and the model told it is too slow |
| `maxChatMs` | 120,000 ms per model call | the call is aborted and the turn ends |
| `maxResultChars` | 40,000 | a longer tool result is cut (`scenario_schema` is given without its descriptions instead; 65,000 lets them through) |

`stop()` (the Stop button, or Escape in the panel) ends a running turn: the model call is aborted, and no further tool runs. Tool calls already asked for are answered "Stopped by the user." so the conversation stays valid for the next turn.

By default the tools run in the page's own thread: the wall-clock limit is checked between simulation steps, and the page waits while a tool runs. For a hard limit that never blocks the page, run them in a worker with `workerToolRunner`. A call over its limit, or stopped, ends the worker at once; the next call starts a new one.

<!-- ts-prelude
import type { ScenarioSpec } from 'openflow3d';
import type { AssistantTool, ChatFunction, ChatMessage, ChatReply } from 'openflow3d/assistant';
declare const chat: ChatFunction;
declare const scenario: ScenarioSpec;
declare const url: string, model: string;
declare function openAiCompatibleChat(o: { url: string; model: string }): ChatFunction;
-->

```ts
// tools-worker.ts, bundled as its own file
import { serveAssistantTools } from 'openflow3d/assistant';
serveAssistantTools();
```

```ts
import { Assistant, workerToolRunner } from 'openflow3d/assistant';
const runner = workerToolRunner(() => new Worker(new URL('./tools-worker.ts', import.meta.url), { type: 'module' }));
const assistant = new Assistant({ chat, scenario, runner });
```

In Node, `nodeWorker(file)` from `openflow3d/worker` makes the workers.

## A conversation, without a model

`scriptedChat` is a fake model that answers from a script: for tests and demos. Here it builds a small line, checks it, proposes it, and the "user" accepts:

```ts run
import { Assistant, scriptedChat } from 'openflow3d/assistant';

// An invented line: cartons along a belt to one pack station.
const line = (capacity: number) => ({
  version: 1 as const,
  name: 'Pack line',
  seed: 1,
  duration: 1800,
  nodes: [
    { type: 'source' as const, id: 'in', output: 'belt', rate: 120, load: { kind: 'carton', length: 0.6, width: 0.4, height: 0.3, dest: 'pack' } },
    { type: 'track' as const, id: 'belt', path: { start: [0, 0.8, 0] as [number, number, number], segments: [{ to: [8, 0.8, 0] as [number, number, number] }] }, speed: 1, exits: ['pack'] },
    { type: 'station' as const, id: 'pack', position: [8.6, 0.8, 0] as [number, number, number], capacity, processTime: { uniform: [30, 40] as [number, number] }, output: 'out' },
    { type: 'sink' as const, id: 'out' },
  ],
  kpis: [{ name: 'Packed / h', rate: 'out.consumed' }],
});

const chat = scriptedChat([
  { toolCalls: [{ id: '1', name: 'check_scenario', arguments: { scenario: line(1) } }] },
  { toolCalls: [{ id: '2', name: 'apply_scenario', arguments: { scenario: line(1), summary: 'A belt and one pack station.' } }] },
  { text: 'Here is a small pack line. Accept it to see it.' },
]);
let shown: unknown = null;
const assistant = new Assistant({ chat, onChange: (s) => (shown = s) });

const turn = await assistant.send('Build me a small pack line.');
console.log(turn.end, turn.toolCalls, turn.text); // done 2 Here is a small pack line. …
if (shown !== null || !assistant.state.proposal) throw new Error('nothing may change before accept');
assistant.accept();
if (shown === null || !assistant.state.canUndo) throw new Error('accept shows it');
assistant.undo();
console.log(assistant.state.scenario); // null: back to before
```

## The panel

```tsx
import { useMemo, useState } from 'react';
import { Assistant, type ChatFunction } from 'openflow3d/assistant';
import { AssistantPanel } from 'openflow3d/assistant/react';
import { OpenFlowView } from 'openflow3d/react';
import { Simulation, buildScenario, type ScenarioSpec } from 'openflow3d';

function Page({ start, chat }: { start: ScenarioSpec; chat: ChatFunction }) {
  const [scenario, setScenario] = useState(start);
  const sim = useMemo(() => {
    const s = new Simulation({ seed: scenario.seed });
    buildScenario(s, scenario);
    return s;
  }, [scenario]);
  const assistant = useMemo(() => new Assistant({ chat, scenario: start, onChange: (s) => s && setScenario(s) }), [chat]);
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 380px', height: '100vh' }}>
      <OpenFlowView source={sim} />
      <AssistantPanel assistant={assistant} theme="light" />
    </div>
  );
}
```

The panel shows the conversation, each tool call on one line (open it for its arguments and result), and a proposal as a table of the values that change, with Accept and Reject. Accept calls `onChange` with the new scenario; Undo calls it with the one before. If the scenario changes on the page some other way (the user edits it in the layout editor), call `assistant.setScenario(s)`: a waiting proposal no longer fits and is dropped, and the model is told to read the scenario again.

- **Keyboard:** Enter sends, Shift+Enter is a new line, Escape stops a turn. Every control is a button or a field with a name.
- **Screen readers:** the newest reply, proposal or notice is read out through a polite live region; the user's own words and tool details are not.
- **Translation:** every text is in `strings` (`defaultAssistantPanelStrings` is English), including the one-line tool summaries and the notices (by `code`).
- **Light and dark:** `theme="dark"`, and the kit's CSS variables (`--of3d-ink`, `--of3d-panel`, `--of3d-line`, `--of3d-accent`, `--of3d-font`) restyle either. With `className`, the panel takes your class instead of its own box style.

## Your model: the chat function

```ts
type ChatFunction = (messages: readonly ChatMessage[], tools: readonly AssistantTool[], ctx: { signal: AbortSignal }) => ChatReply | Promise<ChatReply>;
// ChatReply: { text?: string; toolCalls?: { id: string; name: string; arguments: unknown }[]; raw?: unknown }
```

`messages` are `system`, `user`, `assistant` (with `toolCalls`) and `tool` (with `toolCallId`, `isError`) messages. `tools` have a name, a description and a JSON Schema of their arguments; it is empty when the tool-call limit has been reached, so leave the tools out of the request then. `arguments` may be an object or its JSON text. Honour `signal`. `raw` is kept with the assistant message and given back on later calls, for APIs that need a reply's parts sent back unchanged.

### Where the key goes

**A key typed into a page is visible to that browser**: to its scripts, its extensions and anyone with its developer tools. Use one only for yourself, on your own machine. For anyone else, keep the key on a server: run a proxy that adds the key, and give the page the proxy's URL and no key. `examples/assistant/proxy.mjs` is a small one, with the Node standard library only:

```sh
OF3D_PROXY_UPSTREAM=https://api.example.com/v1 \
OF3D_PROXY_KEY=... \
OF3D_PROXY_ORIGIN=http://127.0.0.1:8080 \
node examples/assistant/proxy.mjs          # listens on http://127.0.0.1:8787
```

It listens on 127.0.0.1 only, takes POST on one path (`/v1/chat/completions`, or `/v1/messages` with `OF3D_PROXY_STYLE=anthropic`) from one page origin, never passes on a key the page sends, refuses bodies over 2 MB, and can limit the models a page may ask for (`OF3D_PROXY_MODELS`). It is an example to adapt: put it behind your own sign-in before anyone else can reach it, since whoever can call it spends from your key.

### Adapter 1: an OpenAI- or Anthropic-compatible HTTP endpoint

`examples/assistant/adapters.ts` (copy it into your app; it uses only `fetch`):

```ts no-check
import { openAiCompatibleChat, anthropicChat } from './adapters.js';

// Through the proxy: no key in the page.
const chat = openAiCompatibleChat({ url: 'http://127.0.0.1:8787/v1', model: 'your-model' });
// Or an Anthropic-compatible endpoint (the proxy with OF3D_PROXY_STYLE=anthropic):
const chat2 = anthropicChat({ url: 'http://127.0.0.1:8787', model: 'claude-opus-5-5' });
```

The heart of the OpenAI-compatible one, to show the shape:

```ts
const chat: ChatFunction = async (messages, tools, { signal }) => {
  const res = await fetch(`${url}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal,
    body: JSON.stringify({
      model,
      messages: messages.map((m) =>
        m.role === 'assistant' ? { role: 'assistant', content: m.content || null, ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments ?? {}) } })) } : {}) }
        : m.role === 'tool' ? { role: 'tool', tool_call_id: m.toolCallId, content: m.content }
        : { role: m.role, content: m.content }),
      ...(tools.length ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
    }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  const message: { content?: string; tool_calls?: { id: string; function: { name: string; arguments: string } }[] } = (await res.json()).choices[0].message;
  return { text: message.content ?? '', toolCalls: (message.tool_calls ?? []).map((c) => ({ id: c.id, name: c.function.name, arguments: c.function.arguments })) };
};
```

`anthropicChat` sends the system message apart, tool results as `tool_result` blocks in a user message, the `anthropic-version` header, and each reply's content blocks back unchanged (through `raw`). Given a `key` it sends it as `x-api-key` with the header that allows a call straight from a browser; with the proxy, leave the key out.

### Adapter 2: a model server on your machine

Most local model servers offer an OpenAI-compatible endpoint, so the same adapter works, with no key and no proxy:

```ts
const chat = openAiCompatibleChat({ url: 'http://127.0.0.1:11434/v1', model: 'your-local-model' });
```

The server must allow the page's origin (CORS); see its own documentation. Smaller models follow tool schemas less well: the assistant answers their mistakes as errors they can fix, and the limits keep a confused model from running on.

## The example page

`examples/browser/assistant.html` (`npm run demo` builds it into `site/assistant.html`) shows a 3D view of an invented pack line with the panel beside it. It uses a pretend model (`examples/assistant/demo-model.ts`) with a few fixed rules, so it works with no network and no key: try "run it", "why is it slow?" or "make it faster", then Accept and Undo. To use a real model, start the proxy, enter its URL and a model name, and press Use.

## Not here (yet)

- Operations files (`openflow3d/operations`), sweeps, optimisation and proofs: use the MCP server for those.
- Streaming replies: the chat function returns whole replies.
- Saving a conversation: `assistant.messages` is the conversation as JSON, to keep if you want it.
