// @vitest-environment jsdom
// FlowView.seek(t) puts the view at simulation time t and, paused, holds it there:
// the same run as running to t (a plain Simulation forward, a Timeline either way),
// and the same picture each time renderAt(t) draws it. jsdom has no WebGL: the
// renderer is a stand-in that draws nothing.
import { afterEach, describe, expect, it } from 'vitest';
import { InstancedMesh, Matrix4 } from 'three';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';
import { Simulation } from '../src/core/index.js';
import { buildScenario, scenarioTimeline } from '../src/scenario/build.js';
import { FlowView } from '../src/three/index.js';

const renderer = () =>
  ({ domElement: document.createElement('canvas'), shadowMap: { enabled: false, type: 0 }, info: { render: { calls: 0, triangles: 0 } }, setPixelRatio() {}, setSize() {}, render() {}, dispose() {} }) as never;

const spec = { ...goodsToPersonSpec({ stations: 2 }), duration: 600 };
/** A fresh simulation of the scenario, as scenarioTimeline and runScenario make it. */
const fresh = () => new Simulation({ seed: spec.seed, dt: spec.dt, streams: spec.streams });

/** The run's state: clock, steps, loads where they are, counters. */
function state(sim: Simulation) {
  return JSON.stringify({
    time: sim.time,
    steps: sim.stepCount,
    loads: [...sim.loads].map((l) => [l.id, l.kind]),
    counters: [...(sim.metrics as unknown as { counters: Map<string, number> }).counters],
  });
}

/** Every load instance's matrix in the drawn scene: what the picture shows of the loads. */
function loadMatrices(view: FlowView) {
  const out: number[] = [];
  const m = new Matrix4();
  view.scene.traverse((o) => {
    const im = o as InstancedMesh;
    if (!im.isInstancedMesh) return;
    for (let i = 0; i < im.count; i++) out.push(...im.getMatrixAt(i, m).elements.map((v) => Math.round(v * 1e6) / 1e6));
  });
  return out;
}

let view: FlowView | undefined;
afterEach(() => view?.dispose());

describe('FlowView.seek', () => {
  it('on a Simulation: seeking to t is the same run as running to t', () => {
    const sim = fresh();
    buildScenario(sim, spec);
    view = new FlowView({ container: document.body, source: sim, renderer: renderer(), autoplay: false });
    view.seek(240);
    const ref = fresh();
    buildScenario(ref, spec);
    ref.advanceTo(240);
    expect(view.sim.time).toBeCloseTo(240, 6);
    expect(state(view.sim)).toBe(state(ref));
  });

  it('on a Timeline: forward, back and forward again lands on the same run and the same picture, held while paused', () => {
    view = new FlowView({ container: document.body, source: scenarioTimeline(spec), renderer: renderer(), autoplay: false });
    view.renderAt(180);
    const first = { run: state(view.sim), loads: loadMatrices(view) };
    view.seek(420);
    view.seek(60);
    view.renderAt(180);
    expect(state(view.sim)).toBe(first.run);
    expect(loadMatrices(view)).toEqual(first.loads);
    expect(first.loads.length).toBeGreaterThan(0);
    // A fresh run to 180 is the same run.
    const ref = fresh();
    buildScenario(ref, spec);
    ref.advanceTo(180);
    expect(first.run).toBe(state(ref));
    // Paused, nothing moves it on.
    expect(view.playing).toBe(false);
    expect(view.sim.time).toBeCloseTo(180, 6);
  });
});
