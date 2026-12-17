// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { Simulation, Timeline, Station, Sink } from '../src/core/index.js';
import { OpenFlowView, KpiPanel, ControlBar, LineChart, GanttChart, CapacityCurve, ScenarioSliders, useScenario } from '../src/react/index.js';
import { operationsTimeline, orderProgress, handover, handoverPage, planAgainstActual } from '../src/operations/index.js';
import * as OR from '../src/operations/react/index.js';
import { FlowView } from '../src/three/index.js';
type Loose = any;
const stub = () => ({ domElement: document.createElement('canvas'), setPixelRatio() {}, setSize() {}, render: vi.fn(), dispose: vi.fn(), shadowMap: {}, info: { render: { calls: 0, triangles: 0 } } }) as never as Loose;
afterEach(cleanup);
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const say = (k: string, v: unknown) => console.log(`## ${k}:`, v);
const D = 86400;
const yard = (shift: number): [Loose, Loose] => [
  { version: 1, duration: shift + 14400, dt: 0.5, nodes: [{ type: 'dock', id: 'in', position: [0, 0, 0], mode: 'inbound', interval: 3600, capacity: 20, handlingTime: 60, output: 'sink' }, { type: 'sink', id: 'sink' }, { type: 'crew', id: 'team', home: [0, 0, 9], size: 1, shifts: [[79200, 21600]] }] },
  { operations: 1, docks: { in: { appointments: [{ id: 'A', at: shift + 600, loads: 5, leaveBy: shift + 2000 }, { id: 'B', at: shift + 1800, loads: 8, leaveBy: shift + 3000 }] } } },
];
it('after midnight', () => {
  const [s, o] = yard(D);
  const tl = operationsTimeline(s, o); tl.seek(D + 1000);
  render(<><OR.DoorBoard site={tl.context} /><OR.TruckLists site={tl.context} /></>);
  say('door', screen.getByRole('region', { name: 'Doors' }).textContent);
  say('trucks', screen.getByRole('region', { name: 'Trucks' }).textContent);
  cleanup();
  const p = planAgainstActual(s, o, { now: D + 1000, seeds: [1, 2], every: 3600 });
  const { container } = render(<OR.PlanChart plan={p} />);
  say('plan texts', [...container.querySelectorAll('svg text')].map((t) => t.textContent));
  const h = handover(s, o, { now: D + 1000, seeds: [1, 2] } as Loose);
  const page = handoverPage(h, { strings: { head: { door: 'Tor' }, doorStatus: { unloading: 'Entladen' } } as Loose });
  say('handover', page.replace(/<style>.*<\/style>/s, '').replace(/<[^>]+>/g, '|').replace(/\|+/g, '|').slice(0, 900));
});
it('staffing chart over 2 days', () => {
  const [s, o] = yard(D);
  const { container } = render(<OR.StaffingChart scenario={s} operations={o} />);
  say('staff ticks', [...container.querySelectorAll('svg text')].map((t) => t.textContent));
});
it('orders by while paused', async () => {
  const sc: Loose = { version: 1, duration: 7200, dt: 0.25, nodes: [{ type: 'crew', id: 'people', home: [-3, 0, 0], size: 2 }, { type: 'dock', id: 'out', position: [0, 0, 30], mode: 'outbound', interval: 3600, capacity: 20, handlingTime: 10 }] };
  const op: Loose = { operations: 1, docks: { out: { staging: { depth: 3 }, appointments: [{ id: 'T1', at: 1200, loads: 10, leaveBy: 3000 }] } }, pickAreas: [{ id: 'racks', position: [0, 0, 0], aisles: 2, bays: 6, crew: 'people', output: 'out' }], orders: [{ area: 'racks', list: [{ at: 0, skus: ['A-1'] }, { at: 10, skus: ['A-2'] }] }], shipping: [{ id: 'plan', area: 'racks', services: [{ name: 'std', share: 1 }], doors: ['out'] }] };
  let tl: Loose; try { tl = operationsTimeline(sc, op); } catch (e) { say('scenario', String(e)); return; }
  tl.seek(900);
  const App = ({ by }: Loose) => <OpenFlowView source={tl} renderer={R} autoplay={false}><OR.OrderProgressChart site={() => tl.context} by={by} /></OpenFlowView>;
  const R = stub();
  const { rerender } = render(<App by="service" />); await wait(300);
  rerender(<App by="truck" />); await wait(400);
  say('orders by truck, paused', [screen.getAllByRole('row').map((r) => r.textContent), 'actual', orderProgress(tl.context, 'truck').map((g) => g.group)]);
});
it('chart oddities', () => {
  const { container, rerender } = render(<LineChart label="x" xs={[0, 1, 2]} ys={[0, 0, 0]} />);
  say('zeros', container.querySelector('path')?.getAttribute('d'));
  rerender(<LineChart label="x" xs={[5, 5]} ys={[1, 2]} />); say('same x', container.querySelector('path')?.getAttribute('d'));
  rerender(<LineChart label="x" xs={[0, 1]} ys={[0.001, 0.0005]} />); say('tiny', [...container.querySelectorAll('text,title')].map((t) => t.textContent));
  rerender(<LineChart label="x" xs={[0, 1]} ys={[1e-320, 1e308]} />); say('huge', container.querySelector('path')?.getAttribute('d'));
  // thinning: gap at sparse NaN and spikes
  const n = 200000; const xs = Array.from({ length: n }, (_, i) => i); const ys = xs.map((i) => (i === 123457 ? 99 : 1));
  rerender(<LineChart label="x" xs={xs} ys={ys} />); say('spike', [container.querySelector('title')?.textContent, container.querySelector('path')!.getAttribute('d')!.length]);
});
it('gantt german', () => {
  const { container } = render(<GanttChart log={{ from: 0, to: 10, resources: ['a'], segments: [{ resource: 'a', state: 'busy', from: 0, to: 10 }] } as Loose} strings={{ title: 'Zustände', locale: 'de-DE' }} />);
  say('roledescription', container.querySelector('svg')!.getAttribute('aria-roledescription'));
  say('time fmt', container.querySelector('table')!.textContent);
});
