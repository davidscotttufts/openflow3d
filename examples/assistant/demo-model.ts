// A pretend model for the assistant example page: no network, no key. It
// follows a few fixed rules, so the page works out of the box; point the page
// at a real model (through the proxy) for real answers. It reads the page's
// scenario through the tools, as a real model does.
import type { ChatFunction, ChatMessage, ChatReply } from '../../src/assistant/index.js';

let n = 0;
const call = (name: string, args: Record<string, unknown> = {}): ChatReply => ({ toolCalls: [{ id: `demo-${++n}`, name, arguments: args }] });

/** The text of the last tool result of `name` in the current turn, parsed. */
function lastResult(messages: readonly ChatMessage[], name: string): Record<string, unknown> | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === 'user') return null;
    if (m.role === 'tool' && m.name === name) {
      try {
        return JSON.parse(m.content) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
  }
  return null;
}

const kpiText = (k: unknown) =>
  Object.entries((k ?? {}) as Record<string, number>)
    .map(([name, v]) => `${name}: ${Math.abs(v) < 1 ? `${Math.round(v * 100)}%` : Math.round(v)}`)
    .join(', ');

/** The pretend model. It understands "run", "check", "why"/"bottleneck" and "faster"/"add"/"more". */
export const demoModel: ChatFunction = (messages) => {
  const last = messages[messages.length - 1]!;
  const ask = [...messages].reverse().find((m) => m.role === 'user')!.content.toLowerCase();
  const wantsChange = /faster|add|more|second|improve|fix/.test(ask);
  if (last.role === 'user') {
    if (wantsChange || /why|bottleneck|slow/.test(ask)) return { text: 'Let me find what limits it.', ...call('explain_bottleneck') };
    if (/check/.test(ask)) return call('check_scenario');
    if (/run|kpi|how many|throughput/.test(ask)) return call('run_scenario');
    return { text: 'I am a pretend model with a few fixed rules. Try "run it", "check it", "why is it slow?" or "make it faster". Point the page at your own model for real answers.' };
  }
  const explained = lastResult(messages, 'explain_bottleneck');
  const proposed = lastResult(messages, 'apply_scenario');
  if (proposed) return { text: 'I have proposed the change. Look at what changes, then Accept or Reject it. Undo takes it back.' };
  if (last.role === 'tool' && last.name === 'explain_bottleneck' && explained) {
    if (!wantsChange) return { text: String(explained.explanation) };
    const top = (explained.bottlenecks as { id: string }[] | undefined)?.[0]?.id;
    return { text: `${String(explained.explanation)} I will read the scenario and add capacity at ${top ?? 'the busiest part'}.`, ...call('current_scenario') };
  }
  if (last.role === 'tool' && last.name === 'current_scenario') {
    const scenario = (lastResult(messages, 'current_scenario')?.scenario ?? null) as { nodes: { id: string; type: string; capacity?: number }[] } | null;
    const top = (lastResult(messages, 'explain_bottleneck')?.bottlenecks as { id: string }[] | undefined)?.[0]?.id;
    const node = scenario?.nodes.find((x) => x.id === top && x.type === 'station') ?? scenario?.nodes.find((x) => x.type === 'station');
    if (!scenario || !node) return { text: 'I found no station to give more capacity to.' };
    const changed = { ...scenario, nodes: scenario.nodes.map((x) => (x === node ? { ...x, capacity: (x.capacity ?? 1) + 1 } : x)) };
    return call('apply_scenario', { scenario: changed, summary: `One more place at ${node.id} (capacity ${node.capacity ?? 1} → ${(node.capacity ?? 1) + 1}).` });
  }
  const run = lastResult(messages, 'run_scenario');
  if (run) return { text: `Over ${String(run.simulated)} s: ${kpiText(run.kpis)}.` };
  const checked = lastResult(messages, 'check_scenario');
  if (checked) return { text: `The checks say "${String(checked.status)}". ${kpiText(checked.kpis)}.` };
  const failed = last.role === 'tool' && last.isError ? last.content : '';
  return { text: failed ? `That did not work: ${failed}` : 'Done.' };
};
