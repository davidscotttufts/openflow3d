// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, createRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { Simulation, Timeline, Station, Sink, Path, vec3 } from '../src/core/index.js';
import { OpenFlowView, KpiPanel, ControlBar, LineChart, LoadInspector, CapacityCurve, ScenarioSliders, useScenario } from '../src/react/index.js';
import { operationsTimeline, compareStaffing, orderProgress, zonesOf } from '../src/operations/index.js';
import * as OR from '../src/operations/react/index.js';
import { FlowView } from '../src/three/index.js';
type Loose = any;
const stub = () => ({ domElement: document.createElement('canvas'), setPixelRatio() {}, setSize() {}, render: vi.fn(), dispose: vi.fn(), shadowMap: {}, info: { render: { calls: 0, triangles: 0 } } }) as never as Loose;
afterEach(cleanup);
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const say = (k: string, v: unknown) => console.log(`## ${k}:`, v);
const cars: Loose = { version: 1, duration: 1200, dt: 0.25, nodes: [
  { type: 'fleet', id: 'cars', vehicles: 2, waypoints: { a: [0, 0, 0.5], m: [10, 0, 0.5], b: [20, 0, 0.5], h: [0, 0, 8] }, lanes: [['a', 'm'], ['m', 'b'], ['h', 'a']], homes: ['h'], pickups: [{ id: 'p', at: 'a' }], dropoffs: [{ id: 'd', at: 'b', output: 'out' }] },
  { type: 'crew', id: 'team', home: [-3, 0, 0], size: 2 },
  { type: 'source', id: 'in', interval: 20, output: 'p' }, { type: 'sink', id: 'out' } ] };

it('equipment check: another machine', () => {
  const tl = operationsTimeline(cars, { operations: 1 } as Loose);
  const points = [{ at: [1, 0, 0.5], text: 'Forks' }, { at: [0, 0, 0.5], text: 'Tyre' }] as Loose;
  const App = ({ what }: Loose) => <OR.EquipmentCheck site={tl.context} what={what} points={points} makeRenderer={stub} />;
  const { rerender } = render(<App what="cars/vehicle/0" />);
  fireEvent.click(screen.getByRole('button', { name: '1: Fault' }));
  fireEvent.click(screen.getByRole('button', { name: '2: OK' }));
  say('v0', screen.getByRole('status').textContent);
  rerender(<App what="cars/vehicle/1" />);
  say('v1, never checked', screen.getByRole('status').textContent);
});
it('staffing: failed after a good one', async () => {
  const sc: Loose = { version: 1, duration: 14400, seed: 1, dt: 0.5, nodes: [{ type: 'crew', id: 'team', home: [0, 0, 0], size: 2, shifts: [[3600, 10800]] }, { type: 'source', id: 's', interval: 60, output: 'desk' }, { type: 'station', id: 'desk', position: [0, 0.8, 0], processTime: 50, crew: 'team', output: 'out' }, { type: 'sink', id: 'out' }], kpis: [{ name: 'Done', count: 'out.consumed' }] };
  const ops = { operations: 1 };
  const good = compareStaffing(sc, ops, [{ hours: 'team/person/1', shifts: [[3600, 12600]] }], { seeds: [1, 2] });
  let n = 0;
  const compare = vi.fn(() => (++n >= 3 ? Promise.reject(new Error('boom')) : Promise.resolve(good)));
  const told = vi.fn();
  render(<OR.StaffingChart scenario={sc} operations={ops} compare={compare} onChanges={told} />);
  await wait(10);
  fireEvent.keyDown(screen.getByRole('button', { name: /person\/1/ }), { key: 'ArrowRight' }); await wait(10);
  fireEvent.keyDown(screen.getByRole('button', { name: /person\/0/ }), { key: 'ArrowRight' }); await wait(10);
  say('after failure', [screen.getByRole('status').textContent, screen.getByRole('table').textContent, screen.getByRole('table').style.opacity]);
  cleanup(); told.mockClear();
  render(<StrictMode><OR.StaffingChart scenario={sc} operations={ops} onChanges={told} /></StrictMode>);
  say('strict: onChanges on mount', told.mock.calls);
});
it('strict mode, everything, unmount, remount, new source', async () => {
  const err = vi.spyOn(console, 'error'); const warn = vi.spyOn(console, 'warn');
  const tls = [0, 1].map(() => operationsTimeline(cars, { operations: 1 } as Loose, { floor: true, activities: true }));
  const made: Loose[] = [];
  const r = stub();
  const add = vi.spyOn(r.domElement, 'addEventListener'); const rem = vi.spyOn(r.domElement, 'removeEventListener');
  const ref = createRef<FlowView>();
  const App = ({ tl }: Loose) => { const s = () => tl.context; return <OpenFlowView ref={ref} source={tl} renderer={r} autoplay={false} speed={10} onReady={(v) => made.push(v)}>
    <OR.DoorBoard site={s} /><OR.TruckLists site={s} /><OR.OrderProgressChart site={s} /><OR.StockView site={s} /><OR.Inspector site={s} what={{ worker: 'cars/vehicle/0' }} /><OR.FloorHeatBar site={s} initial="traffic" /><OR.SiteOverlay site={s} follow={{ worker: 'cars/vehicle/0' }} labels={[{ worker: 'cars/vehicle/1' }]} paths zones={[{ text: 'Z', at: [0, 0, 0], size: [4, 4] }]} />
    <KpiPanel kpis={[{ label: 'T', value: (x) => x.time, chart: true }]} /><LoadInspector /><ControlBar duration={1000} restart /></OpenFlowView>; };
  const { rerender, unmount, container } = render(<StrictMode><App tl={tls[0]} /></StrictMode>);
  act(() => { ref.current!.seek(300); }); await wait(600);
  act(() => { ref.current!.seek(50); }); await wait(600);
  const v0 = ref.current!;
  say('scene extras', v0.scene.children.map((c) => c.name).filter(Boolean));
  rerender(<StrictMode><App tl={tls[1]} /></StrictMode>); await wait(300);
  act(() => { ref.current!.seek(100); });
  unmount();
  say('views', made.length);
  const L = (v: Loose) => Object.values(v.listeners).map((x: Loose) => x.length);
  say('listeners left', made.map(L));
  say('canvas', [add.mock.calls.length, rem.mock.calls.length, add.mock.calls.map((c: Loose) => c[0]).sort().join() === rem.mock.calls.map((c: Loose) => c[0]).sort().join()]);
  say('container', container.innerHTML);
  say('errors', [err.mock.calls.map((c) => String(c[0]).slice(0, 300)), warn.mock.calls.map((c) => String(c[0]).slice(0, 200))]);
  err.mockRestore(); warn.mockRestore();
});
it('rider label after a load; markers', () => {
  const tl = operationsTimeline(cars, { operations: 1 } as Loose); tl.seek(200);
  const c = document.createElement('div'); Object.defineProperty(c, 'clientWidth', { value: 800 }); Object.defineProperty(c, 'clientHeight', { value: 600 });
  const v = new FlowView({ container: c, source: tl, renderer: stub(), autoplay: false });
  const l = c.querySelector<HTMLElement>('.of3d-label')!;
  const load = [...tl.sim.loads][0]!; v.select(load.id);
  say('load label', [l.textContent, l.style.transform, l.style.visibility]);
  v.selectRider('cars/vehicle/1' in {} ? '' : v.riders.find((r) => r.node === 'cars')!.id);
  say('rider label', [l.textContent, l.style.transform, l.style.display, v.riders.map((r) => r.id)]);
  v.setView('plan'); v.seek(300); say('rider label plan later', l.style.transform);
  v.dispose();
});
