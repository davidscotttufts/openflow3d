import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ControlBar, KpiPanel, LoadInspector, OpenFlowView, ScenarioSliders, useScenario } from '../../src/react/index.js';
import { goodsToPerson } from '../scenarios/goods-to-person.js';

const pct = (x: number) => `${Math.round(x * 100)}%`;

function App() {
  const scenario = useScenario(
    (sim, v) => goodsToPerson(sim, { stations: v.stations, levels: v.levels, perStation: v.perStation }),
    { stations: 3, levels: 8, perStation: 3 },
    { seed: 7 },
  );
  const [selected, setSelected] = useState<number | null>(null);
  const ctx = () => scenario.timeline.context;
  return (
    <OpenFlowView source={scenario.timeline} speed={10} onReady={(v) => ((window as unknown as { view: unknown }).view = v)} onSelect={(l) => setSelected(l?.id ?? null)} style={{ position: 'fixed', inset: 0 }}>
      <ControlBar restart style={{ position: 'absolute', top: 12, left: 12 }} />
      <KpiPanel
        style={{ position: 'absolute', top: 70, left: 12 }}
        sampleEvery={30}
        kpis={[
          { label: 'Lines / hour', value: (s) => s.metrics.ratePerHour('release.lines', s.time, 900), chart: true },
          { label: 'Totes moving', value: (s) => s.loadCount - ctx().aisle.stored },
          { label: 'Lift out busy', value: () => ctx().aisle.liftUtilisation(1), format: pct },
          ...Array.from({ length: scenario.values.stations ?? 3 }, (_, i) => ({
            label: `pick${i + 1} busy`,
            value: () => ctx().stations[i]?.utilisation() ?? 0,
            format: pct,
          })),
        ]}
      />
      <div style={{ position: 'absolute', top: 70, right: 12, display: 'grid', gap: 12, width: 280 }}>
        <ScenarioSliders
          title="Scenario"
          params={[
            { key: 'stations', label: 'Pick stations', min: 1, max: 6 },
            { key: 'levels', label: 'Storage levels', min: 4, max: 16 },
            { key: 'perStation', label: 'Totes released per station', min: 1, max: 6 },
          ]}
          values={scenario.values}
          onChange={scenario.set}
        />
        <LoadInspector style={{ width: 'auto' }} />
      </div>
      <span hidden>{selected}</span>
    </OpenFlowView>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
