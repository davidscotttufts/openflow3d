// Energy and CO₂ of the example distribution centre (openflow3d/energy):
// energyRange runs it at the low, default and high figures for a band; the
// forklift fleet can count as a generic vehicle, battery forklifts or small
// robots (fleetKinds); a run with recordStates shows the forklifts' states in
// a Gantt chart. Every figure is an assumption. `npm run demo` builds it into
// site/energy.html.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulation, buildScenario, recordStates, type StateLog } from '../../src/core/index.js';
import { type EnergyRange, type VehicleEnergyKind, energyRange } from '../../src/energy/index.js';
import { GanttChart } from '../../src/react/index.js';
import scenario from '../scenarios/distribution-centre.json';
import { fillTable, legendList, lineChart, yieldToPage } from './mini-chart.js';

const DURATION = 1800;
const INTERVAL = 300;
const kindSel = document.getElementById('kind') as HTMLSelectElement;
const carbonSel = document.getElementById('carbon') as HTMLSelectElement;
const status = document.getElementById('status')!;
const gantt = createRoot(document.getElementById('gantt')!);
const mm = (t: number) => `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}`;

/** The forklifts' states over the same run (the meter doesn't change the run, so these are its states). */
function forkliftStates(): StateLog {
  const sim = new Simulation({ seed: scenario.seed, dt: (scenario as { dt?: number }).dt });
  buildScenario(sim, scenario);
  const rec = recordStates(sim, { nodes: ['forklifts'] });
  sim.run(DURATION);
  return rec.log();
}

function kpi(value: string, label: string): HTMLElement {
  const d = document.createElement('div');
  d.className = 'kpi';
  const b = document.createElement('b');
  b.textContent = value;
  const s = document.createElement('span');
  s.textContent = label;
  d.append(b, s);
  return d;
}

function show(r: EnergyRange, carbon: number): void {
  const [lo, mid, hi] = [r.low.report, r.default.report, r.high.report];
  const band = (a: number, b: number, c: number, d = 1) => `${b.toFixed(d)} (${a.toFixed(d)}–${c.toFixed(d)})`;
  document.getElementById('kpis')!.replaceChildren(
    kpi(`${band(lo.kWh, mid.kWh, hi.kWh)}`, `kWh in ${DURATION / 60} minutes: default (low–high)`),
    kpi(`${band(lo.co2!.kg, mid.co2!.kg, hi.co2!.kg)}`, `kg CO₂ at ${carbon} g/kWh`),
    kpi(mid.kWhPerLoad === null ? '–' : `${band(lo.kWhPerLoad! * 1000, mid.kWhPerLoad * 1000, hi.kWhPerLoad! * 1000, 0)}`, `Wh per case sorted (${mid.loads ?? 0} cases)`),
    kpi(`${mid.peak ? mid.peak.kW.toFixed(1) : '–'} kW`, `peak 5-minute power${mid.peak ? `, minutes ${mid.peak.from / 60}–${mid.peak.to / 60}` : ''}`),
    kpi(`${Math.round(mid.standbyShare * 100)}%`, 'of the energy used while nothing was being done'),
  );
  const pts = (rep: typeof mid) => rep.curve.map((p) => [(p.from + p.to) / 2 / 60, p.kW] as [number, number]);
  const legend = lineChart(document.getElementById('curve') as unknown as SVGSVGElement, [{ name: 'default figures', points: pts(mid), dots: true, title: (i) => `${mid.curve[i]!.kW.toFixed(2)} kW` }], {
    xLabel: 'minutes',
    yLabel: 'kW',
    band: { name: 'low to high figures', points: mid.curve.map((p, i) => [(p.from + p.to) / 2 / 60, lo.curve[i]?.kW ?? p.kW, hi.curve[i]?.kW ?? p.kW]) },
  });
  legendList(document.getElementById('legend')!, legend);
  const kinds = Object.keys(mid.byKind).sort((a, b) => (mid.byKind[b as keyof typeof mid.byKind] ?? 0) - (mid.byKind[a as keyof typeof mid.byKind] ?? 0));
  const k = (rep: typeof mid, kind: string) => (rep.byKind[kind as keyof typeof rep.byKind] ?? 0).toFixed(2);
  fillTable(document.getElementById('kinds') as HTMLTableElement, [['Kind', 'low', 'default', 'high'], ...kinds.map((kind) => [kind, k(lo, kind), k(mid, kind), k(hi, kind)]), ['all', lo.kWh.toFixed(2), mid.kWh.toFixed(2), hi.kWh.toFixed(2)]]);
  const forklift = mid.equipment.find((e) => e.node === 'forklifts');
  document.getElementById('defaults')!.textContent =
    `Kinds on the library's default figures (assumptions) in this run: ${mid.defaults.join(', ') || 'none'}. ` + (forklift?.vehicleKind ? `The forklifts use the ${forklift.vehicleKind} figures.` : 'The forklifts use the generic vehicle figures, which cover robots and forklifts alike, so their band is wide.');
  for (const w of mid.warnings) {
    const p = document.createElement('p');
    p.className = 'warn';
    p.textContent = w;
    document.getElementById('defaults')!.after(p);
  }
}

let states: StateLog | undefined;
async function run(): Promise<void> {
  status.textContent = 'Running the half hour three times…';
  kindSel.disabled = carbonSel.disabled = true;
  await yieldToPage();
  const kind = kindSel.value;
  const carbon = Number(carbonSel.value);
  const t0 = performance.now();
  const r = energyRange(scenario, { duration: DURATION, interval: INTERVAL, carbon, counts: { loads: ['sorter.sorted'] }, ...(kind !== 'vehicle' && { fleetKinds: { forklifts: kind as VehicleEnergyKind } }) });
  show(r, carbon);
  if (!states) {
    states = forkliftStates();
    gantt.render(
      <StrictMode>
        <GanttChart log={states} width={Math.max(480, document.getElementById('gantt')!.clientWidth - 30)} formatTime={mm} />
      </StrictMode>,
    );
  }
  status.textContent = `Three runs of ${DURATION / 60} simulated minutes in ${((performance.now() - t0) / 1000).toFixed(1)} s, in this page. Same seed each time: the loads moved are the same; only the energy figures differ.`;
  kindSel.disabled = carbonSel.disabled = false;
}
kindSel.onchange = carbonSel.onchange = () => void run();
void run();
