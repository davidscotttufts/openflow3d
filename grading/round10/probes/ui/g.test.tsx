// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { createRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { OpenFlowView, KpiPanel, LoadInspector, ControlBar, GanttChart, LineChart } from '../src/react/index.js';
import { operationsTimeline, orderProgress, truckStates, doorStates, stockState } from '../src/operations/index.js';
import * as OR from '../src/operations/react/index.js';
import { FlowView } from '../src/three/index.js';
type Loose = any; afterEach(cleanup);
const load = (f: string): Loose => JSON.parse(readFileSync(`examples/operations/${f}`, 'utf8'));
const R = () => ({ domElement: document.createElement('canvas'), setPixelRatio() {}, setSize() {}, render() {}, dispose() {}, shadowMap: {}, info: { render: { calls: 0, triangles: 0 } } }) as Loose;
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const say = (k: string, v: unknown) => console.log(`## ${k}:`, v);
it('screens', async () => {
  const tl = operationsTimeline(load('ship-waves.json'), load('ship-waves-operations.json'), { activities: true });
  const s = () => tl.context; const r = R(); const ref = createRef<FlowView>();
  const App = ({ by, what, ahead, keep }: Loose) => <OpenFlowView ref={ref} source={tl} renderer={r} autoplay={false}><OR.OrderProgressChart site={s} by={by} /><OR.Inspector site={s} what={what} /><OR.DoorBoard site={s} ahead={ahead} /><OR.TruckLists site={s} keep={keep} /></OpenFlowView>;
  const trucks = truckStates(tl.context).map((t) => t.id);
  const { rerender } = render(<App by="service" what={{ truck: trucks[0] }} ahead={0} />);
  act(() => ref.current!.seek(9000)); await wait(400);
  const head = () => [...document.querySelectorAll('h3')].map((h) => h.textContent);
  const rows = () => [...screen.getByRole('region', { name: 'Orders' }).querySelectorAll('tbody th')].map((x) => x.textContent);
  const card = () => document.querySelector('[aria-label^="Truck "]')?.textContent?.slice(0, 120);
  say('before', [rows(), card(), document.querySelectorAll('[data-truck]').length]);
  rerender(<App by="truck" what={{ truck: trucks[2] }} ahead={1e6} keep={0} />); await wait(600);
  say('asked by truck / ' + trucks[2], [rows(), 'should be', orderProgress(tl.context, 'truck').map((g) => g.group), card(), 'trucks listed', document.querySelectorAll('[data-truck]').length, 'doors', [...document.querySelectorAll('[data-status]')].map((e) => e.getAttribute('data-status')), 'should be', doorStates(tl.context, { ahead: 1e6 }).map((d) => d.status)]);
  // values against the data after random seeks, waiting for the throttle
  let bad = 0;
  for (const t of [3000, 15000, 700, 12000, 8000]) {
    act(() => ref.current!.seek(t)); await wait(350);
    const want = orderProgress(tl.context, 'truck'); const got = [...screen.getByRole('region', { name: 'Orders' }).querySelectorAll('tbody tr')].map((tr) => [...tr.children].slice(2).map((c) => c.textContent!.replace('⚠ ', '')).join());
    if (JSON.stringify(got) !== JSON.stringify(want.map((w) => [...Object.values(w.now), w.total, w.late].join()))) bad++;
    const d = [...document.querySelectorAll('[data-status]')].map((e) => e.getAttribute('data-status')).join(); if (d !== doorStates(tl.context, { ahead: 1e6 }).map((x) => x.status).join()) bad++;
  }
  say('mismatches after seeks', bad);
}, 120000);
it('rider click to inspect; gallery of load; aria', async () => {
  const tl = operationsTimeline(load('ship-waves.json'), load('ship-waves-operations.json'), {});
  const v = new FlowView({ container: document.createElement('div'), source: tl, renderer: R(), autoplay: false, galleryRenderer: R } as Loose);
  say('riders', v.riders.slice(0, 3)); say('canvas role', [v.renderer.domElement.getAttribute('role'), v.renderer.domElement.getAttribute('aria-label')]);
  v.seek(5000); say('summary', v.summary()); v.dispose();
}, 60000);
