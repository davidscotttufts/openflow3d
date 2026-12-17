// @vitest-environment jsdom
import { StrictMode, act, useEffect } from 'react';
const log: string[] = []; const Probe = () => { useEffect(() => { log.push('on'); return () => void log.push('off'); }, []); return null; };
import { type RootState, advance, createRoot, extend } from '@react-three/fiber';
import * as THREE from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { Path, Simulation, Sink, Source, Station, Timeline, vec3, monitor } from '../src/core/index.js';
import { FlowScene } from '../src/r3f/index.js';
import { FlowView } from '../src/three/index.js';
import { operationsTimeline, inspect } from '../src/operations/index.js';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; extend(THREE as never);
type Loose = any; const say = (k: string, v: unknown) => console.log(`## ${k}:`, v);
const gl = (canvas: HTMLCanvasElement) => ({ domElement: canvas, setPixelRatio() {}, setSize() {}, render() {}, dispose() {}, getPixelRatio: () => 1, shadowMap: {}, xr: { addEventListener() {}, removeEventListener() {}, setAnimationLoop() {} }, setAnimationLoop() {}, info: { render: { calls: 0, triangles: 0 } } }) as never;
const line = (sim: Simulation) => { const sink = new Sink(sim, { id: 'sink' }); const st = new Station(sim, { id: 'st', position: vec3(5, 0.8, 0), processTime: 3, output: sink }); const t = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(5, 0.8, 0)) }).connect(st); new Source(sim, { id: 'in', output: t, interval: () => 2 + sim.rng.next() * 2 }); };
async function mount(el: React.ReactNode) { const canvas = document.createElement('canvas'); const root = createRoot(canvas); let s!: RootState; await act(async () => { await root.configure({ gl: gl(canvas), frameloop: 'never', size: { width: 400, height: 300, top: 0, left: 0 }, events: undefined, onCreated: (x) => void (s = x) }); root.render(el); }); return { root, s: () => s, render: (n: React.ReactNode) => act(async () => void root.render(n)) }; }
for (const strict of [false, true]) it(`r3f strict ${strict}`, async () => {
  const sim = new Simulation({ seed: 1 }); line(sim);
  const el = <FlowScene source={sim} speed={10} />;
  const m = await mount(strict ? <StrictMode>{el}<Probe /></StrictMode> : el);
  for (let i = 1; i <= 20; i++) await act(async () => advance(i * 100));
  say('effects', log);
  say('children of root', (m.s().scene.children[0] as Loose)?.children.map((c: Loose) => c.name));
  const loads = m.s().scene.getObjectByName('loads') as Loose;
  say(`strict ${strict}: t ${sim.time.toFixed(1)}, loads in sim ${sim.loadCount}, drawn`, loads ? [loads.type, loads.children?.map((c: Loose) => c.count)] : 'the loads are not in the scene');
  await act(async () => m.root.unmount());
});
it('r3f strict, key change (theme)', async () => {
  const sim = new Simulation({ seed: 1 }); line(sim);
  const m = await mount(<StrictMode><FlowScene source={sim} speed={10} /></StrictMode>);
  await m.render(<StrictMode><FlowScene source={sim} speed={10} theme={{ belt: 1 }} /></StrictMode>);
  for (let i = 1; i <= 20; i++) await act(async () => advance(i * 100));
  say('after a rebuild: loads in the scene', !!m.s().scene.getObjectByName('loads'));
  await act(async () => m.root.unmount());
});
it('heat after seeks', () => {
  const mk = () => new FlowView({ container: document.createElement('div'), source: new Timeline(line, { seed: 4 }), renderer: gl(document.createElement('canvas')), autoplay: false, heat: 'utilisation' } as Loose);
  const a = mk(), b = mk(); const pic = (v: FlowView) => JSON.stringify([[...monitor(v.sim).heat('utilisation')], [...monitor(v.sim).heat('congestion')], v.sim.loadCount]);
  let bad = 0; for (const t of [100, 20, 333.3, 50, 700, 1]) { a.seek(t); const c = mk(); c.seek(t); if (pic(a) !== pic(c)) bad++; c.dispose(); } say('heat mismatches', bad); a.dispose(); b.dispose();
});
it('rider ids and inspect', () => {
  const tl = operationsTimeline({ version: 1, nodes: [{ type: 'crew', id: 'team', home: [0, 0, 9], size: 2 }, { type: 'sink', id: 's' }] } as Loose, { operations: 1 } as Loose);
  const v = new FlowView({ container: document.createElement('div'), source: tl, renderer: gl(document.createElement('canvas')), autoplay: false } as Loose);
  say('riders -> inspect', v.riders.map((r) => [r.id, !!inspect(tl.context, { worker: r.id })])); v.dispose();
});
it('LATER r3f strict, FlowScene mounted after the canvas', async () => {
  log.length = 0;
  const sim = new Simulation({ seed: 1 }); line(sim);
  const m = await mount(<StrictMode><group /></StrictMode>);
  await m.render(<StrictMode><group /><FlowScene source={sim} speed={10} /><Probe /></StrictMode>);
  for (let i = 1; i <= 20; i++) await act(async () => advance(i * 100));
  say('later: effects', log);
  const names: string[] = []; m.s().scene.traverse((o: Loose) => void (o.name && names.push(o.name)));
  say(`later: t ${sim.time.toFixed(1)}, loads in sim ${sim.loadCount}, scene names`, names);
  await act(async () => m.root.unmount());
});
