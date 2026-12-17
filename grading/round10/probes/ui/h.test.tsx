// @vitest-environment jsdom
import { StrictMode, act, useEffect } from 'react';
import { createRoot as domRoot } from 'react-dom/client';
import { Canvas, type RootState, advance, createRoot, extend } from '@react-three/fiber';
import * as THREE from 'three';
import { expect, it } from 'vitest';
import { Path, Simulation, Sink, Source, vec3 } from '../src/core/index.js';
import { FlowScene } from '../src/r3f/index.js';
type Loose = any; (globalThis as Loose).IS_REACT_ACT_ENVIRONMENT = true; extend(THREE as never);
const say = (k: string, v: unknown) => console.log(`## ${k}:`, JSON.stringify(v));
(globalThis as Loose).ResizeObserver = (window as Loose).ResizeObserver = class { cb: Loose; constructor(cb: Loose) { this.cb = cb; } observe() { setTimeout(() => act(async () => this.cb([])), 5); } unobserve() {} disconnect() {} };
HTMLElement.prototype.getBoundingClientRect = () => ({ width: 400, height: 300, top: 0, left: 0, right: 400, bottom: 300, x: 0, y: 0, toJSON() {} }) as Loose;
const gl = (canvas: Loose) => ({ domElement: canvas, setPixelRatio() {}, setSize() {}, render() {}, dispose() {}, forceContextLoss() {}, renderLists: { dispose() {} }, getPixelRatio: () => 1, shadowMap: {}, xr: { addEventListener() {}, removeEventListener() {}, setAnimationLoop() {} }, setAnimationLoop() {}, info: { render: { calls: 0, triangles: 0 } } }) as Loose;
const make = () => { const sim = new Simulation({ seed: 1 }); const t = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(9, 0.8, 0)) }).connect(new Sink(sim, { id: 's' })); new Source(sim, { id: 'in', output: t, interval: () => 2 }); return sim; };
const drawn = (s: RootState) => { const l = s.scene.getObjectByName('loads') as Loose; return l ? l.children.map((c: Loose) => c.count) : 'NO loads group in the scene'; };
for (const strict of [false, true]) {
  it(`later mount strict=${strict}`, async () => {
    const canvas = document.createElement('canvas'); const root = createRoot(canvas); let s!: RootState; const sim = make();
    const W = ({ children }: Loose) => (strict ? <StrictMode>{children}</StrictMode> : <>{children}</>);
    await act(async () => { await root.configure({ gl: gl(canvas), frameloop: 'never', size: { width: 400, height: 300, top: 0, left: 0 }, events: undefined, onCreated: (x) => void (s = x) }); root.render(<W><group /></W>); });
    await act(async () => void root.render(<W><group /><FlowScene source={sim} speed={10} /></W>));
    for (let i = 1; i <= 8; i++) await act(async () => advance(i * 100));
    say(`later, strict=${strict}: in sim ${sim.loadCount}, drawn`, drawn(s)); await act(async () => root.unmount());
  });
  it(`real Canvas strict=${strict}`, async () => {
    const div = document.createElement('div'); document.body.append(div); let s!: RootState; const sim = make(); const fx: string[] = [];
    const P = () => { useEffect(() => { fx.push('on'); return () => void fx.push('off'); }, []); return null; };
    const c = <Canvas gl={((p: Loose) => gl(p.canvas)) as Loose} frameloop="never" onCreated={(x) => void (s = x)}><FlowScene source={sim} speed={10} /><P /></Canvas>;
    const root = domRoot(div);
    await act(async () => root.render(strict ? <StrictMode>{c}</StrictMode> : c));
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
    for (let i = 1; i <= 8; i++) await act(async () => advance(i * 100));
    say(`<Canvas>, strict=${strict}: effects ${fx}, in sim ${sim.loadCount}, drawn`, s ? drawn(s) : 'canvas never created'); await act(async () => root.unmount());
  });
}
