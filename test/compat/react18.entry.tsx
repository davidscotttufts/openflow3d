// Renders the React UI kit with React 18 (aliased in scripts/check-react18.mjs).
import { JSDOM } from 'jsdom';
const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement });
// Node 20 has no global navigator (21+ does, read-only); react-dom reads it.
if (!('navigator' in globalThis)) Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
const React = await import('react');
const { createRoot } = await import('react-dom/client');
const { act } = await import('react');
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const { Simulation, Path, Station, Sink, vec3 } = await import('../../src/core/index.js');
const { ControlBar, LoadInspector, KpiPanel, ScenarioSliders } = await import('../../src/react/index.js');
const { operationsTimeline } = await import('../../src/operations/index.js');
const { DoorBoard, TruckLists } = await import('../../src/operations/react/index.js');
const site = operationsTimeline({ version: 1, nodes: [{ type: 'dock', id: 'gate', position: [0, 0, 0], mode: 'inbound', interval: 3600, output: 'bin' }, { type: 'sink', id: 'bin' }] }, { operations: 1, docks: { gate: { appointments: [{ id: 'lorry', at: 600 }] } } }).context;
const sim = new Simulation();
const sink = new Sink(sim, { id: 'sink' });
const st = new Station(sim, { id: 'pick', position: vec3(5, 0.8, 0), processTime: 4, output: sink });
const t = sim.track({ id: 'feed', path: Path.line(vec3(0, 0.8, 0), vec3(5, 0.8, 0)) }).connect(st);
const load = sim.createLoad({ kind: 'tote' }); t.accept(load);
const frames: any[] = [];
const view: any = { sim, get time() { return sim.time; }, playing: false, speed: 1, view: 'orbit', lagging: false,
  get selected() { return load; }, play() { this.playing = true; }, pause() {}, seek(x: number) { sim.advanceTo(x); }, select() {}, setView() {},
  on(e: string, fn: any) { if (e === 'frame') frames.push(fn); return () => {}; } };
const root = createRoot(document.getElementById('root')!);
await act(async () => {
  root.render(React.createElement('div', null,
    React.createElement(ControlBar, { view, duration: 100 }),
    React.createElement(LoadInspector, { view }),
    React.createElement(KpiPanel, { view, sampleEvery: 1, kpis: [{ label: 'Done', value: (s: any) => s.metrics.count('pick.processed'), chart: true }] }),
    React.createElement(DoorBoard, { view, site }),
    React.createElement(TruckLists, { view, site }),
    React.createElement(ScenarioSliders, { params: [{ key: 'n', label: 'N', min: 1, max: 5 }], values: { n: 2 }, onChange() {} }),
  ));
});
// A frame a second, as playback gives: KpiPanel charts only the samples it sees, so one 20 s jump would be one point and no line.
for (let i = 0; i < 20; i++) {
  sim.run(1);
  await act(async () => { for (const f of frames) f(); });
}
await new Promise((r) => setTimeout(r, 300));
await act(async () => { for (const f of frames) f(); });
const html = document.getElementById('root')!.innerHTML;
console.log('React', React.version, document.querySelector('[aria-label="Simulation time"]')?.textContent, sim.time);
const checks = {
  version18: React.version.startsWith('18.'),
  clock: html.includes('00:00:20'),
  inspector: html.includes(`tote #${load.id}`),
  chart: html.includes('<path'),
  doors: html.includes('Next: lorry, 0:10'),
  trucks: html.includes('data-truck="lorry"'),
  slider: html.includes('type="range"'),
};
console.log(checks);
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
