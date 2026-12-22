import type { JSX } from 'react';
import { type CSSProperties, type KeyboardEvent, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ScenarioChange } from '../../ai/diff.js';
import { button, muted as mutedStyle, panel, shown, v } from '../../react/styles.js';
import { Assistant, type AssistantEntry, type NoticeCode, type Proposal } from '../assistant.js';

/** Text of `<AssistantPanel>`, for translation. */
export interface AssistantPanelStrings {
  title: string;
  /** Accessible name of the conversation. */
  conversation: string;
  /** Label of the message box. */
  input: string;
  placeholder: string;
  send: string;
  stop: string;
  undo: string;
  accept: string;
  reject: string;
  you: string;
  assistant: string;
  /** Said while a turn runs. */
  working: string;
  /** Heading of a proposed change. */
  proposal: string;
  /** How many values change. */
  changes: (n: number) => string;
  /** A proposal when there was no scenario on the page. */
  newScenario: string;
  /** Column heads of the change table. */
  path: string;
  before: string;
  after: string;
  added: string;
  removed: string;
  /** A list whose order changes. */
  order: string;
  /** Rows not shown. */
  more: (n: number) => string;
  /** What became of a proposal. */
  status: Record<Proposal['status'], string>;
  /** A tool call, by name. */
  tool: (name: string) => string;
  running: string;
  failed: string;
  /** One line about a tool's result. */
  toolSummary: (name: string, result: unknown) => string;
  /** A notice (stopped, limits, errors, accepted, undone): `text` is the English one. */
  notice: (code: NoticeCode, text: string) => string;
  /** Said when a proposal comes in, for screen readers. */
  proposalReady: (summary: string) => string;
  /** Label of a tool call's details. */
  arguments: string;
  result: string;
}

const kpiLine = (kpis: unknown, n = 3): string =>
  kpis && typeof kpis === 'object'
    ? Object.entries(kpis as Record<string, unknown>)
        .slice(0, n)
        .map(([k, x]) => `${k} ${typeof x === 'number' ? +x.toPrecision(4) : String(x)}`)
        .join(', ')
    : '';

/** English, the default. */
export const defaultAssistantPanelStrings: AssistantPanelStrings = {
  title: 'Assistant',
  conversation: 'Conversation with the assistant',
  input: 'Message to the assistant',
  placeholder: 'Ask about the layout, or ask for a change… (Enter to send, Shift+Enter for a new line)',
  send: 'Send',
  stop: 'Stop',
  undo: 'Undo',
  accept: 'Accept',
  reject: 'Reject',
  you: 'You',
  assistant: 'Assistant',
  working: 'Working…',
  proposal: 'Proposed change',
  changes: (n) => (n === 1 ? '1 change' : `${n} changes`),
  newScenario: 'A new scenario (there was none on the page).',
  path: 'Where',
  before: 'Before',
  after: 'After',
  added: '(added)',
  removed: '(removed)',
  order: 'order',
  more: (n) => `and ${n} more`,
  status: { pending: 'Waiting for you', accepted: 'Applied', rejected: 'Not applied', replaced: 'Replaced by a later proposal', stale: 'Dropped: the scenario changed' },
  tool: (name) => name.replace(/_/g, ' '),
  running: 'running…',
  failed: 'failed',
  toolSummary: (name, r) => {
    const o = (r ?? {}) as Record<string, unknown>;
    switch (name) {
      case 'scenario_schema':
        return 'schema read';
      case 'validate_scenario':
        return o.valid ? 'valid' : `${Array.isArray(o.issues) ? o.issues.length : 0} problems`;
      case 'run_scenario':
        return kpiLine(o.kpis) || 'ran';
      case 'check_scenario':
        return `${String(o.status)}${kpiLine(o.kpis, 2) ? `: ${kpiLine(o.kpis, 2)}` : ''}`;
      case 'explain_bottleneck':
        return typeof o.explanation === 'string' ? o.explanation : '';
      case 'diff_scenarios':
        return defaultAssistantPanelStrings.changes(Number(o.changes) || 0);
      case 'current_scenario':
        return o.scenario === null ? 'no scenario yet' : `read ${String(o.scenario)}`;
      case 'apply_scenario':
        return `proposed, ${defaultAssistantPanelStrings.changes(Number(o.changes) || 0)}`;
      default:
        return '';
    }
  },
  notice: (_code, text) => text,
  proposalReady: (summary) => `Proposed change: ${summary}. Accept or reject it.`,
  arguments: 'Arguments',
  result: 'Result',
};

/** Props of `<AssistantPanel>`. */
export interface AssistantPanelProps {
  /** The assistant (`new Assistant({ chat, scenario, onChange })`). */
  assistant: Assistant;
  /** Light or dark colours. Default light. The kit's CSS variables (`--of3d-ink`, `--of3d-panel`, …) restyle either. */
  theme?: 'light' | 'dark';
  /** Text for translation (English by default). */
  strings?: Partial<AssistantPanelStrings>;
  /** Rows of a proposal's change table shown before "and n more". Default 40. */
  maxChangeRows?: number;
  className?: string;
  style?: CSSProperties;
}

const hidden: CSSProperties = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' };

/** A value in the change table: short JSON. */
function brief(x: unknown, max = 90): string {
  if (x === undefined) return '';
  let s: string;
  try {
    s = JSON.stringify(x) ?? String(x);
  } catch {
    s = String(x);
  }
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function pretty(x: unknown, max = 6000): string {
  let s: string;
  try {
    s = JSON.stringify(x, null, 2) ?? String(x);
  } catch {
    s = String(x);
  }
  return s.length > max ? `${s.slice(0, max)}\n…` : s;
}

/**
 * A chat panel for the assistant, to put beside a `<OpenFlowView>` or a
 * `<LayoutEditor>`. It shows the conversation, each tool call compactly (open
 * one for its arguments and result), and a proposed change as a table of what
 * changes, with Accept and Reject: nothing reaches the page until the user
 * accepts (the assistant's `onChange` then shows it). Undo takes the last
 * accepted change back, Stop ends a running turn. Keyboard: Enter sends,
 * Shift+Enter is a new line, Escape stops. Replies, proposals and notices are
 * read out by screen readers through a live region. Experimental.
 */
export function AssistantPanel(props: AssistantPanelProps): JSX.Element {
  const { assistant } = props;
  if (!(assistant instanceof Assistant)) throw new TypeError(`<AssistantPanel>: assistant must be an Assistant (new Assistant({ chat, ... })), got ${shown(assistant)}`);
  if (props.theme !== undefined && props.theme !== 'light' && props.theme !== 'dark') throw new RangeError(`<AssistantPanel>: theme must be 'light' or 'dark', got ${shown(props.theme)}`);
  const maxRows = props.maxChangeRows ?? 40;
  if (!(Number.isInteger(maxRows) && maxRows >= 0)) throw new RangeError(`<AssistantPanel>: maxChangeRows must be a whole number, 0 or more, got ${shown(props.maxChangeRows)}`);
  const t = useMemo(() => ({ ...defaultAssistantPanelStrings, ...props.strings, status: { ...defaultAssistantPanelStrings.status, ...props.strings?.status } }), [props.strings]);
  const state = useSyncExternalStore(
    (fn) => assistant.subscribe(fn),
    () => assistant.state,
    () => assistant.state,
  );
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const logRef = useRef<HTMLOListElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const uid = useId();

  const dark = props.theme === 'dark';
  const ink = dark ? 'var(--of3d-ink, #efefef)' : v.ink;
  const muted = dark ? 'var(--of3d-muted, #a3a3a3)' : v.muted;
  const line = dark ? 'var(--of3d-line, #3a3a3a)' : v.line;
  const surface = dark ? 'var(--of3d-panel, #191919)' : v.panel;
  const field = dark ? '#232323' : '#fff';
  const btn = (on = false): CSSProperties => (dark ? { ...button(on), background: on ? ink : 'transparent', color: on ? '#191919' : ink, borderColor: on ? ink : line } : button(on));
  const disabled: CSSProperties = { opacity: 0.5, cursor: 'default' };

  // What a screen reader hears: the newest reply, proposal or notice (not the user's own words or tool details).
  const announce = useMemo(() => {
    for (let i = state.entries.length - 1; i >= 0; i--) {
      const e = state.entries[i]!;
      if (e.kind === 'assistant') return e.text;
      if (e.kind === 'proposal') return e.proposal.status === 'pending' ? t.proposalReady(e.proposal.summary) : `${t.proposal}: ${t.status[e.proposal.status]}`;
      if (e.kind === 'notice') return t.notice(e.code, e.text);
      if (e.kind === 'user') return state.busy ? t.working : '';
    }
    return '';
  }, [state.entries, state.busy, t]);

  useEffect(() => {
    const el = logRef.current;
    if (el && typeof el.scrollTo === 'function') el.scrollTo({ top: el.scrollHeight });
  }, [state.entries.length]);

  const send = () => {
    const text = draft.trim();
    if (!text || state.busy) return;
    setDraft('');
    setError(null);
    assistant.send(text).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    } else if (e.key === 'Escape' && state.busy) {
      e.preventDefault();
      assistant.stop();
    }
  };
  const act = (fn: () => unknown) => () => {
    try {
      fn();
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    inputRef.current?.focus();
  };

  const changeRows = (changes: ScenarioChange[]) => {
    const rows = changes.slice(0, maxRows);
    return (
      <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: '0.92em', margin: '6px 0' }}>
        <caption style={{ ...hidden }}>{t.changes(changes.length)}</caption>
        <thead>
          <tr style={{ textAlign: 'left', color: muted }}>
            <th scope="col" style={{ fontWeight: 500, padding: '2px 4px' }}>{t.path}</th>
            <th scope="col" style={{ fontWeight: 500, padding: '2px 4px' }}>{t.before}</th>
            <th scope="col" style={{ fontWeight: 500, padding: '2px 4px' }}>{t.after}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c, i) => (
            <tr key={i} data-kind={c.kind} style={{ borderTop: `1px solid ${line}`, verticalAlign: 'top' }}>
              <th scope="row" style={{ fontWeight: 400, padding: '2px 4px', fontFamily: 'ui-monospace, monospace', wordBreak: 'break-all' }}>
                {c.path}
                {c.order ? ` (${t.order})` : ''}
              </th>
              <td style={{ padding: '2px 4px', wordBreak: 'break-all', color: c.kind === 'added' ? muted : undefined }}>{c.kind === 'added' ? t.added : brief(c.before)}</td>
              <td style={{ padding: '2px 4px', wordBreak: 'break-all', color: c.kind === 'removed' ? muted : undefined }}>{c.kind === 'removed' ? t.removed : brief(c.after)}</td>
            </tr>
          ))}
        </tbody>
        {changes.length > rows.length && (
          <tfoot>
            <tr>
              <td colSpan={3} style={{ padding: '2px 4px', color: muted }}>
                {t.more(changes.length - rows.length)}
              </td>
            </tr>
          </tfoot>
        )}
      </table>
    );
  };

  const entry = (e: AssistantEntry) => {
    switch (e.kind) {
      case 'user':
        return (
          <li key={e.id} data-kind="user" style={{ alignSelf: 'flex-end', maxWidth: '88%', background: dark ? '#2a2f36' : '#eef2f7', borderRadius: 8, padding: '6px 9px', whiteSpace: 'pre-wrap' }}>
            <span style={hidden}>{t.you}: </span>
            {e.text}
          </li>
        );
      case 'assistant':
        return (
          <li key={e.id} data-kind="assistant" style={{ whiteSpace: 'pre-wrap', maxWidth: '95%' }}>
            <span style={hidden}>{t.assistant}: </span>
            {e.text}
          </li>
        );
      case 'tool': {
        const summary = e.status === 'running' ? t.running : e.status === 'error' ? `${t.failed}: ${e.error ?? ''}` : t.toolSummary(e.name, e.result);
        return (
          <li key={e.id} data-kind="tool" data-status={e.status} style={{ fontSize: '0.92em', color: e.status === 'error' ? (dark ? '#ff9b8f' : '#b3261e') : muted }}>
            <details>
              <summary style={{ cursor: 'pointer', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                <span aria-hidden="true">⚙ </span>
                <strong style={{ fontWeight: 600 }}>{t.tool(e.name)}</strong> · {summary}
              </summary>
              <div style={{ color: ink }}>
                <div style={{ color: muted, marginTop: 4 }}>{t.arguments}</div>
                <pre style={{ margin: 0, maxHeight: 160, overflow: 'auto', fontSize: '0.9em', background: field, border: `1px solid ${line}`, borderRadius: 6, padding: 6 }}>{pretty(e.args)}</pre>
                {e.status !== 'running' && (
                  <>
                    <div style={{ color: muted, marginTop: 4 }}>{t.result}</div>
                    <pre style={{ margin: 0, maxHeight: 200, overflow: 'auto', fontSize: '0.9em', background: field, border: `1px solid ${line}`, borderRadius: 6, padding: 6, whiteSpace: 'pre-wrap' }}>
                      {e.status === 'error' ? e.error : pretty(e.result)}
                    </pre>
                  </>
                )}
              </div>
            </details>
          </li>
        );
      }
      case 'proposal': {
        const p = e.proposal;
        const pending = p.status === 'pending' && state.proposal?.id === p.id;
        const headId = `${uid}-proposal-${p.id}`;
        return (
          <li key={e.id} data-kind="proposal" data-status={p.status}>
            <section aria-labelledby={headId} style={{ border: `1px solid ${pending ? v.accent : line}`, borderRadius: 8, padding: '6px 9px' }}>
              <h3 id={headId} style={{ font: 'inherit', fontWeight: 600, margin: 0 }}>
                {t.proposal} <span style={{ fontWeight: 400, color: muted }}>· {p.before ? t.changes(p.changes.length) : t.newScenario}</span>
              </h3>
              <p style={{ margin: '4px 0' }}>{p.summary}</p>
              {p.before && p.changes.length > 0 && changeRows(p.changes)}
              {pending ? (
                <div role="group" aria-label={t.proposal} style={{ display: 'flex', gap: 6 }}>
                  <button type="button" style={btn(true)} onClick={act(() => assistant.accept())}>
                    {t.accept}
                  </button>
                  <button type="button" style={btn()} onClick={act(() => assistant.reject())}>
                    {t.reject}
                  </button>
                </div>
              ) : (
                <p style={{ margin: 0, color: muted }}>{t.status[p.status]}</p>
              )}
            </section>
          </li>
        );
      }
      case 'notice':
        return (
          <li key={e.id} data-kind="notice" data-code={e.code} style={{ ...mutedStyle, color: muted, fontStyle: 'italic', fontSize: '0.92em' }}>
            {t.notice(e.code, e.text)}
          </li>
        );
    }
  };

  const box: CSSProperties = {
    ...panel,
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    minHeight: 0,
    height: '100%',
    boxSizing: 'border-box',
    ...(dark && !props.className ? { background: surface, color: ink, borderColor: line } : {}),
    ...(props.className ? { font: v.font } : {}),
    ...props.style,
  };
  const empty = !draft.trim();
  return (
    <div className={props.className} style={props.className ? { ...props.style } : box} data-theme={dark ? 'dark' : 'light'} role="region" aria-label={t.title}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <h2 style={{ font: 'inherit', fontWeight: 600, margin: 0, flex: 1 }}>{t.title}</h2>
        <button type="button" style={{ ...btn(), ...(state.canUndo && !state.busy ? {} : disabled) }} disabled={!state.canUndo || state.busy} onClick={act(() => assistant.undo())}>
          {t.undo}
        </button>
      </div>
      <ol ref={logRef} aria-label={t.conversation} style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6, overflowY: 'auto', flex: 1, minHeight: 80 }}>
        {state.entries.map(entry)}
        {state.busy && (
          <li data-kind="working" style={{ color: muted }}>
            {t.working}
          </li>
        )}
      </ol>
      <div role="status" aria-live="polite" aria-atomic="true" style={hidden}>
        {announce}
      </div>
      {error && (
        <p role="alert" style={{ margin: 0, color: dark ? '#ff9b8f' : '#b3261e' }}>
          {error}
        </p>
      )}
      <form
        style={{ display: 'flex', gap: 6, alignItems: 'flex-end' }}
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <textarea
          ref={inputRef}
          aria-label={t.input}
          placeholder={t.placeholder}
          value={draft}
          rows={2}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKey}
          style={{ flex: 1, font: 'inherit', resize: 'vertical', minHeight: 38, background: field, color: ink, border: `1px solid ${line}`, borderRadius: 6, padding: '5px 7px' }}
        />
        {state.busy ? (
          <button type="button" style={btn(true)} onClick={() => assistant.stop()}>
            {t.stop}
          </button>
        ) : (
          <button type="submit" style={{ ...btn(true), ...(empty ? disabled : {}) }} disabled={empty}>
            {t.send}
          </button>
        )}
      </form>
    </div>
  );
}
