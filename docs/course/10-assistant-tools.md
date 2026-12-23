# Lesson 10: The assistant tools

**Goal:** let an AI assistant validate, run and explain scenarios with the
same tools you used in lessons 1–6, and keep a person in charge of changes.

Two ways in:

- **`openflow3d-mcp`**, an MCP server for Claude, Copilot and other assistants:
  `claude mcp add openflow3d -- npx -y -p openflow3d@latest openflow3d-mcp`.
  Its tools include `validate_scenario`, `run_scenario`, `check_scenario`,
  `compare_scenarios`, `size_line`, `prove_scenario` and `delay_impact`
  ([AI assistants](../ai.md)).
- **The assistant panel** (`openflow3d/assistant`) beside a 3D view in your
  own page, with a model behind a proxy you run ([assistant panel](../assistant.md)).

Both answer with the engine's figures, never the model's guesses.

## Call a tool yourself

The panel's tools are plain functions; here two of them are called directly,
as an assistant would:

```ts run
import { Assistant, runSimulationTool, scriptedChat } from 'openflow3d/assistant';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const cookbook = (name: string) => JSON.parse(readFileSync(`docs/cookbook/${name}.json`, 'utf8'));

const limits = { maxDuration: 86_400, maxRunMs: 30_000 };
const line = cookbook('stations-along-line');
const why = runSimulationTool('explain_bottleneck', { scenario: line }, limits) as { explanation: string; busiest: { id: string; busy: number }[] };
console.log(why.explanation);
// pack2 was the bottleneck 73% of the time (73% alone), 90% busy. Next: pack3 …
const check = runSimulationTool('check_scenario', { scenario: line }, limits) as { status: string };
console.log(check.status); // pass
if (why.busiest[0]?.id !== 'pack2') throw new Error('expected pack2');
```

## Proposals wait for a person

In the panel, a change the assistant proposes is shown, not applied, until a
person accepts it; and it can be undone. `scriptedChat` stands in for a model
here (no network, no key):

```ts run
const chat = scriptedChat([
  { toolCalls: [{ id: '1', name: 'check_scenario', arguments: { scenario: line } }] },
  { toolCalls: [{ id: '2', name: 'apply_scenario', arguments: { scenario: line, summary: 'Three pack stations along a line.' } }] },
  { text: 'Here is the line. Accept it to see it.' },
]);
let shown: unknown = null;
const assistant = new Assistant({ chat, onChange: (s) => (shown = s) });
const turn = await assistant.send('Show me three pack stations along a line.');
console.log(turn.end, turn.toolCalls, shown === null); // done 2 true: proposed, not applied
assistant.accept();
console.log(shown !== null); // true
if (shown === null) throw new Error('accept applies the proposal');
```

## Exercise

Ask `explain_bottleneck` about the [crew-stations](../cookbook/crew-stations.json)
pattern (two stations, one walking operator). What is the busiest part, and how busy?

<details>
<summary>Answer</summary>

**The operator, `crew/person/0`, busy 69% of the time**: the one person
walking between the two stations, not either station, limits the peaks. The
explanation adds that no other part shares the role, so a second operator would
raise what the cell can take until something else fills up. Check it:

```ts run
const crew = runSimulationTool('explain_bottleneck', { scenario: cookbook('crew-stations') }, limits) as { explanation: string; busiest: { id: string; busy: number }[] };
console.log(crew.busiest[0], crew.explanation); // { id: 'crew/person/0', busy: 0.694 } …
if (crew.busiest[0]?.id !== 'crew/person/0' || crew.busiest[0].busy !== 0.694) throw new Error('expected the operator at 0.694');
```

</details>

Read more: [AI assistants (MCP)](../ai.md), [assistant panel](../assistant.md),
[coding agents](../agents-harness.md).

Next: [the certification quiz](quiz.md)
