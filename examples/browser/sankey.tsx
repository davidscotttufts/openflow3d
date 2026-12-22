// Where loads went in the distribution centre: a Sankey diagram from the run's
// load histories, grouped by equipment, kind of equipment or zone.
import { StrictMode, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { runScenario } from '../../src/scenario/build.js';
import { type FlowGroupBy, flowSankey } from '../../src/data/index.js';
import { FlowSankey } from '../../src/react/index.js';
import { distributionCentreSpec } from '../scenarios/distribution-centre.js';

const DURATION = 3600;
// One hour of the example distribution centre, with every load's history kept.
const run = runScenario(distributionCentreSpec(), { seed: 1, duration: DURATION, recordHistory: true });
const zones = {
  'Goods in': ['in-dock', 'depal', 'in-belt'],
  Sorting: ['sorter', 'chute-1', 'chute-2', 'chute-3', 'chute-reject', 'reject'],
  Palletizing: ['pal-1', 'pal-2', 'pal-3'],
  'Goods out': ['forklifts', 'out-1', 'out-2', 'out-3'],
};
const loadKinds = [...new Set(run.sim.historyLog.map((r) => r.kind))].sort();

function App() {
  const [groupBy, setGroupBy] = useState<FlowGroupBy>('node');
  const [kind, setKind] = useState('');
  const [from, setFrom] = useState(0);
  const [threshold, setThreshold] = useState(0);
  const [dark, setDark] = useState(false);
  const flow = useMemo(
    () => flowSankey(run, { groupBy, zones, loadKinds: kind ? [kind] : undefined, from, threshold }),
    [groupBy, kind, from, threshold],
  );
  document.body.classList.toggle('dark', dark);
  return (
    <>
      <div className="bar">
        <label>
          Boxes
          <select value={groupBy} onChange={(e) => setGroupBy(e.target.value as FlowGroupBy)}>
            <option value="node">Each piece of equipment</option>
            <option value="kind">Kind of equipment</option>
            <option value="zone">Zone</option>
          </select>
        </label>
        <label>
          Loads
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">All</option>
            {loadKinds.map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </label>
        <label>
          From minute {Math.round(from / 60)}
          <input type="range" min={0} max={DURATION - 300} step={300} value={from} onChange={(e) => setFrom(Number(e.target.value))} />
        </label>
        <label>
          Fewer than {threshold} loads into “other”
          <input type="range" min={0} max={200} step={10} value={threshold} onChange={(e) => setThreshold(Number(e.target.value))} />
        </label>
        <label>
          <input type="checkbox" checked={dark} onChange={(e) => setDark(e.target.checked)} /> Dark
        </label>
      </div>
      <FlowSankey flow={flow} width={Math.min(1100, window.innerWidth - 60)} height={360} theme={dark ? 'dark' : 'light'} />
      <p>
        {flow.loads.toLocaleString()} loads, {flow.left.toLocaleString()} left the building. An invented site and invented figures: one hour of the
        example distribution centre. Tab to the diagram and use the arrow keys and Enter, or press Table.
      </p>
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
