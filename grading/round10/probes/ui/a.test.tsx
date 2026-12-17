// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, createRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { Simulation, Timeline, Station, Sink, Path, vec3, recordStates } from '../src/core/index.js';
import { OpenFlowView, KpiPanel, ControlBar, GanttChart, LineChart, LoadInspector } from '../src/react/index.js';
import { operationsTimeline, orderProgress, stockState, inspect } from '../src/operations/index.js';
import * as OR from '../src/operations/react/index.js';
import { FlowView } from '../src/three/index.js';
type Loose = any;
const stub = () => ({ domElement: document.createElement('canvas'), setPixelRatio() {}, setSize() {}, render: vi.fn(), dispose() {}, shadowMap: {}, info: { render: { calls: 0, triangles: 0 } } }) as never as Loose;
afterEach(cleanup);
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const say = (k: string, v: unknown) => console.log(`## ${k}:`, v);
const aisle = (id: string, z: number): Loose => ({ type: 'aisle', id, position: [0, 0, z], levels: 4, bays: 10, output: 'sink', fill: { share: 0.5, skus: 8 } });
const stock: Loose = { version: 1, duration: 1800, nodes: [aisle('a1', 0), { type: 'sink', id: 'sink' }, { type: 'crew', id: 'team', home: [0, 0, 9], size: 2 }] };

it('stock: item chosen while paused', async () => {
  const tl = operationsTimeline(stock, { operations: 1 } as Loose, { seed: 3 });
  const s = () => tl.context;
  const App = ({ item }: Loose) => <OpenFlowView source={tl} renderer={stub()} autoplay={false}><OR.StockView site={s} item={item} /></OpenFlowView>;
  const { rerender } = render(<App item={null} />);
  await wait(300);
  rerender(<App item="SKU-0002" />);
  await wait(400);
  say('stock item (controlled) while paused', [screen.getByText(/SKU-0002.*(in stock|isn't)/).textContent, 'actual', stockState(tl.context, { item: 'SKU-0002' }).aisles[0]!.item]);
  cleanup();
  render(<OpenFlowView source={tl} renderer={stub()} autoplay={false}><OR.StockView site={s} /></OpenFlowView>);
  await wait(300);
  fireEvent.change(screen.getByLabelText('Find an item'), { target: { value: 'SKU-0002' } });
  await wait(400);
  say('stock item typed while paused', [...document.querySelectorAll('[role=status]')].map((e) => e.textContent));
  say('img', screen.getAllByRole('img', { hidden: true }).map((e) => e.getAttribute('aria-label')));
});
it('inspector: what changed while paused', async () => {
  const tl = operationsTimeline(stock, { operations: 1 } as Loose, { seed: 3 });
  const App = ({ what }: Loose) => <OpenFlowView source={tl} renderer={stub()} autoplay={false}><OR.Inspector site={() => tl.context} what={what} /></OpenFlowView>;
  const { rerender } = render(<App what={null} />);
  await wait(300);
  rerender(<App what={{ worker: 'team/person/0' }} />); await wait(400);
  say('inspector null->p0', document.querySelector('section')?.textContent);
  rerender(<App what={{ worker: 'team/person/1' }} />); await wait(400);
  say('inspector p0->p1', document.querySelector('section')?.textContent);
});
it('kpi panel: last of two quick seeks while paused', async () => {
  const tl = new Timeline((sim) => { const k = new Sink(sim, { id: 'k' }); for (let i = 1; i < 100; i++) sim.at(i, () => k.accept(sim.createLoad())); }, { seed: 1, dt: 0.1 });
  const ref = createRef<FlowView>();
  render(<OpenFlowView ref={ref} source={tl} renderer={stub()} autoplay={false}><KpiPanel kpis={[{ label: 'T', value: (s) => s.time }]} sheet={false} /><ControlBar duration={100} /></OpenFlowView>);
  await wait(400);
  act(() => { ref.current!.seek(20); });
  act(() => { ref.current!.seek(50); });
  await wait(1000);
  say('kpi after seek 20, 50', [screen.getByRole('region').textContent, 'clock', screen.getByRole('group', { name: /time/i }).textContent, 'sim', tl.sim.time]);
});
it('pause/play in one frame', () => {
  const q = new Map<number, (t: number) => void>(); let n = 0;
  vi.stubGlobal('requestAnimationFrame', (f: Loose) => (q.set(++n, f), n)); vi.stubGlobal('cancelAnimationFrame', (i: number) => q.delete(i));
  const sim = new Simulation({ seed: 1 }); new Sink(sim, { id: 's' });
  const r = stub();
  const v = new FlowView({ container: document.createElement('div'), source: sim, renderer: r, autoplay: true });
  const per = () => { const l = [...q]; q.clear(); r.render.mockClear(); l.forEach(([, f]) => f(performance.now())); return r.render.mock.calls.length; };
  per(); const before = per();
  for (let i = 0; i < 5; i++) { v.pause(); v.seek(v.time + 1); v.play(); }
  r.render.mockClear(); const a = per(); const b = per();
  say('renders per frame before, after', [before, a, b, 'pending', q.size]);
  v.dispose(); say('after dispose pending', q.size); per(); say('after', q.size);
  vi.unstubAllGlobals();
});
it('gantt shrinks', () => {
  const mk = (rs: string[], to: number): Loose => ({ from: 0, to, resources: rs, segments: rs.flatMap((r) => Array.from({ length: to / 10 }, (_, i) => ({ resource: r, state: i % 2 ? 'idle' : 'busy', from: i * 10, to: i * 10 + 10 }))) });
  const { rerender, container } = render(<GanttChart log={mk(['a', 'b', 'c'], 1000)} />);
  const svg = () => container.querySelector('svg[role=application]')!;
  fireEvent.focus(svg());
  for (let i = 0; i < 3; i++) fireEvent.keyDown(svg(), { key: 'ArrowDown' });
  fireEvent.keyDown(svg(), { key: 'End' }); 
  for (let i = 0; i < 8; i++) fireEvent.keyDown(svg(), { key: '+' });
  say('bars zoomed', container.querySelectorAll('[data-state]').length);
  rerender(<GanttChart log={mk(['a'], 100)} />);
  say('bars after the log went back to 0-100', [container.querySelectorAll('[data-state]').length, [...svg().querySelectorAll('text')].map((t) => t.textContent)]);
  const errs: string[] = []; const h = (e: ErrorEvent) => { errs.push(String(e.error)); e.preventDefault(); }; window.addEventListener('error', h);
  fireEvent.keyDown(svg(), { key: 'ArrowRight' });
  say('key after shrink', errs); window.removeEventListener('error', h);
});
it('rider label', () => {
  const tl = operationsTimeline(stock, { operations: 1 } as Loose, { seed: 3 });
  const c = document.createElement('div'); Object.defineProperty(c, 'clientWidth', { value: 800 }); Object.defineProperty(c, 'clientHeight', { value: 600 });
  const v = new FlowView({ container: c, source: tl, renderer: stub(), autoplay: false });
  v.selectRider(v.riders[0]!.id);
  const l = c.querySelector<HTMLElement>('.of3d-label')!;
  say('rider label', [l.textContent, l.style.display, l.style.transform, v.riders.length]);
  v.dispose();
});
