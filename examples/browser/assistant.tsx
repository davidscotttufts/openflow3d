// The assistant panel beside a 3D view. By default it talks to a pretend model
// (examples/assistant/demo-model.ts) that needs no network and no key. To use a
// real model, run the proxy (examples/assistant/proxy.mjs), which holds the key,
// and give its URL below: the page never sees the key.
import { StrictMode, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { anthropicChat, openAiCompatibleChat } from '../assistant/adapters.js';
import { demoModel } from '../assistant/demo-model.js';
import { Assistant, type ChatFunction } from '../../src/assistant/index.js';
import { AssistantPanel } from '../../src/assistant/react/index.js';
import { Simulation, buildScenario, type ScenarioSpec } from '../../src/core/index.js';
import { ControlBar, OpenFlowView } from '../../src/react/index.js';

/** An invented pack line: cartons along a belt to one pack station, which can't keep up. */
const start: ScenarioSpec = {
  version: 1,
  name: 'Pack line',
  seed: 1,
  duration: 3600,
  nodes: [
    { type: 'source', id: 'in', output: 'belt', rate: 150, load: { kind: 'carton', length: 0.6, width: 0.4, height: 0.3, dest: 'pack' } },
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ to: [8, 0.8, 0] }] }, speed: 1, exits: ['pack'] },
    { type: 'station', id: 'pack', position: [8.6, 0.8, 0], capacity: 1, processTime: { uniform: [30, 40] }, output: 'out' },
    { type: 'sink', id: 'out', position: [10, 0.8, 0] },
  ],
  kpis: [
    { name: 'Packed / h', rate: 'out.consumed' },
    { name: 'Pack busy', utilisation: 'pack' },
  ],
} as ScenarioSpec;

function simulate(spec: ScenarioSpec): Simulation {
  const sim = new Simulation({ seed: spec.seed, dt: spec.dt });
  buildScenario(sim, spec);
  return sim;
}

type Model = { kind: 'demo' } | { kind: 'openai' | 'anthropic'; url: string; model: string };

function App() {
  const [scenario, setScenario] = useState<ScenarioSpec>(start);
  const [model, setModel] = useState<Model>({ kind: 'demo' });
  const [dark, setDark] = useState(false);
  const source = useMemo(() => simulate(scenario), [scenario]);
  // A new assistant when the model changes; it starts from the scenario on the page.
  const assistant = useMemo(() => {
    const chat: ChatFunction = model.kind === 'demo' ? demoModel : model.kind === 'openai' ? openAiCompatibleChat({ url: model.url, model: model.model }) : anthropicChat({ url: model.url, model: model.model });
    return new Assistant({ chat, scenario, onChange: (s) => s && setScenario(s) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model]);
  useEffect(() => {
    (window as unknown as { assistant: Assistant }).assistant = assistant;
  }, [assistant]);
  const [url, setUrl] = useState('http://127.0.0.1:8787/v1');
  const [name, setName] = useState('');
  const [style, setStyle] = useState<'openai' | 'anthropic'>('openai');
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr minmax(320px, 420px)', height: '100%', background: dark ? '#111' : '#e8ebef' }}>
      <OpenFlowView source={source} speed={10} style={{ height: '100%' }}>
        <ControlBar restart style={{ position: 'absolute', top: 12, left: 12 }} />
      </OpenFlowView>
      <div style={{ display: 'grid', gridTemplateRows: 'auto 1fr', gap: 6, padding: 6, minHeight: 0, color: dark ? '#eee' : '#111' }}>
        <form
          aria-label="Model"
          style={{ display: 'grid', gap: 4 }}
          onSubmit={(e) => {
            e.preventDefault();
            setModel(name.trim() ? { kind: style, url: url.trim(), model: name.trim() } : { kind: 'demo' });
          }}
        >
          <div>
            Model: <strong>{model.kind === 'demo' ? 'pretend model (no network)' : `${model.model} via ${model.url}`}</strong>
          </div>
          <label>
            Proxy URL <input value={url} onChange={(e) => setUrl(e.target.value)} style={{ width: '100%' }} />
          </label>
          <div style={{ display: 'flex', gap: 6 }}>
            <label style={{ flex: 1 }}>
              Model name <input value={name} placeholder="empty: pretend model" onChange={(e) => setName(e.target.value)} style={{ width: '100%' }} />
            </label>
            <label>
              API{' '}
              <select value={style} onChange={(e) => setStyle(e.target.value as 'openai' | 'anthropic')}>
                <option value="openai">OpenAI-compatible</option>
                <option value="anthropic">Anthropic-compatible</option>
              </select>
            </label>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="submit">Use</button>
            <button type="button" onClick={() => setDark(!dark)} aria-pressed={dark}>
              Dark
            </button>
          </div>
        </form>
        <AssistantPanel assistant={assistant} theme={dark ? 'dark' : 'light'} />
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
