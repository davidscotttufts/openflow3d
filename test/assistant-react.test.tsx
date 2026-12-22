// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Assistant, scriptedChat, type ChatReply } from '../src/assistant/index.js';
import { AssistantPanel } from '../src/assistant/react/index.js';
import { line } from './helpers/assistant.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
afterEach(cleanup);

const call = (name: string, args: unknown, id = `c-${name}`): ChatReply => ({ toolCalls: [{ id, name, arguments: args }] });
const box = () => screen.getByRole('textbox', { name: 'Message to the assistant' });
const type = (text: string) => {
  fireEvent.change(box(), { target: { value: text } });
  fireEvent.keyDown(box(), { key: 'Enter' });
};
const live = () => screen.getByRole('status');
const log = () => screen.getByRole('list', { name: 'Conversation with the assistant' });

/** An assistant that validates, runs and proposes a second packer. */
function setup(extra: ChatReply[] = []) {
  const onChange = vi.fn();
  const chat = scriptedChat([
    call('validate_scenario', {}),
    call('run_scenario', { duration: 1200 }),
    call('apply_scenario', { scenario: line(2), summary: 'Add a second packer.' }),
    { text: 'I propose a second packer.' },
    ...extra,
  ]);
  const assistant = new Assistant({ chat, scenario: line(), onChange });
  return { assistant, onChange, chat };
}

describe('<AssistantPanel>', () => {
  it('shows tool calls compactly and a proposal as a diff; nothing changes until Accept; then Undo', async () => {
    const { assistant, onChange } = setup();
    render(<AssistantPanel assistant={assistant} />);
    expect(screen.getByRole('region', { name: 'Assistant' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement).disabled).toBe(true);
    type('Can it pack faster?');
    await waitFor(() => expect(within(log()).getByText('I propose a second packer.')).toBeTruthy());
    // The user's words, then one line per tool call (open one for its arguments and result).
    expect(within(log()).getByText('Can it pack faster?')).toBeTruthy();
    const tools = [...log().querySelectorAll('[data-kind="tool"] summary')].map((s) => s.textContent);
    expect(tools[0]).toBe('⚙ validate scenario · valid');
    expect(tools[1]).toMatch(/^⚙ run scenario · Packed \/ h \d+/);
    expect(tools[2]).toBe('⚙ apply scenario · proposed, 1 change');
    // The proposal: a table of what changes, Accept and Reject.
    const proposal = screen.getByRole('region', { name: /Proposed change/ });
    expect(within(proposal).getByText('Add a second packer.')).toBeTruthy();
    const rows = within(within(proposal).getByRole('table')).getAllByRole('row').slice(1);
    expect(rows.map((r) => [...r.querySelectorAll('th, td')].map((c) => c.textContent))).toEqual([['nodes[id=pack].capacity', '1', '2']]);
    expect(live().textContent).toBe('I propose a second packer.');
    // Not applied yet.
    expect(onChange).not.toHaveBeenCalled();
    expect(assistant.state.scenario).toEqual(line());
    fireEvent.click(within(proposal).getByRole('button', { name: 'Accept' }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]![0].nodes[2].capacity).toBe(2);
    expect(within(screen.getByRole('region', { name: /Proposed change/ })).getByText('Applied')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: /Proposed change/ })).queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(live().textContent).toBe('Applied: Add a second packer.');
    expect(document.activeElement).toBe(box());
    const undo = screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement;
    expect(undo.disabled).toBe(false);
    fireEvent.click(undo);
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange.mock.calls[1]).toEqual([line(), 'undo']);
    expect(undo.disabled).toBe(true);
    expect(live().textContent).toBe('Undone.');
  });

  it('Reject leaves the page as it is', async () => {
    const { assistant, onChange } = setup();
    render(<AssistantPanel assistant={assistant} />);
    type('go');
    const reject = await screen.findByRole('button', { name: 'Reject' });
    fireEvent.click(reject);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText('Not applied', { selector: 'p' })).toBeTruthy();
    expect(assistant.state.scenario).toEqual(line());
  });

  it('Enter sends, Shift+Enter does not, Escape and the Stop button stop', async () => {
    const chat = scriptedChat([{ text: 'late' }, { text: 'late' }], { delayMs: 10_000 });
    const assistant = new Assistant({ chat });
    render(<AssistantPanel assistant={assistant} />);
    fireEvent.change(box(), { target: { value: 'hello' } });
    fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true });
    expect(chat.calls).toBe(0);
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(await screen.findByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(within(log()).getByText('Working…')).toBeTruthy();
    expect((box() as HTMLTextAreaElement).value).toBe('');
    fireEvent.keyDown(box(), { key: 'Escape' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy());
    expect(live().textContent).toBe('Stopped.');
    type('again');
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(assistant.state.busy).toBe(false));
    expect(within(log()).getAllByText('Stopped.')).toHaveLength(2);
  });

  it('shows failed tool calls with their error, and opens a call for its details', async () => {
    const assistant = new Assistant({ chat: scriptedChat([call('run_scenario', { duration: 99_999 }), { text: 'Too long.' }]), scenario: line() });
    render(<AssistantPanel assistant={assistant} />);
    type('run a long one');
    await within(log()).findByText('Too long.');
    const tool = document.querySelector('[data-kind="tool"]')!;
    expect(tool.getAttribute('data-status')).toBe('error');
    expect(tool.querySelector('summary')!.textContent).toMatch(/run scenario · failed: limit: The run \(99999 s\) is over/);
    expect(tool.querySelector('pre')!.textContent).toBe('{\n  "duration": 99999\n}');
  });

  it('takes other words and a dark theme', async () => {
    const { assistant } = setup();
    render(
      <AssistantPanel
        assistant={assistant}
        theme="dark"
        strings={{ title: 'Assistent', input: 'Nachricht', send: 'Senden', accept: 'Übernehmen', reject: 'Verwerfen', undo: 'Rückgängig', proposal: 'Vorschlag', changes: (n) => `${n} Änderung(en)`, status: { accepted: 'Übernommen' } as Loose }}
      />,
    );
    const region = screen.getByRole('region', { name: 'Assistent' });
    expect(region.getAttribute('data-theme')).toBe('dark');
    fireEvent.change(screen.getByRole('textbox', { name: 'Nachricht' }), { target: { value: 'los' } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Übernehmen' }));
    expect(screen.getByText('Übernommen')).toBeTruthy();
    expect(screen.getByText('· 1 Änderung(en)')).toBeTruthy();
  });

  it('follows the assistant when it is driven from outside the panel', async () => {
    const { assistant } = setup();
    render(<AssistantPanel assistant={assistant} />);
    await act(async () => {
      await assistant.send('from code');
    });
    expect(screen.getByRole('button', { name: 'Accept' })).toBeTruthy();
    act(() => assistant.setScenario(line(1, 60)));
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(screen.getByText('Dropped: the scenario changed')).toBeTruthy();
  });

  it('checks its props', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<AssistantPanel assistant={{} as Loose} />)).toThrow(/assistant must be an Assistant/);
    expect(() => render(<AssistantPanel assistant={setup().assistant} theme={'blue' as Loose} />)).toThrow(/theme must be 'light' or 'dark'/);
    expect(() => render(<AssistantPanel assistant={setup().assistant} maxChangeRows={-1} />)).toThrow(/maxChangeRows must be a whole number/);
    quiet.mockRestore();
  });
});
